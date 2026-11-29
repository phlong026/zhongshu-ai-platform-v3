package cn.iocoder.yudao.module.platform.headquarters;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.*;
import java.util.stream.Collectors;

import static cn.iocoder.yudao.module.platform.headquarters.HeadquartersDashboardModel.*;

/**
 * HQ-02. One authorized, current store universe for all metrics, trend points and preview rows.
 * Each month uses grouped queries (never per-store calls or joins between raw fact tables).
 * No business writes and no impersonation of a franchise employee.
 */
@Service
@ConditionalOnProperty(name="platform.legacy-design-bridge.enabled", havingValue="false")
public class HeadquartersDashboardService {
    static final List<String> SERVICES = List.of("AI_VIDEO", "AI_COPY", "INSPIRATION", "QUICK_BUDGET");
    private final NamedParameterJdbcTemplate jdbc;
    private final HeadquartersReadGuard guard;
    private final HeadquartersUsageFacts usage;

    public HeadquartersDashboardService(JdbcTemplate jdbc, HeadquartersReadGuard guard) {
        this.jdbc = new NamedParameterJdbcTemplate(jdbc);
        this.guard = guard;
        this.usage = new HeadquartersUsageFacts(jdbc);
    }

    record Store(long id, String name, String brandId, String brandName, String brandState) {}
    record Window(YearMonth month, LocalDate from, LocalDate through) {}
    record Metrics(long customers, long contracts, BigInteger amount) {
        static final Metrics ZERO = new Metrics(0, 0, BigInteger.ZERO);
        Metrics plus(Metrics other) {
            return new Metrics(Math.addExact(customers, other.customers), Math.addExact(contracts, other.contracts),
                    amount.add(other.amount));
        }
    }
    record MonthFacts(Map<Long, Metrics> metrics, Map<Long, List<HeadquartersUsageFacts.Count>> usage) {
        Metrics forStore(long id) { return metrics.getOrDefault(id, Metrics.ZERO); }
        Metrics totals() { return metrics.values().stream().reduce(Metrics.ZERO, Metrics::plus); }
        long used() { return usage.size(); }
        long signed() { return metrics.values().stream().filter(m -> m.contracts() > 0).count(); }
    }
    record EngineeringFacts(long building, long started, long completed, long missingStart,
                            long missingBuilding, long missingCompletion) {}
    static final Comparator<Store> ID_ORDER = Comparator.comparingLong(Store::id);

    @Transactional(readOnly=true, isolation=Isolation.REPEATABLE_READ)
    public Dashboard dashboard(Long brandId, String period) {
        return dashboardAt(brandId, period, LocalDate.now(HeadquartersUsageFacts.BUSINESS_ZONE));
    }

    Dashboard dashboardAt(Long brandId, String period, LocalDate asOf) {
        var actor = requireAdmin();
        var windows = windows(period, asOf);
        var stores = stores(actor, brandId);
        var ids = ids(stores);
        List<MonthFacts> facts = windows.stream().map(window -> monthFacts(actor, ids, window)).toList();
        var current = facts.get(5);
        var previous = facts.get(4);
        var window = windows.get(5);
        var totals = current.totals();
        var prior = previous.totals();
        var engineering = engineering(actor, ids, window, asOf);
        var rows = stores.stream().sorted(Comparator.<Store>comparingLong(s -> current.forStore(s.id()).customers())
                        .reversed().thenComparing(s -> current.forStore(s.id()).amount(), Comparator.reverseOrder())
                        .thenComparing(ID_ORDER))
                .limit(3).map(s -> row(s, current, previous)).toList();
        long brandCount = stores.stream().map(Store::brandId).filter(Objects::nonNull).distinct().count();
        var quality = new DataQuality("UNVERIFIED", true,
                SERVICES.stream().map(s -> new ServiceCoverage(s, coverageStatus(s), null)).toList(),
                stores.stream().filter(s -> !"RESOLVED".equals(s.brandState())).count(),
                engineering.missingStart(), engineering.missingCompletion(),
                "CURRENT_ACTIVE_STORE_AND_BRAND_SCOPE", "CURRENT_VALID_SIGNED_CONTRACTS",
                "NO_VERIFIED_TEST_STORE_CLASSIFIER");
        var scope = new Scope(brandId == null ? null : brandId.toString(), window.month().toString(),
                window.from().toString(), window.through().toString(), asOf.toString(), stores.size(), brandCount,
                "ACTIVE_STORE_ORGANIZATIONS");
        var platform = new Platform(observed(current.used(), !ids.isEmpty()), current.used(),
                current.used() == 0 && !ids.isEmpty() ? null : ratio(current.used(), stores.size()));
        var business = new Business(current.signed(), ratio(current.signed(), stores.size()),
                totals.customers(), totals.contracts(), totals.amount().toString(),
                growth(totals.customers(), prior.customers()), growth(totals.contracts(), prior.contracts()),
                growth(totals.amount(), prior.amount()));
        var projects = new Engineering(observed(engineering.building(), engineering.missingBuilding() > 0),
                engineering.building(), observed(engineering.started(), engineering.missingStart() > 0),
                engineering.started(), observed(engineering.completed(), engineering.missingCompletion() > 0),
                engineering.completed());
        var customerTrend = new ArrayList<TrendPoint>();
        var usageTrend = new ArrayList<TrendPoint>();
        for (int i=0; i<windows.size(); i++) {
            var w = windows.get(i);
            long customers = facts.get(i).totals().customers(), used = facts.get(i).used();
            customerTrend.add(new TrendPoint(w.month().toString(), w.from().toString(), w.through().toString(),
                    customers, customers, "RECORDED_CUSTOMERS"));
            usageTrend.add(new TrendPoint(w.month().toString(), w.from().toString(), w.through().toString(),
                    observed(used, !ids.isEmpty()), used, "UNVERIFIED"));
        }
        // Recheck active post and the complete selected organization set outside the read snapshot.
        guard.requireCompanies(actor, ids);
        return new Dashboard(true, scope, platform, business, projects,
                new Trends(List.copyOf(customerTrend), List.copyOf(usageTrend)), rows, quality);
    }

    HeadquartersReadGuard.Actor requireAdmin() {
        var actor = guard.require();
        if (!"hq-admin".equals(actor.roleCode())) throw new ServiceException(403, "仅总部管理员可查看经营看板");
        return actor;
    }

    List<Store> stores(HeadquartersReadGuard.Actor actor, Long brandId) {
        var params = new MapSqlParameterSource("tenant", actor.tenantId());
        if (brandId != null) {
            if (brandId <= 0) throw new ServiceException(400, "品牌编号无效");
            params.addValue("brand", brandId);
            Boolean exists = jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM pf_map_brand WHERE tenant_id=:tenant AND id=:brand)",
                    params, Boolean.class);
            if (!Boolean.TRUE.equals(exists)) throw HeadquartersReadGuard.missing();
        }
        return jdbc.query(HeadquartersReadService.COMPANIES + """
                SELECT id,name,brand_id::text AS brand_id,brand_name,brand_state FROM companies
                WHERE org_type='store'
                """ + (brandId == null ? "" : " AND brand_id=:brand AND brand_state='RESOLVED'") + " ORDER BY id",
                params, (rs, n) -> new Store(rs.getLong("id"), rs.getString("name"), rs.getString("brand_id"),
                        rs.getString("brand_name"), rs.getString("brand_state")));
    }

    static Set<Long> ids(List<Store> stores) {
        return stores.stream().map(Store::id).collect(Collectors.toUnmodifiableSet());
    }

    static List<Window> windows(String period, LocalDate asOf) {
        YearMonth now = YearMonth.from(asOf);
        YearMonth selected;
        try {
            if (period == null || period.isBlank()) selected = now;
            else {
                if (!period.matches("[0-9]{4}-(0[1-9]|1[0-2])")) throw new IllegalArgumentException();
                selected = YearMonth.parse(period);
            }
            if (selected.getYear() < 1900 || selected.isAfter(now)) throw new IllegalArgumentException();
        } catch (RuntimeException invalid) {
            throw new ServiceException(400, "统计月份无效或晚于当前月份");
        }
        boolean current = selected.equals(now);
        List<Window> result = new ArrayList<>();
        for (int i=5; i>=0; i--) {
            YearMonth month = selected.minusMonths(i);
            int day = current ? Math.min(asOf.getDayOfMonth(), month.lengthOfMonth()) : month.lengthOfMonth();
            result.add(new Window(month, month.atDay(1), month.atDay(day)));
        }
        return List.copyOf(result);
    }

    private MapSqlParameterSource params(HeadquartersReadGuard.Actor actor, Set<Long> ids, Window window) {
        return new MapSqlParameterSource().addValue("tenant", actor.tenantId()).addValue("companies", ids)
                .addValue("fromDate", window.from()).addValue("untilDate", window.through().plusDays(1))
                .addValue("fromAt", window.from().atStartOfDay(HeadquartersUsageFacts.BUSINESS_ZONE).toOffsetDateTime())
                .addValue("untilAt", window.through().plusDays(1).atStartOfDay(HeadquartersUsageFacts.BUSINESS_ZONE).toOffsetDateTime());
    }

    private static final String AUTHORIZED_STORES = HeadquartersReadService.COMPANIES + """
            , hq_stores AS (
              SELECT id FROM companies WHERE org_type='store' AND id IN (:companies)
            )
            """;

    MonthFacts monthFacts(HeadquartersReadGuard.Actor actor, Set<Long> ids, Window window) {
        if (ids.isEmpty()) return new MonthFacts(Map.of(), Map.of());
        Map<Long, Metrics> metrics = new HashMap<>();
        jdbc.query(AUTHORIZED_STORES + """
                , new_customers AS (
                  SELECT c.company_id,count(*) AS n
                  FROM fr_customer c JOIN hq_stores s ON s.id=c.company_id
                  WHERE c.create_time>=:fromAt AND c.create_time<:untilAt
                  GROUP BY c.company_id
                ), signed AS (
                  SELECT c.company_id,count(*) AS n,sum(c.total_cents) AS amount
                  FROM fr_sale_contract c JOIN hq_stores s ON s.id=c.company_id
                  JOIN fr_customer r ON r.id=c.customer_id AND r.company_id=c.company_id
                  WHERE NOT c.deleted AND c.status='SIGNED' AND c.signed_date>=:fromDate AND c.signed_date<:untilDate
                  GROUP BY c.company_id
                )
                SELECT s.id,coalesce(n.n,0) AS customers,coalesce(k.n,0) AS contracts,
                       coalesce(k.amount,0) AS amount FROM hq_stores s
                LEFT JOIN new_customers n ON n.company_id=s.id
                LEFT JOIN signed k ON k.company_id=s.id
                """, params(actor, ids, window), rs -> {
            metrics.put(rs.getLong("id"), new Metrics(rs.getLong("customers"), rs.getLong("contracts"),
                    rs.getBigDecimal("amount").toBigIntegerExact()));
        });
        var usageByStore = usage.aggregate(actor, ids, window.from(), window.through()).stream()
                .collect(Collectors.groupingBy(c -> Long.parseLong(c.companyId())));
        return new MonthFacts(Map.copyOf(metrics), usageByStore);
    }

    EngineeringFacts engineering(HeadquartersReadGuard.Actor actor, Set<Long> ids, Window window, LocalDate asOf) {
        if (ids.isEmpty()) return new EngineeringFacts(0,0,0,0,0,0);
        return jdbc.queryForObject(AUTHORIZED_STORES + """
                , project_facts AS (
                  SELECT p.id,p.status,p.actual_start_at,
                         (p.actual_start_at IS NOT NULL AND p.actual_start_at<=:asOf) AS valid_start,
                         max(n.completed_at) AS completed_on,
                         (count(n.id)>0
                           AND count(n.id) FILTER (WHERE coalesce(n.milestone,'')<>'START')>0
                           AND coalesce(bool_and(n.status='DONE' AND n.completed_at IS NOT NULL
                               AND n.completed_at>=p.actual_start_at AND n.completed_at<=:asOf),false)) AS valid_nodes
                    FROM fr_eng_project p JOIN hq_stores s ON s.id=p.company_id
                    LEFT JOIN fr_eng_plan_node n ON n.project_id=p.id AND n.company_id=p.company_id
                   GROUP BY p.id,p.status,p.actual_start_at
                ), classified AS (
                  SELECT *, (status IN ('READY_DELIVER','DELIVERED','ARCHIVED')) AS terminal
                    FROM project_facts
                )
                SELECT count(*) FILTER (WHERE status='IN_PROGRESS' AND valid_start) AS building,
                       count(*) FILTER (WHERE valid_start AND actual_start_at>=:fromDate AND actual_start_at<:untilDate) AS started,
                       count(*) FILTER (WHERE terminal AND valid_start AND valid_nodes
                           AND completed_on>=:fromDate AND completed_on<:untilDate) AS completed,
                       count(*) FILTER (WHERE status<>'PENDING_START' AND NOT valid_start) AS missing_start,
                       count(*) FILTER (WHERE status='IN_PROGRESS' AND NOT valid_start) AS missing_building,
                       count(*) FILTER (WHERE terminal AND (NOT valid_start OR NOT valid_nodes)) AS missing_completion
                  FROM classified
                """, params(actor, ids, window).addValue("asOf", asOf), (rs,n) -> new EngineeringFacts(
                rs.getLong("building"), rs.getLong("started"), rs.getLong("completed"),
                rs.getLong("missing_start"), rs.getLong("missing_building"), rs.getLong("missing_completion")));
    }

    static FranchiseRow row(Store store, MonthFacts current, MonthFacts previous) {
        var m = current.forStore(store.id());
        var prior = previous.forStore(store.id());
        var observed = current.usage().getOrDefault(store.id(), List.of()).stream()
                .collect(Collectors.toMap(HeadquartersUsageFacts.Count::serviceCode, c -> c));
        List<ServiceUsage> services = SERVICES.stream().map(code -> {
            var value = observed.get(code);
            return new ServiceUsage(code, value == null ? null : value.observedUses(),
                    value == null ? 0 : value.observedUses(), value == null ? 0 : value.successfulUses(),
                    value == null ? null : value.lastUsedAt().toInstant().toString(), coverageStatus(code), null);
        }).toList();
        return new FranchiseRow(Long.toString(store.id()), store.name(), store.brandId(), store.brandName(),
                store.brandState(), m.customers(), growth(m.customers(), prior.customers()), m.contracts(),
                m.amount().toString(), SERVICES.stream().filter(observed::containsKey).toList(),
                services, observed.isEmpty() ? "NO_OBSERVED_USAGE" : "OBSERVED_USAGE");
    }

    static String coverageStatus(String code) {
        return "INSPIRATION".equals(code) ? "HISTORICAL_COVERAGE_INCOMPLETE" : "UNVERIFIED";
    }
    static Long observed(long count, boolean incomplete) { return count == 0 && incomplete ? null : count; }
    static BigDecimal ratio(long count, long total) {
        if (total == 0) return null;
        return BigDecimal.valueOf(count).multiply(BigDecimal.valueOf(100))
                .divide(BigDecimal.valueOf(total), 1, RoundingMode.HALF_UP);
    }
    static BigDecimal growth(long current, long previous) {
        return growth(BigInteger.valueOf(current), BigInteger.valueOf(previous));
    }
    static BigDecimal growth(BigInteger current, BigInteger previous) {
        if (previous.signum() == 0) return null;
        return new BigDecimal(current.subtract(previous)).multiply(BigDecimal.valueOf(100))
                .divide(new BigDecimal(previous), 1, RoundingMode.HALF_UP);
    }
}
