package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.module.franchise.api.ContractCashSql;
import cn.iocoder.yudao.module.franchise.api.EmployeeRecoverySql;
import cn.hutool.core.util.StrUtil;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.franchise.performance.dal.FrPerfOperatingSnapshotDO;
import cn.iocoder.yudao.module.franchise.performance.dal.FrPerfOperatingSnapshotMapper;
import cn.iocoder.yudao.module.franchise.performance.dal.FrPerfReconciliationDO;
import cn.iocoder.yudao.module.franchise.performance.dal.FrPerfReconciliationMapper;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.franchise.performance.PerformancePermissions;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoProvider;
import org.springframework.jdbc.core.ColumnMapRowMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.*;

/**
 * 经营视图（3.10 / D-7）：月末对账（按月覆盖写；口径=fr_fin 当月已登记回款/已核实付退）+
 * 经营快照（只允许过去月 008；sourceSignature 内嵌 report；变化 version+1 supersedes）+
 * 实时 analytics（近6月趋势/收支构成/应收应付合计/回款率/资金覆盖——账龄 6 桶并入 report）。
 */
@Service
public class PerfOperatingService implements TodoProvider {

    public static final String AGGREGATE = "fr-perf-operating";

    private final FrPerfReconciliationMapper reconciliations;
    private final FrPerfOperatingSnapshotMapper snapshots;
    private final FranchiseCommands commands;
    private final JdbcTemplate jdbc;
    @jakarta.annotation.Resource private SystemDirectory directory;

    public PerfOperatingService(FrPerfReconciliationMapper reconciliations,
                                FrPerfOperatingSnapshotMapper snapshots,
                                FranchiseCommands commands, JdbcTemplate jdbc) {
        this.reconciliations = reconciliations;
        this.snapshots = snapshots;
        this.commands = commands;
        this.jdbc = jdbc;
    }

    // ===================== 月末对账 =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> reconcile(PostSnapshot post, String period, String idempotencyKey) {
        return reconcile(post, period, null, idempotencyKey);
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> reconcile(PostSnapshot post, String period, String expectedSignature,
                                          String idempotencyKey) {
        requirePeriod(period);
        // Serialize confirmations for one company/month, including the first insert and weak-network replay.
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",
                Object.class, "fr-perf-reconcile:" + post.orgId() + ":" + period);
        Map<String, Object> input = new LinkedHashMap<>();
        input.put("period", period);
        input.put("action", "month-reconcile");
        if (StrUtil.isNotBlank(expectedSignature)) input.put("sourceSignature", expectedSignature);
        FrPerfReconciliationDO existing = reconciliations.selectByPeriod(post.orgId(), period);
        if (existing != null) {
            var replayed = commands.previous(post, idempotencyKey, "perf-month-reconcile", existing.getId());
            if (replayed.isPresent()) {
                Map<String, Object> payload = JsonUtil.parseMap(replayed.get().getPayload());
                if (payload != null && input.equals(payload.get("request"))
                        && payload.get("confirmation") instanceof Map<?, ?> confirmation) {
                    // The monthly row may have been confirmed again. Its old request still gets its own receipt.
                    @SuppressWarnings("unchecked")
                    Map<String, Object> original = (Map<String, Object>) confirmation;
                    return new LinkedHashMap<>(original);
                }
                // Pre-upgrade events contained only the period and have no detailed receipt to recover.
                if (StrUtil.isBlank(expectedSignature) && Map.of("period", period).equals(payload)) {
                    return reconciliationView(post, period);
                }
                throw exception(PERF_INPUT_INVALID, "该请求的对账版本不一致，请重新读取对账记录");
            }
        }
        Map<String, Object> current = currentReconciliation(post.orgId(), period);
        if (StrUtil.isNotBlank(expectedSignature)
                && !expectedSignature.equals(current.get("sourceSignature"))) {
            throw exception(PERF_INPUT_INVALID, "账有变化，请刷新核对后再确认");
        }
        Map<String, Object> snapshot = new LinkedHashMap<>(current);
        snapshot.put("byName", userName(post.userId()));
        FrPerfReconciliationDO row = new FrPerfReconciliationDO().setCompanyId(post.orgId()).setPeriod(period)
                .setIncomeCents(cents(current, "incomeCents")).setPaidCents(cents(current, "paidCents"))
                .setNetCents(cents(current, "netCents")).setReceiptCount(((Number)current.get("receiptCount")).intValue())
                .setPaymentCount(((Number)current.get("paymentCount")).intValue()).setByUserId(post.userId())
                .setSourceSnapshot(JsonUtils.toJsonString(snapshot)).setUpdateTime(java.time.OffsetDateTime.now());
        if (existing == null) reconciliations.insert(row);
        else reconciliations.updateById(row.setId(existing.getId()));
        long recId = reconciliations.selectByPeriod(post.orgId(), period).getId();
        Map<String, Object> saved = reconciliationView(post, period);
        commands.record(post, AGGREGATE, recId,
                PerfSupport.nextAggregateRevision(jdbc, AGGREGATE, recId), "perf-month-reconcile",
                Map.of("request", input, "confirmation", saved), idempotencyKey);
        return saved;
    }

    /** Current ledger and the saved confirmation remain separate until finance explicitly confirms again. */
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String, Object> monthReconciliation(PostSnapshot post, String period) {
        requirePeriod(period);
        Map<String, Object> current = currentReconciliation(post.orgId(), period);
        Map<String, Object> saved = reconciliationView(post, period);
        boolean confirmed = saved.containsKey("incomeCents");
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("period", period);
        view.put("current", current);
        view.put("confirmed", confirmed ? saved : null);
        view.put("needsReview", confirmed && !current.get("sourceSignature").equals(saved.get("sourceSignature")));
        return view;
    }

    public List<Map<String, Object>> reconciliationList(PostSnapshot post) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (FrPerfReconciliationDO row : reconciliations.selectAll(post.orgId())) {
            out.add(reconciliationView(post, row.getPeriod()));
        }
        return out;
    }

    private Map<String, Object> reconciliationView(PostSnapshot post, String period) {
        FrPerfReconciliationDO row = reconciliations.selectByPeriod(post.orgId(), period);
        Map<String, Object> view = new LinkedHashMap<>();
        if (row != null) {
            Map<String, Object> snapshot = JsonUtil.parseMap(row.getSourceSnapshot());
            if (snapshot != null) view.putAll(snapshot);
            view.put("incomeCents", row.getIncomeCents());
            view.put("paidCents", row.getPaidCents());
            view.put("netCents", row.getNetCents());
            view.put("receiptCount", row.getReceiptCount());
            view.put("paymentCount", row.getPaymentCount());
            view.put("byUserId", String.valueOf(row.getByUserId()));
            if (!view.containsKey("byName")) view.put("byName", userName(row.getByUserId()));
            view.put("updateTime", row.getUpdateTime().toString());
            view.put("legacy", snapshot == null);
        }
        view.put("period", period);
        return view;
    }

    private String userName(long userId) {
        if (directory != null) {
            var users = directory.usersByIds(List.of(userId));
            if (!users.isEmpty() && StrUtil.isNotBlank(users.get(0).name())) return users.get(0).name();
        }
        return "员工 " + userId;
    }

    private static long cents(Map<String, Object> values, String key) {
        return ((Number) values.get(key)).longValue();
    }

    private static final String EXTERNAL_RECEIPT = "NOT EXISTS (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=r.company_id AND t.kind='TRANSFER' AND t.receipt_id=r.id)";
    private static final String EXTERNAL_PAYMENT = "NOT EXISTS (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=m.company_id AND t.kind='TRANSFER' AND t.payment_id=m.id)";

    // Both the month detail and the task use exactly these ledger facts, columns and stable source order.
    private static final String RECONCILIATION_FACTS = """
            SELECT 'receipt' AS kind,r.id::text AS id,r.amount_cents,'COMPANY' AS funding,r.received_date::text AS business_date,
                EXISTS (SELECT 1 FROM pf_command_event e WHERE e.domain='franchise' AND e.org_id=r.company_id
                    AND e.aggregate_type='fin-employee-recovery' AND e.aggregate_id=r.id
                    AND e.revision=1 AND e.command='fin-employee-recovery') AS employee_recovery
            FROM fr_fin_receipt r WHERE %s AND r.company_id=periods.company_id AND NOT r.deleted AND r.status='已登记'
                AND r.received_date>=periods.since AND r.received_date<periods.until
            UNION ALL
            SELECT 'payment',id::text,amount_cents,funding_type,pay_date::text,false
            FROM fr_fin_payment m WHERE %s AND company_id=periods.company_id AND NOT m.deleted AND status='已核实' AND funding_type IN ('COMPANY','EMPLOYEE')
                AND pay_date>=periods.since AND pay_date<periods.until
            UNION ALL
            SELECT refund_direction,id::text,amount_cents,funding_type,date::text,
                refund_direction='client' AND EXISTS (SELECT 1 FROM pf_command_event e
                    WHERE e.domain='franchise' AND e.org_id=f.company_id AND e.aggregate_id=f.receipt_id
                      AND e.aggregate_type='fin-employee-recovery' AND e.revision=1 AND e.command='fin-employee-recovery')
            FROM fr_fin_refund f WHERE company_id=periods.company_id AND status='已核实' AND NOT f.deleted AND replaced_by_id IS NULL
                AND (refund_direction='client' OR funding_type IN ('COMPANY','EMPLOYEE'))
                AND date>=periods.since AND date<periods.until
            """.formatted(EXTERNAL_RECEIPT, EXTERNAL_PAYMENT);

    private Map<String, Object> currentReconciliation(long companyId, String period) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
            WITH periods AS (SELECT ?::bigint company_id, ?::date since, ?::date until)
            SELECT f.* FROM periods CROSS JOIN LATERAL (
            """ + RECONCILIATION_FACTS + ") f ORDER BY f.kind,f.id", companyId,period+"-01",nextMonth(period));
        Map<String, Object> out = new LinkedHashMap<>();
        for (String name : List.of("grossReceipts", "employeeRecovery", "employeeRecoveryRefund", "clientRefunds", "companyPaid", "companyReturned", "employeeAdvance", "employeeReturned")) {
            out.put(name + "Cents", 0L);
            out.put(name + "Count", 0);
        }
        for (Map<String, Object> row : rows) {
            String kind = String.valueOf(row.get("kind"));
            boolean employee = "EMPLOYEE".equals(row.get("funding"));
            String name = switch (kind) {
                case "receipt" -> "grossReceipts";
                case "client" -> "clientRefunds";
                case "payment" -> employee ? "employeeAdvance" : "companyPaid";
                case "expense" -> employee ? "employeeReturned" : "companyReturned";
                default -> throw new IllegalStateException("Unexpected reconciliation source " + kind);
            };
            long amount = ((Number)row.get("amount_cents")).longValue();
            // This is a subset of company cash receipts, not a new receipt or a supplier refund to an employee.
            // Keep the original five source fields for existing reconciliation signatures.
            if (Boolean.TRUE.equals(row.remove("employee_recovery"))) {
                String part = "client".equals(kind) ? "employeeRecoveryRefund" : "employeeRecovery";
                out.put(part + "Cents", cents(out, part + "Cents") + amount);
                out.put(part + "Count", ((Number)out.get(part + "Count")).intValue() + 1);
            }
            out.put(name + "Cents", cents(out, name + "Cents") + amount);
            out.put(name + "Count", ((Number)out.get(name + "Count")).intValue() + 1);
        }
        long gross = cents(out, "grossReceiptsCents"), refunds = cents(out, "clientRefundsCents");
        long companyPaid = cents(out, "companyPaidCents") - cents(out, "companyReturnedCents");
        out.put("employeeNetRecoveryCents", cents(out, "employeeRecoveryCents") - cents(out, "employeeRecoveryRefundCents"));
        out.put("netReceivedCents", gross - refunds);
        out.put("netCompanyPaidCents", companyPaid);
        out.put("employeeNetAdvanceCents", cents(out, "employeeAdvanceCents") - cents(out, "employeeReturnedCents"));
        // Retain existing reporting semantics: paid includes client refunds and nets supplier returns.
        out.put("incomeCents", gross);
        out.put("paidCents", companyPaid + refunds);
        out.put("netCents", gross - refunds - companyPaid);
        out.put("receiptCount", out.get("grossReceiptsCount"));
        out.put("paymentCount", ((Number)out.get("companyPaidCount")).intValue() + ((Number)out.get("clientRefundsCount")).intValue());
        out.put("sourceSignature", PerfSupport.signature(rows.stream().map(PerfOperatingService::sourcePart).toList()));
        return out;
    }

    // Preserve the exact five-field JSON used by historical confirmations. Extra projection columns are not cash facts.
    private static String sourcePart(Map<String,Object> source) {
        Map<String,Object> part=new LinkedHashMap<>();
        for(String key:List.of("kind","id","amount_cents","funding","business_date")) part.put(key,source.get(key));
        return JsonUtils.toJsonString(part);
    }

    @Override public String domain(){return "fr-fin-month-review";}

    @Override @Transactional(readOnly=true)
    public List<TodoItem> list(PostSnapshot post) {
        if (!"store".equals(post.orgType()) || !List.of("finance","finance-lead").contains(post.roleCode())
                || !directory.roleHasPermission(post.roleCode(),PerformancePermissions.OPERATE)) return List.of();
        // Read the store's cash tables once across the confirmed date range, not once per historic month.
        // An outer join preserves a confirmation even if its last source row was reversed.
        String query = """
            WITH snapshots AS (
                SELECT company_id,period, CASE WHEN source_snapshot IS JSON OBJECT
                    THEN source_snapshot::json->>'sourceSignature' END AS signature
                FROM fr_perf_reconciliation WHERE company_id=? AND source_snapshot IS NOT NULL
            ), months AS MATERIALIZED (
                SELECT * FROM snapshots WHERE signature ~ '^[0-9a-f]{64}$'
            ), periods AS (
                SELECT company_id,(min(period)||'-01')::date since,
                        ((max(period)||'-01')::date+INTERVAL '1 month')::date until
                FROM months GROUP BY company_id
            ), facts AS MATERIALIZED (
                SELECT f.kind,f.id,f.amount_cents,f.funding,f.business_date
                FROM periods CROSS JOIN LATERAL (
            """ + RECONCILIATION_FACTS + """
                ) f
            )
            SELECT m.period,m.signature,f.kind,f.id,f.amount_cents,f.funding,f.business_date
            FROM months m LEFT JOIN facts f ON m.period=to_char(f.business_date::date,'YYYY-MM')
            ORDER BY m.period,f.kind,f.id
            """;
        return jdbc.query(query,ps->{ps.setLong(1,post.orgId());ps.setFetchSize(256);},rs->{
            List<TodoItem> todos=new ArrayList<>();
            var mapper=new ColumnMapRowMapper();
            boolean more=rs.next();
            while(more){
                String period=rs.getString("period"),saved=rs.getString("signature");
                List<String> parts=new ArrayList<>(); // At most one month's source rows are retained.
                do{
                    if(rs.getString("id")!=null)parts.add(sourcePart(mapper.mapRow(rs,0)));
                    more=rs.next();
                }while(more && period.equals(rs.getString("period")));
                if(!PerfSupport.signature(parts).equals(saved))
                    todos.add(new TodoItem(domain(),domain()+":"+period,"复核 "+period+" 月度账目",
                            "对账后有变更",null,true,null,"/pages/admin/finance-desk/index?view=flows&tab=reconcile&month="+period,null));
            }
            return todos;
        });
    }

    // ===================== 经营快照（只允许过去月） =====================

    // The self-call to analytics does not cross the transaction proxy. Keep the
    // eligibility check, report queries, and write on one repeatable snapshot.
    @Transactional(rollbackFor = Exception.class, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String, Object> snapshot(PostSnapshot post, String period, String note, String idempotencyKey) {
        requirePeriod(period);
        if (!period.equals(previousPeriod(currentPeriod()) ) && period.compareTo(currentPeriod()) >= 0) {
            throw exception(PERF_PERIOD_INVALID, "只能归档过去月份");
        }
        var replayed = commands.replayed(post, idempotencyKey, Map.of("period", period, "action", "snapshot"));
        if (replayed.isPresent()) {
            return snapshotView(post, period);
        }
        Map<String, Object> report = analytics(post, period);
        String signature = String.valueOf(report.get("sourceSignature"));
        List<FrPerfOperatingSnapshotDO> existing = snapshots.selectByPeriod(post.orgId(), period);
        if (!existing.isEmpty() && signature.equals(
                JsonUtil.parseMap(existing.get(0).getReport()) == null ? ""
                        : String.valueOf(JsonUtil.parseMap(existing.get(0).getReport()).get("sourceSignature")))) {
            throw exception(GOAL_OR_SNAPSHOT_LOCKED); // 签名未变化（002 幂等拒绝）
        }
        LocalDate asOf = LocalDate.parse(nextMonth(period)).minusDays(1); // P1-13：period 月末（原式早一月）
        long snapId = cn.hutool.core.util.IdUtil.getSnowflakeNextId();
        int snapVersion = existing.isEmpty() ? 1 : existing.get(0).getVersion() + 1;
        jdbc.update("INSERT INTO fr_perf_operating_snapshot (id, company_id, period, version, supersedes, "
                        + "report, as_of, note, status, author_user_id, create_time) "
                        + "VALUES (?,?,?,?,?,CAST(? AS jsonb),?,?,'FINAL',?,now())",
                snapId, post.orgId(), period, snapVersion,
                existing.isEmpty() ? null : existing.get(0).getId(),
                cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(report),
                asOf, StrUtil.nullToEmpty(note), post.userId());
        commands.record(post, AGGREGATE, snapId, snapVersion, "perf-operating-snapshot",
                Map.of("period", period, "version", snapVersion), idempotencyKey);
        return snapshotView(post, period);
    }

    public Map<String, Object> snapshotView(PostSnapshot post, String period) {
        List<FrPerfOperatingSnapshotDO> rows = snapshots.selectByPeriod(post.orgId(), period);
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("period", period);
        view.put("snapshots", rows.stream().map(s -> {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", String.valueOf(s.getId()));
            row.put("version", s.getVersion());
            row.put("supersedes", s.getSupersedes() == null ? null : String.valueOf(s.getSupersedes()));
            row.put("report", s.getReport());
            row.put("asOf", s.getAsOf());
            row.put("note", s.getNote());
            return row;
        }).toList());
        return view;
    }

    // ===================== 实时 analytics =====================

    /** 近6月趋势/收支构成/应收应付合计/回款率/资金覆盖；sourceSignature 内嵌（快照幂等依据） */
    @Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String, Object> analytics(PostSnapshot post, String period) {
        requirePeriod(period);
        long org = post.orgId();
        Map<String, Object> report = new LinkedHashMap<>();
        LocalDate today = LocalDate.now(ZoneId.of("Asia/Shanghai"));
        LocalDate monthEnd = LocalDate.parse(nextMonth(period)).minusDays(1);
        boolean live = java.time.YearMonth.from(today).toString().equals(period);
        LocalDate cutoff = live ? today : monthEnd;
        String asOfDate = cutoff.toString();
        // Keep historical signatures byte-stable for unchanged facts; only live views need an explicit asOf.
        if (live) report.put("asOf", asOfDate);
        List<Map<String, Object>> trend = monthlyTrend(org, period, cutoff);
        report.put("trend", trend);
        // 收/支构成（按来源类型）
        // M10-T04：构成/截面补 period 月末截止（11 月收付不污染 10 月快照）
        report.put("incomeComposition", jdbc.queryForList(
                "SELECT source_type AS kind, COALESCE(SUM(amount_cents),0) AS cents FROM fr_fin_receipt r WHERE " + EXTERNAL_RECEIPT + " AND "
                        + "company_id=? AND NOT r.deleted AND status='已登记' AND received_date <= ?::date "
                        + "GROUP BY source_type ORDER BY cents DESC", org, asOfDate));
        report.put("paidComposition", jdbc.queryForList(
                "SELECT 'payment' AS kind, COALESCE(SUM(amount_cents),0) AS cents FROM fr_fin_payment m WHERE " + EXTERNAL_PAYMENT + " AND "
                        + "company_id=? AND NOT m.deleted AND status='已核实' AND funding_type='COMPANY' AND pay_date <= ?::date UNION ALL "
                        + "SELECT 'refund', COALESCE(SUM(amount_cents),0) FROM fr_fin_refund "
                        + "WHERE company_id=? AND NOT deleted AND status='已核实' AND replaced_by_id IS NULL AND refund_direction = 'client' "
                        + "AND date <= ?::date UNION ALL "
                        // R3 P2：expense 回流按减项语义返回负值——构成项合计=净支出（与 trend/reconcile 同口径）
                        + "SELECT 'expense-refund', -COALESCE(SUM(amount_cents),0) FROM fr_fin_refund "
                        + "WHERE company_id=? AND NOT deleted AND status='已核实' AND replaced_by_id IS NULL AND refund_direction = 'expense' AND funding_type='COMPANY' "
                        + "AND date <= ?::date",
                org, asOfDate, org, asOfDate, org, asOfDate));
        // 应收按期次汇总：统一销售合同优先，未迁移项目使用工程约定。
        var receiptBalances=receiptBalances(org,asOfDate);var paymentBalances=paymentBalances(org,asOfDate);
        var verified = receiptBalances.stream().filter(row -> row.get("collected_cents") != null).toList();
        long pending = receiptBalances.size() - verified.size();
        long totalTerms = verified.stream().mapToLong(row -> cents(row, "amount_cents")).sum();
        long collected = verified.stream().mapToLong(row -> cents(row, "collected_cents")).sum();
        long receivable = verified.stream().mapToLong(PerfOperatingService::remaining).sum();
        long payableOutstanding=paymentBalances.stream().mapToLong(r->r.get("due")==null?0:Math.max(0,((Number)r.get("due")).longValue())).sum();
        Map<String, Object> totals = new LinkedHashMap<>();
        if (pending == 0) {
            totals.put("receivableCents", receivable);
            totals.put("collectedCents", collected);
        } else {
            // Never put a subtotal in the legacy whole-company fields, including for old clients.
            totals.put("agreementReviewCount", pending);
            totals.put("hasVerifiedTerms", !verified.isEmpty());
            if (!verified.isEmpty()) {
                totals.put("verifiedReceivableCents", receivable);
                totals.put("verifiedCollectedCents", collected);
            }
        }
        totals.put("payableOutstandingCents", Math.max(0, payableOutstanding));
        totals.put("collectionRate", pending > 0 || totalTerms == 0 ? null : (double) collected / totalTerms);
        // 资金覆盖=近6月净流入合计/未付应付
        long net6 = trend.stream().mapToLong(r -> ((Number) r.get("netCents")).longValue()).sum();
        totals.put("net6MonthsCents", net6);
        totals.put("coverage", payableOutstanding == 0 ? null : (double) net6 / payableOutstanding);
        long unverifiedPayables=paymentBalances.stream().filter(r->r.get("due")==null).count();
        if (unverifiedPayables>0) {
            totals.put("payableHistoryUnverifiedCount",unverifiedPayables);
            totals.put("coverage",null);
        }
        report.put("totals", totals);
        // P1-14：应收/应付账龄六桶（未到期/逾期1-30/31-60/61-90/90+/未约定——约定日期=收款 occurred_at 应期）
        // M10-T04/R1 P1-7：账龄基准截止 as_of（period 月末）——晚一个月重算不改变历史快照桶位
        java.util.function.Supplier<Map<String, Long>> emptyBuckets = () -> {
            Map<String, Long> m0 = new LinkedHashMap<>();
            for (String b : java.util.List.of("notDue", "d1_30", "d31_60", "d61_90", "d90Plus", "undated")) {
                m0.put(b, 0L);
            }
            return m0;
        };
        Map<String, Long> receivableAging = emptyBuckets.get();
        for (var row : verified) {
            long due = remaining(row);
            if (due > 0) bucketize(receivableAging, due, row.get("due_date") == null ? null
                    : ((java.sql.Date) row.get("due_date")).toLocalDate(), cutoff);
        }
        Map<String,Long> payableAging=emptyBuckets.get();
        for(var row:paymentBalances){if(row.get("due")==null)continue;long due=((Number)row.get("due")).longValue();if(due>0)bucketize(payableAging,due,row.get("due_date")==null?null:((java.sql.Date)row.get("due_date")).toLocalDate(),cutoff);}
        if (pending == 0) report.put("receivableAging", receivableAging);
        else if (!verified.isEmpty()) report.put("verifiedReceivableAging", receivableAging);
        report.put("payableAging", payableAging);
        // M10-T04/R1 P1-8：签名=完整 report JSON 的 SHA 摘要——覆盖全部报表依赖（构成/账龄/截面），
        // 历史修订改变任一维度都会生成新版本（旧按月分桶签名漏构成/账龄变更）
        report.put("sourceSignature", PerfSupport.signature(
                java.util.List.of(cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(report))));
        return report;
    }

    private static long remaining(Map<String, Object> row) {
        return Math.max(0, cents(row, "amount_cents") - cents(row, "collected_cents"));
    }

    // A recorded signing date and dated cash corrections can affect past months. Contract
    // changes take effect on their recorded business day and voids on the command day.
    // Once a project moves to sales terms, voiding those terms does not revive legacy debt.
    private List<Map<String,Object>> receiptBalances(long org, String asOf) {
        return jdbc.queryForList(RECEIPT_BALANCES, org, asOf);
    }

    /** 工作报告和经营分析在同一截止日取同一份还原后的余额。 */
    public static final String RECEIPT_BALANCES = """
            WITH cutoff AS (SELECT ?::bigint AS org, ?::date AS day),
            cfg AS (SELECT org, day AS today FROM cutoff),
            signed_history AS (
                SELECT c.id,c.company_id,c.customer_id,
                    (v.occurred_at AT TIME ZONE 'Asia/Shanghai')::date AS void_date
                FROM cutoff d JOIN fr_sale_contract c ON c.company_id=d.org
                    AND NOT c.deleted AND c.signed_date<=d.day
                LEFT JOIN LATERAL (
                    SELECT e.revision,e.occurred_at FROM pf_command_event e
                    WHERE c.status='VOIDED' AND e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
                      AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-void'
                    ORDER BY e.revision LIMIT 1
                ) v ON true
                WHERE c.status='SIGNED' OR (v.revision IS NOT NULL AND EXISTS (
                    SELECT 1 FROM pf_command_event e
                    WHERE e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
                      AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-sign'
                      AND e.revision<v.revision
                ))
            ),
            sale_terms AS (
                SELECT s.id,s.company_id,s.contract_id,
                    CASE WHEN h.stage_id IS NULL THEN s.amount_cents ELSE h.amount_cents END AS amount_cents,
                    CASE WHEN h.stage_id IS NULL THEN s.due_date ELSE h.due_date END AS due_date
                FROM cutoff d
                JOIN signed_history c ON c.company_id=d.org AND (c.void_date IS NULL OR c.void_date>d.day)
                JOIN fr_sale_payment_stage s ON s.contract_id=c.id AND s.company_id=c.company_id
                LEFT JOIN LATERAL (
                    SELECT h.stage_id,h.amount_cents,h.due_date,h.deleted
                    FROM fr_sale_stage_before_change h
                    WHERE h.company_id=s.company_id AND h.stage_id=s.id AND h.effective_on>d.day
                    ORDER BY h.effective_on,h.contract_revision LIMIT 1
                ) h ON true
                -- Voiding only soft-deletes pending stages. Prior months use the stage before that deletion.
                WHERE NOT COALESCE(h.deleted, CASE WHEN c.void_date IS NOT NULL THEN false ELSE s.deleted END)
            ),
            -- Compute formal links once, even when a small tenant has no signed receipts.
            linked_projects AS MATERIALIZED (
                SELECT DISTINCT x.company_id,x.project_id
                FROM cutoff d JOIN fr_eng_collection x ON x.company_id=d.org AND x.occurred_at<=d.day
                JOIN fr_sale_stage_receipt a ON a.receipt_id=x.receipt_id AND a.company_id=x.company_id
                JOIN sale_terms s ON s.id=a.stage_id AND s.company_id=a.company_id
            ),
            agreement_projects AS (
                SELECT p.id,p.company_id
                FROM cutoff d JOIN fr_eng_project p ON p.company_id=d.org
                WHERE NOT EXISTS (
                    SELECT 1 FROM signed_history c WHERE c.company_id=p.company_id
                      AND c.id=p.sale_contract_id
                )
                  -- A bound project only matches by contract id; only unbound projects match by customer.
                  AND (p.sale_contract_id IS NOT NULL OR NOT EXISTS (
                      SELECT 1 FROM signed_history c WHERE c.company_id=p.company_id AND c.customer_id=p.customer_id
                  ))
                  AND NOT EXISTS (
                      SELECT 1 FROM linked_projects x
                      WHERE x.project_id=p.id AND x.company_id=p.company_id
                  )
            ),
            """ + ContractCashSql.AT_CUTOFF + """
            , stage_cash AS (
            """ + ContractCashSql.STAGE_NET_AT_CUTOFF + """
            )
            SELECT s.amount_cents,s.due_date,COALESCE(n.collected,0) AS collected_cents
            FROM sale_terms s LEFT JOIN stage_cash n
              ON n.company_id=s.company_id AND n.contract_id=s.contract_id AND n.stage_id=s.id
            UNION ALL
            SELECT expected_cents,NULL::date,confirmed_cents FROM engineering_agreed_remaining
            """;

    private List<Map<String,Object>> paymentBalances(long org, String asOf) {
        return jdbc.queryForList(PAYMENT_BALANCES, org, asOf);
    }

    public static final String PAYMENT_BALANCES = """
        WITH cutoff AS (SELECT ?::bigint AS org, ?::date AS day),
        payment_refunds AS (
            SELECT f.company_id,f.payment_id,sum(f.amount_cents) AS refunded,
                   sum(f.amount_cents) FILTER (WHERE f.funding_type='EMPLOYEE') AS employee_refunded
            FROM fr_fin_refund f JOIN cutoff d ON d.org=f.company_id
            WHERE f.payment_id IS NOT NULL AND f.status='已核实' AND NOT f.deleted
              AND f.replaced_by_id IS NULL AND f.date<=d.day
            GROUP BY f.company_id,f.payment_id
        ), payments AS (
            SELECT p.company_id,p.payable_id,
                   sum(LEAST(p.amount_cents-COALESCE(p.pending_link_cents,0),
                             p.amount_cents-COALESCE(r.refunded,0))) AS paid
            FROM fr_fin_payment p JOIN cutoff d ON d.org=p.company_id
            JOIN fr_fin_payable source ON source.company_id=p.company_id AND source.id=p.payable_id
            LEFT JOIN payment_refunds r ON r.company_id=p.company_id AND r.payment_id=p.id
            WHERE NOT p.deleted AND p.pay_date<=d.day
              AND (p.status='已核实' OR (source.source_ref LIKE 'fund-movement:%' AND p.status='已作废'
                   AND (p.voided_at AT TIME ZONE 'Asia/Shanghai')::date>d.day))
            GROUP BY p.company_id,p.payable_id
        )
        SELECT q.id,q.source_type,CASE WHEN terms.kind IS NULL THEN q.due_date ELSE terms.due_date END AS due_date,
         CASE WHEN terms.kind IS NULL AND EXISTS (SELECT 1 FROM fr_fin_payable_terms t
               WHERE t.company_id=q.company_id AND t.payable_id=q.id AND t.kind='LEGACY') THEN NULL
         ELSE CASE WHEN q.source_type='reimbursement' THEN
           CASE WHEN m.id IS NULL THEN 0 ELSE COALESCE(m.amount_cents-COALESCE(advance.employee_refunded,0)
           +
        """ + EmployeeRecoverySql.AT_CUTOFF + """
           ,0) END ELSE CASE WHEN terms.kind IS NULL THEN q.total_cents ELSE terms.total_cents END END
         -COALESCE(payments.paid,0) END AS due
         FROM cutoff d JOIN fr_fin_payable q ON q.company_id=d.org AND NOT q.deleted
         LEFT JOIN payments ON payments.company_id=q.company_id AND payments.payable_id=q.id
         -- m.id is the payment primary key. Keep the exact legacy source_ref text match.
         LEFT JOIN fr_fin_payment m
           ON q.source_type='reimbursement' AND m.id::text=q.source_ref AND m.company_id=q.company_id
              AND m.status='已核实' AND NOT m.deleted AND m.funding_type='EMPLOYEE' AND m.pay_date<=d.day
         LEFT JOIN payment_refunds advance ON advance.company_id=m.company_id AND advance.payment_id=m.id
         LEFT JOIN LATERAL (
           SELECT t.kind,t.total_cents,t.due_date FROM fr_fin_payable_terms t
           WHERE t.company_id=q.company_id AND t.payable_id=q.id AND t.effective_date<=d.day
           ORDER BY t.effective_date DESC,(t.kind='ADJUST') DESC,t.version DESC LIMIT 1
         ) terms ON true
         WHERE COALESCE(q.business_date,(q.create_time AT TIME ZONE 'Asia/Shanghai')::date)<=d.day
           AND (q.status IS DISTINCT FROM '已作废' OR (q.update_time AT TIME ZONE 'Asia/Shanghai')::date>d.day)
        """;

    /** 账龄入桶（基准日=该笔款项最近一次收付日；无日期=未约定桶） */
    private static void bucketize(Map<String, Long> buckets, long due, LocalDate ref, LocalDate today) {
        String bucket;
        if (ref == null || ref.getYear() < 1900) {
            bucket = "undated";
        } else {
            long days = java.time.temporal.ChronoUnit.DAYS.between(ref, today);
            bucket = days <= 0 ? "notDue" : days <= 30 ? "d1_30" : days <= 60 ? "d31_60"
                    : days <= 90 ? "d61_90" : "d90Plus";
        }
        buckets.merge(bucket, due, Long::sum);
    }

    /**
     * Six calendar months ending in the requested month. Group each source before
     * joining so that receipts, payments and refunds never multiply each other.
     * All three business dates are DATE; use timestamps without a session zone.
     */
    private List<Map<String, Object>> monthlyTrend(long org, String period, LocalDate cutoff) {
        return jdbc.query("""
            WITH bounds AS NOT MATERIALIZED (
                SELECT ?::bigint AS org, ?::date AS start_day, ?::date AS end_day
            ), receipts AS (
                SELECT date_trunc('month', r.received_date::timestamp) AS month_start, sum(r.amount_cents) AS income
                FROM fr_fin_receipt r CROSS JOIN bounds b
                WHERE r.company_id=b.org AND NOT r.deleted AND r.status='已登记'
                  AND r.received_date>=b.start_day AND r.received_date<b.end_day AND %s
                GROUP BY 1
            ), payments AS (
                SELECT date_trunc('month', m.pay_date::timestamp) AS month_start, sum(m.amount_cents) AS paid
                FROM fr_fin_payment m CROSS JOIN bounds b
                WHERE m.company_id=b.org AND NOT m.deleted AND m.status='已核实' AND m.funding_type='COMPANY'
                  AND m.pay_date>=b.start_day AND m.pay_date<b.end_day AND %s
                GROUP BY 1
            ), refunds AS (
                SELECT date_trunc('month', f.date::timestamp) AS month_start,
                       sum(f.amount_cents) FILTER (WHERE f.refund_direction='client') AS client,
                       sum(f.amount_cents) FILTER (WHERE f.refund_direction='expense' AND f.funding_type='COMPANY') AS expense
                FROM fr_fin_refund f CROSS JOIN bounds b
                WHERE f.company_id=b.org AND NOT f.deleted AND f.status='已核实' AND f.replaced_by_id IS NULL
                  AND f.date>=b.start_day AND f.date<b.end_day
                GROUP BY 1
            )
            SELECT to_char(month_start,'YYYY-MM') AS period, coalesce(income,0) AS income,
                   coalesce(paid,0) AS paid, coalesce(client,0) AS client, coalesce(expense,0) AS expense
            FROM bounds b CROSS JOIN generate_series(b.start_day::timestamp,
                     date_trunc('month', (b.end_day-1)::timestamp), interval '1 month') AS months(month_start)
            LEFT JOIN receipts USING (month_start)
            LEFT JOIN payments USING (month_start)
            LEFT JOIN refunds USING (month_start)
            ORDER BY month_start
            """.formatted(EXTERNAL_RECEIPT, EXTERNAL_PAYMENT), (rs, rowNum) -> {
            long income = rs.getLong("income");
            // 客户退款增加支出，公司费用退回冲减支出；保留原分项 long 运算和归档签名字段顺序。
            long paid = rs.getLong("paid") + rs.getLong("client") - rs.getLong("expense");
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("period", rs.getString("period"));
            row.put("incomeCents", income);
            row.put("paidCents", paid);
            row.put("netCents", income - paid);
            return row;
        }, org, shift(period, -5) + "-01", cutoff.plusDays(1).toString());
    }

    private static String currentPeriod() {
        LocalDate now = LocalDate.now(ZoneId.of("Asia/Shanghai"));
        return String.format("%04d-%02d", now.getYear(), now.getMonthValue());
    }

    private static String previousPeriod(String period) {
        return shift(period, -1);
    }

    private static String shift(String period, int months) {
        LocalDate d = LocalDate.parse(period + "-01").plusMonths(months);
        return String.format("%04d-%02d", d.getYear(), d.getMonthValue());
    }

    private static String nextMonth(String period) {
        return shift(period, 1) + "-01";
    }

    private static void requirePeriod(String period) {
        if (!PerfMetrics.validPeriod(period)) {
            throw exception(PERF_PERIOD_INVALID, "period 须为 YYYY-MM");
        }
    }
}
