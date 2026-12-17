package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.module.franchise.api.ContractCashSql;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.*;

@Service
public class EngineeringHomePeriodService {
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    private static final int PAGE_SIZE = 30;

    private final JdbcTemplate jdbc;
    private final HomeMetricsService legacy;
    private final Clock clock;

    @Autowired
    public EngineeringHomePeriodService(JdbcTemplate jdbc, HomeMetricsService legacy) {
        this(jdbc, legacy, Clock.systemUTC());
    }

    EngineeringHomePeriodService(JdbcTemplate jdbc, HomeMetricsService legacy, Clock clock) {
        this.jdbc = jdbc;
        this.legacy = legacy;
        this.clock = clock;
    }

    private record Window(String range, LocalDate start, LocalDate end, LocalDate asOf, LocalDate today) {
        Object[] args(PostSnapshot post) {
            return new Object[]{post.orgId(), post.userId(), start, end, today};
        }
    }

    private Window window(PostSnapshot post, String range, String anchor) {
        if (!"store".equals(post.orgType()) || !Set.of("engineer", "project-manager").contains(post.roleCode())) {
            throw exception(PERFORMANCE_FORBIDDEN);
        }
        var today = LocalDate.now(clock.withZone(SHANGHAI));
        LocalDate asOf = today;
        if (anchor != null) {
            try {
                if (!anchor.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) throw new IllegalArgumentException();
                asOf = LocalDate.parse(anchor);
            } catch (RuntimeException invalid) {
                throw exception(PERF_PERIOD_INVALID);
            }
            if (asOf.getYear() < 1900 || asOf.isAfter(today)) throw exception(PERF_PERIOD_INVALID);
        }
        LocalDate start = switch (range) {
            case "day" -> asOf;
            case "week" -> asOf.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
            case "month" -> asOf.withDayOfMonth(1);
            case "year" -> asOf.withDayOfYear(1);
            default -> throw exception(PERF_PERIOD_INVALID);
        };
        return new Window(range, start, asOf.plusDays(1), asOf, today);
    }

    private static Map<String, Object> metadata(PostSnapshot post, Window window) {
        return new LinkedHashMap<>(Map.of(
                "role", "engineering", "storeId", Long.toString(post.orgId()),
                "postId", Long.toString(post.postId()), "range", window.range,
                "asOf", window.asOf.toString(), "today", window.today.toString(),
                "startDate", window.start.toString(), "endDateExclusive", window.end.toString()));
    }

    private static final String SCOPE = """
        WITH cfg AS (SELECT ?::bigint org,?::bigint staff,?::date start_date,?::date end_date,?::date today),
        projects AS (
            SELECT p.* FROM fr_eng_project p JOIN cfg d ON d.org=p.company_id
            WHERE p.manager_user_id=d.staff OR p.assigned_engineer_user_id=d.staff
        )
        """;

    // A milestone reschedule must not silently change the historical cohort or erase an overdue node.
    // Archived/delivered projects contribute their valid completed nodes, not unresolved inactive ones.
    private static final String NODES = """
        , nodes AS (
            SELECT n.id,p.id project_id,p.name title,n.name label,n.milestone,n.status,
                   COALESCE(n.baseline_end_date,n.end_date) due_on,n.baseline_end_date IS NULL legacy_plan,
                   CASE WHEN n.status='DONE' AND n.completed_at<=d.today THEN n.completed_at END completed_on,
                   n.status<>'DONE' AND COALESCE(n.baseline_end_date,n.end_date)<d.today overdue
            FROM projects p JOIN fr_eng_plan_node n ON n.company_id=p.company_id AND n.project_id=p.id
            CROSS JOIN cfg d
            WHERE n.status IN ('PENDING','IN_PROGRESS','DONE')
              AND (p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER') OR n.status='DONE')
              AND COALESCE(n.baseline_end_date,n.end_date)>=d.start_date
              AND COALESCE(n.baseline_end_date,n.end_date)<d.end_date
        )
        """;

    // Only a uniquely frozen formal contract provides an exact original stage. Test uniqueness against
    // the whole store, not the subset visible to this engineer. Dates follow the actual-event proof of
    // the contract receivable todo; preparation, handover, and tentative plan dates are not due dates.
    private static final String TERMS = """
        , dated_terms AS (
            SELECT s.id,s.company_id,c.id contract_id,c.customer_id,s.plan_version,s.stage,
                   p.id project_id,p.name title,s.amount_cents,s.status stage_status,
                   COALESCE(NULLIF(BTRIM(s.label),''),'合同第'||s.sequence||'期') label,
                   due.actual_on AS due_on
            FROM projects p CROSS JOIN cfg d
            JOIN fr_sale_contract c ON c.id=p.sale_contract_id AND c.company_id=p.company_id
              AND c.customer_id=p.customer_id AND c.status='SIGNED' AND NOT c.deleted AND c.signed_date<=d.today
            JOIN fr_sale_payment_stage s ON s.contract_id=c.id AND s.company_id=c.company_id
              AND s.customer_id=c.customer_id AND s.plan_version=c.payment_plan_version
              AND NOT s.deleted AND s.status IN ('PENDING','OPEN','SETTLED','PAID') AND s.amount_cents>0
            LEFT JOIN fr_eng_closure delivery ON s.after_delivery AND delivery.company_id=p.company_id
              AND delivery.project_id=p.id AND delivery.delivered_at>=p.actual_start_at
              AND delivery.delivered_by IS NOT NULL AND delivery.file_asset_id IS NOT NULL
              AND NULLIF(BTRIM(delivery.recipient),'') IS NOT NULL
            LEFT JOIN LATERAL (
                SELECT CASE WHEN count(*)=1 AND count(*) FILTER (WHERE n.status='DONE'
                         AND n.completed_at>=p.actual_start_at)=1 THEN max(n.completed_at) END completed_on
                FROM fr_eng_plan_node n WHERE n.company_id=p.company_id AND n.project_id=p.id
                  AND (s.trigger_type='NODE_COMPLETED' AND n.node_index=s.trigger_node_index
                       OR s.trigger_type='LEGACY_TOPPING' AND n.milestone='TOPPING')
            ) node ON NOT s.after_delivery AND s.trigger_type IN ('NODE_COMPLETED','LEGACY_TOPPING')
            LEFT JOIN LATERAL (
                SELECT CASE WHEN count(*)>0 AND count(*) FILTER (WHERE n.status='DONE'
                         AND n.completed_at>=p.actual_start_at)=count(*) THEN max(n.completed_at) END completed_on
                FROM fr_eng_plan_node n WHERE n.company_id=p.company_id AND n.project_id=p.id
            ) finish ON NOT s.after_delivery AND s.trigger_type='ON_FINISH'
            CROSS JOIN LATERAL (
                SELECT CASE
                  WHEN s.after_delivery OR s.trigger_type IN ('NODE_COMPLETED','LEGACY_TOPPING','ON_FINISH') THEN
                    CASE WHEN p.actual_start_at>=c.signed_date AND p.payment_plan_version=s.plan_version THEN
                      CASE WHEN s.after_delivery THEN
                        CASE WHEN s.trigger_type='ON_FINISH' THEN delivery.delivered_at
                             WHEN s.trigger_type IN ('DATE','MANUAL') AND s.due_date IS NOT NULL
                               AND delivery.delivered_at IS NOT NULL
                             THEN GREATEST(delivery.delivered_at,s.due_date) END
                           WHEN s.trigger_type='ON_FINISH' THEN finish.completed_on
                           ELSE node.completed_on END
                    END
                  WHEN s.trigger_type='ON_SIGN' THEN c.signed_date
                  WHEN s.trigger_type IN ('DATE','MANUAL') THEN s.due_date
                END actual_on
            ) due
            WHERE p.parent_project_id IS NULL AND p.source_type IN ('HANDOVER','MANUAL')
              AND NOT EXISTS (SELECT 1 FROM fr_eng_project other WHERE other.company_id=c.company_id
                   AND other.sale_contract_id=c.id AND other.id<>p.id)
              AND due.actual_on>=d.start_date AND due.actual_on<d.end_date
        ), stage_links AS (
            SELECT a.*,a.contract_id<>t.contract_id OR r.id IS NULL
                OR NOT r.deleted AND r.status='已登记'
                  AND (r.received_date IS NULL OR r.project_id IS NOT NULL AND r.project_id<>t.project_id
                       OR r.customer_id IS NOT NULL AND r.customer_id<>t.customer_id
                       OR EXISTS (SELECT 1 FROM fr_fin_refund f JOIN cfg d ON d.org=f.company_id
                                  WHERE f.receipt_id=r.id AND f.refund_direction='client' AND f.status='已核实'
                                    AND NOT f.deleted AND f.replaced_by_id IS NULL AND f.date IS NULL))
                AS needs_review
            FROM fr_sale_stage_receipt a JOIN dated_terms t
              ON t.company_id=a.company_id AND t.id=a.stage_id
            LEFT JOIN fr_fin_receipt r ON r.company_id=a.company_id AND r.id=a.receipt_id
            WHERE NOT EXISTS (SELECT 1 FROM fr_fin_fund_movement m
                WHERE m.company_id=a.company_id AND m.receipt_id=a.receipt_id AND m.kind='TRANSFER')
        ), eligible_stage_links AS (SELECT * FROM stage_links WHERE NOT needs_review), stage_net AS (
        """ + ContractCashSql.ELIGIBLE_STAGE_NET_AT_CUTOFF + """
        ), balances AS (
            SELECT t.*,CASE WHEN
                (t.stage_status='PENDING' OR EXISTS (SELECT 1 FROM stage_links a
                    WHERE a.company_id=t.company_id AND a.stage_id=t.id))
                AND NOT EXISTS (
                SELECT 1 FROM stage_links a WHERE a.company_id=t.company_id AND a.stage_id=t.id AND a.needs_review
            ) THEN t.amount_cents-COALESCE(n.collected,0) END AS remaining
            FROM dated_terms t LEFT JOIN stage_net n ON n.company_id=t.company_id AND n.contract_id=t.contract_id AND n.stage_id=t.id
        )
        """;

    private static final String NODE_SUMMARY = """
        SELECT count(*) planned,count(completed_on) completed,count(*) FILTER (WHERE overdue) overdue FROM nodes
        """;
    private static final String CASH_SUMMARY = """
        SELECT count(*) FILTER (WHERE remaining>0) total,
               count(*) FILTER (WHERE remaining IS NULL) "reviewCount",
               COALESCE(sum(remaining) FILTER (WHERE remaining>0),0)::text "amountCents"
        FROM balances
        """;

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String, Object> home(PostSnapshot post, String range) {
        Window w = window(post, range, null);
        var nodes = jdbc.queryForMap(SCOPE + NODES + NODE_SUMMARY, w.args(post));
        var amounts = jdbc.queryForMap(SCOPE + TERMS + CASH_SUMMARY, w.args(post));
        var result = metadata(post, w);
        result.put("metrics", Map.of("nodes", nodes, "unreceived", amounts, "materialBudget", "NO_COMPARABLE_BUDGET"));
        return result;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> current(PostSnapshot post) {
        var w=window(post,"day",null);
        return Map.of("role","engineering","today",w.today.toString(),"storeId",Long.toString(post.orgId()),
                "postId",Long.toString(post.postId()),"current",legacy.engineeringCurrent(post,w.today));
    }

    private enum Metric {
        OVERDUE("overdueNodes", SCOPE + NODES, NODE_SUMMARY, "nodes WHERE overdue"),
        COMPLETION("nodeCompletion", SCOPE + NODES, NODE_SUMMARY, "nodes"),
        UNRECEIVED("unreceived", SCOPE + TERMS, CASH_SUMMARY, "balances WHERE remaining>0");

        final String key, prefix, summary, rows;
        Metric(String key, String prefix, String summary, String rows) {
            this.key = key; this.prefix = prefix; this.summary = summary; this.rows = rows;
        }
        static Metric parse(String key) {
            for (var value : values()) if (value.key.equals(key)) return value;
            throw exception(PERF_INPUT_INVALID, "无效工程指标");
        }
        String select() {
            return "SELECT id::text,project_id::text AS \"projectId\",title,label,due_on::text AS \"dueOn\","
                    + (this == UNRECEIVED
                    ? "contract_id::text AS \"contractId\",plan_version AS \"planVersion\",stage,remaining::text AS \"amountCents\""
                    : "milestone,status,legacy_plan AS \"legacyPlan\",completed_on::text AS \"completedOn\",overdue");
        }
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String, Object> detail(PostSnapshot post, String range, String asOf, String key, int page) {
        Window w = window(post, range, asOf);
        var metric = Metric.parse(key);
        if (page < 1 || page > 100_000) throw exception(PERF_INPUT_INVALID, "无效页码");
        var params = new ArrayList<>(Arrays.asList(w.args(post)));
        params.add((page - 1) * PAGE_SIZE);
        var result = metadata(post, w);
        result.put("key", key);
        result.put("page", page);
        result.put("pageSize", PAGE_SIZE);
        result.put("summary", jdbc.queryForMap(metric.prefix + metric.summary, w.args(post)));
        result.put("rows", jdbc.queryForList(metric.prefix + metric.select() + " FROM " + metric.rows
                + " ORDER BY due_on DESC,id LIMIT " + PAGE_SIZE + " OFFSET ?", params.toArray()));
        return result;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String, Object> record(PostSnapshot post, String range, String asOf, String key,
                                      long projectId, long id, Long contractId, Integer planVersion) {
        Window w = window(post, range, asOf);
        var metric = Metric.parse(key);
        boolean cash = metric == Metric.UNRECEIVED;
        if (id <= 0 || projectId <= 0 || (cash
                ? contractId == null || contractId <= 0 || planVersion == null || planVersion <= 0
                : contractId != null || planVersion != null)) {
            throw exception(PERF_INPUT_INVALID, "原单编号或版本不完整");
        }
        var params = new ArrayList<>(Arrays.asList(w.args(post)));
        params.addAll(List.of(projectId, id));
        if (cash) params.addAll(List.of(contractId, planVersion));
        String predicate = metric == Metric.COMPLETION ? " WHERE " : " AND ";
        var rows = jdbc.queryForList(metric.prefix + metric.select() + " FROM " + metric.rows + predicate
                + "project_id=? AND id=?" + (cash ? " AND contract_id=? AND plan_version=?" : ""), params.toArray());
        if (rows.size() != 1) throw exception(PERF_INPUT_INVALID, "原单不在当前工程、指标或版本范围内");
        var result = metadata(post, w);
        result.put("key", key);
        result.put("row", rows.get(0));
        return result;
    }
}
