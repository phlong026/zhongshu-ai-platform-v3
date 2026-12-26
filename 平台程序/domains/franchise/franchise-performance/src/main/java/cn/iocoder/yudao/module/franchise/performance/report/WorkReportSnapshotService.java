package cn.iocoder.yudao.module.franchise.performance.report;

import cn.hutool.core.util.IdUtil;
import cn.hutool.core.util.StrUtil;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static cn.iocoder.yudao.module.franchise.performance.report.WorkReportEngine.*;

/**
 * 工作报告快照落库、幂等版本递增、推送与已读回执服务（BE-06 / BE-07）。
 * 越权 / 跨组织一律抛出 HTTP 403，不泄露报告是否存在。
 */
@Service
public class WorkReportSnapshotService {

    private static final ZoneOffset SHANGHAI_OFFSET = ZoneOffset.ofHours(8);

    private final JdbcTemplate jdbc;
    private final WorkReportAggregator aggregator;

    public WorkReportSnapshotService(JdbcTemplate jdbc, WorkReportAggregator aggregator) {
        this.jdbc = jdbc;
        this.aggregator = aggregator;
    }

    // ===================== 生成与幂等版本控制（BE-06） =====================

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> generateSnapshot(long tenantId, long orgId, String line,
                                                String reportType, String periodKey) {
        if (!validLine(line)) throw new IllegalArgumentException("无效报告线: " + line);
        WorkReportPeriod period = WorkReportPeriod.resolve(reportType, periodKey, WorkReportPeriod.today());
        String lockKey = "fr-work-report:" + tenantId + ":" + orgId + ":" + line + ":" + period.reportType() + ":" + period.periodKey();
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", Object.class, lockKey);

        WorkReportAggregator.AggregatedReport agg = aggregator.aggregateOrg(orgId, line, period);
        List<Map<String, Object>> latestRows = jdbc.queryForList("""
                SELECT id, version, source_signature, status
                FROM fr_work_report_snapshot
                WHERE tenant_id=? AND company_id=? AND line=? AND report_type=? AND period_key=?
                  AND scope_type='ORG' AND is_latest=TRUE
                LIMIT 1
                """, tenantId, orgId, line, period.reportType(), period.periodKey());

        if (!latestRows.isEmpty()) {
            Map<String, Object> latest = latestRows.get(0);
            if (agg.sourceSignature().equals(String.valueOf(latest.get("source_signature")))) {
                long existingId = ((Number) latest.get("id")).longValue();
                int version = ((Number) latest.get("version")).intValue();
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("id", String.valueOf(existingId));
                out.put("version", version);
                out.put("replayed", true);
                out.put("status", latest.get("status"));
                return out;
            }
        }

        Long supersedesId = latestRows.isEmpty() ? null : ((Number) latestRows.get(0).get("id")).longValue();
        int nextVersion = latestRows.isEmpty() ? 1 : ((Number) latestRows.get(0).get("version")).intValue() + 1;
        if (supersedesId != null) {
            jdbc.update("UPDATE fr_work_report_snapshot SET is_latest=FALSE WHERE id=?", supersedesId);
        }

        StaffOwner owner = findRoleOwner(tenantId, orgId, leadRoleForLine(line));
        long id = IdUtil.getSnowflakeNextId();
        OffsetDateTime generatedAt = OffsetDateTime.now(SHANGHAI_OFFSET);
        Map<String, Object> metricsPayload = new LinkedHashMap<>();
        metricsPayload.put("highlights", agg.highlights());
        metricsPayload.put("metrics", agg.metrics());
        metricsPayload.put("cutoffNote", agg.cutoffNote());

        jdbc.update("""
                INSERT INTO fr_work_report_snapshot (
                  id, tenant_id, company_id, line, report_type, period_key,
                  start_date, end_date_excl, as_of, scope_type, scope_user_id,
                  health_status, summary_source, summary_text,
                  metrics_json, alerts_json, sections_json, delta_json,
                  source_signature, version, supersedes_id, is_latest, status,
                  owner_user_id, owner_name, generated_at, created_at
                ) VALUES (
                  ?,?,?,?,?,?,
                  ?,?,?,'ORG',NULL,
                  ?,?,?,
                  CAST(? AS jsonb),CAST(? AS jsonb),CAST(? AS jsonb),CAST(? AS jsonb),
                  ?,?,?,TRUE,'GENERATED',
                  ?,?,?,now()
                )
                """,
                id, tenantId, orgId, line, period.reportType(), period.periodKey(),
                period.startDate(), period.endDateExclusive(), period.asOf(),
                agg.healthStatus(), agg.summarySource(), agg.summaryText(),
                JsonUtils.toJsonString(metricsPayload),
                JsonUtils.toJsonString(agg.alerts()),
                JsonUtils.toJsonString(agg.sections()),
                JsonUtils.toJsonString(agg.delta()),
                agg.sourceSignature(), nextVersion, supersedesId,
                owner == null ? null : owner.userId(),
                owner == null ? null : owner.name(),
                generatedAt
        );

        recordLineDeliveries(tenantId, orgId, id, line, period.reportType(), period.periodKey(), generatedAt);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", String.valueOf(id));
        out.put("version", nextVersion);
        out.put("replayed", false);
        out.put("status", "GENERATED");
        return out;
    }

    /** A later staff change must not expand a monthly batch already sent to its original recipients. */
    @Transactional(rollbackFor = Exception.class)
    public void repairMissingMonthlyBossDigest(long tenantId, long orgId, String periodKey) {
        String batchKey = orgId + ":MONTHLY:" + periodKey + ":BOSS";
        Boolean delivered = jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM fr_work_report_delivery
                    WHERE tenant_id=? AND company_id=? AND batch_key=?
                      AND channel='WORKBENCH' AND delivery_status='SENT')
                """, Boolean.class, tenantId, orgId, batchKey);
        if (!Boolean.TRUE.equals(delivered)) {
            deliverBossDigest(tenantId, orgId, "MONTHLY", periodKey);
        }
    }

    /** 老板三线合稿推送：同一 (org, reportType, periodKey) 仅产生 1 个 BOSS 批次键，避免重复提醒。 */
    @Transactional(rollbackFor = Exception.class)
    public int deliverBossDigest(long tenantId, long orgId, String reportType, String periodKey) {
        WorkReportPeriod period = WorkReportPeriod.resolve(reportType, periodKey, WorkReportPeriod.today());
        Integer ready = jdbc.queryForObject("""
                SELECT count(DISTINCT line) FROM fr_work_report_snapshot
                WHERE tenant_id=? AND company_id=? AND report_type=? AND period_key=?
                  AND scope_type='ORG' AND is_latest=TRUE
                """, Integer.class, tenantId, orgId, period.reportType(), period.periodKey());
        if (ready == null || ready != LINES.size()) return 0;
        List<StaffOwner> bosses = findUsersByRoles(tenantId, orgId, List.of(FranchiseRoles.BOSS, FranchiseRoles.OWNER));
        if (bosses.isEmpty()) return 0;
        String batchKey = orgId + ":" + period.reportType() + ":" + period.periodKey() + ":BOSS";
        OffsetDateTime now = OffsetDateTime.now(SHANGHAI_OFFSET);
        int inserted = 0;
        for (StaffOwner boss : bosses) {
            inserted += jdbc.update("""
                    INSERT INTO fr_work_report_delivery (
                      id, tenant_id, company_id, report_id, batch_key, report_type, period_key,
                      receiver_user_id, receiver_role, channel, delivery_status, delivered_at, created_at
                    ) VALUES (?,?,?,NULL,?,?,?,?,?,'WORKBENCH','SENT',?,now())
                    ON CONFLICT (batch_key, receiver_user_id, channel) DO NOTHING
                    """,
                    IdUtil.getSnowflakeNextId(), tenantId, orgId, batchKey,
                    period.reportType(), period.periodKey(), boss.userId(), boss.roleCode(), now);
            // 微信订阅消息在未配置模板时优雅记为 SKIPPED，不阻塞工作台推送
            jdbc.update("""
                    INSERT INTO fr_work_report_delivery (
                      id, tenant_id, company_id, report_id, batch_key, report_type, period_key,
                      receiver_user_id, receiver_role, channel, delivery_status, fail_reason, created_at
                    ) VALUES (?,?,?,NULL,?,?,?,?,?,'SUBSCRIBE_MSG','SKIPPED','订阅消息模板未配置',now())
                    ON CONFLICT (batch_key, receiver_user_id, channel) DO NOTHING
                    """,
                    IdUtil.getSnowflakeNextId(), tenantId, orgId, batchKey,
                    period.reportType(), period.periodKey(), boss.userId(), boss.roleCode());
        }
        return inserted;
    }

    // ===================== 查询接口（BE-07） =====================

    public Map<String, Object> card(PostSnapshot post, String line, String reportType, String periodKey) {
        if (!canReadLine(post, line)) {
            throw new ServiceException(403, "当前岗位无权查看该板块工作报告");
        }
        WorkReportPeriod period = WorkReportPeriod.resolve(reportType, periodKey, WorkReportPeriod.today());
        long tenantId = requireTenant(post);

        if (isPersonalOnly(post, line)) {
            WorkReportAggregator.AggregatedReport live = aggregator.aggregatePersonal(post, line, period);
            return cardViewFromLive(live, "LIVE_PERSONAL", null);
        }

        SnapshotRow snap = findLatestSnapshot(tenantId, post.orgId(), line, period.reportType(), period.periodKey());
        if (snap != null) {
            boolean showReceipt = isLineLead(post, line) || FranchiseRoles.isBoss(post);
            return cardViewFromSnapshot(snap, showReceipt ? findBossReadReceipt(post.orgId(), snap.id()) : null, showReceipt);
        }

        // 尚未到定时出报时间或无历史快照时，返回实时预览并显式标注 LIVE 模式
        WorkReportAggregator.AggregatedReport live = aggregator.aggregateOrg(post.orgId(), line, period);
        return cardViewFromLive(live, "LIVE", null);
    }

    public Map<String, Object> overview(PostSnapshot post, String reportType, String periodKey) {
        if (!canReadOverview(post)) {
            throw new ServiceException(403, "仅门店老板/负责人可查看三线汇总经营报告");
        }
        WorkReportPeriod period = WorkReportPeriod.resolve(reportType, periodKey, WorkReportPeriod.today());
        long tenantId = requireTenant(post);

        List<Map<String, Object>> lineCards = new ArrayList<>();
        OffsetDateTime latestMerged = null;
        boolean complete = true;
        for (String line : LINES) {
            SnapshotRow snap = findLatestSnapshot(tenantId, post.orgId(), line, period.reportType(), period.periodKey());
            if (snap != null) {
                if (latestMerged == null || snap.generatedAt().isAfter(latestMerged)) {
                    latestMerged = snap.generatedAt();
                }
                lineCards.add(overviewLineFromSnapshot(snap));
            } else {
                WorkReportAggregator.AggregatedReport live = aggregator.aggregateOrg(post.orgId(), line, period);
                complete = false;
                lineCards.add(overviewLineFromLive(live));
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("reportType", period.reportType());
        out.put("periodKey", period.periodKey());
        out.put("complete", complete);
        out.put("mergedAt", !complete || latestMerged == null ? null : latestMerged.withOffsetSameInstant(SHANGHAI_OFFSET).toString());
        out.put("lines", lineCards);
        return out;
    }

    public Map<String, Object> getById(PostSnapshot post, long id) {
        long tenantId = requireTenant(post);
        SnapshotRow snap = findSnapshotById(id);
        if (snap == null || snap.tenantId() != tenantId || snap.companyId() != post.orgId()
                || !canReadLine(post, snap.line()) || isPersonalOnly(post, snap.line())) {
            throw new ServiceException(403, "无权访问该报告");
        }
        return detailViewFromSnapshot(snap, listVersions(tenantId, post.orgId(), snap.line(), snap.reportType(), snap.periodKey()));
    }

    public Map<String, Object> detail(PostSnapshot post, String line, String reportType, String periodKey) {
        if (!canReadLine(post, line)) {
            throw new ServiceException(403, "当前岗位无权查看该板块报告详情");
        }
        WorkReportPeriod period = WorkReportPeriod.resolve(reportType, periodKey, WorkReportPeriod.today());
        long tenantId = requireTenant(post);

        if (isPersonalOnly(post, line)) {
            WorkReportAggregator.AggregatedReport live = aggregator.aggregatePersonal(post, line, period);
            return detailViewFromLive(live);
        }

        SnapshotRow snap = findLatestSnapshot(tenantId, post.orgId(), line, period.reportType(), period.periodKey());
        if (snap != null) {
            return detailViewFromSnapshot(snap, listVersions(tenantId, post.orgId(), line, period.reportType(), period.periodKey()));
        }
        return detailViewFromLive(aggregator.aggregateOrg(post.orgId(), line, period));
    }

    public List<Map<String, Object>> periods(PostSnapshot post, String line, String reportType, int limit) {
        if (!canReadLine(post, line)) {
            throw new ServiceException(403, "当前岗位无权查看该板块周期列表");
        }
        String type = WorkReportPeriod.validType(reportType);
        int bounded = Math.max(1, Math.min(36, limit));
        long tenantId = requireTenant(post);
        List<Map<String, Object>> out = new ArrayList<>(bounded);
        if (isPersonalOnly(post, line)) {
            // 个人报告按所选日期实时计算，周期列表也不能暴露门店是否已有快照。
            WorkReportPeriod period = WorkReportPeriod.resolve(type, null, WorkReportPeriod.today());
            for (int i = 0; i < bounded; i++) {
                String key = period.periodKey();
                out.add(Map.of("periodKey", key, "label", periodLabel(type, key)));
                period = period.previous();
            }
            return out;
        }
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT period_key, id::text AS id, version, health_status
                FROM fr_work_report_snapshot
                WHERE tenant_id=? AND company_id=? AND line=? AND report_type=?
                  AND scope_type='ORG' AND is_latest=TRUE
                ORDER BY period_key DESC LIMIT ?
                """, tenantId, post.orgId(), line, type, bounded);
        for (Map<String, Object> r : rows) {
            String key = String.valueOf(r.get("period_key"));
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("periodKey", key);
            item.put("label", periodLabel(type, key));
            item.put("id", r.get("id"));
            item.put("version", r.get("version"));
            item.put("healthStatus", r.get("health_status"));
            out.add(item);
        }
        return out;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> markRead(PostSnapshot post, long reportId) {
        long tenantId = requireTenant(post);
        SnapshotRow snap = findSnapshotById(reportId);
        if (snap == null || snap.tenantId() != tenantId || snap.companyId() != post.orgId()
                || !canReadLine(post, snap.line()) || isPersonalOnly(post, snap.line())) {
            throw new ServiceException(403, "无权标记该报告已读");
        }
        // 旧版本仍能查看，但不能把按周期复用的投递记录标记为新版已读。
        // 与修订事务按同一顺序锁定快照、再更新投递，避免读到一半切版。
        boolean latest = jdbc.queryForObject(
                "SELECT is_latest FROM fr_work_report_snapshot WHERE id=? FOR SHARE", Boolean.class, snap.id());
        if (!latest) return Map.of("id", String.valueOf(snap.id()), "superseded", true);
        String batchKey = snap.companyId() + ":" + snap.line() + ":" + snap.reportType() + ":" + snap.periodKey();
        OffsetDateTime now = OffsetDateTime.now(SHANGHAI_OFFSET);
        int updated = jdbc.update("""
                INSERT INTO fr_work_report_delivery (
                  id, tenant_id, company_id, report_id, batch_key, report_type, period_key,
                  receiver_user_id, receiver_role, channel, delivery_status, delivered_at, read_at, created_at
                ) VALUES (?,?,?,?,?,?,?,?,?,'WORKBENCH','SENT',?,?,now())
                ON CONFLICT (batch_key, receiver_user_id, channel) DO UPDATE
                  SET report_id=EXCLUDED.report_id, read_at=EXCLUDED.read_at,
                      receiver_role=EXCLUDED.receiver_role,
                      delivered_at=CASE WHEN fr_work_report_delivery.report_id=EXCLUDED.report_id
                                        THEN fr_work_report_delivery.delivered_at ELSE EXCLUDED.delivered_at END
                  WHERE fr_work_report_delivery.tenant_id=EXCLUDED.tenant_id
                    AND fr_work_report_delivery.company_id=EXCLUDED.company_id
                    AND (fr_work_report_delivery.report_id IS DISTINCT FROM EXCLUDED.report_id
                         OR fr_work_report_delivery.read_at IS NULL)
                """, IdUtil.getSnowflakeNextId(), tenantId, snap.companyId(), snap.id(), batchKey,
                snap.reportType(), snap.periodKey(), post.userId(), post.roleCode(), now, now);
        OffsetDateTime readAt = updated > 0 ? now : jdbc.queryForObject("""
                SELECT read_at FROM fr_work_report_delivery
                WHERE tenant_id=? AND company_id=? AND receiver_user_id=? AND report_id=? AND channel='WORKBENCH'
                """, OffsetDateTime.class, tenantId, snap.companyId(), post.userId(), snap.id());
        return Map.of("id", String.valueOf(snap.id()), "readAt", readAt.toString(), "alreadyRead", updated == 0);
    }

    public List<StoreTarget> listActiveStores() {
        return jdbc.query("""
                SELECT d.tenant_id, o.org_id
                FROM pf_org_unit o
                JOIN system_dept d ON d.id=o.org_id AND d.status=0 AND d.deleted=0
                WHERE o.kind='ORG' AND o.org_type='store' AND o.status='ACTIVE'
                ORDER BY o.org_id
                """, (rs, i) -> new StoreTarget(rs.getLong("tenant_id"), rs.getLong("org_id")));
    }

    public record StoreTarget(long tenantId, long orgId) {
    }

    // ===================== 视图映射 =====================

    private Map<String, Object> cardViewFromSnapshot(SnapshotRow snap, Map<String, Object> bossRead, boolean showReceipt) {
        Map<String, Object> metricsPayload = parseMap(snap.metricsJson());
        List<Map<String, Object>> alerts = parseList(snap.alertsJson());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", String.valueOf(snap.id()));
        out.put("mode", "SNAPSHOT");
        out.put("line", snap.line());
        out.put("reportType", snap.reportType());
        out.put("periodKey", snap.periodKey());
        out.put("startDate", snap.startDate().toString());
        out.put("endDateExclusive", snap.endDateExcl().toString());
        out.put("asOf", snap.asOf().toString());
        out.put("version", snap.version());
        out.put("status", snap.status());
        out.put("healthStatus", snap.healthStatus());
        out.put("summarySource", snap.summarySource());
        out.put("summaryText", snap.summaryText());
        out.put("generatedAt", snap.generatedAt().withOffsetSameInstant(SHANGHAI_OFFSET).toString());
        out.put("ownerName", StrUtil.nullToEmpty(snap.ownerName()));
        out.put("highlights", listOrEmpty(metricsPayload.get("highlights")));
        out.put("topAlert", topAlertOf(alerts));
        out.put("pushReceipt", buildReceipt(showReceipt && bossRead != null, bossRead));
        return out;
    }

    private Map<String, Object> cardViewFromLive(WorkReportAggregator.AggregatedReport live, String mode, Map<String, Object> bossRead) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", "");
        out.put("mode", mode);
        out.put("line", live.line());
        out.put("reportType", live.period().reportType());
        out.put("periodKey", live.period().periodKey());
        out.put("startDate", live.period().startDate().toString());
        out.put("endDateExclusive", live.period().endDateExclusive().toString());
        out.put("asOf", live.period().asOf().toString());
        out.put("version", 1);
        out.put("status", "LIVE");
        out.put("healthStatus", live.healthStatus());
        out.put("summarySource", live.summarySource());
        out.put("summaryText", live.summaryText());
        out.put("generatedAt", null);
        out.put("highlights", live.highlights());
        out.put("topAlert", topAlertOf(live.alerts()));
        out.put("pushReceipt", buildReceipt(false, bossRead));
        return out;
    }

    private Map<String, Object> overviewLineFromSnapshot(SnapshotRow snap) {
        Map<String, Object> metricsPayload = parseMap(snap.metricsJson());
        List<Map<String, Object>> alerts = parseList(snap.alertsJson());
        Map<String, Object> top = topAlertOf(alerts);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("line", snap.line());
        out.put("reportId", String.valueOf(snap.id()));
        out.put("periodKey", snap.periodKey());
        out.put("status", snap.status());
        out.put("healthStatus", snap.healthStatus());
        out.put("ownerName", StrUtil.nullToEmpty(snap.ownerName()));
        out.put("generatedAt", snap.generatedAt().withOffsetSameInstant(SHANGHAI_OFFSET).toString());
        out.put("metrics", listOrEmpty(metricsPayload.get("highlights")));
        out.put("alertText", top != null ? top.get("text") : (HEALTH_GREEN.equals(snap.healthStatus()) ? "当前运行正常" : "点击查看详情"));
        out.put("actionLabel", actionLabel(snap.line(), top));
        return out;
    }

    private Map<String, Object> overviewLineFromLive(WorkReportAggregator.AggregatedReport live) {
        Map<String, Object> top = topAlertOf(live.alerts());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("line", live.line());
        out.put("reportId", "");
        out.put("periodKey", live.period().periodKey());
        out.put("status", "LIVE");
        out.put("healthStatus", live.healthStatus());
        out.put("ownerName", "");
        out.put("generatedAt", null);
        out.put("metrics", live.highlights());
        out.put("alertText", top != null ? top.get("text") : (HEALTH_GREEN.equals(live.healthStatus()) ? "当前运行正常" : "点击查看详情"));
        out.put("actionLabel", actionLabel(live.line(), top));
        return out;
    }

    private Map<String, Object> detailViewFromSnapshot(SnapshotRow snap, List<Map<String, Object>> versions) {
        Map<String, Object> metricsPayload = parseMap(snap.metricsJson());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", String.valueOf(snap.id()));
        out.put("line", snap.line());
        out.put("reportType", snap.reportType());
        out.put("periodKey", snap.periodKey());
        out.put("version", snap.version());
        out.put("status", snap.status());
        out.put("healthStatus", snap.healthStatus());
        out.put("summarySource", snap.summarySource());
        out.put("summaryText", snap.summaryText());
        out.put("cutoffNote", String.valueOf(metricsPayload.getOrDefault("cutoffNote", "口径：系统现有字段自动聚合 · 北京时间")));
        out.put("metrics", listOrEmpty(metricsPayload.get("metrics")));
        out.put("alerts", parseList(snap.alertsJson()));
        out.put("sections", parseList(snap.sectionsJson()));
        out.put("delta", parseMap(snap.deltaJson()));
        out.put("versions", versions);
        return out;
    }

    private Map<String, Object> detailViewFromLive(WorkReportAggregator.AggregatedReport live) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", "");
        out.put("line", live.line());
        out.put("reportType", live.period().reportType());
        out.put("periodKey", live.period().periodKey());
        out.put("version", 1);
        out.put("status", "LIVE");
        out.put("healthStatus", live.healthStatus());
        out.put("summarySource", live.summarySource());
        out.put("summaryText", live.summaryText());
        out.put("cutoffNote", live.cutoffNote());
        out.put("metrics", live.metrics());
        out.put("alerts", live.alerts());
        out.put("sections", live.sections());
        out.put("delta", live.delta());
        out.put("versions", List.of());
        return out;
    }

    // ===================== 数据访问辅助 =====================

    private void recordLineDeliveries(long tenantId, long orgId, long reportId, String line,
                                      String reportType, String periodKey, OffsetDateTime now) {
        String batchKey = orgId + ":" + line + ":" + reportType + ":" + periodKey;
        List<StaffOwner> receivers = findUsersByRoles(tenantId, orgId,
                List.of(leadRoleForLine(line), FranchiseRoles.BOSS, FranchiseRoles.OWNER));
        for (StaffOwner r : receivers) {
            // 受限岗位只投递周期提醒，打开时按当前项目或团队重新计算。
            Long visibleId = isScopedRole(r.roleCode(), r.teamId(), r.lead(), line) ? null : reportId;
            jdbc.update("""
                    INSERT INTO fr_work_report_delivery (
                      id, tenant_id, company_id, report_id, batch_key, report_type, period_key,
                      receiver_user_id, receiver_role, channel, delivery_status, delivered_at, created_at
                    ) VALUES (?,?,?,?,?,?,?,?,?,'WORKBENCH','SENT',?,now())
                    ON CONFLICT (batch_key, receiver_user_id, channel) DO UPDATE
                      SET report_id=EXCLUDED.report_id, receiver_role=EXCLUDED.receiver_role,
                          delivered_at=EXCLUDED.delivered_at, read_at=NULL
                    """,
                    IdUtil.getSnowflakeNextId(), tenantId, orgId, visibleId, batchKey,
                    reportType, periodKey, r.userId(), r.roleCode(), now);
        }
    }

    private Map<String, Object> findBossReadReceipt(long orgId, long reportId) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT read_at FROM fr_work_report_delivery
                WHERE company_id=? AND report_id=? AND receiver_role IN ('boss','owner') AND delivery_status='SENT'
                ORDER BY read_at ASC LIMIT 1
                """, orgId, reportId);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private SnapshotRow findLatestSnapshot(long tenantId, long orgId, String line, String reportType, String periodKey) {
        List<SnapshotRow> rows = jdbc.query("""
                SELECT * FROM fr_work_report_snapshot
                WHERE tenant_id=? AND company_id=? AND line=? AND report_type=? AND period_key=?
                  AND scope_type='ORG' AND is_latest=TRUE
                LIMIT 1
                """, this::mapRow, tenantId, orgId, line, reportType, periodKey);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private SnapshotRow findSnapshotById(long id) {
        List<SnapshotRow> rows = jdbc.query("SELECT * FROM fr_work_report_snapshot WHERE id=?", this::mapRow, id);
        return rows.isEmpty() ? null : rows.get(0);
    }

    private List<Map<String, Object>> listVersions(long tenantId, long orgId, String line, String reportType, String periodKey) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT id::text AS id, version, is_latest, generated_at
                FROM fr_work_report_snapshot
                WHERE tenant_id=? AND company_id=? AND line=? AND report_type=? AND period_key=? AND scope_type='ORG'
                ORDER BY version DESC
                """, tenantId, orgId, line, reportType, periodKey);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> r : rows) {
            Map<String, Object> v = new LinkedHashMap<>();
            v.put("id", r.get("id"));
            v.put("version", r.get("version"));
            v.put("isLatest", Boolean.TRUE.equals(r.get("is_latest")));
            v.put("generatedAt", String.valueOf(r.get("generated_at")));
            out.add(v);
        }
        return out;
    }

    private StaffOwner findRoleOwner(long tenantId, long orgId, String roleCode) {
        List<StaffOwner> rows = findUsersByRoles(tenantId, orgId, List.of(roleCode));
        return rows.isEmpty() ? null : rows.get(0);
    }

    private List<StaffOwner> findUsersByRoles(long tenantId, long orgId, List<String> roles) {
        if (roles.isEmpty()) return List.of();
        String placeholders = String.join(",", roles.stream().map(r -> "?").toList());
        List<Object> params = new ArrayList<>();
        params.add(orgId);
        params.add(tenantId);
        params.addAll(roles);
        return jdbc.query("""
                SELECT DISTINCT ON (s.user_id) s.user_id, s.role_code, s.team_id, t.lead, COALESCE(NULLIF(trim(u.nickname),''), '员工 ' || s.user_id) AS name
                FROM pf_staff_post s
                JOIN pf_post_template t ON t.role_code=s.role_code
                JOIN system_users u ON u.id=s.user_id AND u.deleted=0 AND u.status=0
                WHERE s.org_id=? AND u.tenant_id=? AND s.status='ACTIVE' AND s.role_code IN (%s)
                ORDER BY s.user_id, (s.role_code IN ('boss','owner')) DESC, s.role_code, s.team_id NULLS LAST
                """.formatted(placeholders),
                (rs, i) -> new StaffOwner(rs.getLong("user_id"), rs.getString("role_code"), rs.getObject("team_id", Long.class), rs.getBoolean("lead"), rs.getString("name")),
                params.toArray());
    }

    private record StaffOwner(long userId, String roleCode, Long teamId, boolean lead, String name) {
    }

    private record SnapshotRow(
            long id, long tenantId, long companyId, String line, String reportType, String periodKey,
            LocalDate startDate, LocalDate endDateExcl, LocalDate asOf, String healthStatus,
            String summarySource, String summaryText, String metricsJson, String alertsJson,
            String sectionsJson, String deltaJson, int version, String status, String ownerName,
            OffsetDateTime generatedAt
    ) {
    }

    private SnapshotRow mapRow(ResultSet rs, int rowNum) throws SQLException {
        return new SnapshotRow(
                rs.getLong("id"),
                rs.getLong("tenant_id"),
                rs.getLong("company_id"),
                rs.getString("line"),
                rs.getString("report_type"),
                rs.getString("period_key"),
                rs.getDate("start_date").toLocalDate(),
                rs.getDate("end_date_excl").toLocalDate(),
                rs.getDate("as_of").toLocalDate(),
                rs.getString("health_status"),
                rs.getString("summary_source"),
                rs.getString("summary_text"),
                rs.getString("metrics_json"),
                rs.getString("alerts_json"),
                rs.getString("sections_json"),
                rs.getString("delta_json"),
                rs.getInt("version"),
                rs.getString("status"),
                rs.getString("owner_name"),
                rs.getObject("generated_at", OffsetDateTime.class)
        );
    }

    private static Map<String, Object> buildReceipt(boolean visible, Map<String, Object> bossRead) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("visible", visible);
        if (!visible) {
            r.put("statusText", "系统自动汇总");
            r.put("bossRead", false);
            return r;
        }
        boolean read = bossRead != null && bossRead.get("read_at") != null;
        r.put("statusText", read ? "已推送老板工作台 · 老板已阅" : "已推送老板工作台 · 待阅");
        r.put("bossRead", read);
        if (read) r.put("bossReadAt", bossRead.get("read_at").toString());
        return r;
    }

    private static String actionLabel(String line, Map<String, Object> alert) {
        if (alert == null) return "详情";
        if (LINE_ENG.equals(line)) return "催办";
        return LINE_FIN.equals(line) && "overdueDue".equals(alert.get("sourceId")) ? "催收" : "详情";
    }

    private static Map<String, Object> topAlertOf(List<Map<String, Object>> alerts) {
        if (alerts == null || alerts.isEmpty()) return null;
        Map<String, Object> first = alerts.get(0);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("severity", String.valueOf(first.getOrDefault("severity", "AMBER")));
        out.put("text", String.valueOf(first.getOrDefault("title", first.getOrDefault("text", ""))));
        if (first.get("sourceType") != null) out.put("sourceType", first.get("sourceType"));
        if (first.get("sourceId") != null) out.put("sourceId", first.get("sourceId"));
        if (first.get("targetUrl") != null) out.put("targetUrl", first.get("targetUrl"));
        return out;
    }

    private static String periodLabel(String type, String key) {
        if ("MONTHLY".equals(type) && key.length() >= 7) {
            return key.substring(0, 4) + "年" + Integer.parseInt(key.substring(5, 7)) + "月";
        }
        if ("WEEKLY".equals(type) && key.contains("-W")) {
            return key.substring(0, 4) + "年 第" + Integer.parseInt(key.substring(6)) + "周";
        }
        if ("DAILY".equals(type) && key.length() >= 10) {
            return Integer.parseInt(key.substring(5, 7)) + "月" + Integer.parseInt(key.substring(8, 10)) + "日";
        }
        return key;
    }

    private static long requireTenant(PostSnapshot post) {
        Long tenantId = TenantContextHolder.getTenantId();
        if (tenantId != null && tenantId > 0) return tenantId;
        throw new ServiceException(403, "租户上下文缺失");
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> parseMap(String json) {
        if (StrUtil.isBlank(json)) return Map.of();
        Map<String, Object> parsed = JsonUtils.parseObject(json, Map.class);
        return parsed == null ? Map.of() : parsed;
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> parseList(String json) {
        if (StrUtil.isBlank(json)) return List.of();
        List<Map<String, Object>> parsed = JsonUtils.parseObject(json, List.class);
        return parsed == null ? List.of() : parsed;
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> listOrEmpty(Object val) {
        return val instanceof List<?> list ? (List<Map<String, Object>>) list : List.of();
    }
}
