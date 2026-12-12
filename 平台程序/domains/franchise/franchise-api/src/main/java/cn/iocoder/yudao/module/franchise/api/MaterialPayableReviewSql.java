package cn.iocoder.yudao.module.franchise.api;

/** Current cancelled-material review event; caller must bind the payable alias q and scope the company. */
public final class MaterialPayableReviewSql {
    private MaterialPayableReviewSql() {}
    public static final String MATERIAL_REVIEW_ID = """
        (SELECT a.id::text
         FROM fr_eng_supply s
         JOIN LATERAL (
           SELECT e.id,e.payload::jsonb->>'quantity' AS quantity
           FROM pf_command_event e
           WHERE e.domain='franchise' AND e.org_id=s.company_id
             AND e.aggregate_type='fr-eng-project' AND e.aggregate_id=s.project_id
             AND e.command='eng-material-adjust' AND e.payload::jsonb->>'materialId'=s.material_id::text
           ORDER BY e.revision DESC LIMIT 1
         ) a ON a.quantity IN ('0','0.0','0.00','0.000')
         WHERE q.stage='engineering' AND NOT q.deleted AND q.status IN ('进行中','已结清')
           AND s.company_id=q.company_id AND s.project_id=q.project_id AND s.payable_id=q.id
           AND s.status='CANCELLED' AND s.quantity=0
           AND NOT EXISTS (SELECT 1 FROM pf_command_event e
             WHERE e.domain='franchise' AND e.org_id=q.company_id
               AND e.aggregate_type='fin-material-review' AND e.aggregate_id=a.id
               AND e.command='fin-payable-material-review')
         ORDER BY a.id DESC LIMIT 1)
        """;
}
