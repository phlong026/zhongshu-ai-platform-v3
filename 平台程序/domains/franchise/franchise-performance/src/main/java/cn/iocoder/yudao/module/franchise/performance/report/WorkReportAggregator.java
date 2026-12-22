package cn.iocoder.yudao.module.franchise.performance.report;

import cn.hutool.core.util.StrUtil;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.api.ContractCashSql;
import cn.iocoder.yudao.module.franchise.api.ContentCustomerOutcomesPort;
import cn.iocoder.yudao.module.franchise.api.CustomerWorkflowFactsPort;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import java.util.HashSet;
import org.springframework.beans.factory.annotation.Autowired;
import cn.iocoder.yudao.module.franchise.performance.content.HomeMetricsService;
import cn.iocoder.yudao.module.franchise.api.CashAttributionSql;
import cn.iocoder.yudao.module.franchise.api.MaterialPayableReviewSql;
import cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import jakarta.annotation.Resource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.Date;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static cn.iocoder.yudao.module.franchise.api.EngineeringRectificationAssignments.ROUTING;
import static cn.iocoder.yudao.module.franchise.api.EngineeringRectificationAssignments.STATE_LABEL;
import static cn.iocoder.yudao.module.franchise.performance.report.WorkReportEngine.*;

/**
 * 三线工作报告聚合器（BE-02 ~ BE-05）。
 * 口径与 HomeMetricsService / PerfOperatingService / ContentGrowthService 同源；
 * 任一独立查询异常或缺少事实时返回 known=false / null，严禁将未知数据伪装为 0。
 */
@Service
public class WorkReportAggregator {

    private static final String EXTERNAL_RECEIPT =
            "NOT EXISTS (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=r.company_id AND t.kind='TRANSFER' AND t.receipt_id=r.id)";
    private static final String EXTERNAL_PAYMENT =
            "NOT EXISTS (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=m.company_id AND t.kind='TRANSFER' AND t.payment_id=m.id)";
    private static final String CONTENT_SOURCE_PREFIX = "内容发布:";
    private static final String INACTIVE_CUSTOMER =
            " EXISTS(SELECT 1 FROM fr_customer_workflow w WHERE w.customer_id=c.id AND w.company_id=c.company_id AND w.status IN ('LOST','PAUSED'))";
    private static final String BASELINE_END = "COALESCE(n.baseline_end_date,n.end_date)";
    private static final String MATERIAL_REVIEW_ID = MaterialPayableReviewSql.MATERIAL_REVIEW_ID;

    private final JdbcTemplate jdbc;
    private final PerfOperatingService operating;
    @Resource
    private SystemDirectory directory;
    @Resource
    private ContentCustomerOutcomesPort outcomes;
    @Autowired
    private List<CustomerWorkflowFactsPort> workflowFacts;

    public WorkReportAggregator(JdbcTemplate jdbc, PerfOperatingService operating) {
        this.jdbc = jdbc;
        this.operating = operating;
    }

    public record AggregatedReport(
            String line,
            WorkReportPeriod period,
            String healthStatus,
            String summarySource,
            String summaryText,
            String cutoffNote,
            List<Map<String, Object>> highlights,
            List<Map<String, Object>> metrics,
            List<Map<String, Object>> alerts,
            List<Map<String, Object>> sections,
            Map<String, Object> delta,
            String sourceSignature
    ) {
    }

    /** 按组织全量聚合（定时快照、老板汇总、部门负责人）。 */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public AggregatedReport aggregateOrg(long orgId, String line, WorkReportPeriod period) {
        return aggregate(orgId, line, period, null);
    }

    /** 按岗位实时聚合。团队和个人权限在查询时生效，不读组织快照。 */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public AggregatedReport aggregatePersonal(PostSnapshot post, String line, WorkReportPeriod period) {
        return aggregate(post.orgId(), line, period, post);
    }

    private AggregatedReport aggregate(long orgId, String line, WorkReportPeriod period, PostSnapshot scope) {
        return switch (line) {
            case LINE_BIZ -> aggregateBiz(orgId, period, scope);
            case LINE_ENG -> aggregateEng(orgId, period, scope == null ? null : scope.userId());
            case LINE_FIN -> aggregateFin(orgId, period);
            default -> throw new IllegalArgumentException("Unsupported report line: " + line);
        };
    }

    // Map.of 的键迭代顺序可能随 JVM 启动而改变。固定五项顺序，避免相同数据被识别成新版本。
    private static String sourceSignature(String line, WorkReportPeriod period, List<Map<String, Object>> metrics,
                                          List<Map<String, Object>> alerts, List<Map<String, Object>> sections) {
        return signature(JsonUtils.toJsonString(List.of(line, period.periodKey(), metrics, alerts, sections)));
    }

    // ===================== BIZ 业务线 =====================

    private static String visibility(PostSnapshot scope, String owner, String team) {
        if (scope == null) return "";
        String own = owner + "=" + scope.userId();
        if (!scope.lead() || !"sales-lead".equals(scope.roleCode()) || scope.teamId() == null || scope.managedTeamIds().isEmpty()) {
            return " AND " + own;
        }
        String teams = scope.managedTeamIds().stream().map(String::valueOf).collect(java.util.stream.Collectors.joining(","));
        return " AND (" + own + " OR " + team + " IN (" + teams + "))";
    }

    private AggregatedReport aggregateBiz(long orgId, WorkReportPeriod period, PostSnapshot scope) {
        WorkReportPeriod prev = period.previous();
        String customerFilter = visibility(scope, "c.owner_user_id", "c.team_id");
        String pubFilter = scope == null ? "" : HomeMetricsService.publicationScope(scope, true);

        Map<String, Object> cur = bizPeriodFacts(orgId, period, customerFilter, pubFilter);
        Map<String, Object> prv = bizPeriodFacts(orgId, prev, customerFilter, pubFilter);
        Map<String, Object> stock = bizCurrentFacts(orgId, WorkReportPeriod.today(), customerFilter);

        Long newCustomers = longOrNull(cur, "newCustomers");
        Long prevNew = longOrNull(prv, "newCustomers");
        Long visits = longOrNull(cur, "visits");
        Long signedCount = longOrNull(cur, "signedCount");
        Long signedCents = longOrNull(cur, "signedCents");
        Long prevSignedCents = longOrNull(prv, "signedCents");
        Long customerNetCents = longOrNull(cur, "customerNetCents");
        Long publications = longOrNull(cur, "publications");
        Long commissionCount = longOrNull(cur, "commissionCount");

        Long followups = longOrNull(stock, "followups");
        Long overdue = longOrNull(stock, "overdue");
        Long appointments = longOrNull(stock, "appointments");
        Long handover = scope == null || "sales-lead".equals(scope.roleCode()) ? longOrNull(stock, "handover") : null;

        Map<String, Object> funnel = bizContentFunnel(orgId, scope, pubFilter, customerFilter);
        Long funnelPublished = longOrNull(funnel, "publishedCount");
        Long funnelConsult = longOrNull(funnel, "consultations");
        Long funnelLinked = longOrNull(funnel, "linkedCustomers");
        Long funnelSigned = longOrNull(funnel, "signedCustomers");
        Long funnelNetPaid = longOrNull(funnel, "netPaidCustomers");

        String newDelta = formatCountDelta(newCustomers, prevNew);
        String signedDelta = formatMoneyDelta(signedCents, prevSignedCents);
        boolean missingCore = newCustomers == null || signedCount == null || signedCents == null;
        String health = healthBiz(overdue, missingCore);
        String summary = summarizeBiz(period.reportType(), newCustomers, visits, signedCount, signedCents,
                customerNetCents, overdue, publications, funnelSigned, signedDelta);

        List<Map<String, Object>> highlights = List.of(
                countMetric("newCustomers", "新增客户", newCustomers, "人", newDelta, "", ""),
                countMetric("visits", "实际接待", visits, "人", "",
                        publications == null ? "" : "发布 " + publications + " 条视频", ""),
                moneyMetric("signed", "签约额", signedCents, signedDelta,
                        customerNetCents == null ? "" : "净回款 " + formatMoney(customerNetCents), "brand", signedCount)
        );

        List<Map<String, Object>> metrics = new ArrayList<>();
        metrics.add(countMetric("newCustomers", "新增客户", newCustomers, "人", newDelta, "", ""));
        metrics.add(countMetric("visits", "实际接待", visits, "人", "", "", ""));
        metrics.add(moneyMetric("signed", "合同签约额", signedCents, signedDelta,
                signedCount == null ? "" : signedCount + " 单", "brand", signedCount));
        metrics.add(moneyMetric("customerNet", "净回款", customerNetCents,
                formatMoneyDelta(customerNetCents, longOrNull(prv, "customerNetCents")), "", "green", null));
        metrics.add(countMetric("publications", "发布内容", publications, "条", "", "本期新增", ""));
        metrics.add(countMetric("commissionCount", "设计委托", commissionCount, "单", "", "首次提交", ""));
        metrics.add(countMetric("followups", "待跟进", followups, "人", "", "当前存量", ""));
        metrics.add(countMetric("overdue", "逾期跟进", overdue, "人", "", "当前存量",
                overdue != null && overdue > 0 ? "red" : "green"));
        metrics.add(countMetric("appointments", "今日预约", appointments, "人", "", "当前存量", ""));
        if (handover != null) {
            metrics.add(countMetric("handover", "待移交", handover, "项", "", "当前存量", ""));
        }

        List<Map<String, Object>> alerts = bizOverdueAlerts(orgId, WorkReportPeriod.today(), customerFilter);
        List<Map<String, Object>> sections = new ArrayList<>();
        sections.add(section("funnel", "内容获客转化漏斗（累计）", "funnel", "注：内容获客统计接口为累计口径",
                List.of(
                        funnelRow("published", "已发布内容", funnelPublished, funnelPublished),
                        funnelRow("consult", "有效咨询", funnelConsult, funnelPublished),
                        funnelRow("linked", "关联客户", funnelLinked, funnelPublished),
                        funnelRow("signed", "关联已签约", funnelSigned, funnelPublished),
                        funnelRow("netPaid", "关联有净实收", funnelNetPaid, funnelPublished)
                )));
        sections.add(section("steps", "八步跟进分布", "table", "跟进中客户按首个未完成步骤计数", bizSteps(orgId, customerFilter)));
        sections.add(section("stage", "状态及原因分布（存量）", "table", "", bizStatusBreakdown(orgId, customerFilter)));
        if ("MONTHLY".equals(period.reportType()) && scope == null) {
            sections.add(bizMonthlyGoalSection(orgId, period.periodKey(), signedCents, customerNetCents));
        }

        Map<String, Object> delta = new LinkedHashMap<>();
        delta.put("newCustomers", newDelta);
        delta.put("signedCents", signedDelta);
        delta.put("customerNetCents", formatMoneyDelta(customerNetCents, longOrNull(prv, "customerNetCents")));

        String cutoffNote = "口径：北京时间 " + period.startDate() + " ～ " + period.endDateExclusive()
                + "（不含末日）· 跟进、移交与客户阶段按生成时存量，其余按所选周期或所标累计口径";
        String sig = sourceSignature(LINE_BIZ, period, metrics, alerts, sections);
        return new AggregatedReport(LINE_BIZ, period, health, SUMMARY_SOURCE_TEMPLATE, summary,
                cutoffNote, highlights, metrics, alerts, sections, delta, sig);
    }

    private Map<String, Object> bizPeriodFacts(long orgId, WorkReportPeriod p, String customerFilter, String pubFilter) {
        String sql = """
                WITH cfg AS (SELECT ?::bigint org, ?::date begin_date, ?::date end_date),
                customers AS (SELECT c.* FROM fr_customer c WHERE c.company_id=(SELECT org FROM cfg)%s),
                valid_refunds AS (SELECT * FROM fr_fin_refund WHERE company_id=(SELECT org FROM cfg) AND status='已核实' AND replaced_by_id IS NULL AND NOT deleted),
                receipts AS (SELECT * FROM fr_fin_receipt WHERE company_id=(SELECT org FROM cfg)),
                %s
                SELECT
                  (SELECT count(*) FROM customers c WHERE (c.create_time AT TIME ZONE 'Asia/Shanghai')::date >= (SELECT begin_date FROM cfg)
                      AND (c.create_time AT TIME ZONE 'Asia/Shanghai')::date < (SELECT end_date FROM cfg)) AS new_customers,
                  (SELECT count(DISTINCT v.customer_id) FROM (
                      SELECT w.customer_id FROM fr_customer_workflow_step s JOIN fr_customer_workflow w ON w.id=s.workflow_id AND w.company_id=s.company_id
                      WHERE s.company_id=(SELECT org FROM cfg) AND s.step_code='INTRODUCTION' AND s.status='COMPLETED'
                        AND s.occurred_on>=(SELECT begin_date FROM cfg) AND s.occurred_on<(SELECT end_date FROM cfg)
                      UNION ALL
                      SELECT f.customer_id FROM fr_customer_follow f
                      WHERE f.company_id=(SELECT org FROM cfg) AND f.contact_kind='VISIT'
                        AND f.occurred_on>=(SELECT begin_date FROM cfg) AND f.occurred_on<(SELECT end_date FROM cfg)
                  ) v JOIN customers c ON c.id=v.customer_id) AS visits,
                  (SELECT count(*) FROM fr_sale_contract s JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id
                      WHERE NOT s.deleted AND s.status='SIGNED'
                        AND s.signed_date>=(SELECT begin_date FROM cfg) AND s.signed_date<(SELECT end_date FROM cfg)) AS signed_count,
                  (SELECT COALESCE(sum(s.total_cents),0) FROM fr_sale_contract s JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id
                      WHERE NOT s.deleted AND s.status='SIGNED'
                        AND s.signed_date>=(SELECT begin_date FROM cfg) AND s.signed_date<(SELECT end_date FROM cfg)) AS signed_cents,
                  (SELECT COALESCE(sum(CASE WHEN e.kind='RECEIPT' THEN e.amt ELSE -e.amt END),0) FROM (
                      SELECT 'RECEIPT' kind, COALESCE(a.contract_cents,0) amt
                      FROM receipts r JOIN contract_receipt_claims a ON a.company_id=r.company_id AND a.receipt_id=r.id
                      WHERE r.status='已登记' AND NOT r.deleted AND %s
                        AND r.received_date>=(SELECT begin_date FROM cfg) AND r.received_date<(SELECT end_date FROM cfg)
                        AND a.customer_id IN (SELECT id FROM customers)
                      UNION ALL
                      SELECT 'REFUND' kind, COALESCE(fa.contract_cents,0) amt
                      FROM valid_refunds f JOIN contract_refund_claims fa ON fa.company_id=f.company_id AND fa.refund_id=f.id
                      LEFT JOIN contract_receipt_claims a ON a.company_id=f.company_id AND a.receipt_id=f.receipt_id
                      WHERE f.refund_direction='client'
                        AND f.date>=(SELECT begin_date FROM cfg) AND f.date<(SELECT end_date FROM cfg)
                        AND COALESCE(a.customer_id,0) IN (SELECT id FROM customers)
                  ) e) AS customer_net_cents,
                  (SELECT count(*) FROM fr_content_publication WHERE company_id=(SELECT org FROM cfg) AND status='published'
                      AND (published_at AT TIME ZONE 'Asia/Shanghai')::date >= (SELECT begin_date FROM cfg)
                      AND (published_at AT TIME ZONE 'Asia/Shanghai')::date < (SELECT end_date FROM cfg)%s) AS publications,
                  (SELECT count(*) FROM fr_commission s JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id
                      LEFT JOIN fr_commission_submission v ON v.commission_id=s.id AND v.company_id=s.company_id AND v.version=1
                      LEFT JOIN fr_commission_external_version e ON e.commission_id=s.id AND e.company_id=s.company_id
                        AND e.customer_id=s.customer_id AND e.version=1 AND e.action='REGISTER'
                      WHERE (COALESCE(v.create_time,e.created_at) AT TIME ZONE 'Asia/Shanghai')::date >= (SELECT begin_date FROM cfg)
                        AND (COALESCE(v.create_time,e.created_at) AT TIME ZONE 'Asia/Shanghai')::date < (SELECT end_date FROM cfg)) AS commission_count
                """.formatted(customerFilter, ContractCashSql.ATTRIBUTION, EXTERNAL_RECEIPT, pubFilter);
        Map<String, Object> row = jdbc.queryForMap(sql, orgId, p.startDate(), p.endDateExclusive());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("newCustomers", toLong(row.get("new_customers")));
        out.put("visits", toLong(row.get("visits")));
        out.put("signedCount", toLong(row.get("signed_count")));
        out.put("signedCents", toLong(row.get("signed_cents")));
        out.put("customerNetCents", toLong(row.get("customer_net_cents")));
        out.put("publications", toLong(row.get("publications")));
        out.put("commissionCount", toLong(row.get("commission_count")));
        return out;
    }

    private Map<String, Object> bizCurrentFacts(long orgId, LocalDate today, String customerFilter) {
        String sql = """
                WITH cfg AS (SELECT ?::bigint org, ?::date today),
                customers AS (SELECT c.* FROM fr_customer c WHERE c.company_id=(SELECT org FROM cfg)%s)
                SELECT
                  (SELECT count(*) FROM customers c WHERE NOT %s AND (c.last_follow_at IS NULL OR c.next_visit_date <= (SELECT today FROM cfg))) AS followups,
                  (SELECT count(*) FROM customers c WHERE NOT %s AND c.next_visit_date < (SELECT today FROM cfg)) AS overdue,
                  (SELECT count(*) FROM customers c WHERE NOT %s AND c.next_visit_date = (SELECT today FROM cfg)) AS appointments,
                  (SELECT count(*) FROM (%s) pending) AS handover
                """.formatted(customerFilter, INACTIVE_CUSTOMER, INACTIVE_CUSTOMER, INACTIVE_CUSTOMER,
                HomeMetricsService.PENDING_HANDOVER);
        Map<String, Object> row = jdbc.queryForMap(sql, orgId, today);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("followups", toLong(row.get("followups")));
        out.put("overdue", toLong(row.get("overdue")));
        out.put("appointments", toLong(row.get("appointments")));
        out.put("handover", toLong(row.get("handover")));
        return out;
    }

    private Map<String, Object> bizContentFunnel(long orgId, PostSnapshot scope, String pubFilter, String customerFilter) {
        String leadFilter = visibility(scope, "l.registrar_user_id", "l.team_id");
        String sql = """
                WITH cfg AS (SELECT ?::bigint org),
                leads AS (
                  SELECT l.status, c.id AS customer_id
                  FROM fr_lead l JOIN fr_content_publication p
                    ON p.company_id=l.company_id AND l.source=? || p.id AND p.status='published'
                  LEFT JOIN fr_customer c ON c.company_id=l.company_id AND c.id=l.customer_id AND l.status='CONVERTED'%s
                  WHERE l.company_id=(SELECT org FROM cfg) AND l.status IN ('CONVERTED','LINK_REQUIRED')%s
                )
                SELECT
                  (SELECT count(*) FROM fr_content_publication WHERE company_id=(SELECT org FROM cfg) AND status='published'%s) AS published_count,
                  (SELECT count(*) FROM leads) AS consultations,
                  ARRAY(SELECT DISTINCT customer_id FROM leads WHERE customer_id IS NOT NULL) AS linked
                """.formatted(customerFilter, leadFilter, pubFilter);
        return jdbc.queryForObject(sql, (rs, i) -> {
            Set<Long> linked = Set.of((Long[]) rs.getArray("linked").getArray());
            // 复用销售域的合同凭据与分期净实收判定，排除无关收款、已作废合同和全额退款。
            var signed = linked.isEmpty() ? Map.<Long, ContentCustomerOutcomesPort.SignedCustomer>of()
                    : outcomes.signedCustomers(TenantContextHolder.getRequiredTenantId(), orgId, linked);
            return Map.of("publishedCount", rs.getLong("published_count"), "consultations", rs.getLong("consultations"),
                    "linkedCustomers", (long) linked.size(), "signedCustomers", (long) signed.size(),
                    "netPaidCustomers", signed.values().stream().filter(ContentCustomerOutcomesPort.SignedCustomer::hasNetReceipts).count());
        }, orgId, CONTENT_SOURCE_PREFIX);
    }

    private List<Map<String, Object>> bizSteps(long orgId, String customerFilter) {
        // 前六步看已完成的原步骤（包括跳过带看），同时已完成六步才需要读取签约与开工凭据。
        String sql = """
                WITH steps AS (
                  SELECT c.id, COALESCE(min(a.position) FILTER (WHERE s.step_code IS NULL),7) AS pending
                  FROM fr_customer c
                  LEFT JOIN fr_customer_workflow w ON w.company_id=c.company_id AND w.customer_id=c.id
                  CROSS JOIN unnest(ARRAY['INVITATION','INTRODUCTION','HOUSE_SELECTION','SITE_VISIT','MEASUREMENT','QUOTATION'])
                    WITH ORDINALITY AS a(code,position)
                  LEFT JOIN fr_customer_workflow_step s ON s.workflow_id=w.id AND s.company_id=w.company_id
                    AND s.step_code=a.code AND s.status='COMPLETED'
                  WHERE c.company_id=? AND (w.id IS NULL OR w.status='ACTIVE')%s
                  GROUP BY c.id
                )
                SELECT pending,count(*) n,array_agg(id) FILTER (WHERE pending=7) candidates FROM steps GROUP BY pending
                """.formatted(customerFilter);
        long[] counts = new long[9];
        List<Long> candidates = new ArrayList<>();
        jdbc.query(sql, rs -> {
            if (rs.getInt("pending") == 7) candidates.addAll(List.of((Long[]) rs.getArray("candidates").getArray()));
            else counts[rs.getInt("pending")-1] = rs.getLong("n");
        }, orgId);
        for (int i = 0; i < candidates.size(); i += 500) {
            Map<Long, Long> companies = new LinkedHashMap<>();
            candidates.subList(i, Math.min(candidates.size(), i+500)).forEach(id -> companies.put(id, orgId));
            Set<Long> signed = new HashSet<>(), started = new HashSet<>();
            for (var provider : workflowFacts) {
                for (var fact : provider.findFacts(TenantContextHolder.getRequiredTenantId(), companies)) {
                    if (!fact.complete() || fact.companyId() != orgId) continue;
                    if ("CONTRACT".equals(fact.stepCode())) signed.add(fact.customerId());
                    if ("START".equals(fact.stepCode())) started.add(fact.customerId());
                }
            }
            for (Long id : companies.keySet()) counts[!signed.contains(id) ? 6 : !started.contains(id) ? 7 : 8]++;
        }
        String[] labels = {"邀约进店", "店面讲解", "户型选择", "带看工地", "现场测量", "别墅报价", "合同签约", "开工大吉", "八步完成"};
        List<Map<String, Object>> rows = new ArrayList<>();
        for (int i = 0; i < labels.length; i++) rows.add(tableRow("step" + (i+1), labels[i], counts[i] + " 人", ""));
        return rows;
    }

    private List<Map<String, Object>> bizOverdueAlerts(long orgId, LocalDate today, String customerFilter) {
        String sql = """
                SELECT c.id::text AS id, c.name, c.next_visit_date::text AS due_date
                FROM fr_customer c
                WHERE c.company_id=?%s AND NOT %s AND c.next_visit_date < ?
                ORDER BY c.next_visit_date ASC, c.id ASC LIMIT 5
                """.formatted(customerFilter, INACTIVE_CUSTOMER);
        List<Map<String, Object>> rows = jdbc.queryForList(sql, orgId, today);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            String cid = String.valueOf(r.get("id"));
            String name = String.valueOf(r.get("name"));
            String due = String.valueOf(r.get("due_date"));
            Map<String, Object> a = new LinkedHashMap<>();
            a.put("sourceId", cid);
            a.put("sourceType", "customer");
            a.put("customerId", cid);
            a.put("severity", "RED");
            a.put("title", "逾期跟进：" + name);
            a.put("subtitle", "约定跟进日 " + due);
            a.put("targetUrl", "/pages/customers/index?focus=due");
            out.add(a);
        }
        return out;
    }

    private List<Map<String, Object>> bizStatusBreakdown(long orgId, String customerFilter) {
        String sql = """
                SELECT w.status, COALESCE(NULLIF(trim(w.status_reason),''), NULLIF(trim(w.status_reason_code),''), '未填写原因') AS reason, count(*) AS cnt
                FROM fr_customer_workflow w
                JOIN fr_customer c ON c.id=w.customer_id AND c.company_id=w.company_id
                WHERE w.company_id=?%s
                GROUP BY w.status, reason
                ORDER BY w.status, cnt DESC, reason
                LIMIT 12
                """.formatted(customerFilter);
        List<Map<String, Object>> rows = jdbc.queryForList(sql, orgId);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            String status = String.valueOf(r.get("status"));
            String label = switch (status) {
                case "ACTIVE" -> "跟进中";
                case "PAUSED" -> "已暂缓";
                case "LOST" -> "已流失";
                default -> status;
            };
            String reason = String.valueOf(r.get("reason"));
            out.add(tableRow(status + ":" + reason, label + ("跟进中".equals(label) ? "" : " · " + reason),
                    r.get("cnt") + " 人", ""));
        }
        return out;
    }

    private Map<String, Object> bizMonthlyGoalSection(long orgId, String month, Long signedCents, Long netCents) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT sales_cents, collections_cents, customers_count, nodes_count FROM fr_perf_goal WHERE company_id=? AND period=?",
                orgId, month);
        if (rows.isEmpty()) {
            return section("monthlyGoal", "月度目标对照", "table", "本月尚未设置经营目标", List.of());
        }
        Map<String, Object> g = rows.get(0);
        Long salesGoal = toLong(g.get("sales_cents"));
        Long colGoal = toLong(g.get("collections_cents"));
        List<Map<String, Object>> out = new ArrayList<>();
        out.add(tableRow("salesGoal", "签约额 / 目标",
                formatMoney(signedCents) + " / " + formatMoney(salesGoal),
                ratioText(signedCents, salesGoal)));
        out.add(tableRow("colGoal", "净回款 / 目标",
                formatMoney(netCents) + " / " + formatMoney(colGoal),
                ratioText(netCents, colGoal)));
        return section("monthlyGoal", "月度目标对照", "table", "", out);
    }

    // ===================== ENG 工程线 =====================

    private AggregatedReport aggregateEng(long orgId, WorkReportPeriod period, Long scopeUserId) {
        String projectFilter = scopeUserId == null ? ""
                : " AND (p.manager_user_id=" + scopeUserId + " OR p.assigned_engineer_user_id=" + scopeUserId + ")";
        String handFilter = scopeUserId == null ? "" : " AND h.manager_user_id=" + scopeUserId;
        String issueFilter = scopeUserId == null ? "" : " AND routing.handler=" + scopeUserId;

        Map<String, Object> facts = engFacts(orgId, period, projectFilter, handFilter, issueFilter);
        Long building = longOrNull(facts, "building");
        Long preparing = longOrNull(facts, "preparing");
        Long receiving = longOrNull(facts, "receiving");
        Long toDeliver = longOrNull(facts, "toDeliver");
        Long delivered = longOrNull(facts, "delivered");
        Long completedNodes = longOrNull(facts, "completedNodes");
        Long onTimeNodes = longOrNull(facts, "onTimeNodes");
        Long nextNodes = longOrNull(facts, "nextNodes");
        Long overdueNodes = longOrNull(facts, "overdueNodes");
        Long maxOverdueDays = longOrNull(facts, "maxOverdueDays");
        Long materials = longOrNull(facts, "materials");
        Long rectifications = longOrNull(facts, "rectifications");

        Map<String, Object> balances = engineeringBalances(orgId, projectFilter);
        Long projectDue = toLong(balances.get("project_due"));
        Long materialReviews = toLong(balances.get("reviews"));
        String health = healthEng(overdueNodes, maxOverdueDays, rectifications, materials);
        if (HEALTH_GREEN.equals(health) && projectDue == null) health = HEALTH_UNKNOWN;
        String summary = summarizeEng(period.reportType(), building, preparing, completedNodes, onTimeNodes,
                overdueNodes, maxOverdueDays, materials);

        List<Map<String, Object>> highlights = List.of(
                countMetric("building", "在建项目", building, "个", "",
                        preparing == null ? "" : "待开工 " + preparing + " 个", ""),
                countMetric("completedNodes", "完成节点", completedNodes, "项", "",
                        onTimeNodes == null ? "" : "按期 " + onTimeNodes + " 项", "green"),
                countMetric("overdueNodes", "逾期节点", overdueNodes, "个", "",
                        (maxOverdueDays != null && maxOverdueDays > 0) ? "最长 " + maxOverdueDays + " 天" : "",
                        overdueNodes != null && overdueNodes > 0 ? "red" : "green")
        );

        List<Map<String, Object>> metrics = List.of(
                countMetric("building", "在建项目", building, "个", "", "当前存量", ""),
                countMetric("preparing", "待开工", preparing, "个", "", "当前存量", ""),
                countMetric("receiving", "待接收", receiving, "个", "", "当前存量", ""),
                countMetric("toDeliver", "待交付", toDeliver, "个", "", "当前存量", ""),
                countMetric("delivered", "本期交付", delivered, "个", "", "已交付", "green"),
                countMetric("completedNodes", "完成节点", completedNodes, "项", "", "本期完成", "green"),
                countMetric("onTimeNodes", "按期节点", onTimeNodes, "项", "", "按期完成", ""),
                countMetric("nextNodes", "近7天节点", nextNodes, "个", "", "待到期", ""),
                countMetric("overdueNodes", "逾期节点", overdueNodes, "个", "",
                        maxOverdueDays != null && maxOverdueDays > 0 ? "最长逾期 " + maxOverdueDays + " 天" : "",
                        overdueNodes != null && overdueNodes > 0 ? "red" : "green"),
                countMetric("materials", "待到货材料", materials, "单", "", "当前存量",
                        materials != null && materials > 0 ? "amber" : ""),
                moneyMetric("projectDue", "工程到期款未收", projectDue, "",
                        projectDue == null ? "存在待核实期次" : "含工程节点推算日期", "", null),
                moneyMetric("materialPayableReview", "材料取消待核实", toLong(balances.get("review_cents")),
                        "", materialReviews + " 笔待核实 · 未付余额", materialReviews > 0 ? "amber" : "", materialReviews),
                countMetric("rectifications", "待整改", rectifications, "项", "", "未闭环",
                        rectifications != null && rectifications > 0 ? "red" : "green")
        );

        List<Map<String, Object>> overdueList = engOverdueNodesList(orgId, WorkReportPeriod.today(), projectFilter);
        List<Map<String, Object>> alerts = new ArrayList<>();
        for (Map<String, Object> r : overdueList) {
            Map<String, Object> a = new LinkedHashMap<>();
            a.put("sourceId", r.get("key"));
            a.put("sourceType", "node");
            a.put("projectId", r.get("projectId"));
            a.put("severity", "RED");
            a.put("title", r.get("label"));
            a.put("subtitle", r.get("secondary"));
            a.put("targetUrl", r.get("targetUrl"));
            alerts.add(a);
        }

        List<Map<String, Object>> sections = List.of(
                section("status", "项目状态分布", "grid", "当前时点存量", List.of(
                        gridRow("preparing", "待开工", preparing),
                        gridRow("building", "在建", building),
                        gridRow("toDeliver", "待交付", toDeliver),
                        gridRow("delivered", "本期交付", delivered)
                )),
                section("overdue", "逾期与延期节点明细", "list",
                        overdueNodes == null ? "" : overdueNodes + " 个逾期", overdueList)
        );

        String cutoffNote = "口径：北京时间 " + period.startDate() + " ～ " + period.endDateExclusive()
                + "（不含末日）· 完工及按期按计划结束日归期。项目和风险按生成时存量，逾期看原基线";
        String sig = sourceSignature(LINE_ENG, period, metrics, alerts, sections);
        return new AggregatedReport(LINE_ENG, period, health, SUMMARY_SOURCE_TEMPLATE, summary,
                cutoffNote, highlights, metrics, alerts, sections, Map.of(), sig);
    }

    private Map<String, Object> engineeringBalances(long orgId, String projectFilter) {
        // 与工作台共享约定和项目归属。取消采购只统计可查看的项目，避免通过财务汇总跨项目读数。
        String sql = """
                WITH cfg AS (SELECT ?::bigint org, ?::date today, true verified_receivable),
                customers AS (SELECT * FROM fr_customer WHERE company_id=(SELECT org FROM cfg)),
                projects AS (SELECT p.* FROM fr_eng_project p WHERE p.company_id=(SELECT org FROM cfg)%s),
                %s,
                reviews AS (
                  SELECT o.amount FROM obligations o JOIN fr_fin_payable q ON q.id::text=o.id
                  JOIN projects p ON p.id=q.project_id AND p.company_id=q.company_id
                  WHERE %s IS NOT NULL
                )
                SELECT (SELECT CASE WHEN count(*)=count(amount) THEN COALESCE(sum(amount),0) END
                        FROM project_debt_dates WHERE due<=(SELECT today FROM cfg)) AS project_due,
                       count(*) AS reviews,COALESCE(sum(GREATEST(amount,0)),0) AS review_cents FROM reviews
                """.formatted(projectFilter, HomeMetricsService.COMMON_VERIFIED, MATERIAL_REVIEW_ID);
        return jdbc.queryForMap(sql, orgId, WorkReportPeriod.today());
    }

    private Map<String, Object> engFacts(long orgId, WorkReportPeriod p, String projectFilter,
                                         String handFilter, String issueFilter) {
        String sql = """
                WITH cfg AS (SELECT ?::bigint org, ?::date begin_date, ?::date end_date, ?::date today),
                projects AS (SELECT p.* FROM fr_eng_project p WHERE p.company_id=(SELECT org FROM cfg)%s)
                SELECT
                  (SELECT count(*) FROM projects p WHERE p.status='IN_PROGRESS') AS building,
                  (SELECT count(*) FROM projects p WHERE p.status='PENDING_START') AS preparing,
                  (SELECT count(*) FROM projects p WHERE p.status='READY_DELIVER') AS to_deliver,
                  (SELECT count(*) FROM projects p JOIN fr_eng_closure e ON e.project_id=p.id AND e.company_id=p.company_id
                      WHERE e.delivered_at>=(SELECT begin_date FROM cfg) AND e.delivered_at<(SELECT end_date FROM cfg)) AS delivered,
                  ((SELECT count(*) FROM fr_commission_handover h JOIN fr_commission s ON s.id=h.commission_id AND s.company_id=h.company_id
                      WHERE h.company_id=(SELECT org FROM cfg) AND h.version=s.handover_version AND h.status='PENDING'%s)
                   + (SELECT count(*) FROM fr_customer_engineering_handover h
                      WHERE h.company_id=(SELECT org FROM cfg) AND h.status='PENDING'%s
                        AND NOT EXISTS (SELECT 1 FROM fr_customer_engineering_handover n2
                          WHERE n2.tenant_id=h.tenant_id AND n2.company_id=h.company_id AND n2.customer_id=h.customer_id AND n2.version>h.version))) AS receiving,
                  (SELECT count(*) FROM fr_eng_plan_node n JOIN projects p ON p.id=n.project_id AND p.company_id=n.company_id
                      WHERE n.status='DONE' AND n.end_date>=(SELECT begin_date FROM cfg) AND n.end_date<(SELECT end_date FROM cfg)) AS completed_nodes,
                  (SELECT count(*) FROM fr_eng_plan_node n JOIN projects p ON p.id=n.project_id AND p.company_id=n.company_id
                      WHERE n.status='DONE' AND n.end_date>=(SELECT begin_date FROM cfg) AND n.end_date<(SELECT end_date FROM cfg)
                        AND n.completed_at <= n.end_date) AS on_time_nodes,
                  (SELECT count(*) FROM fr_eng_plan_node n JOIN projects p ON p.id=n.project_id AND p.company_id=n.company_id
                      WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER') AND n.status<>'DONE'
                        AND n.end_date BETWEEN (SELECT today FROM cfg) AND (SELECT today+6 FROM cfg)) AS next_nodes,
                  (SELECT count(*) FROM fr_eng_plan_node n JOIN projects p ON p.id=n.project_id AND p.company_id=n.company_id
                      WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER') AND n.status<>'DONE'
                        AND %s < (SELECT today FROM cfg)) AS overdue_nodes,
                  (SELECT COALESCE(max(((SELECT today FROM cfg) - %s)), 0) FROM fr_eng_plan_node n JOIN projects p ON p.id=n.project_id AND p.company_id=n.company_id
                      WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER') AND n.status<>'DONE'
                        AND %s < (SELECT today FROM cfg)) AS max_overdue_days,
                  (SELECT count(*) FROM fr_eng_supply s JOIN projects p ON p.id=s.project_id AND p.company_id=s.company_id
                      JOIN fr_eng_material m ON m.id=s.material_id AND m.project_id=p.id AND m.company_id=p.company_id
                      WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER')
                        AND m.status<>'CANCELLED' AND s.status<>'CANCELLED'
                        AND NOT (s.payable_id IS NOT NULL AND s.status='PENDING_TERMS')
                        AND coalesce(s.supplier,'') !~ '^[[:space:]]*$'
                        AND coalesce(s.unit_price_cents,0)>0 AND coalesce(s.basis,'') !~ '^[[:space:]]*$'
                        AND m.quantity>COALESCE((SELECT sum(r.actual_quantity) FROM fr_eng_supply_receipt r
                          WHERE r.supply_id=s.id AND r.company_id=s.company_id AND r.project_id=s.project_id
                            AND r.kind IN ('RECEIPT','RESHIP') AND r.actual_quantity IS NOT NULL
                            AND (coalesce(r.quality,'')='OK' OR strpos(coalesce(r.quality_resolution::text,''), '\"更换后合格\"')>0)),0)) AS materials,
                  ((SELECT count(*) FROM fr_eng_supply_receipt r JOIN projects p ON p.id=r.project_id AND p.company_id=r.company_id
                      WHERE r.quality='REJECTED' AND r.quality_resolution->>'result' IS DISTINCT FROM '更换后合格')
                   + (SELECT count(*) FROM fr_eng_rectification r JOIN projects p ON p.id=r.project_id AND p.company_id=r.company_id
                      %s WHERE r.state<>'CLOSED'%s)) AS rectifications
                """.formatted(projectFilter, handFilter, handFilter, BASELINE_END, BASELINE_END, BASELINE_END,
                ROUTING, issueFilter);
        Map<String, Object> row = jdbc.queryForMap(sql, orgId, p.startDate(), p.endDateExclusive(), WorkReportPeriod.today());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("building", toLong(row.get("building")));
        out.put("preparing", toLong(row.get("preparing")));
        out.put("receiving", toLong(row.get("receiving")));
        out.put("toDeliver", toLong(row.get("to_deliver")));
        out.put("delivered", toLong(row.get("delivered")));
        out.put("completedNodes", toLong(row.get("completed_nodes")));
        out.put("onTimeNodes", toLong(row.get("on_time_nodes")));
        out.put("nextNodes", toLong(row.get("next_nodes")));
        out.put("overdueNodes", toLong(row.get("overdue_nodes")));
        out.put("maxOverdueDays", toLong(row.get("max_overdue_days")));
        out.put("materials", toLong(row.get("materials")));
        out.put("rectifications", toLong(row.get("rectifications")));
        return out;
    }

    private List<Map<String, Object>> engOverdueNodesList(long orgId, LocalDate today, String projectFilter) {
        String sql = """
                WITH cfg AS (SELECT ?::bigint org, ?::date today),
                projects AS (SELECT p.* FROM fr_eng_project p WHERE p.company_id=(SELECT org FROM cfg)%s)
                SELECT n.id::text AS id, p.id::text AS project_id, p.name AS project_name, n.name AS node_name, n.milestone,
                       %s AS baseline_end, n.delay_reason, n.recovery_date::text AS recovery_date,
                       n.delay_owner_user_id
                FROM fr_eng_plan_node n
                JOIN projects p ON p.id=n.project_id AND p.company_id=n.company_id
                WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER') AND n.status<>'DONE'
                  AND %s < (SELECT today FROM cfg)
                ORDER BY baseline_end ASC, n.id ASC LIMIT 10
                """.formatted(projectFilter, BASELINE_END, BASELINE_END);
        List<Map<String, Object>> rows = jdbc.queryForList(sql, orgId, today);
        List<Long> ownerIds = rows.stream()
                .map(r -> toLong(r.get("delay_owner_user_id")))
                .filter(java.util.Objects::nonNull)
                .distinct()
                .toList();
        Map<Long, String> names = new LinkedHashMap<>();
        if (directory != null && !ownerIds.isEmpty()) {
            for (var u : directory.usersByIds(ownerIds)) {
                if (StrUtil.isNotBlank(u.name())) names.put(u.userId(), u.name());
            }
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            Date d = (Date) r.get("baseline_end");
            long days = d == null ? 0 : Math.max(0, ChronoUnit.DAYS.between(d.toLocalDate(), today));
            List<String> sub = new ArrayList<>();
            if (StrUtil.isNotBlank((String) r.get("delay_reason"))) sub.add("原因：" + r.get("delay_reason"));
            Long ownerId = toLong(r.get("delay_owner_user_id"));
            String ownerName = ownerId == null ? "" : names.getOrDefault(ownerId, "员工 " + ownerId);
            if (StrUtil.isNotBlank(ownerName)) sub.add("责任人：" + ownerName);
            if (StrUtil.isNotBlank((String) r.get("recovery_date"))) sub.add("预计恢复：" + r.get("recovery_date"));
            String pid = String.valueOf(r.get("project_id"));
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("key", String.valueOf(r.get("id")));
            row.put("projectId", pid);
            row.put("label", r.get("project_name") + " · " + r.get("node_name"));
            row.put("value", "逾期 " + days + " 天");
            row.put("secondary", sub.isEmpty() ? "未填写延期说明" : String.join(" · ", sub));
            String view = "START".equals(r.get("milestone")) ? "start" : "node";
            row.put("targetUrl", "/pages/build/record/index?id=" + pid + "&view=" + view + "&nodeId=" + r.get("id"));
            out.add(row);
        }
        return out;
    }

    // ===================== FIN 财务线 =====================

    private AggregatedReport aggregateFin(long orgId, WorkReportPeriod period) {
        WorkReportPeriod prev = period.previous();
        Map<String, Object> cur = finPeriodCash(orgId, period);
        Map<String, Object> prv = finPeriodCash(orgId, prev);
        Map<String, Object> stock = finCurrentStock(orgId, period.asOf());

        Long received = longOrNull(cur, "receivedCents");
        Long paid = longOrNull(cur, "paidCents");
        Long clientRefund = longOrNull(cur, "clientRefundCents");
        Long expenseRefund = longOrNull(cur, "expenseRefundCents");
        Long net = (received == null || paid == null || clientRefund == null || expenseRefund == null)
                ? null : received + expenseRefund - paid - clientRefund;
        Long prevNet = (longOrNull(prv, "receivedCents") == null || longOrNull(prv, "paidCents") == null)
                ? null : longOrNull(prv, "receivedCents") + longOrNull(prv, "expenseRefundCents")
                - longOrNull(prv, "paidCents") - longOrNull(prv, "clientRefundCents");

        Long receivable = longOrNull(stock, "receivableCents");
        Long dueReceipt = longOrNull(stock, "dueReceiptCents");
        Long overdueDueCount = longOrNull(stock, "overdueDueCount");
        Long overdueDueCents = longOrNull(stock, "overdueDueCents");
        Long payable = longOrNull(stock, "payableCents");
        Long soonPayable = longOrNull(stock, "soonPayableCents");
        Long reimbursements = longOrNull(stock, "reimbursements");
        Long verify = longOrNull(stock, "verify");
        Long incomplete = longOrNull(stock, "incomplete");
        Long unassigned = longOrNull(stock, "unassigned");
        Long unpostedExpense = longOrNull(stock, "unpostedExpenseCents");

        String health = healthFin(overdueDueCount, reimbursements, incomplete, unassigned);
        if (HEALTH_GREEN.equals(health) && (receivable == null || payable == null || soonPayable == null)) {
            health = HEALTH_UNKNOWN;
        }
        String summary = summarizeFin(period.reportType(), received, paid, net,
                overdueDueCount, overdueDueCents, reimbursements, unassigned);

        List<Map<String, Object>> highlights = List.of(
                moneyMetric("received", "已收款", received, formatMoneyDelta(received, longOrNull(prv, "receivedCents")), "", "green", null),
                moneyMetric("paid", "已付款", paid, formatMoneyDelta(paid, longOrNull(prv, "paidCents")), "", "", null),
                moneyMetric("net", "收支净额", net, formatMoneyDelta(net, prevNet),
                        (overdueDueCount != null && overdueDueCount > 0) ? "逾期待收 " + overdueDueCount + " 笔" : "",
                        overdueDueCount != null && overdueDueCount > 0 ? "red" : "brand", null)
        );

        var dueMetric = moneyMetric("dueReceipt", "到期待收", dueReceipt, "",
                overdueDueCount == null ? "" : "其中逾期 " + overdueDueCount + " 笔",
                overdueDueCount != null && overdueDueCount > 0 ? "red" : "", overdueDueCount);
        dueMetric.put("overdueCentsExact", overdueDueCents == null ? null : overdueDueCents.toString());
        dueMetric.put("overdueCount", overdueDueCount);
        List<Map<String, Object>> metrics = List.of(
                moneyMetric("received", "已登记收款", received, formatMoneyDelta(received, longOrNull(prv, "receivedCents")), "", "green", null),
                moneyMetric("paid", "已登记付款", paid, formatMoneyDelta(paid, longOrNull(prv, "paidCents")), "", "", null),
                moneyMetric("net", "收支净额", net, formatMoneyDelta(net, prevNet), "", "brand", null),
                moneyMetric("clientRefund", "客户退款", clientRefund, "", "", "", null),
                moneyMetric("expenseRefund", "支出退回", expenseRefund, "", "", "", null),
                moneyMetric("receivable", "待收余额", receivable, "", receivable == null ? "含待核实期次" : "截至统计日", "", null),
                dueMetric,
                moneyMetric("payable", "待付余额", payable, "", payable == null ? "历史金额待核实" : "截至统计日", "", null),
                moneyMetric("soonPayable", "近期需付(7天)", soonPayable, "", "", "amber", null),
                moneyMetric("unpostedExpense", "待挂账费用", unpostedExpense, "", "当前存量", "", null),
                countMetric("verify", "待核实收款", verify, "笔", "", "", ""),
                countMetric("reimbursements", "待报销", reimbursements, "笔", "", "", reimbursements != null && reimbursements > 0 ? "amber" : ""),
                countMetric("incomplete", "资料待完善", incomplete, "笔", "", "", incomplete != null && incomplete > 0 ? "amber" : ""),
                countMetric("unassigned", "待补归属流水", unassigned, "笔", "", "", unassigned != null && unassigned > 0 ? "amber" : "")
        );

        List<Map<String, Object>> alerts = new ArrayList<>();
        if (overdueDueCount != null && overdueDueCount > 0) {
            alerts.add(alert("overdueDue", "RED", "逾期待收 " + formatMoney(overdueDueCents) + "（" + overdueDueCount + " 笔）",
                    "请及时核实或发起催收", "/pages/admin/finance-desk/index?view=flows&tab=receivables"));
        }
        if (unassigned != null && unassigned > 0) {
            alerts.add(alert("unassigned", "AMBER", "待补归属流水 " + unassigned + " 笔",
                    "未归属公司/项目账本，影响经营核算", "/pages/admin/finance-desk/index?view=flows&tab=ledger"));
        }
        if (reimbursements != null && reimbursements > 0) {
            alerts.add(alert("reimbursements", "AMBER", "待报销 " + reimbursements + " 笔",
                    "员工垫付尚未结清", "/pages/admin/finance-desk/index?view=flows&tab=payables"));
        }

        List<Map<String, Object>> sections = new ArrayList<>();
        sections.add(section("cashSummary", "收支构成与待办核对", "table", "已核实资金净口径（不含内部转账）", List.of(
                tableRow("received", "已登记收款", formatMoney(received), ""),
                tableRow("expenseRefund", "支出退回", formatMoney(expenseRefund), ""),
                tableRow("paid", "已登记付款", formatMoney(paid), ""),
                tableRow("clientRefund", "客户退款", formatMoney(clientRefund), ""),
                tableRow("net", "收支净额", formatMoney(net), "")
        )));
        if ("MONTHLY".equals(period.reportType())) {
            appendMonthlyFinanceAnalytics(orgId, period.periodKey(), sections);
        }

        String cutoffNote = "口径：北京时间 " + period.startDate() + " ～ " + period.endDateExclusive()
                + "（不含末日）· 净收支不含内部转账。应收、应付截至 " + period.asOf() + "，资料、挂账和归属按生成时存量";
        String sig = sourceSignature(LINE_FIN, period, metrics, alerts, sections);
        return new AggregatedReport(LINE_FIN, period, health, SUMMARY_SOURCE_TEMPLATE, summary,
                cutoffNote, highlights, metrics, alerts, sections, Map.of(), sig);
    }

    private Map<String, Object> finPeriodCash(long orgId, WorkReportPeriod p) {
        String sql = """
                WITH cfg AS (SELECT ?::bigint org, ?::date begin_date, ?::date end_date)
                SELECT
                  (SELECT COALESCE(sum(r.amount_cents),0) FROM fr_fin_receipt r
                      WHERE r.company_id=(SELECT org FROM cfg) AND NOT r.deleted AND r.status='已登记' AND %s
                        AND r.received_date>=(SELECT begin_date FROM cfg) AND r.received_date<(SELECT end_date FROM cfg)) AS received_cents,
                  (SELECT COALESCE(sum(m.amount_cents),0) FROM fr_fin_payment m
                      WHERE m.company_id=(SELECT org FROM cfg) AND NOT m.deleted AND m.status='已核实' AND m.funding_type='COMPANY' AND %s
                        AND m.pay_date>=(SELECT begin_date FROM cfg) AND m.pay_date<(SELECT end_date FROM cfg)) AS paid_cents,
                  (SELECT COALESCE(sum(f.amount_cents),0) FROM fr_fin_refund f
                      WHERE f.company_id=(SELECT org FROM cfg) AND NOT f.deleted AND f.status='已核实' AND f.replaced_by_id IS NULL
                        AND f.refund_direction='client'
                        AND f.date>=(SELECT begin_date FROM cfg) AND f.date<(SELECT end_date FROM cfg)) AS client_refund_cents,
                  (SELECT COALESCE(sum(f.amount_cents),0) FROM fr_fin_refund f
                      WHERE f.company_id=(SELECT org FROM cfg) AND NOT f.deleted AND f.status='已核实' AND f.replaced_by_id IS NULL
                        AND f.refund_direction='expense' AND f.funding_type='COMPANY'
                        AND f.date>=(SELECT begin_date FROM cfg) AND f.date<(SELECT end_date FROM cfg)) AS expense_refund_cents
                """.formatted(EXTERNAL_RECEIPT, EXTERNAL_PAYMENT);
        Map<String, Object> row = jdbc.queryForMap(sql, orgId, p.startDate(), p.endDateExclusive());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("receivedCents", toLong(row.get("received_cents")));
        out.put("paidCents", toLong(row.get("paid_cents")));
        out.put("clientRefundCents", toLong(row.get("client_refund_cents")));
        out.put("expenseRefundCents", toLong(row.get("expense_refund_cents")));
        return out;
    }

    private Map<String, Object> finCurrentStock(long orgId, LocalDate today) {
        String sql = """
                WITH cfg AS (SELECT ?::bigint org, ?::date today),
                debts AS (
                  SELECT due_date AS date, CASE WHEN collected_cents IS NOT NULL
                    THEN GREATEST(0,amount_cents-collected_cents) END AS amount
                  FROM (%s) receivables
                ),
                obligations AS (%s),
                originals AS (%s)
                SELECT
                  (SELECT CASE WHEN count(*)=count(amount) THEN COALESCE(sum(amount),0) END FROM debts) AS receivable_cents,
                  (SELECT COALESCE(sum(amount),0) FROM debts WHERE amount>0 AND date<=(SELECT today FROM cfg)) AS due_receipt_cents,
                  (SELECT count(*) FROM debts WHERE amount>0 AND date<(SELECT today FROM cfg)) AS overdue_due_count,
                  (SELECT COALESCE(sum(amount),0) FROM debts WHERE amount>0 AND date<(SELECT today FROM cfg)) AS overdue_due_cents,
                  (SELECT CASE WHEN count(*)=count(due) THEN COALESCE(sum(due) FILTER (WHERE due>0),0) END FROM obligations) AS payable_cents,
                  (SELECT CASE WHEN count(*)=count(o.due) THEN COALESCE(sum(o.due) FILTER (WHERE o.due>0),0) END
                     FROM obligations o JOIN fr_fin_payable q ON q.id=o.id AND q.company_id=(SELECT org FROM cfg)
                     WHERE %s IS NULL AND o.due_date<=(SELECT today+6 FROM cfg)) AS soon_payable_cents,
                  (SELECT count(*) FROM obligations WHERE due>0 AND source_type='reimbursement') AS reimbursements,
                  (SELECT COALESCE(sum(e.amount_cents),0) FROM fr_eng_expense e
                      WHERE e.company_id=(SELECT org FROM cfg) AND e.status='REGISTERED' AND e.payable_id IS NULL) AS unposted_expense_cents,
                  (SELECT count(*) FROM fr_sale_collection_declaration d
                      WHERE d.company_id=(SELECT org FROM cfg) AND d.status='PENDING') AS verify_count,
                  (SELECT count(*) FROM originals o LEFT JOIN fr_fin_receipt r ON o.type='RECEIPT'
                      AND r.company_id=(SELECT org FROM cfg) AND r.id=o.receipt_id
                      WHERE o.voucher_file_id IS NULL OR
                        (COALESCE(r.method,'bank')<>'cash' AND NULLIF(trim(o.transaction_no),'') IS NULL)) AS incomplete_count,
                  (SELECT count(*) FROM originals WHERE group_type='UNASSIGNED') AS unassigned_count
                """.formatted(PerfOperatingService.RECEIPT_BALANCES, PerfOperatingService.PAYMENT_BALANCES,
                CashAttributionSql.CASH + "SELECT * FROM cash", MATERIAL_REVIEW_ID);
        Map<String, Object> row = jdbc.queryForMap(sql, orgId, today, orgId, today, orgId, today,
                orgId, today, today.plusDays(1), today);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("receivableCents", toLong(row.get("receivable_cents")));
        out.put("dueReceiptCents", toLong(row.get("due_receipt_cents")));
        out.put("overdueDueCount", toLong(row.get("overdue_due_count")));
        out.put("overdueDueCents", toLong(row.get("overdue_due_cents")));
        out.put("payableCents", toLong(row.get("payable_cents")));
        out.put("soonPayableCents", toLong(row.get("soon_payable_cents")));
        out.put("reimbursements", toLong(row.get("reimbursements")));
        out.put("unpostedExpenseCents", toLong(row.get("unposted_expense_cents")));
        out.put("verify", toLong(row.get("verify_count")));
        out.put("incomplete", toLong(row.get("incomplete_count")));
        out.put("unassigned", toLong(row.get("unassigned_count")));
        return out;
    }

    @SuppressWarnings("unchecked")
    private void appendMonthlyFinanceAnalytics(long orgId, String periodMonth, List<Map<String, Object>> sections) {
        PostSnapshot synthetic = new PostSnapshot(0L, 0L, orgId, "store", "boss", null, true, Set.of());
        Map<String, Object> analytics = operating.analytics(synthetic, periodMonth);
        Object trendObj = analytics.get("trend");
        if (trendObj instanceof List<?> trendList && !trendList.isEmpty()) {
            long maxVal = 1L;
            for (Object item : trendList) {
                if (item instanceof Map<?, ?> m) {
                    maxVal = Math.max(maxVal, Math.abs(toLongOrZero(m.get("incomeCents"))));
                    maxVal = Math.max(maxVal, Math.abs(toLongOrZero(m.get("paidCents"))));
                }
            }
            List<Map<String, Object>> rows = new ArrayList<>();
            for (Object item : trendList) {
                if (!(item instanceof Map<?, ?> m)) continue;
                String p = String.valueOf(m.get("period"));
                long inc = toLongOrZero(m.get("incomeCents"));
                long paid = toLongOrZero(m.get("paidCents"));
                Map<String, Object> r = new LinkedHashMap<>();
                r.put("key", p);
                r.put("label", p.length() >= 7 ? p.substring(5, 7) + "月" : p);
                r.put("incomeWidth", maxVal == 0 ? 0 : (int) Math.min(100, Math.round(Math.abs(inc) * 100.0 / maxVal)));
                r.put("paidWidth", maxVal == 0 ? 0 : (int) Math.min(100, Math.round(Math.abs(paid) * 100.0 / maxVal)));
                r.put("incomeText", "收 " + formatMoney(inc));
                r.put("paidText", "支 " + formatMoney(paid));
                rows.add(r);
            }
            sections.add(section("trend6m", "近 6 个月收支趋势", "bars", "复用经营分析同源口径", rows));
        }
        appendAging(sections, "aging", "应收账龄分布", analytics.get("receivableAging"));
        var totals = (Map<String, Object>) analytics.get("totals");
        boolean pending = toLongOrZero(totals.get("payableHistoryUnverifiedCount")) > 0;
        appendAging(sections, "payableAging", "应付账龄分布", pending ? null : analytics.get("payableAging"));
    }

    @SuppressWarnings("unchecked")
    private static void appendAging(List<Map<String, Object>> sections, String key, String title, Object buckets) {
        if (!(buckets instanceof Map<?, ?> aging)) {
            sections.add(section(key, title, "table", "历史期次待核实，暂不展示合计", List.of()));
            return;
        }
        Map<String, Long> a = (Map<String, Long>) aging;
        sections.add(section(key, title, "table", "截至统计日", List.of(
                tableRow("notDue", "未到期", formatMoney(a.get("notDue")), ""),
                tableRow("d1_30", "逾期 1-30 天", formatMoney(a.get("d1_30")), ""),
                tableRow("d31_60", "逾期 31-60 天", formatMoney(a.get("d31_60")), ""),
                tableRow("d61_90", "逾期 61-90 天", formatMoney(a.get("d61_90")), ""),
                tableRow("d90Plus", "逾期超过 90 天", formatMoney(a.get("d90Plus")), ""),
                tableRow("undated", "未约定到期日", formatMoney(a.get("undated")), "")
        )));
    }

    // ===================== 构造辅助方法 =====================

    private static Map<String, Object> countMetric(String key, String label, Long total, String unit,
                                                   String deltaText, String caption, String tone) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("key", key);
        m.put("label", label);
        m.put("known", total != null);
        m.put("total", total);
        m.put("centsExact", total != null ? "0" : null);
        m.put("unit", unit);
        m.put("deltaText", deltaText == null ? "" : deltaText);
        m.put("caption", caption == null ? "" : caption);
        if (tone != null && !tone.isEmpty()) m.put("tone", tone);
        return m;
    }

    private static Map<String, Object> moneyMetric(String key, String label, Long cents,
                                                   String deltaText, String caption, String tone, Long total) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("key", key);
        m.put("label", label);
        m.put("known", cents != null);
        m.put("total", total);
        m.put("centsExact", cents != null ? String.valueOf(cents) : null);
        m.put("unit", "元");
        m.put("deltaText", deltaText == null ? "" : deltaText);
        m.put("caption", caption == null ? "" : caption);
        if (tone != null && !tone.isEmpty()) m.put("tone", tone);
        return m;
    }

    private static Map<String, Object> section(String key, String title, String kind, String note,
                                               List<Map<String, Object>> rows) {
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("key", key);
        s.put("title", title);
        s.put("kind", kind);
        s.put("note", note == null ? "" : note);
        s.put("rows", rows == null ? List.of() : rows);
        return s;
    }

    private static Map<String, Object> funnelRow(String key, String label, Long value, Long base) {
        int width = 0;
        String rate = "";
        if (value != null && base != null && base > 0) {
            BigDecimal pct = BigDecimal.valueOf(value).multiply(BigDecimal.valueOf(100))
                    .divide(BigDecimal.valueOf(base), 1, RoundingMode.HALF_UP);
            width = (int) Math.max(value > 0 ? 4 : 0, Math.min(100, pct.longValue()));
            rate = pct.stripTrailingZeros().toPlainString() + "%";
        }
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("key", key);
        r.put("label", label);
        r.put("value", value == null ? "—" : String.valueOf(value));
        r.put("width", width);
        r.put("rate", rate);
        return r;
    }

    private static Map<String, Object> tableRow(String key, String label, String value, String secondary) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("key", key);
        r.put("label", label);
        r.put("value", value == null ? "—" : value);
        r.put("secondary", secondary == null ? "" : secondary);
        return r;
    }

    private static Map<String, Object> gridRow(String key, String label, Long value) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("key", key);
        r.put("label", label);
        r.put("value", value == null ? "—" : String.valueOf(value));
        return r;
    }

    private static Map<String, Object> alert(String id, String severity, String title, String subtitle, String targetUrl) {
        Map<String, Object> a = new LinkedHashMap<>();
        a.put("sourceId", id);
        a.put("severity", severity);
        a.put("title", title);
        a.put("subtitle", subtitle);
        a.put("targetUrl", targetUrl);
        return a;
    }

    private static String ratioText(Long actual, Long goal) {
        if (actual == null || goal == null || goal <= 0) return "";
        return BigDecimal.valueOf(actual).multiply(BigDecimal.valueOf(100))
                .divide(BigDecimal.valueOf(goal), 1, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString() + "%";
    }

    private static Long longOrNull(Map<String, Object> map, String key) {
        Object v = map.get(key);
        return v == null ? null : toLong(v);
    }

    private static Long toLong(Object v) {
        if (v == null) return null;
        if (v instanceof Number n) return n.longValue();
        try {
            return Long.parseLong(String.valueOf(v));
        } catch (NumberFormatException ex) {
            return null;
        }
    }

    private static long toLongOrZero(Object v) {
        Long l = toLong(v);
        return l == null ? 0L : l;
    }
}
