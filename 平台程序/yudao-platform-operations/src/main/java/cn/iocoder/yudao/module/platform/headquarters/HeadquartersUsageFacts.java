package cn.iocoder.yudao.module.platform.headquarters;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Set;

/**
 * HQ-01: observed service facts, not a second task/budget ledger.
 * No HTTP endpoint here. Call only after HeadquartersReadGuard.require() and
 * authorized store selection. Every source is additionally joined to the
 * current tenant's active store set; remote/event rows also match tenant_id.
 * Absence of an observed fact is not proof of zero historical usage.
 */
final class HeadquartersUsageFacts {
    static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");

    /** Composable read-only CTE; callers define hq_stores(id) with explicit tenant ownership. */
    static final String FACTS = """
        usage_facts AS (
          SELECT t.company_id AS company_id,
                 CASE WHEN t.kind='copy' THEN 'AI_COPY' ELSE 'AI_VIDEO' END AS service_code,
                 t.create_time AS occurred_at, t.status='SUCCEEDED' AS successful
            FROM fr_content_task t JOIN hq_stores s ON s.id=t.company_id
           WHERE t.kind IN ('ai_video','digital','copy')
             AND (t.provider IS NULL OR t.provider<>'fake')
             AND t.input_snapshot->>'_contentProviderMode' IS DISTINCT FROM 'FAKE'
             AND t.create_time>=:fromAt AND t.create_time<:untilAt
             AND NOT EXISTS (
                 SELECT 1 FROM fr_content_provider_call a
                  WHERE a.company_id=t.company_id AND a.task_id=t.id AND a.provider='fake'
             )
          UNION ALL
          SELECT b.org_id, 'QUICK_BUDGET', b.updated_at, TRUE
            FROM fr_design_remote_command b JOIN hq_stores s ON s.id=b.org_id
           WHERE b.tenant_id=:tenant
             AND b.operation IN ('FLOW_BUDGET','CREATE_BUDGET_ESTIMATE')
             AND b.state='SUCCEEDED' AND b.audited
             AND b.receipt_id IS NOT NULL AND b.response_json IS NOT NULL
             AND b.job_id IS NULL
             AND b.updated_at>=:fromAt AND b.updated_at<:untilAt
          UNION ALL
          SELECT e.org_id, 'INSPIRATION', e.occurred_at, TRUE
            FROM fr_platform_service_usage_event e JOIN hq_stores s ON s.id=e.org_id
           WHERE e.tenant_id=:tenant
             AND e.service_code='INSPIRATION' AND e.event_type='CASE_DETAIL'
             AND e.occurred_at>=:fromAt AND e.occurred_at<:untilAt
        )
        """;

    record Count(String companyId, String serviceCode, long observedUses, long successfulUses,
                 OffsetDateTime lastUsedAt) {}

    private final NamedParameterJdbcTemplate jdbc;

    HeadquartersUsageFacts(JdbcTemplate jdbc) { this.jdbc = new NamedParameterJdbcTemplate(jdbc); }

    /**
     * Inclusive business dates. Successes for AI are the current successful
     * outcomes of tasks accepted in this interval, not tasks completed in it.
     * Budget completion comes from the terminal audited no-job receipt;
     * those command rows are never updated by job settlement/recovery.
     */
    List<Count> aggregate(HeadquartersReadGuard.Actor actor, Set<Long> companyIds,
                          LocalDate from, LocalDate through) {
        if (actor == null || actor.tenantId() <= 0 || !"hq-admin".equals(actor.roleCode())
                || companyIds == null || from == null || through == null
                || from.isAfter(through) || ChronoUnit.DAYS.between(from, through)>366
                || companyIds.stream().anyMatch(id -> id == null || id <= 0)) {
            throw new IllegalArgumentException("Invalid headquarters usage scope");
        }
        if (companyIds.isEmpty()) return List.of();
        var parameters = new MapSqlParameterSource()
                .addValue("tenant", actor.tenantId())
                .addValue("companies", companyIds)
                .addValue("fromAt", from.atStartOfDay(BUSINESS_ZONE).toOffsetDateTime())
                .addValue("untilAt", through.plusDays(1).atStartOfDay(BUSINESS_ZONE).toOffsetDateTime());
        return jdbc.query("""
                WITH hq_stores AS (
                  SELECT d.id FROM system_dept d
                    JOIN pf_org_unit o ON o.dept_id=d.id AND o.org_id=d.id AND o.kind='ORG'
                   WHERE d.tenant_id=:tenant AND d.status=0 AND d.deleted=0
                     AND o.status='ACTIVE' AND o.org_type='store'
                     AND d.id IN (:companies)
                ),
                """ + FACTS + """
                SELECT company_id::text AS company_id, service_code, count(*) AS observed_uses,
                       count(*) FILTER (WHERE successful) AS successful_uses,
                       max(occurred_at) AS last_used_at
                  FROM usage_facts GROUP BY company_id,service_code
                 ORDER BY company_id,service_code
                """, parameters, (rs, n) -> new Count(rs.getString("company_id"), rs.getString("service_code"),
                rs.getLong("observed_uses"), rs.getLong("successful_uses"),
                rs.getObject("last_used_at", OffsetDateTime.class)));
    }
}
