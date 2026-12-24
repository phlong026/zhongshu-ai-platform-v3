package cn.iocoder.yudao.module.franchise.api;

/** Current effective receipt ownership. Callers supply a one-row cfg(org) and apply the occurrence window. */
public final class ContractCashSql {
    private ContractCashSql() { }

    // Awaiting finance is not cash: use only to avoid chasing or declaring the same balance twice.
    public static final String PENDING_BY_STAGE = """
            SELECT d.stage_id,SUM(d.amount_cents) amount
            FROM fr_sale_collection_declaration d JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id
            WHERE d.company_id=? AND s.contract_id=? AND d.status='PENDING' AND d.receipt_id IS NULL
            GROUP BY d.stage_id
            """;

    // Only trusted, constant sources are substituted. A historical brief must not see
    // engineering claims or sales links that first become effective after its cutoff.
    private static String attribution(String stageLinks, String collections) {
        return """
        contract_receipt_claims AS (
          SELECT r.id receipt_id, r.company_id, s.contract_id, s.id stage_id,
                 CASE WHEN s.id IS NOT NULL THEN c.customer_id ELSE e.customer_id END customer_id,
                 e.id engineering_collection_id, e.project_id engineering_project_id,
                 CASE WHEN s.id IS NOT NULL THEN LEAST(r.amount_cents, COALESCE(x.amount_cents,0))
                      WHEN e.id IS NOT NULL THEN LEAST(r.amount_cents, e.amount_cents)
                      ELSE 0 END contract_cents
          FROM fr_fin_receipt r
          LEFT JOIN %1$s x ON x.company_id=r.company_id AND x.receipt_id=r.id
          LEFT JOIN fr_sale_contract c ON c.company_id=x.company_id AND c.id=x.contract_id AND NOT c.deleted
            AND c.signed_date IS NOT NULL
          LEFT JOIN fr_sale_payment_stage s ON s.company_id=c.company_id AND s.contract_id=c.id AND s.id=x.stage_id
          LEFT JOIN LATERAL (
            SELECT min(e.id) id, min(e.project_id) project_id, min(p.customer_id) customer_id, min(e.amount_cents) amount_cents
            FROM %2$s e JOIN fr_eng_collection_term t
              ON t.company_id=e.company_id AND t.project_id=e.project_id AND t.stage=e.stage
            JOIN fr_eng_project p ON p.company_id=e.company_id AND p.id=e.project_id
            WHERE e.company_id=r.company_id AND e.receipt_id=r.id
            HAVING count(*)=1
          ) e ON true
          WHERE r.company_id=(SELECT org FROM cfg) AND r.status='已登记' AND NOT r.deleted
        ),
        contract_refund_claims AS (
          SELECT f.id refund_id, f.company_id, f.receipt_id, f.date refund_date,
                 LEAST(f.amount_cents, GREATEST(0, COALESCE(c.contract_cents,0) - COALESCE(
                   sum(f.amount_cents) OVER (PARTITION BY f.company_id,f.receipt_id
                     ORDER BY f.date NULLS LAST,f.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)))::bigint contract_cents
          FROM fr_fin_refund f LEFT JOIN contract_receipt_claims c
            ON c.company_id=f.company_id AND c.receipt_id=f.receipt_id
          WHERE f.company_id=(SELECT org FROM cfg) AND f.status='已核实' AND NOT f.deleted
            AND f.replaced_by_id IS NULL AND f.refund_direction='client'
        )
        """.formatted(stageLinks, collections);
    }

    public static final String ATTRIBUTION = attribution("fr_sale_stage_receipt", "fr_eng_collection");

    private static final String CLIENT_REFUNDS_AT_CUTOFF = """
            SELECT f.company_id,f.receipt_id,sum(f.amount_cents) AS refunded
            FROM fr_fin_refund f JOIN cfg d ON d.org=f.company_id
            WHERE f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
              AND f.refund_direction='client' AND f.date<=d.today
            GROUP BY f.company_id,f.receipt_id
        """;

    /**
     * Formal terms at cfg(org,today). One receipt belongs to one stage (uk_fr_sale_stage_receipt).
     * For a balance, capping the cumulative customer refunds at the allocated share is the
     * aggregate equivalent of the ordered per-refund caps in ATTRIBUTION. Never subtract the
     * unallocated remainder of the original receipt, or use a later receipt/refund.
     */
    private static String stageNetAtCutoff(String stageLinks) {
        return ("""
        SELECT a.company_id,a.contract_id,a.stage_id,
               sum(LEAST(r.amount_cents,a.amount_cents))::bigint AS gross,
               sum(LEAST(LEAST(r.amount_cents,a.amount_cents),COALESCE(f.refunded,0)))::bigint AS refunded,
               sum(GREATEST(0,LEAST(r.amount_cents,a.amount_cents)-COALESCE(f.refunded,0)))::bigint AS collected
        FROM cfg d JOIN %s a ON a.company_id=d.org
        JOIN fr_fin_receipt r ON r.company_id=a.company_id AND r.id=a.receipt_id
          AND r.status='已登记' AND NOT r.deleted AND r.received_date<=d.today
        LEFT JOIN (
        """ + CLIENT_REFUNDS_AT_CUTOFF + """
        ) f ON f.company_id=a.company_id AND f.receipt_id=a.receipt_id
        GROUP BY a.company_id,a.contract_id,a.stage_id
        """).formatted(stageLinks);
    }

    public static final String STAGE_NET_AT_CUTOFF = stageNetAtCutoff("fr_sale_stage_receipt");
    // Opt-in caller supplies a scoped eligible_stage_links CTE; the arithmetic stays identical.
    public static final String ELIGIBLE_STAGE_NET_AT_CUTOFF = stageNetAtCutoff("eligible_stage_links");

    private static final String AGREEMENT_RECEIPT_JOIN = """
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
        """;

    /** Presence of a cash fact must not depend on a positive (or still present) legacy term.
     * A disconnected receipt is not a refund. Only one uniquely owned, fully reversed claim can clear it.
     * cfg(org,today,project_id) identifies the engineering project, never a customer-wide fallback. */
    public static final String UNLINKED_TOPPING_UNCLEARED = """
        SELECT EXISTS (
          SELECT 1 FROM cfg d JOIN fr_eng_project p ON p.company_id=d.org AND p.id=d.project_id
          JOIN fr_eng_collection x ON x.company_id=p.company_id AND x.project_id=p.id
        """ + AGREEMENT_RECEIPT_JOIN + """
            AND NOT EXISTS (SELECT 1 FROM fr_eng_collection other WHERE other.company_id=x.company_id
              AND other.receipt_id=x.receipt_id AND other.id<>x.id)
          LEFT JOIN (
        """ + CLIENT_REFUNDS_AT_CUTOFF + """
          ) f ON f.company_id=x.company_id AND f.receipt_id=x.receipt_id
          WHERE x.stage IN ('CAP_DONE','TOPPING') AND x.occurred_at<=d.today
            -- A valid formal receipt follows its current stage, including legitimate reassignment.
            AND NOT EXISTS (SELECT 1 FROM fr_sale_stage_receipt a JOIN fr_sale_payment_stage s
              ON s.id=a.stage_id AND s.company_id=a.company_id AND s.contract_id=a.contract_id AND NOT s.deleted
              WHERE a.company_id=p.company_id AND a.contract_id=p.sale_contract_id AND a.receipt_id=x.receipt_id
                AND s.customer_id=p.customer_id
                AND r.id IS NOT NULL AND r.received_date<=d.today AND r.status IN ('已登记','已撤销')
                AND a.amount_cents>0 AND a.amount_cents<=r.amount_cents)
            -- A mismatched formal link is not a second, refundable legacy claim.
            AND NOT (r.id IS NOT NULL AND r.received_date IS NOT NULL AND r.received_date<=d.today
              AND NOT EXISTS (SELECT 1 FROM fr_sale_stage_receipt sr WHERE sr.company_id=x.company_id
                AND sr.receipt_id=x.receipt_id)
              AND (r.status='已撤销' OR r.status='已登记' AND LEAST(r.amount_cents,x.amount_cents)<=COALESCE(f.refunded,0))))
        """;

    /** Check ownership before using a formal stage net. A null node index selects delivery installments. */
    public static final String PROJECT_GATE_VERIFIED = """
        SELECT EXISTS (
          SELECT 1 FROM cfg d JOIN fr_eng_project p ON p.company_id=d.org AND p.id=d.project_id
          WHERE p.sale_contract_id=d.contract_id
            AND NOT EXISTS (SELECT 1 FROM fr_eng_project other WHERE other.company_id=p.company_id
              AND other.sale_contract_id=p.sale_contract_id AND other.id<>p.id)
            AND NOT EXISTS (
              SELECT 1 FROM fr_sale_payment_stage s
              JOIN LATERAL (SELECT a.*,p.id project_id FROM fr_sale_stage_receipt a
                  WHERE a.company_id=s.company_id AND a.stage_id=s.id) x ON true
        """ + AGREEMENT_RECEIPT_JOIN + """
              WHERE s.company_id=p.company_id AND s.contract_id=p.sale_contract_id AND NOT s.deleted
                AND CASE WHEN d.node_idx IS NULL THEN NOT s.after_delivery ELSE
                  s.stage='CAP_DONE' OR s.trigger_type IN ('LEGACY_TOPPING','ON_TOPPING')
                  OR (s.trigger_type='NODE_COMPLETED' AND s.trigger_node_index=d.node_idx) END
                AND (x.contract_id<>s.contract_id OR r.id IS NULL OR r.received_date IS NULL
                  OR (d.node_idx IS NOT NULL AND r.received_date>d.today AND EXISTS (
                    SELECT 1 FROM fr_eng_collection mirror WHERE mirror.company_id=p.company_id
                      AND mirror.project_id=p.id AND mirror.receipt_id=x.receipt_id AND mirror.occurred_at<=d.today))
                  OR r.status NOT IN ('已登记','已撤销'))))
        """;

    /**
     * Current, read-only legacy terms. Supply cfg(org,today), agreement_projects(company_id,id)
     * already scoped to the reader, and ATTRIBUTION. A null amount means an unverifiable term,
     * not settlement. Keep source rows, contract accounting and dated cash-flow totals separate.
     */
    private static String agreements(String stageLinks, String collections, String projectRule) {
        return ("""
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
                    SELECT sum(f.contract_cents) FROM contract_refund_claims f
                    WHERE f.company_id=x.company_id AND f.receipt_id=x.receipt_id AND f.refund_date<=d.today
                  ),0) END
              END net
              FROM %2$s x
        """ + AGREEMENT_RECEIPT_JOIN + """
                -- Even a voided receipt needs one provable original; a broken link is never a zero.
                AND NOT EXISTS (SELECT 1 FROM %2$s other WHERE other.company_id=x.company_id
                  AND other.receipt_id=x.receipt_id AND other.id<>x.id)
                AND NOT EXISTS (SELECT 1 FROM %1$s sr WHERE sr.company_id=r.company_id
                  AND sr.receipt_id=r.id)
              LEFT JOIN contract_receipt_claims a ON a.company_id=r.company_id AND a.receipt_id=r.id
              WHERE x.company_id=t.company_id AND x.project_id=t.project_id
                AND x.stage=t.stage AND x.occurred_at<=d.today
            ) v
          ) n
          WHERE t.amount_cents>0 AND (t.create_time AT TIME ZONE 'Asia/Shanghai')::date<=d.today
            %3$s
        )
        """).formatted(stageLinks, collections, projectRule);
    }

    public static final String ENGINEERING_AGREEMENTS = agreements("fr_sale_stage_receipt", "fr_eng_collection", """
            AND p.sale_contract_id IS NULL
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
        """);

    /**
     * Dated reports supply cfg(org,today), signed_history and scoped agreement_projects.
     * Each eligible row already joins one project and its unique (project_id,stage) term.
     * A receipt must have exactly this one dated collection and no signed stage claim.
     * Thus its allocated amount is min(receipt,collection); as for formal stages, summing
     * positive refunds through the cutoff and capping once equals the ordered prefix.
     * Preserve the distinction between a missing collection (zero) and a broken link (null).
     */
    public static final String AT_CUTOFF = """
        dated_collections AS MATERIALIZED (
            SELECT x.id,x.company_id,x.project_id,x.stage,x.amount_cents,x.receipt_id,f.refunded,
                   count(*) OVER (PARTITION BY x.company_id,x.receipt_id) AS claim_count
            FROM fr_eng_collection x JOIN cfg d ON d.org=x.company_id AND x.occurred_at<=d.today
            LEFT JOIN (
            """ + CLIENT_REFUNDS_AT_CUTOFF + """
            ) f ON f.company_id=x.company_id AND f.receipt_id=x.receipt_id
        ), dated_stage_links AS (
            SELECT a.company_id,a.receipt_id FROM fr_sale_stage_receipt a
            JOIN signed_history c ON c.company_id=a.company_id AND c.id=a.contract_id
        ), agreement_lines AS (
            SELECT t.id,t.company_id,t.project_id,t.stage,t.amount_cents,x.id AS collection_id,
                CASE
                    WHEN x.receipt_id IS NULL THEN x.amount_cents
                    WHEN r.id IS NULL OR r.received_date IS NULL THEN NULL
                    WHEN r.status='已撤销' AND r.received_date<=d.today THEN 0
                    WHEN r.status='已登记' THEN CASE WHEN r.received_date>d.today THEN 0
                        ELSE GREATEST(0, LEAST(r.amount_cents,x.amount_cents)-COALESCE(x.refunded,0)) END
                END AS net
            FROM agreement_projects scope JOIN fr_eng_project p ON p.company_id=scope.company_id AND p.id=scope.id
            JOIN fr_eng_collection_term t ON t.company_id=p.company_id AND t.project_id=p.id
            CROSS JOIN cfg d
            LEFT JOIN dated_collections x ON x.company_id=t.company_id AND x.project_id=t.project_id AND x.stage=t.stage
            LEFT JOIN dated_stage_links sr ON sr.company_id=x.company_id AND sr.receipt_id=x.receipt_id
        """ + AGREEMENT_RECEIPT_JOIN + """
                AND x.claim_count=1 AND sr.receipt_id IS NULL
            WHERE t.amount_cents>0 AND (t.create_time AT TIME ZONE 'Asia/Shanghai')::date<=d.today
        ), agreement_totals AS (
            SELECT id,company_id,project_id,stage,amount_cents,COALESCE(sum(net),0)::bigint AS collected,
                   count(collection_id)<>count(net) AS needs_review
            FROM agreement_lines GROUP BY id,company_id,project_id,stage,amount_cents
        ), engineering_agreed_remaining AS (
            SELECT id,company_id,project_id,stage,amount_cents AS expected_cents,
                   CASE WHEN NOT needs_review THEN collected END AS confirmed_cents,
                   CASE WHEN NOT needs_review THEN GREATEST(0,amount_cents-collected) END AS amount,
                   needs_review
            FROM agreement_totals
        )
        """;
}
