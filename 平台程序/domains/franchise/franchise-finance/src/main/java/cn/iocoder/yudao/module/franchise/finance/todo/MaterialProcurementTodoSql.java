package cn.iocoder.yudao.module.franchise.finance.todo;

import static cn.iocoder.yudao.module.franchise.api.MaterialPayableReviewSql.MATERIAL_REVIEW_ID;

/** Procurement work is a projection of engineering and finance facts, never a new payable. */
final class MaterialProcurementTodoSql {
    private MaterialProcurementTodoSql() {}

    /** The workbench binds q to the original payable. Both review types replace ordinary payment. */
    static final String ORDINARY_PAYMENT_ALLOWED = """
        (q.stage IS DISTINCT FROM 'engineering' OR (
          NOT EXISTS (SELECT 1 FROM fr_eng_supply s
            WHERE s.company_id=q.company_id AND s.project_id=q.project_id
              AND s.payable_id=q.id AND s.status='PENDING_TERMS')
          AND %s IS NULL
        ))
        """.formatted(MATERIAL_REVIEW_ID);

    static final String TERMS = """
        SELECT s.id AS supply_id, s.project_id, s.material_id, m.material_plan_id,
               s.payable_id, s.update_time AS since, p.name AS project_name, m.name AS material_name
        FROM fr_eng_supply s
        JOIN fr_eng_material m ON m.id=s.material_id AND m.company_id=s.company_id AND m.project_id=s.project_id
        JOIN fr_eng_project p ON p.id=s.project_id AND p.company_id=s.company_id
        LEFT JOIN fr_fin_payable q ON q.id=s.payable_id AND q.company_id=s.company_id
          AND q.project_id=s.project_id AND NOT q.deleted
        WHERE s.company_id=? AND s.payer='STORE' AND s.status='PENDING_TERMS'
          AND m.status='SUBMITTED' AND m.quantity>0 AND m.quantity=s.quantity
          AND p.status<>'ARCHIVED'
          AND (s.payable_id IS NULL OR (q.stage='engineering' AND q.status='进行中'
            AND (q.source_type IS NULL OR (q.source_type='engineering'
              AND q.source_ref=('engineering-payable:' || s.project_id || ':' || s.id)))
            AND NOT EXISTS (SELECT 1 FROM fr_fin_payment t
              WHERE t.company_id=s.company_id AND t.payable_id=q.id AND t.status='已核实' AND NOT t.deleted)
          ))
        """;

    static final String CANCELLATIONS = """
        WITH pending AS (
          SELECT q.id AS payable_id, q.project_id, q.recipient, p.name AS project_name,
                 %s AS review_id
          FROM fr_fin_payable q
          JOIN fr_eng_project p ON p.id=q.project_id AND p.company_id=q.company_id
          WHERE q.company_id=? AND q.stage='engineering' AND q.status IN ('进行中','已结清') AND NOT q.deleted
        )
        SELECT pending.*, e.occurred_at AS since
        FROM pending JOIN pf_command_event e ON e.id=pending.review_id::bigint
        """.formatted(MATERIAL_REVIEW_ID);
}
