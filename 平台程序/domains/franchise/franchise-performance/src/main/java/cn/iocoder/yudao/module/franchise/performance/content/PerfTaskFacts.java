package cn.iocoder.yudao.module.franchise.performance.content;

import org.springframework.jdbc.core.JdbcTemplate;

import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;

/** Explicitly issued metrics reuse traceable business facts instead of the current customer owner. */
final class PerfTaskFacts {
    record Source(String id, String label, String unit, String department, String note, String key, String query) {}

    private static final String CFG = """
            WITH cfg AS (SELECT ?::bigint org, ?::date begin_date, ?::date end_date,
                               (now() AT TIME ZONE 'Asia/Shanghai')::date today)
            """;
    private static final List<Source> SOURCES = List.of(
            new Source("auto:customerRegistrations", "新增客户", "人", "business", "按客户登记日及原登记人统计。", "perf-new-customer", """
                    SELECT c.id, e.actor_user_id member, (c.create_time AT TIME ZONE 'Asia/Shanghai')::date fact_on, false pending
                    FROM cfg JOIN fr_customer c ON c.company_id=cfg.org
                    JOIN pf_command_event e ON e.org_id=c.company_id AND e.domain='franchise'
                      AND e.aggregate_type='customer' AND e.aggregate_id=c.id AND e.revision=1 AND e.command='customer-create'
                    WHERE (c.create_time AT TIME ZONE 'Asia/Shanghai')::date >= cfg.begin_date
                      AND (c.create_time AT TIME ZONE 'Asia/Shanghai')::date < cfg.end_date
                    """),
            new Source("auto:confirmedInvitations", "确认邀约到店", "人", "business", "客户已确认、已约时间并完成邀约才计；不是实际到店。", "perf-confirmed-invite", """
                    SELECT w.customer_id id, first_confirmation.actor_user_id member, s.occurred_on fact_on, false pending
                    FROM cfg JOIN fr_customer_workflow_step s ON s.company_id=cfg.org
                    JOIN fr_customer_workflow w ON w.id=s.workflow_id AND w.company_id=s.company_id
                    JOIN fr_customer c ON c.id=w.customer_id AND c.company_id=w.company_id
                    JOIN LATERAL (
                      SELECT e.actor_user_id FROM fr_customer_workflow_event e
                      WHERE e.company_id=s.company_id AND e.workflow_id=s.workflow_id AND e.step_code=s.step_code
                        AND e.action='COMPLETE' AND e.fields->>'invitationResult'='CONFIRMED'
                        AND btrim(coalesce(e.fields->>'appointmentAt',''))<>''
                      ORDER BY e.revision LIMIT 1
                    ) first_confirmation ON true
                    WHERE s.step_code='INVITATION' AND s.status='COMPLETED'
                      AND s.fields->>'invitationResult'='CONFIRMED' AND btrim(coalesce(s.fields->>'appointmentAt',''))<>''
                      AND s.occurred_on>=cfg.begin_date AND s.occurred_on<cfg.end_date
                    """),
            new Source("auto:actualVisits", "实际到店", "人", "business", "按实际接待日与原接待人，同人同客户当月去重。", "perf-actual-visit",
                    "SELECT c.id,v.member,max(v.fact_on) fact_on,false pending FROM (" + HomeTeamService.ACTUAL_VISITS
                            + ") v JOIN fr_customer c ON c.company_id=v.company_id AND c.id=v.customer_id GROUP BY c.id,v.member"),
            new Source("auto:signedContracts", "新增合同签约", "单", "business", "按正式合同签约日及原归属统计，作废草稿不计。", "perf-signed-contract", """
                    SELECT s.id,s.author_user_id member,s.signed_date fact_on,false pending
                    FROM cfg JOIN fr_sale_contract s ON s.company_id=cfg.org
                    WHERE s.status='SIGNED' AND NOT s.deleted AND s.signed_date>=cfg.begin_date AND s.signed_date<cfg.end_date
                    """),
            new Source("auto:verifiedVideoPublications", "已核视频发布", "条", "business", "本店已登记且可核实的原视频；未核记录不计完成，也不作零。", "perf-verified-publication",
                    "SELECT id,member,date fact_on,video IS NULL pending FROM (" + HomeMetricsService.OWNER_PUBLICATION_FACTS
                            + ") p WHERE video IS DISTINCT FROM false"),
            new Source("auto:baselineCompletedNodes", "完成计划节点", "个", "engineering", "按原计划到期月份、节点原经办和有效完工记录统计。", "perf-baseline-node", """
                    SELECT n.id,n.responsible_user_id member,coalesce(n.baseline_end_date,n.end_date) fact_on,false pending
                    FROM cfg JOIN fr_eng_plan_node n ON n.company_id=cfg.org
                    JOIN fr_eng_project p ON p.id=n.project_id AND p.company_id=n.company_id
                    WHERE n.status='DONE' AND n.completed_at<=cfg.today
                      AND coalesce(n.baseline_end_date,n.end_date)>=cfg.begin_date
                      AND coalesce(n.baseline_end_date,n.end_date)<cfg.end_date
                    """));

    private PerfTaskFacts() {}
    static List<Source> catalog() { return SOURCES; }
    static Source definition(String id) { return SOURCES.stream().filter(s -> s.id().equals(id)).findFirst().orElse(null); }
    static boolean boundKey(String sourceKey) {
        return sourceKey != null && SOURCES.stream().anyMatch(s -> sourceKey.startsWith(s.key() + ":"));
    }

    static List<PerfMetrics.SourceRow> load(JdbcTemplate jdbc, long org, String period, Source source) {
        LocalDate start = YearMonth.parse(period).atDay(1);
        return jdbc.query(CFG + """
                SELECT id::text,member,max(fact_on) fact_on,bool_or(pending) pending
                FROM (
                """ + source.query() + """
                ) proved WHERE member IS NOT NULL AND member>0 AND fact_on IS NOT NULL
                GROUP BY id,member ORDER BY id,member
                """, (rs, index) -> {
                    long user = rs.getLong("member");
                    boolean pending = rs.getBoolean("pending");
                    String key = source.key() + ":" + user + ":" + rs.getString("id");
                    return new PerfMetrics.SourceRow(key, source.id(), pending ? 0L : 100L,
                            user, rs.getObject("fact_on", LocalDate.class), key, pending);
                }, org, start, start.plusMonths(1));
    }
}
