-- V3 read-only closeout inventory. No data correction, backfill, deletion or migration.
-- Run with psql -X -v ON_ERROR_STOP=1 -v tenant=<id> -v company_ids='[<id>]'
--   -v test_org_ids='[]' -f <this file>. Empty test_org_ids must be explicitly confirmed.
-- Use an authorized read-only DB connection; capture the result securely. IDs are text, amounts cents.
-- Invalid/mixed/duplicate scope emits INVALID_SCOPE only; zero candidate rows do not by themselves prove reconciliation.
\set ON_ERROR_STOP on
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
-- BEGIN AUDIT QUERY
WITH
input AS (
    SELECT :'tenant'::bigint AS tenant_id, :'company_ids'::jsonb AS companies, :'test_org_ids'::jsonb AS tests
),
requested AS (
    SELECT value::bigint AS company_id FROM input CROSS JOIN LATERAL jsonb_array_elements_text(companies)
),
test_orgs AS (
    SELECT value::bigint AS company_id FROM input CROSS JOIN LATERAL jsonb_array_elements_text(tests)
),
matched AS (
    SELECT DISTINCT r.company_id
    FROM requested r
    JOIN pf_org_unit o ON o.dept_id=r.company_id AND o.kind='ORG'
    JOIN system_dept d ON d.id=o.dept_id
    CROSS JOIN input i
    WHERE d.tenant_id=i.tenant_id AND r.company_id>0
),
guard AS (
    SELECT i.tenant_id>0
       AND (SELECT count(*) FROM requested) BETWEEN 1 AND 500
       AND (SELECT count(*) FROM requested)=(SELECT count(*) FROM matched)
       AND (SELECT count(*) FROM test_orgs)=(SELECT count(DISTINCT company_id) FROM test_orgs)
       AND NOT EXISTS (SELECT 1 FROM test_orgs t WHERE NOT EXISTS (
           SELECT 1 FROM matched m WHERE m.company_id=t.company_id)) AS ok
    FROM input i
),
scope AS (
    SELECT m.company_id, EXISTS(SELECT 1 FROM test_orgs t WHERE t.company_id=m.company_id) AS test_org
    FROM matched m CROSS JOIN guard g WHERE g.ok
),
scope_evidence AS (
    SELECT 'SCOPE'::text AS kind, NULL::text AS company_id, NULL::boolean AS test_org,
           NULL::text AS record_id, NULL::text AS related_id,
           CASE WHEN g.ok THEN 'SCOPE_OK' ELSE 'INVALID_SCOPE' END::text AS review_code,
           jsonb_build_object('tenantId',i.tenant_id::text,'requestedCount',(SELECT count(*) FROM requested),
             'matchedCount',(SELECT count(*) FROM matched),'testCount',(SELECT count(*) FROM test_orgs),
             'snapshotAt',transaction_timestamp()) AS details
    FROM guard g CROSS JOIN input i
),
contract_candidates AS (
    SELECT c.*
    FROM scope s JOIN fr_sale_contract c ON c.company_id=s.company_id AND NOT c.deleted
    WHERE c.status='SIGNED' OR EXISTS(
        SELECT 1 FROM fr_eng_project p WHERE p.company_id=c.company_id AND p.sale_contract_id=c.id)
),
project_matches AS (
    SELECT c.company_id,c.id AS contract_id,
        count(p.id) FILTER (WHERE p.sale_contract_id=c.id) AS frozen_count,
        count(p.id) FILTER (WHERE p.sale_contract_id IS NULL) AS fallback_count,
        min(p.id) FILTER (WHERE p.sale_contract_id=c.id) AS frozen_project_id,
        min(p.id) FILTER (WHERE p.sale_contract_id IS NULL) AS fallback_project_id
    FROM contract_candidates c
    LEFT JOIN fr_eng_project p ON p.company_id=c.company_id AND
        (p.sale_contract_id=c.id OR (c.status='SIGNED' AND p.sale_contract_id IS NULL AND p.customer_id=c.customer_id))
    GROUP BY c.company_id,c.id
),
project_choice AS (
    SELECT company_id,contract_id,frozen_count,fallback_count,
        CASE WHEN frozen_count=1 THEN frozen_project_id
             WHEN frozen_count=0 AND fallback_count=1 THEN fallback_project_id ELSE NULL END AS project_id,
        CASE WHEN frozen_count=1 THEN 'FROZEN'
             WHEN frozen_count=0 AND fallback_count=1 THEN 'ACTIVE_CONTRACT_FALLBACK'
             WHEN frozen_count=0 AND fallback_count=0 THEN 'NONE'
             WHEN frozen_count>1 THEN 'AMBIGUOUS_FROZEN'
             ELSE 'AMBIGUOUS_FALLBACK' END AS project_link
    FROM project_matches
),
date_candidates AS (
    SELECT 'DATE_STAGE'::text AS kind,s.company_id::text,s.test_org,st.id::text AS record_id,p.id::text AS related_id,
        CASE WHEN COALESCE(cross_ref.count,0)>0 THEN 'REVIEW_CROSS_COMPANY_REFUND_REFERENCE'
             WHEN st.after_delivery THEN 'REVIEW_DATE_ALREADY_MARKED_AFTER_DELIVERY'
             WHEN COALESCE(net.collected,0)>=st.amount_cents THEN 'REVIEW_DATE_ALREADY_COVERED'
             WHEN pc.project_link LIKE 'AMBIGUOUS%' THEN 'REVIEW_AMBIGUOUS_PROJECT_LINK'
             WHEN p.id IS NULL THEN 'REVIEW_DATE_WITHOUT_PROJECT'
             WHEN cl.delivered_at IS NOT NULL AND st.due_date>cl.delivered_at THEN 'REVIEW_DATE_AFTER_RECORDED_DELIVERY'
             ELSE 'REVIEW_DATE_GATE_CLAUSE' END AS review_code,
        jsonb_build_object('contractId',c.id::text,'contractStatus',c.status,'customerId',c.customer_id::text,
            'stageCode',st.stage,'planVersion',st.plan_version,'dueDate',st.due_date,'afterDelivery',st.after_delivery,
            'expectedCents',st.amount_cents::text,'gateNetCents',COALESCE(net.collected,0)::text,
            'gateGapCents',GREATEST(0,st.amount_cents-COALESCE(net.collected,0))::text,
            'crossCompanyRefundCount',COALESCE(cross_ref.count,0),
            'contractEvidencePresent',c.asset_id IS NOT NULL,'signedDate',c.signed_date,
            'projectLink',pc.project_link,'frozenProjectCandidates',pc.frozen_count,'fallbackProjectCandidates',pc.fallback_count,
            'projectStatus',p.status,'actualDelivery',cl.delivered_at,
            'lastRecordedCompletion',(SELECT max(n.completed_at) FROM fr_eng_plan_node n WHERE n.company_id=p.company_id AND n.project_id=p.id)) AS details
    FROM scope s JOIN contract_candidates c ON c.company_id=s.company_id
    JOIN fr_sale_payment_stage st ON st.company_id=c.company_id AND st.contract_id=c.id AND NOT st.deleted AND st.trigger_type='DATE'
    LEFT JOIN project_choice pc ON pc.company_id=c.company_id AND pc.contract_id=c.id
    LEFT JOIN fr_eng_project p ON p.company_id=pc.company_id AND p.id=pc.project_id
    LEFT JOIN fr_eng_closure cl ON cl.company_id=p.company_id AND cl.project_id=p.id
    LEFT JOIN LATERAL (
        SELECT count(*) AS count
        FROM fr_sale_stage_receipt x JOIN fr_fin_refund g ON g.receipt_id=x.receipt_id
        WHERE x.company_id=st.company_id AND x.stage_id=st.id AND g.company_id<>x.company_id
          AND g.status='已核实' AND g.replaced_by_id IS NULL AND NOT g.deleted
    ) cross_ref ON true
    LEFT JOIN LATERAL (
        SELECT SUM(x.amount_cents-COALESCE((
            SELECT SUM(g.amount_cents) FROM fr_fin_refund g
            WHERE g.receipt_id=x.receipt_id AND g.company_id=x.company_id
              AND g.status='已核实' AND g.replaced_by_id IS NULL AND NOT g.deleted
        ),0))::bigint AS collected
        FROM fr_sale_stage_receipt x WHERE x.company_id=st.company_id AND x.stage_id=st.id
    ) net ON true
)
SELECT * FROM (
    SELECT * FROM scope_evidence UNION ALL SELECT * FROM date_candidates
) report
ORDER BY CASE WHEN kind='SCOPE' THEN 0 ELSE 1 END,company_id,record_id,related_id;
-- END AUDIT QUERY
ROLLBACK;
