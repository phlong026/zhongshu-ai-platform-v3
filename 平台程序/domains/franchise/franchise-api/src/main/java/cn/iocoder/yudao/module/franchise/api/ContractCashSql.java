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

    /**
     * Current, read-only legacy terms. Supply cfg(org,today), agreement_projects(company_id,id)
     * already scoped to the reader, and ATTRIBUTION. A null amount means an unverifiable term,
     * not settlement. Keep source rows, contract accounting and dated cash-flow totals separate.
     */
    public static final String ENGINEERING_AGREEMENTS = """
        engineering_agreed_remaining AS (
          SELECT t.id,t.company_id,t.project_id,t.stage,t.amount_cents expected_cents,
                 CASE WHEN NOT n.needs_review THEN n.collected END confirmed_cents,
                 CASE WHEN NOT n.needs_review THEN GREATEST(0,t.amount_cents-n.collected) END amount,
                 n.needs_review
          FROM agreement_projects scope JOIN fr_eng_project p ON p.company_id=scope.company_id AND p.id=scope.id
          JOIN fr_eng_collection_term t ON t.company_id=p.company_id AND t.project_id=p.id
          CROSS JOIN cfg d
          CROSS JOIN LATERAL (
            SELECT COALESCE(sum(v.net),0)::bigint collected,count(*)<>count(v.net) needs_review
            FROM (
              SELECT CASE
                WHEN x.receipt_id IS NULL THEN x.amount_cents
                WHEN r.id IS NULL OR r.received_date IS NULL THEN NULL
                WHEN r.status='已撤销' AND r.received_date<=d.today THEN 0
                WHEN a.engineering_collection_id=x.id AND a.engineering_project_id=x.project_id
                  AND a.contract_id IS NULL THEN
                  CASE WHEN r.received_date>d.today THEN 0 ELSE a.contract_cents-COALESCE((
                    SELECT sum(fa.contract_cents) FROM fr_fin_refund f JOIN contract_refund_claims fa
                      ON fa.company_id=f.company_id AND fa.refund_id=f.id
                    WHERE f.company_id=x.company_id AND f.receipt_id=x.receipt_id AND f.date<=d.today
                  ),0) END
              END net
              FROM fr_eng_collection x
              LEFT JOIN fr_fin_receipt r ON r.company_id=x.company_id AND r.id=x.receipt_id AND NOT r.deleted
                AND (r.project_id IS NULL OR r.project_id=x.project_id)
                AND (r.customer_id IS NULL OR p.customer_id IS NULL OR r.customer_id=p.customer_id)
                AND (r.book_id IS NULL OR EXISTS (
                  SELECT 1 FROM fr_fin_book b WHERE b.company_id=r.company_id AND b.id=r.book_id
                    AND (b.project_id IS NULL OR b.project_id=p.id)
                    AND (b.customer_id IS NULL OR b.customer_id=p.customer_id)
                    AND (b.commission_id IS NULL OR b.commission_id=p.source_commission_id)
                    -- An unlinked book needs a known customer/entrustment identifying exactly this project.
                    AND (b.project_id=p.id OR b.customer_id=p.customer_id AND NOT EXISTS (
                      SELECT 1 FROM fr_eng_project other_project
                      WHERE other_project.company_id=p.company_id AND other_project.id<>p.id
                        AND other_project.customer_id=b.customer_id
                        AND (b.commission_id IS NULL OR other_project.source_commission_id=b.commission_id)))))
                -- Even a voided receipt needs one provable original; a broken link is never a zero.
                AND NOT EXISTS (SELECT 1 FROM fr_eng_collection other WHERE other.company_id=x.company_id
                  AND other.receipt_id=x.receipt_id AND other.id<>x.id)
                AND NOT EXISTS (SELECT 1 FROM fr_sale_stage_receipt sr WHERE sr.company_id=r.company_id
                  AND sr.receipt_id=r.id)
              LEFT JOIN contract_receipt_claims a ON a.company_id=r.company_id AND a.receipt_id=r.id
              WHERE x.company_id=t.company_id AND x.project_id=t.project_id
                AND x.stage=t.stage AND x.occurred_at<=d.today
            ) v
          ) n
          WHERE p.sale_contract_id IS NULL AND t.amount_cents>0
            AND (t.create_time AT TIME ZONE 'Asia/Shanghai')::date<=d.today
            -- 同客户已有签约历史、收据已归入正式分期时，不能再按旧约定催款。
            AND NOT EXISTS (
              SELECT 1 FROM fr_sale_contract c
              WHERE c.company_id=p.company_id AND c.customer_id=p.customer_id AND NOT c.deleted
                AND c.signed_date<=d.today AND (c.status='SIGNED' OR (c.status='VOIDED' AND EXISTS (
                  SELECT 1 FROM pf_command_event v JOIN pf_command_event s
                    ON s.domain=v.domain AND s.aggregate_type=v.aggregate_type AND s.aggregate_id=v.aggregate_id
                    AND s.org_id=v.org_id AND s.command='sale-contract-sign' AND s.revision<v.revision
                  WHERE v.domain='franchise' AND v.aggregate_type='fr-sale-contract' AND v.org_id=c.company_id
                    AND v.aggregate_id=c.id AND v.command='sale-contract-void'
                )))
            )
            AND NOT EXISTS (
              SELECT 1 FROM fr_eng_collection x JOIN fr_sale_stage_receipt a
                ON a.company_id=x.company_id AND a.receipt_id=x.receipt_id
              JOIN fr_sale_contract c ON c.company_id=a.company_id AND c.id=a.contract_id
              WHERE x.company_id=p.company_id AND x.project_id=p.id AND x.occurred_at<=d.today
                AND NOT c.deleted AND c.signed_date<=d.today AND c.status IN ('SIGNED','VOIDED')
            )
        )
        """;
}
