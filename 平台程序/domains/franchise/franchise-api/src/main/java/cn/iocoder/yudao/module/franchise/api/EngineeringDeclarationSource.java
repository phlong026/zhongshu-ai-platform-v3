package cn.iocoder.yudao.module.franchise.api;

/** The original engineering event, not a customer, amount, or newest project, establishes provenance. */
public final class EngineeringDeclarationSource {
    private EngineeringDeclarationSource() {}

    /**
     * Join to declaration d and stage s. Only the issuing store's original event can
     * establish a project. Repeated events must agree, even for an unfrozen contract.
     */
    public static final String ORIGINAL_PROJECT = """
            LEFT JOIN LATERAL (
                SELECT count(*) > 0 AS engineering,
                       CASE WHEN count(DISTINCT e.payload::jsonb->>'projectId') = 1 AND bool_and((
                           e.actor_user_id=d.applicant_user_id AND e.actor_role_code IN ('engineer','project-manager')
                           AND e.payload::jsonb->>'projectId' IS NOT NULL
                           AND e.payload::jsonb->>'stageId'=s.id::text
                           AND e.payload::jsonb->>'stage'=s.stage
                           AND e.payload::jsonb->>'planVersion'=s.plan_version::text
                           AND e.payload::jsonb->>'amountCents'=d.amount_cents::text
                       ) IS TRUE) THEN min(e.payload::jsonb->>'projectId') END AS project_id
                FROM pf_command_event e
                WHERE e.domain='franchise' AND e.aggregate_type='fr-eng-project' AND e.command='eng-collection-declare'
                    AND e.org_id=d.company_id AND e.aggregate_id=d.id
            ) evidence ON true
            LEFT JOIN fr_eng_project original_project ON original_project.company_id=d.company_id
                AND original_project.customer_id=s.customer_id AND original_project.id::text=evidence.project_id
                AND (original_project.sale_contract_id IS NULL OR original_project.sale_contract_id=s.contract_id)
                AND EXISTS (SELECT 1 FROM fr_sale_contract original_contract
                    WHERE original_contract.id=s.contract_id AND original_contract.company_id=d.company_id
                      AND original_contract.customer_id=s.customer_id)
            """;

    /** Parameters: current company, original applicant. Append additional conjuncts for exact source IDs. */
    public static final String RETURNED = """
            SELECT d.id::text AS id, s.id::text AS "stageId", s.stage, s.plan_version AS "planVersion",
                   p.id::text AS "projectId", d.voucher_file_id::text AS "voucherFileId", d.create_time AS "createdAt"
            FROM fr_sale_collection_declaration d
            JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id AND NOT s.deleted
            JOIN fr_sale_contract c ON c.id=s.contract_id AND c.company_id=s.company_id AND c.customer_id=s.customer_id
                AND c.status='SIGNED' AND NOT c.deleted AND c.payment_plan_version=s.plan_version
            JOIN fr_eng_project p ON p.sale_contract_id=c.id AND p.company_id=c.company_id AND p.customer_id=c.customer_id
                AND p.status<>'ARCHIVED' AND (p.payment_plan_version IS NULL OR p.payment_plan_version=s.plan_version)
                AND (p.manager_user_id=d.applicant_user_id OR p.assigned_engineer_user_id=d.applicant_user_id)
            JOIN LATERAL (
                SELECT bool_and((
                    e.actor_user_id=d.applicant_user_id AND e.actor_role_code IN ('engineer','project-manager')
                    AND e.payload::jsonb->>'projectId'=p.id::text AND e.payload::jsonb->>'stageId'=s.id::text
                    AND e.payload::jsonb->>'stage'=s.stage AND e.payload::jsonb->>'planVersion'=s.plan_version::text
                ) IS TRUE) AS exact
                FROM pf_command_event e
                WHERE e.domain='franchise' AND e.aggregate_type='fr-eng-project' AND e.command='eng-collection-declare'
                    AND e.org_id=d.company_id AND e.aggregate_id=d.id
            ) evidence ON evidence.exact IS TRUE
            LEFT JOIN (
            """+UnifiedStageAccountPort.STAGE_NET+"""
            ) net ON net.company_id=s.company_id AND net.stage_id=s.id
            WHERE d.company_id=? AND d.applicant_user_id=? AND d.status='RETURNED' AND d.receipt_id IS NULL
                AND s.amount_cents>COALESCE(net.collected,0)
                AND NOT EXISTS (SELECT 1 FROM fr_sale_contract newer WHERE newer.company_id=c.company_id
                    AND newer.customer_id=c.customer_id AND newer.status='SIGNED' AND NOT newer.deleted AND newer.id>c.id)
                AND (s.stage<>'CAP_DONE' OR EXISTS (SELECT 1 FROM fr_eng_plan_node n
                    WHERE n.company_id=p.company_id AND n.project_id=p.id AND n.milestone='TOPPING' AND n.status='DONE'))
            """;

    public static String path(String project, String stageId, String stage, String version, String declaration) {
        return "/pages/build/record/index?view=collection-resubmit&id="+project+"&stage="+stage+"&installmentId="+stageId
                +"&planVersion="+version+"&returnDeclarationId="+declaration;
    }
}
