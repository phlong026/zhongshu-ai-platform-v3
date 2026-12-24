package cn.iocoder.yudao.module.franchise.performance.content;

import cn.hutool.crypto.digest.DigestUtil;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;
import java.util.Objects;

/** Read only signed terms and the original finance receipts, never an engineering mirror or a declaration. */
final class ContractCommissionFacts {
    private ContractCommissionFacts() {}

    record Stage(String stageId, int sequence, String label, long amountCents, String trigger,
                 Integer nodeIndex, boolean afterDelivery) {}
    record Receipt(String receiptId, String stageId, int revision, String date, long amountCents,
                   long refundedCents, String refunds, boolean valid) {}
    record Contract(String contractId, String customerId, String projectId, String name, long signedCents,
                    String signedDate, int planVersion, List<Stage> stages, List<Receipt> receipts,
                    boolean signed, boolean projectValid, boolean historical, boolean topped, Integer toppingIndex,
                    boolean delivered) {
        String termsHash() {
            return DigestUtil.sha256Hex(JsonUtils.toJsonString(List.of(contractId,customerId,signedCents,
                    Objects.toString(signedDate,""),planVersion,stages)));
        }
        long net(String stage) {
            return receipts.stream().filter(r -> stage==null || r.stageId().equals(stage))
                    .mapToLong(r -> r.amountCents()-r.refundedCents()).sum();
        }
        String problem() {
            if (!signed || signedCents<=0 || signedCents>1_000_000_000_000L || planVersion<=0) return "签约状态待核实";
            if (historical) return "已有旧提成规则或工资提成记录，请核对原单";
            if (!projectValid) return "工程与合同关联待核实";
            if (stages.isEmpty() || stages.stream().mapToLong(Stage::amountCents).sum()!=signedCents
                    || stages.stream().anyMatch(s -> s.amountCents()<0 || net(s.stageId())>s.amountCents()))
                return "付款计划待核实";
            if (receipts.stream().anyMatch(r -> !r.valid() || r.refundedCents()>r.amountCents()
                    || stages.stream().noneMatch(s -> s.stageId().equals(r.stageId()))))
                return "原收款或退款待核实";
            return "";
        }
        // A plan may split topping-out across several terms. Labels and ordinal positions are not keys.
        List<Stage> toppingTerms() {
            return stages.stream().filter(s -> s.amountCents()>0 && !s.afterDelivery()
                    && ("LEGACY_TOPPING".equals(s.trigger()) || "ON_TOPPING".equals(s.trigger()) || "NODE_COMPLETED".equals(s.trigger())
                    && toppingIndex!=null && toppingIndex.equals(s.nodeIndex()))).toList();
        }
        boolean toppingPaid() {
            var terms=toppingTerms();
            return topped && !terms.isEmpty() && terms.stream().allMatch(s -> net(s.stageId())==s.amountCents());
        }
    }

    // The legacy path may have matched on customer if sale_contract_id was missing. Such a claim
    // blocks activation; it cannot be used as evidence to pay a new commission.
    private static final String SQL = """
        WITH candidates AS (
          SELECT c.* FROM fr_sale_contract c WHERE c.company_id=? AND (?::bigint IS NULL OR c.id=?)
            AND ((? AND c.status='SIGNED' AND NOT c.deleted) OR EXISTS(
              SELECT 1 FROM fr_perf_contract_rule r WHERE r.company_id=c.company_id AND r.contract_id=c.id))
        )
        SELECT c.id,c.customer_id,c.total_cents,c.signed_date,c.payment_plan_version,
          c.status='SIGNED' AND NOT c.deleted AND c.signed_date<=(now() AT TIME ZONE 'Asia/Shanghai')::date
             AND customer.id IS NOT NULL AS signed,
          p.id AS project_id,COALESCE(p.name,customer.name,'签约合同') AS name,
          grouped.n=0 OR grouped.n=1 AND p.customer_id=c.customer_id AND p.parent_project_id IS NULL
             AND p.source_type IN ('MANUAL','HANDOVER')
             AND ((p.contract_total_cents=c.total_cents AND p.payment_plan_version=c.payment_plan_version)
               OR (p.status='PENDING_START' AND p.actual_start_at IS NULL AND p.contract_total_cents=0 AND p.payment_plan_version IS NULL))
             AS project_valid,
          EXISTS(SELECT 1 FROM fr_eng_project old WHERE old.company_id=c.company_id
            AND (old.sale_contract_id=c.id OR old.sale_contract_id IS NULL AND old.customer_id=c.customer_id)
            AND (EXISTS(SELECT 1 FROM fr_perf_commission_policy l WHERE l.company_id=c.company_id AND l.project_id=old.id)
              OR EXISTS(SELECT 1 FROM fr_fin_payroll_record w WHERE w.company_id=c.company_id
                AND w.snapshot->'commissions' @> jsonb_build_array(jsonb_build_object('projectId',old.id::text)))))
             AS historical,
          CASE WHEN cap.n=1 THEN cap.node_index END AS topping_index,
          cap.n=1 AND cap.done AND p.actual_start_at>=c.signed_date AND p.status IN ('IN_PROGRESS','READY_DELIVER','DELIVERED','ARCHIVED') AS topped,
          p.status IN ('DELIVERED','ARCHIVED') AND p.actual_start_at>=c.signed_date AND
            d.delivered_at BETWEEN p.actual_start_at AND (now() AT TIME ZONE 'Asia/Shanghai')::date
            AND d.delivered_by IS NOT NULL AND d.file_asset_id IS NOT NULL AND NULLIF(btrim(d.recipient),'') IS NOT NULL AS delivered,
          (SELECT jsonb_agg(jsonb_build_object('stageId',s.id::text,'sequence',s.sequence,'label',COALESCE(s.label,s.stage),
                  'amountCents',s.amount_cents,'trigger',s.trigger_type,'nodeIndex',s.trigger_node_index,'afterDelivery',s.after_delivery)
                  ORDER BY s.sequence,s.id)
            FROM fr_sale_payment_stage s WHERE s.company_id=c.company_id AND s.contract_id=c.id
              AND s.customer_id=c.customer_id AND s.plan_version=c.payment_plan_version AND NOT s.deleted)::text AS stages,
          (SELECT jsonb_agg(jsonb_build_object('receiptId',a.receipt_id::text,'stageId',a.stage_id::text,
                  'revision',COALESCE(f.revision_version,0),'date',f.received_date,'amountCents',a.amount_cents,
                  'refundedCents',g.amount,'refunds',g.refs,'valid',COALESCE(f.id IS NOT NULL AND NOT f.deleted
                   AND f.status='已登记' AND f.source_type='business' AND f.amount_cents=a.amount_cents
                   AND f.customer_id=c.customer_id AND (f.project_id IS NULL OR f.project_id=p.id)
                   AND split_part(f.source_ref,':',1) IN ('sale','sale-allocation') AND split_part(f.source_ref,':',2)=c.id::text
                   AND f.received_date<=(now() AT TIME ZONE 'Asia/Shanghai')::date,false)) ORDER BY a.receipt_id)
            FROM fr_sale_stage_receipt a
            LEFT JOIN fr_fin_receipt f ON f.id=a.receipt_id AND f.company_id=a.company_id
            CROSS JOIN LATERAL (
              SELECT COALESCE(sum(g.amount_cents),0) AS amount,
                COALESCE(string_agg(g.id||':'||g.amount_cents,',' ORDER BY g.id),'') AS refs
              FROM fr_fin_refund g WHERE g.company_id=a.company_id AND g.receipt_id=a.receipt_id
                AND g.status='已核实' AND g.refund_direction='client' AND g.replaced_by_id IS NULL AND NOT g.deleted
            ) g WHERE a.company_id=c.company_id AND a.contract_id=c.id)::text AS receipts
        FROM candidates c
        LEFT JOIN fr_customer customer ON customer.company_id=c.company_id AND customer.id=c.customer_id
        CROSS JOIN LATERAL (
          SELECT count(*) AS n,min(x.id) AS id FROM fr_eng_project x
          WHERE x.company_id=c.company_id AND x.sale_contract_id=c.id
        ) grouped
        LEFT JOIN fr_eng_project p ON grouped.n=1 AND p.id=grouped.id AND p.company_id=c.company_id
        LEFT JOIN fr_eng_closure d ON d.company_id=p.company_id AND d.project_id=p.id
        CROSS JOIN LATERAL (
          SELECT count(*) AS n,min(n.node_index) AS node_index,
            bool_and(n.status='DONE' AND n.completed_at BETWEEN p.actual_start_at AND (now() AT TIME ZONE 'Asia/Shanghai')::date) AS done
          FROM fr_eng_plan_node n WHERE n.company_id=p.company_id AND n.project_id=p.id AND n.milestone='TOPPING'
        ) cap
        ORDER BY c.signed_date DESC,c.id DESC
        """;

    static List<Contract> read(JdbcTemplate jdbc,long company,Long contract,boolean includeUnconfigured) {
        return jdbc.query(SQL,(rs,index) -> new Contract(rs.getString("id"),rs.getString("customer_id"),
                rs.getString("project_id"),rs.getString("name"),rs.getLong("total_cents"),rs.getString("signed_date"),
                rs.getInt("payment_plan_version"),
                JsonUtils.parseArray(Objects.requireNonNullElse(rs.getString("stages"),"[]"),Stage.class),
                JsonUtils.parseArray(Objects.requireNonNullElse(rs.getString("receipts"),"[]"),Receipt.class),
                rs.getBoolean("signed"),rs.getBoolean("project_valid"),rs.getBoolean("historical"),
                rs.getBoolean("topped"),rs.getObject("topping_index",Integer.class),rs.getBoolean("delivered")),
                company,contract,contract,includeUnconfigured);
    }
}
