package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.franchise.api.MaterialBudgetCostPort;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.franchise.org.ProjectLedgerVisibility;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.List;

/** Price the accepted units only. Freight and advances have no per-receipt allocation. */
@Component
public class MaterialBudgetCostReader implements MaterialBudgetCostPort {
    private final JdbcTemplate jdbc;

    public MaterialBudgetCostReader(JdbcTemplate jdbc) {
        this.jdbc=jdbc;
    }

    @Override
    public List<Cost> read(PostSnapshot actor,long id) {
        if (!FranchiseRoles.atStore(actor) || !Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS (SELECT FROM fr_eng_project p WHERE company_id=? AND id=?
               AND (? OR (? AND manager_user_id=? AND ledger_viewer_user_id=manager_user_id
                          AND (ledger_visibility & ?)<>0)))
            """,Boolean.class,actor.orgId(),id,
                FranchiseRoles.isBoss(actor)||ProjectLedgerVisibility.isStoreFinance(actor),
                FranchiseRoles.has(actor,FranchiseRoles.ENGINEER),actor.userId(),
                ProjectLedgerVisibility.mask(List.of("cost"))))) throw new ServiceException(403,"无本工程成本查看权限");

        return jdbc.query("""
            WITH accepted AS (
                SELECT r.supply_id, r.company_id, r.project_id, sum(r.actual_quantity) received,
                       string_agg(r.id::text,',' ORDER BY r.id) receipts
                FROM fr_eng_supply_receipt r
                WHERE r.company_id=? AND r.project_id=? AND r.actual_quantity>0
                  AND (r.quality='OK' OR r.quality_resolution->>'result'='更换后合格')
                GROUP BY r.supply_id,r.company_id,r.project_id
            ), facts AS (
                SELECT m.id material_id,m.material_plan_id,m.name,m.spec,m.unit,a.received,a.receipts,
                       mv.returns,mv.pending,mv.reduction,round(a.received*s.unit_price_cents) gross,
                       CASE WHEN m.id IS NULL OR m.status<>'SUBMITTED' OR s.status='CANCELLED'
                                 OR a.received>m.quantity OR m.quantity<>s.quantity THEN '入库与原材料待核'
                            WHEN s.status<>'READY_FINANCE' OR s.unit_price_cents<=0 OR s.terms_at IS NULL
                                 OR nullif(trim(s.basis),'') IS NULL THEN '采购单价待确认'
                            WHEN q.id IS NULL OR q.recipient IS DISTINCT FROM s.supplier
                                 OR (q.source_type IS NOT NULL AND q.source_type<>'engineering')
                                 OR (q.source_ref IS NOT NULL AND q.source_ref<>('engineering-payable:'||s.project_id||':'||s.id))
                                 OR EXISTS(SELECT FROM fr_eng_supply other WHERE other.company_id=s.company_id
                                       AND other.id<>s.id AND (other.payable_id=q.id OR other.material_id=m.id))
                                 THEN '原供应或应付待核'
                            WHEN round(m.quantity*s.unit_price_cents)+s.freight_cents-mv.reduction<>q.total_cents
                                 OR mv.reduction>round(a.received*s.unit_price_cents) THEN '退料或折让金额待核'
                            ELSE '' END issue
                FROM accepted a
                LEFT JOIN fr_eng_supply s ON s.company_id=a.company_id AND s.project_id=a.project_id AND s.id=a.supply_id
                LEFT JOIN fr_eng_material m ON m.company_id=s.company_id AND m.project_id=s.project_id AND m.id=s.material_id
                LEFT JOIN fr_fin_payable q ON q.id=s.payable_id AND q.company_id=s.company_id AND q.project_id=s.project_id
                         AND q.stage='engineering' AND q.status IN ('进行中','已结清') AND NOT q.deleted
                CROSS JOIN LATERAL (
                    SELECT coalesce(bool_or(k.pending),false) pending,
                           string_agg(v.id::text,',' ORDER BY v.id) FILTER(WHERE NOT k.pending) AS returns,
                           coalesce(sum(settled.settled_cents) FILTER(WHERE NOT k.pending
                              AND settled.outcome IN ('ADJUSTMENT','REFUND')),0) reduction
                    FROM fr_eng_material_movement v
                    CROSS JOIN LATERAL (SELECT
            """ + MaterialReturnResolutionSql.PENDING + """
                       AS pending) k
                    LEFT JOIN LATERAL (
                        SELECT r.outcome,r.settled_cents FROM fr_fin_material_return_resolution r
                        WHERE r.company_id=v.company_id AND r.movement_id=v.id ORDER BY r.version DESC LIMIT 1
                    ) settled ON NOT k.pending
                    WHERE v.company_id=a.company_id AND v.project_id=a.project_id AND v.material_id=m.id AND v.kind='RETURN'
                ) mv
                WHERE s.payer='STORE' OR s.id IS NULL
            )
            SELECT *,CASE WHEN issue='' THEN gross-reduction END AS actual FROM facts ORDER BY material_id
            """, (rs,n)->new Cost(rs.getString("material_id"),rs.getString("material_plan_id"),
                rs.getString("name"),rs.getString("spec"),rs.getString("unit"),rs.getString("received"),
                rs.getString("receipts"),rs.getString("returns"),
                rs.getString("actual")==null?null:rs.getString("gross"),
                rs.getString("actual")==null?null:rs.getString("reduction"),rs.getString("actual"),
                rs.getBoolean("pending"),rs.getString("issue")), actor.orgId(),id);
    }
}
