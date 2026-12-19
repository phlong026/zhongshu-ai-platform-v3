package cn.iocoder.yudao.module.franchise.finance;

/** A physical return is eligible only when its one original supply and payable can be proven. */
public final class MaterialReturnResolutionSql {
    private MaterialReturnResolutionSql() {}

    private static final String MATERIAL_AND_SUPPLY = """
        FROM fr_eng_material_movement v
        JOIN fr_eng_project p ON p.id=v.project_id AND p.company_id=v.company_id
        JOIN fr_eng_material m ON m.id=v.material_id AND m.project_id=v.project_id AND m.company_id=v.company_id
        LEFT JOIN LATERAL (
          SELECT s1.id,s1.supplier,s1.status,s1.payer,s1.payable_id,count(*) OVER() AS source_count
          FROM fr_eng_supply s1
          WHERE s1.company_id=v.company_id AND s1.project_id=v.project_id AND s1.material_id=v.material_id
          ORDER BY s1.id LIMIT 1
        ) s ON s.source_count=1
        """;

    public static final String SOURCE = MATERIAL_AND_SUPPLY + """
        LEFT JOIN fr_fin_payable q ON q.id=s.payable_id AND q.company_id=v.company_id AND q.project_id=v.project_id
          AND q.stage='engineering' AND q.status IN ('进行中','已结清') AND NOT q.deleted
        """;

    private static final String EXACT_ORIGINAL = """
        s.id IS NOT NULL AND q.id IS NOT NULL AND m.status='SUBMITTED' AND s.payer='STORE'
          AND (q.source_type IS NULL OR q.source_type='engineering')
          AND (q.source_ref IS NULL OR q.source_ref=('engineering-payable:' || q.project_id || ':' || s.id))
          AND NOT EXISTS (SELECT 1 FROM fr_eng_supply other
            WHERE other.company_id=q.company_id AND other.payable_id=q.id AND other.id<>s.id)
        """;

    // An amount under procurement review is identifiable, but not ready for a settlement write.
    public static final String ELIGIBLE = "(" + EXACT_ORIGINAL + " AND s.status='READY_FINANCE')";

    /** v is the exact return, s is its sole supply, q its original payable. A void refund reopens the task. */
    public static final String PENDING = """
        NOT EXISTS (
          SELECT 1 FROM fr_fin_material_return_resolution a
          WHERE a.company_id=v.company_id AND a.movement_id=v.id
            AND a.supply_id=s.id AND a.payable_id=q.id
            AND a.version=(SELECT max(x.version) FROM fr_fin_material_return_resolution x
                           WHERE x.company_id=v.company_id AND x.movement_id=v.id)
            AND (a.outcome='NONE' OR (a.outcome IN ('ADJUSTMENT','REFUND')
              AND EXISTS (SELECT 1 FROM fr_fin_payable_terms t WHERE t.company_id=a.company_id
                           AND t.payable_id=a.payable_id AND t.version=a.terms_version AND t.kind='ADJUST'
                           AND t.total_cents=a.terms_total_cents
                           AND t.total_cents+a.settled_cents=(
                               SELECT CASE WHEN prior.kind<>'LEGACY' THEN prior.total_cents END
                               FROM fr_fin_payable_terms prior
                               WHERE prior.company_id=t.company_id AND prior.payable_id=t.payable_id
                                 AND (prior.effective_date,(prior.kind='ADJUST'),prior.version)
                                     < (t.effective_date,true,t.version)
                               ORDER BY prior.effective_date DESC,(prior.kind='ADJUST') DESC,prior.version DESC LIMIT 1))
              AND (a.outcome='ADJUSTMENT' OR EXISTS (
                   SELECT 1 FROM fr_fin_refund f JOIN fr_fin_payment pay ON pay.id=f.payment_id AND pay.company_id=f.company_id
                   WHERE f.company_id=a.company_id AND f.id=a.refund_id AND pay.payable_id=a.payable_id
                     AND f.refund_direction='expense' AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
                     AND f.amount_cents=a.settled_cents AND pay.status='已核实' AND NOT pay.deleted
              ))
            ))
        )
        """;
    /** Each hold survives the other. Requoting a proven original still holds its pending return, without making it settleable. */
    public static final String ALLOW_ORDINARY_PAYMENT = "(q.stage IS DISTINCT FROM 'engineering' OR NOT EXISTS (SELECT 1 "
            + MATERIAL_AND_SUPPLY + """
            WHERE v.company_id=q.company_id AND v.project_id=q.project_id AND s.payable_id=q.id
              AND v.kind='RETURN' AND v.settlement_status='PENDING_SETTLE' AND
            """ + EXACT_ORIGINAL + " AND s.status IN ('READY_FINANCE','PENDING_TERMS') AND " + PENDING + "))";
}
