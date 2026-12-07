package cn.iocoder.yudao.module.franchise.api;

/** Current effective receipt ownership. Callers supply a one-row cfg(org) and apply the occurrence window. */
public final class ContractCashSql {
    private ContractCashSql() { }

    public static final String ATTRIBUTION = """
        contract_receipt_claims AS (
          SELECT r.id receipt_id, r.company_id, s.contract_id, s.id stage_id,
                 CASE WHEN s.id IS NOT NULL THEN c.customer_id ELSE e.customer_id END customer_id,
                 e.id engineering_collection_id, e.project_id engineering_project_id,
                 CASE WHEN s.id IS NOT NULL THEN LEAST(r.amount_cents, COALESCE(x.amount_cents,0))
                      WHEN e.id IS NOT NULL THEN LEAST(r.amount_cents, e.amount_cents)
                      ELSE 0 END contract_cents
          FROM fr_fin_receipt r
          LEFT JOIN fr_sale_stage_receipt x ON x.company_id=r.company_id AND x.receipt_id=r.id
          LEFT JOIN fr_sale_contract c ON c.company_id=x.company_id AND c.id=x.contract_id AND NOT c.deleted
            AND c.signed_date IS NOT NULL
          LEFT JOIN fr_sale_payment_stage s ON s.company_id=c.company_id AND s.contract_id=c.id AND s.id=x.stage_id
          LEFT JOIN LATERAL (
            SELECT min(e.id) id, min(e.project_id) project_id, min(p.customer_id) customer_id, min(e.amount_cents) amount_cents
            FROM fr_eng_collection e JOIN fr_eng_collection_term t
              ON t.company_id=e.company_id AND t.project_id=e.project_id AND t.stage=e.stage
            JOIN fr_eng_project p ON p.company_id=e.company_id AND p.id=e.project_id
            WHERE e.company_id=r.company_id AND e.receipt_id=r.id
            HAVING count(*)=1
          ) e ON true
          WHERE r.company_id=(SELECT org FROM cfg) AND r.status='已登记' AND NOT r.deleted
        ),
        contract_refund_claims AS (
          SELECT f.id refund_id, f.company_id,
                 LEAST(f.amount_cents, GREATEST(0, COALESCE(c.contract_cents,0) - COALESCE(
                   sum(f.amount_cents) OVER (PARTITION BY f.company_id,f.receipt_id
                     ORDER BY f.date NULLS LAST,f.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)))::bigint contract_cents
          FROM fr_fin_refund f LEFT JOIN contract_receipt_claims c
            ON c.company_id=f.company_id AND c.receipt_id=f.receipt_id
          WHERE f.company_id=(SELECT org FROM cfg) AND f.status='已核实' AND NOT f.deleted
            AND f.replaced_by_id IS NULL AND f.refund_direction='client'
        )
        """;
}
