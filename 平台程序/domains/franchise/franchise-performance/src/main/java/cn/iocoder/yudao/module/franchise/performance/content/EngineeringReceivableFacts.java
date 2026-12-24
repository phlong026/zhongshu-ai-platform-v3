package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.module.franchise.api.ContractCashSql;

/** Formal contract installment dates and their provable net receipts, shared by both workbenches. */
final class EngineeringReceivableFacts {
    private EngineeringReceivableFacts() {}

    // Only a uniquely frozen formal contract provides an exact original stage. Test uniqueness against
    // the whole store, not the subset visible to this engineer. Dates follow the actual-event proof of
    // the contract receivable todo; preparation, handover, and tentative plan dates are not due dates.
    private static final String PROJECT_TERMS = """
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
                       OR s.trigger_type IN ('LEGACY_TOPPING','ON_TOPPING') AND n.milestone='TOPPING')
            ) node ON NOT s.after_delivery AND s.trigger_type IN ('NODE_COMPLETED','LEGACY_TOPPING','ON_TOPPING')
            LEFT JOIN LATERAL (
                SELECT CASE WHEN count(*)>0 AND count(*) FILTER (WHERE n.status='DONE'
                         AND n.completed_at>=p.actual_start_at)=count(*) THEN max(n.completed_at) END completed_on
                FROM fr_eng_plan_node n WHERE n.company_id=p.company_id AND n.project_id=p.id
            ) finish ON NOT s.after_delivery AND s.trigger_type='ON_FINISH'
            CROSS JOIN LATERAL (
                SELECT CASE
                  WHEN s.after_delivery OR s.trigger_type IN ('NODE_COMPLETED','LEGACY_TOPPING','ON_START','ON_TOPPING','ON_FINISH') THEN
                    CASE WHEN p.actual_start_at>=c.signed_date AND p.payment_plan_version=s.plan_version THEN
                      CASE WHEN s.after_delivery THEN
                        CASE WHEN s.trigger_type='ON_FINISH' THEN delivery.delivered_at
                             WHEN s.trigger_type IN ('DATE','MANUAL') AND s.due_date IS NOT NULL
                               AND delivery.delivered_at IS NOT NULL
                             THEN GREATEST(delivery.delivered_at,s.due_date) END
                           WHEN s.trigger_type='ON_START' THEN p.actual_start_at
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
        """;
    // This contract has reached its signed date without needing preparation or handover evidence.
    // Never use this branch if any project is already tied to the contract (even an ambiguous one).
    private static final String UNFILED_SIGNING_TERMS = """
            UNION ALL
            SELECT s.id,s.company_id,c.id,c.customer_id,s.plan_version,s.stage,
                   NULL::bigint,cust.name,s.amount_cents,s.status,
                   COALESCE(NULLIF(BTRIM(s.label),''),'合同第'||s.sequence||'期'),c.signed_date
            FROM fr_sale_contract c JOIN cfg d ON d.org=c.company_id
            JOIN fr_customer cust ON cust.company_id=c.company_id AND cust.id=c.customer_id
            JOIN fr_sale_payment_stage s ON s.contract_id=c.id AND s.company_id=c.company_id
              AND s.customer_id=c.customer_id AND s.plan_version=c.payment_plan_version
              AND NOT s.deleted AND s.status IN ('PENDING','OPEN','SETTLED','PAID') AND s.amount_cents>0
            WHERE c.status='SIGNED' AND NOT c.deleted AND s.trigger_type='ON_SIGN' AND NOT s.after_delivery
              AND c.signed_date>=d.start_date AND c.signed_date<d.end_date AND c.signed_date<=d.today
              AND NOT EXISTS (SELECT 1 FROM fr_eng_project p WHERE p.company_id=c.company_id AND p.sale_contract_id=c.id)
        """;
    private static final String BALANCES = """
        ), stage_links AS (
            SELECT a.*,a.contract_id<>t.contract_id OR r.id IS NULL
                OR NOT r.deleted AND r.status='已登记'
                  AND (r.received_date IS NULL OR r.project_id IS NOT NULL AND r.project_id IS DISTINCT FROM t.project_id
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

    static String terms(boolean includeUnfiledSigning) {
        return PROJECT_TERMS+(includeUnfiledSigning?UNFILED_SIGNING_TERMS:"")+BALANCES;
    }
}
