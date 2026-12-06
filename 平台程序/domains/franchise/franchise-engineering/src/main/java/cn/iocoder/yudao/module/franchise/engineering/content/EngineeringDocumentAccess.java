package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.api.EngineeringDocumentAccessPort;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.RESOURCE_FORBIDDEN;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;

@Component
public class EngineeringDocumentAccess implements EngineeringDocumentAccessPort {
    // Legacy paper labels and packet/dispatch references have their own readers.
    private static final String DOCUMENTS = """
            SELECT d.project_id FROM fr_eng_document d
            WHERE d.company_id=? AND d.kind IN ('DRAWING','DOCUMENT') AND
              (CASE WHEN d.file_ref IS JSON OBJECT THEN d.file_ref::jsonb ELSE '{}'::jsonb END ->> 'assetId')=?
              AND NOT jsonb_exists_any(CASE WHEN d.file_ref IS JSON OBJECT THEN d.file_ref::jsonb ELSE '{}'::jsonb END,
                  ARRAY['commissionId','dispatchSeq','slot','externalVersion','externalHandover'])
            UNION SELECT id FROM fr_eng_project WHERE company_id=? AND contract_asset_id=?
            """;
    private final JdbcTemplate jdbc;

    public EngineeringDocumentAccess(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    @Override public Reference requireProjectFile(PostSnapshot post, long projectId, long assetId) {
        var files = jdbc.query("""
                SELECT p.manager_user_id,p.assigned_engineer_user_id,p.contract_asset_id AS project_asset,
                    c.customer_id,c.id AS contract_id,closure.settled_by AS settlement_uploader,
                    (p.parent_project_id IS NULL AND p.source_customer_handover_id IS NULL AND
                     (p.source_commission_id IS NULL OR EXISTS (
                        SELECT 1 FROM fr_commission legacy JOIN fr_commission_handover h ON h.company_id=legacy.company_id
                          AND h.commission_id=legacy.id AND h.version=legacy.handover_version
                        WHERE legacy.id=p.source_commission_id AND legacy.company_id=p.company_id AND legacy.customer_id=p.customer_id
                          AND legacy.workflow_mode='LEGACY' AND legacy.status='ACCEPTED' AND h.source_mode='LEGACY' AND h.status='ACCEPTED')))
                    AS signed_source
                FROM fr_eng_project p LEFT JOIN fr_sale_contract c ON c.company_id=p.company_id
                  AND c.customer_id=p.customer_id AND c.id=p.sale_contract_id AND c.asset_id=? AND c.status='SIGNED' AND NOT c.deleted
                LEFT JOIN fr_eng_closure closure ON closure.company_id=p.company_id AND closure.project_id=p.id
                  AND closure.settled_at IS NOT NULL AND closure.settle_asset_id=?
                WHERE p.company_id=? AND p.id=?
                """, (rs, i) -> {
            requireReader(post, rs.getLong("manager_user_id"), rs.getObject("assigned_engineer_user_id", Long.class));
            Long contract = rs.getObject("contract_id", Long.class);
            if (contract != null && !rs.getBoolean("signed_source")) throw exception(RESOURCE_FORBIDDEN);
            return new Reference(rs.getObject("customer_id",Long.class), contract,
                    java.util.Objects.equals(rs.getObject("project_asset",Long.class),assetId),
                    rs.getObject("settlement_uploader", Long.class));
        }, assetId, assetId, post.orgId(), projectId);
        if (files.size() != 1) throw exception(RESOURCE_FORBIDDEN);
        var reference = files.get(0);
        if (reference.contractId() == null && !reference.projectContract() && reference.settlementUploader() == null
                && !Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT EXISTS(SELECT 1 FROM (" + DOCUMENTS + ") refs WHERE project_id=?)",
                Boolean.class, post.orgId(), Long.toString(assetId), post.orgId(), assetId, projectId)))
            throw exception(RESOURCE_FORBIDDEN);
        return reference;
    }

    @Override public java.util.List<Long> readableLegacyProjects(PostSnapshot post, long assetId) {
        return jdbc.query("SELECT p.id,p.manager_user_id,p.assigned_engineer_user_id FROM (" + DOCUMENTS
                        + ") refs JOIN fr_eng_project p ON p.id=refs.project_id AND p.company_id=? ORDER BY p.id",
                (rs, i) -> {
                    requireReader(post, rs.getLong(2), rs.getObject(3, Long.class));
                    return rs.getLong(1);
                },
                post.orgId(), Long.toString(assetId), post.orgId(), assetId, post.orgId());
    }

    private static void requireReader(PostSnapshot post, long manager, Long engineer) {
        if (EngProjectService.isFinanceOrAbove(post)) return;
        if (!FranchiseRoles.has(post, FranchiseRoles.ENGINEER)
                || (post.userId() != manager && (engineer == null || post.userId() != engineer)))
            throw exception(RESOURCE_FORBIDDEN);
    }
}
