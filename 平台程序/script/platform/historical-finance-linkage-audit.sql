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
financial_totals AS (
    SELECT 'FINANCE_TOTALS'::text AS kind,s.company_id::text,s.test_org,NULL::text AS record_id,NULL::text AS related_id,
           'RAW_FACTS_NOT_RECONCILED'::text AS review_code,
           jsonb_build_object(
             'receiptCount',(SELECT count(*) FROM fr_fin_receipt r WHERE r.company_id=s.company_id),
             'registeredReceiptGrossCents',(SELECT COALESCE(sum(r.amount_cents),0)::text FROM fr_fin_receipt r WHERE r.company_id=s.company_id AND NOT r.deleted AND r.status='已登记'),
             'paymentCount',(SELECT count(*) FROM fr_fin_payment m WHERE m.company_id=s.company_id),
             'companyPaymentGrossCents',(SELECT COALESCE(sum(m.amount_cents),0)::text FROM fr_fin_payment m WHERE m.company_id=s.company_id AND NOT m.deleted AND m.status='已核实' AND m.funding_type='COMPANY'),
             'employeePaymentGrossCents',(SELECT COALESCE(sum(m.amount_cents),0)::text FROM fr_fin_payment m WHERE m.company_id=s.company_id AND NOT m.deleted AND m.status='已核实' AND m.funding_type='EMPLOYEE'),
             'refundCount',(SELECT count(*) FROM fr_fin_refund f WHERE f.company_id=s.company_id),
             'crossCompanyRefundReferenceCount',(SELECT count(*) FROM fr_fin_refund f JOIN fr_fin_receipt r ON r.id=f.receipt_id WHERE NOT f.deleted AND f.refund_direction='client' AND f.company_id<>r.company_id AND (f.company_id=s.company_id OR r.company_id=s.company_id)),
             'verifiedClientRefundGrossCents',(SELECT COALESCE(sum(f.amount_cents),0)::text FROM fr_fin_refund f WHERE f.company_id=s.company_id AND NOT f.deleted AND f.status='已核实' AND f.refund_direction='client'),
             'verifiedCompanyExpenseReturnGrossCents',(SELECT COALESCE(sum(f.amount_cents),0)::text FROM fr_fin_refund f WHERE f.company_id=s.company_id AND NOT f.deleted AND f.status='已核实' AND f.refund_direction='expense' AND f.funding_type='COMPANY'),
             'verifiedEmployeeExpenseReturnGrossCents',(SELECT COALESCE(sum(f.amount_cents),0)::text FROM fr_fin_refund f WHERE f.company_id=s.company_id AND NOT f.deleted AND f.status='已核实' AND f.refund_direction='expense' AND f.funding_type='EMPLOYEE'),
             'payableCount',(SELECT count(*) FROM fr_fin_payable q WHERE q.company_id=s.company_id),
             'activePayableGrossCents',(SELECT COALESCE(sum(q.total_cents),0)::text FROM fr_fin_payable q WHERE q.company_id=s.company_id AND NOT q.deleted AND q.status<>'已作废'),
             'voidedPayableCount',(SELECT count(*) FROM fr_fin_payable q WHERE q.company_id=s.company_id AND NOT q.deleted AND q.status='已作废'),
             'abnormalFundCount',(SELECT count(*) FROM fr_fin_abnormal_fund a WHERE a.company_id=s.company_id AND NOT a.deleted),
             'pendingAbnormalFundCount',(SELECT count(*) FROM fr_fin_abnormal_fund a WHERE a.company_id=s.company_id AND NOT a.deleted AND a.status='已核待关联'),
             'pendingAbnormalFundGrossCents',(SELECT COALESCE(sum(a.amount_cents),0)::text FROM fr_fin_abnormal_fund a WHERE a.company_id=s.company_id AND NOT a.deleted AND a.status='已核待关联'),
             'undatedAbnormalFundCount',(SELECT count(*) FROM fr_fin_abnormal_fund a WHERE a.company_id=s.company_id AND NOT a.deleted AND a.status='已核待关联' AND a.business_date IS NULL),
             'transactionIdentityCount',(SELECT count(*) FROM fr_fin_txn_no t WHERE t.company_id=s.company_id),
             'activeTransactionIdentityCount',(SELECT count(*) FROM fr_fin_txn_no t WHERE t.company_id=s.company_id AND NOT t.closed),
             'closedTransactionIdentityCount',(SELECT count(*) FROM fr_fin_txn_no t WHERE t.company_id=s.company_id AND t.closed),
             'transactionIdentityByOwnerType',COALESCE((SELECT jsonb_object_agg(x.owner_type,x.rows) FROM
                 (SELECT t.owner_type,count(*) AS rows FROM fr_fin_txn_no t WHERE t.company_id=s.company_id GROUP BY t.owner_type) x),'{}'::jsonb),
             'receiptRevisionCount',(SELECT count(*) FROM fr_fin_receipt_revision v JOIN fr_fin_receipt r ON r.id=v.receipt_id WHERE r.company_id=s.company_id),
             'receiptSourceFacts',COALESCE((SELECT jsonb_object_agg(x.source_key,jsonb_build_object('count',x.rows,'grossCents',x.gross_cents::text)) FROM
                 (SELECT COALESCE(r.source_type,'<NULL>') AS source_key,count(*) AS rows,COALESCE(sum(r.amount_cents),0) AS gross_cents
                  FROM fr_fin_receipt r WHERE r.company_id=s.company_id AND NOT r.deleted AND r.status='已登记' GROUP BY COALESCE(r.source_type,'<NULL>')) x),'{}'::jsonb),
             'payableSourceFacts',COALESCE((SELECT jsonb_object_agg(x.source_key,jsonb_build_object('count',x.rows,'grossCents',x.gross_cents::text)) FROM
                 (SELECT COALESCE(q.source_type,'<NULL>')||':'||q.status AS source_key,count(*) AS rows,COALESCE(sum(q.total_cents),0) AS gross_cents
                  FROM fr_fin_payable q WHERE q.company_id=s.company_id AND NOT q.deleted GROUP BY COALESCE(q.source_type,'<NULL>'),q.status) x),'{}'::jsonb),
             'bookCount',(SELECT count(*) FROM fr_fin_book b WHERE b.company_id=s.company_id)
           ) AS details
    FROM scope s
),
project_refs AS (
    SELECT 'PROJECT_CONTRACT'::text AS kind,p.company_id::text,s.test_org,p.id::text AS record_id,p.sale_contract_id::text AS related_id,
      CASE WHEN p.sale_contract_id IS NULL THEN 'REVIEW_UNLINKED_MAIN_PROJECT'
           WHEN c.id IS NULL THEN 'REVIEW_MISSING_OR_OUT_OF_SCOPE_CONTRACT'
           WHEN p.customer_id IS NOT NULL AND c.customer_id IS DISTINCT FROM p.customer_id THEN 'REVIEW_CUSTOMER_MISMATCH'
           ELSE 'REVIEW_INACTIVE_ORIGINAL_CONTRACT' END AS review_code,
      jsonb_build_object('sourceType',p.source_type,'projectStatus',p.status,'customerId',p.customer_id::text,
        'originalContractStatus',c.status,'originalContractDeleted',c.deleted,
        'signedContractCandidates',(SELECT count(*) FROM fr_sale_contract q WHERE q.company_id=p.company_id AND q.customer_id=p.customer_id AND q.status='SIGNED' AND NOT q.deleted),
        'mainProjectCandidates',(SELECT count(*) FROM fr_eng_project q WHERE q.company_id=p.company_id AND q.customer_id=p.customer_id AND q.parent_project_id IS NULL),
        'legacyCollectionRows',(SELECT count(*) FROM fr_eng_collection e WHERE e.company_id=p.company_id AND e.project_id=p.id),
        'directReceiptRows',(SELECT count(*) FROM fr_fin_receipt r WHERE r.company_id=p.company_id AND r.project_id=p.id AND NOT r.deleted)) AS details
    FROM fr_eng_project p JOIN scope s ON s.company_id=p.company_id
    LEFT JOIN fr_sale_contract c ON c.company_id=p.company_id AND c.id=p.sale_contract_id
    WHERE (p.sale_contract_id IS NULL AND p.parent_project_id IS NULL)
       OR (p.sale_contract_id IS NOT NULL AND (c.id IS NULL OR c.deleted OR c.status<>'SIGNED'
           OR (p.customer_id IS NOT NULL AND c.customer_id IS DISTINCT FROM p.customer_id)))
),
book_refs AS (
    SELECT 'PRELIMINARY_BOOK'::text AS kind,b.company_id::text,s.test_org,b.id::text AS record_id,b.project_id::text AS related_id,
      CASE WHEN b.customer_id IS NULL THEN 'REVIEW_MISSING_BOOK_CUSTOMER'
           WHEN b.project_id IS NULL THEN 'REVIEW_UNLINKED_BOOK'
           WHEN p.id IS NULL THEN 'REVIEW_MISSING_OR_OUT_OF_SCOPE_PROJECT'
           WHEN p.customer_id IS DISTINCT FROM b.customer_id THEN 'REVIEW_BOOK_CUSTOMER_MISMATCH'
           WHEN b.commission_id IS NOT NULL AND p.source_commission_id IS DISTINCT FROM b.commission_id THEN 'REVIEW_BOOK_COMMISSION_MISMATCH'
           ELSE 'REVIEW_BOOK_CONTRACT_SCOPE' END AS review_code,
      jsonb_build_object('customerId',b.customer_id::text,'commissionId',b.commission_id::text,
        'originalProjectContractId',p.sale_contract_id::text,
        'projectCandidates',(SELECT count(*) FROM fr_eng_project q WHERE q.company_id=b.company_id AND q.customer_id=b.customer_id
            AND (b.commission_id IS NULL OR q.source_commission_id=b.commission_id)),
        'allocatedContractCount',(SELECT count(DISTINCT a.contract_id) FROM fr_fin_receipt r
            JOIN fr_sale_stage_receipt a ON a.company_id=r.company_id AND a.receipt_id=r.id
            WHERE r.company_id=b.company_id AND r.book_id=b.id AND NOT r.deleted),
        'receiptRows',(SELECT count(*) FROM fr_fin_receipt r WHERE r.company_id=b.company_id AND r.book_id=b.id),
        'payableRows',(SELECT count(*) FROM fr_fin_payable q WHERE q.company_id=b.company_id AND q.book_id=b.id)) AS details
    FROM fr_fin_book b JOIN scope s ON s.company_id=b.company_id
    LEFT JOIN fr_eng_project p ON p.company_id=b.company_id AND p.id=b.project_id
    WHERE b.customer_id IS NULL OR b.project_id IS NULL OR p.id IS NULL OR p.customer_id IS DISTINCT FROM b.customer_id
       OR (b.commission_id IS NOT NULL AND p.source_commission_id IS DISTINCT FROM b.commission_id)
       OR EXISTS(SELECT 1 FROM fr_fin_receipt r JOIN fr_sale_stage_receipt a ON a.company_id=r.company_id AND a.receipt_id=r.id
                 WHERE r.company_id=b.company_id AND r.book_id=b.id AND NOT r.deleted AND a.contract_id IS DISTINCT FROM p.sale_contract_id)
),
stage_refs AS (
    SELECT 'CONTRACT_RECEIPT'::text AS kind,a.company_id::text,s.test_org,a.receipt_id::text AS record_id,a.stage_id::text AS related_id,
      CASE WHEN r.id IS NULL THEN 'REVIEW_MISSING_OR_OUT_OF_SCOPE_RECEIPT'
           WHEN c.id IS NULL OR st.id IS NULL OR st.contract_id IS DISTINCT FROM a.contract_id THEN 'REVIEW_STAGE_CONTRACT_REFERENCE'
           WHEN r.deleted OR r.status<>'已登记' THEN 'REVIEW_INACTIVE_RECEIPT'
           WHEN r.customer_id IS NOT NULL AND r.customer_id IS DISTINCT FROM c.customer_id THEN 'REVIEW_RECEIPT_CUSTOMER_MISMATCH'
           WHEN r.project_id IS NOT NULL AND (p.id IS NULL OR p.sale_contract_id IS DISTINCT FROM a.contract_id) THEN 'REVIEW_RECEIPT_PROJECT_CONTRACT'
           ELSE 'REVIEW_RECEIPT_BOOK_SCOPE' END AS review_code,
      jsonb_build_object('contractId',a.contract_id::text,'amountCents',a.amount_cents::text,
        'receiptAmountCents',r.amount_cents::text,'receiptStatus',r.status,'receiptProjectId',r.project_id::text,
        'receiptBookId',r.book_id::text,'bookProjectId',b.project_id::text,'originalProjectContractId',p.sale_contract_id::text) AS details
    FROM fr_sale_stage_receipt a JOIN scope s ON s.company_id=a.company_id
    LEFT JOIN fr_fin_receipt r ON r.company_id=a.company_id AND r.id=a.receipt_id
    LEFT JOIN fr_sale_contract c ON c.company_id=a.company_id AND c.id=a.contract_id
    LEFT JOIN fr_sale_payment_stage st ON st.company_id=a.company_id AND st.id=a.stage_id
    LEFT JOIN fr_eng_project p ON p.company_id=a.company_id AND p.id=r.project_id
    LEFT JOIN fr_fin_book b ON b.company_id=a.company_id AND b.id=r.book_id
    LEFT JOIN fr_eng_project bp ON bp.company_id=a.company_id AND bp.id=b.project_id
    WHERE r.id IS NULL OR c.id IS NULL OR st.id IS NULL OR st.contract_id IS DISTINCT FROM a.contract_id
       OR r.deleted OR r.status<>'已登记'
       OR (r.customer_id IS NOT NULL AND r.customer_id IS DISTINCT FROM c.customer_id)
       OR (r.project_id IS NOT NULL AND (p.id IS NULL OR p.sale_contract_id IS DISTINCT FROM a.contract_id))
       OR (r.book_id IS NOT NULL AND (b.id IS NULL OR
            (b.customer_id IS NOT NULL AND b.customer_id IS DISTINCT FROM c.customer_id) OR
            (b.project_id IS NOT NULL AND (bp.id IS NULL OR bp.sale_contract_id IS DISTINCT FROM a.contract_id))))
),
payment_refs AS (
    SELECT 'PAYMENT_PAYABLE'::text AS kind,m.company_id::text,s.test_org,m.id::text AS record_id,m.payable_id::text AS related_id,
      CASE WHEN q.id IS NULL THEN 'REVIEW_MISSING_OR_OUT_OF_SCOPE_PAYABLE'
           ELSE 'REVIEW_PAYMENT_PROJECT_MISMATCH' END AS review_code,
      jsonb_build_object('amountCents',m.amount_cents::text,'status',m.status,'fundingType',m.funding_type,
        'paymentProjectId',m.project_id::text,'payableProjectId',q.project_id::text) AS details
    FROM fr_fin_payment m JOIN scope s ON s.company_id=m.company_id
    LEFT JOIN fr_fin_payable q ON q.company_id=m.company_id AND q.id=m.payable_id
    WHERE NOT m.deleted AND (q.id IS NULL OR
        (m.project_id IS NOT NULL AND q.project_id IS NOT NULL AND m.project_id<>q.project_id))
),
refund_refs AS (
    SELECT 'REFUND_ORIGIN'::text AS kind,f.company_id::text,s.test_org,f.id::text AS record_id,
      CASE WHEN f.refund_direction='expense' THEN f.payment_id::text ELSE f.receipt_id::text END AS related_id,
      'REVIEW_MISSING_OR_OUT_OF_SCOPE_REFUND_ORIGIN'::text AS review_code,
      jsonb_build_object('amountCents',f.amount_cents::text,'direction',f.refund_direction,'fundingType',f.funding_type,'status',f.status) AS details
    FROM fr_fin_refund f JOIN scope s ON s.company_id=f.company_id
    LEFT JOIN fr_fin_receipt r ON r.company_id=f.company_id AND r.id=f.receipt_id
    LEFT JOIN fr_fin_payment m ON m.company_id=f.company_id AND m.id=f.payment_id
    WHERE NOT f.deleted AND ((f.refund_direction='client' AND r.id IS NULL) OR (f.refund_direction='expense' AND m.id IS NULL))
) ,cross_company_refund_refs AS (
    SELECT 'REFUND_CROSS_COMPANY_RECEIPT'::text AS kind,
      CASE WHEN sr.company_id IS NOT NULL THEN r.company_id ELSE f.company_id END::text AS company_id,
      CASE WHEN sr.company_id IS NOT NULL THEN sr.test_org ELSE sf.test_org END AS test_org,
      CASE WHEN sf.company_id IS NOT NULL THEN f.id::text ELSE NULL::text END AS record_id,
      CASE WHEN sr.company_id IS NOT NULL THEN r.id::text ELSE NULL::text END AS related_id,
      'REVIEW_CROSS_COMPANY_REFUND_REFERENCE'::text AS review_code,
      jsonb_build_object('scopeSide',CASE WHEN sr.company_id IS NOT NULL THEN 'RECEIPT' ELSE 'REFUND' END,
        'receiptInScope',sr.company_id IS NOT NULL,'refundInScope',sf.company_id IS NOT NULL,
        'refundStatus',CASE WHEN sf.company_id IS NOT NULL THEN f.status ELSE NULL END,
        'amountCents',CASE WHEN sf.company_id IS NOT NULL THEN f.amount_cents::text ELSE NULL END) AS details
    FROM fr_fin_refund f JOIN fr_fin_receipt r ON r.id=f.receipt_id
    LEFT JOIN scope sr ON sr.company_id=r.company_id
    LEFT JOIN scope sf ON sf.company_id=f.company_id
    WHERE NOT f.deleted AND f.refund_direction='client' AND f.company_id<>r.company_id
      AND (sr.company_id IS NOT NULL OR sf.company_id IS NOT NULL)
)
SELECT * FROM (
    SELECT * FROM scope_evidence UNION ALL SELECT * FROM financial_totals
    UNION ALL SELECT * FROM project_refs UNION ALL SELECT * FROM book_refs
    UNION ALL SELECT * FROM stage_refs UNION ALL SELECT * FROM payment_refs UNION ALL SELECT * FROM refund_refs UNION ALL SELECT * FROM cross_company_refund_refs
) report
ORDER BY CASE WHEN kind='SCOPE' THEN 0 ELSE 1 END,company_id,kind,record_id;
-- END AUDIT QUERY
ROLLBACK;
