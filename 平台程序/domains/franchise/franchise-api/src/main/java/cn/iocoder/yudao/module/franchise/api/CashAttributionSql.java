package cn.iocoder.yudao.module.franchise.api;

/** 资金概况和报告共用的逐笔资金归属，参数依次为门店、期间起止日期和截止日。 */
public final class CashAttributionSql {
    private CashAttributionSql() {}

    public static final String CASH = """
        WITH cfg AS (SELECT ?::bigint org, ?::date period_start, ?::date period_end, ?::date today),
        """ + ContractCashSql.ATTRIBUTION + """
        , receipt_context AS (
          SELECT r.*, a.contract_id, a.stage_id, a.engineering_collection_id, a.contract_cents,
                 -- A confirmed engineering claim can originate before the project's contract is frozen.
                 CASE WHEN r.source_type='business' AND r.source_ref LIKE 'sale:%' AND r.project_id IS NOT NULL
                      THEN original_project.id
                      WHEN a.contract_id IS NOT NULL THEN COALESCE(direct_contract.id, cp.project_id)
                      ELSE COALESCE(a.engineering_project_id,b.project_id,r.project_id) END routed_project,
                 b.id routed_book, b.name book_name
          FROM fr_fin_receipt r
          LEFT JOIN contract_receipt_claims a ON a.receipt_id=r.id AND a.company_id=r.company_id
          LEFT JOIN fr_fin_book b ON b.id=r.book_id AND b.company_id=r.company_id
          LEFT JOIN fr_eng_project direct_contract ON direct_contract.company_id=r.company_id
            AND direct_contract.sale_contract_id=a.contract_id AND direct_contract.id=COALESCE(b.project_id,r.project_id)
          LEFT JOIN fr_eng_project original_project ON original_project.company_id=r.company_id AND original_project.id=r.project_id
            AND original_project.customer_id=r.customer_id AND r.customer_id=a.customer_id
            AND split_part(r.source_ref,':',2)=a.contract_id::text
            AND (original_project.sale_contract_id IS NULL OR original_project.sale_contract_id=a.contract_id)
          LEFT JOIN LATERAL (
              SELECT min(p.id) project_id FROM fr_eng_project p
              WHERE p.company_id=r.company_id AND p.sale_contract_id=a.contract_id HAVING count(*)=1
          ) cp ON true
          WHERE r.company_id=(SELECT org FROM cfg) AND NOT r.deleted
        ),
        -- 先按公司归集一次设计垫付，避免统计信息过期时每笔付款都重扫付款和应付表。
        design_advances AS MATERIALIZED (
          SELECT a.id::text advance_ref, a.company_id, split_part(o.source_ref,':',1) commission_id
          FROM fr_fin_payment a
          JOIN fr_fin_payable o ON o.company_id=a.company_id AND o.id=a.payable_id
          WHERE a.company_id=(SELECT org FROM cfg) AND o.source_type='design'
        ),
        payment_context AS (
          SELECT m.*, q.book_id,
                 COALESCE(NULLIF(trim(q.category),''), CASE WHEN q.source_type='manual'
                   AND q.book_id IS NULL AND q.project_id IS NULL AND 'company'=(
                     SELECT e.payload::jsonb#>>'{assignment,scope}' FROM pf_command_event e
                     WHERE e.domain='franchise' AND e.org_id=q.company_id AND e.aggregate_type='fin-payable'
                       AND e.aggregate_id=q.id AND e.command='fin-payable-assign' ORDER BY e.revision DESC LIMIT 1
                   ) THEN '其他费用' END) category,
                 q.stage, q.recipient, q.source_ref, q.source_type,
                 b.name book_name, b.id routed_book,
                 COALESCE(b.project_id,q.project_id,m.project_id,design.project_id) routed_project
          FROM fr_fin_payment m
          LEFT JOIN fr_fin_payable q ON q.company_id=m.company_id AND q.id=m.payable_id
          LEFT JOIN fr_fin_book b ON b.company_id=q.company_id AND b.id=q.book_id
          LEFT JOIN design_advances original ON q.source_type='reimbursement'
            AND original.company_id=q.company_id AND original.advance_ref=q.source_ref
          LEFT JOIN LATERAL (
            SELECT min(p.id) project_id FROM fr_eng_project p
            WHERE p.company_id=m.company_id AND
              ((q.source_type='design' AND p.source_commission_id::text=split_part(q.source_ref,':',1))
               OR p.source_commission_id::text=original.commission_id
               OR (q.source_type='performance' AND q.source_ref LIKE 'perf-commission:contract:%'
                   AND p.sale_contract_id::text=split_part(q.source_ref,':',3)))
            HAVING count(*)=1
          ) design ON true
          WHERE m.company_id=(SELECT org FROM cfg) AND NOT m.deleted
        ),
        cash_originals AS (
          SELECT r.id,r.received_date date,'RECEIPT' type,r.name title,r.category,r.routed_project,r.routed_book,r.book_name,
            r.contract_id,r.stage_id,r.engineering_collection_id,NULL::bigint payable_id,r.id receipt_id,NULL::bigint payment_id,
            r.voucher_file_id,r.transaction_no,r.source_type,r.source_ref,r.amount_cents,r.amount_cents receipt_net,0::bigint payment_net,
            COALESCE(r.contract_cents,0) contract_net
          FROM receipt_context r WHERE r.status='已登记'
            AND NOT EXISTS (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=r.company_id AND t.kind='TRANSFER' AND t.receipt_id=r.id)
          UNION ALL
          SELECT m.id,m.pay_date,'PAYMENT',COALESCE(m.stage,m.recipient,'已核实付款'),m.category,m.routed_project,m.routed_book,m.book_name,
            NULL,NULL,NULL,m.payable_id,NULL,m.id,m.voucher_file_id,COALESCE(m.transaction_no,batch.transaction_no),m.source_type,m.source_ref,
            m.amount_cents,0,m.amount_cents,0
          FROM payment_context m
          LEFT JOIN fr_fin_purchase_allocation batch ON batch.company_id=m.company_id AND batch.payment_id=m.id
          WHERE m.status='已核实' AND m.funding_type='COMPANY'
            AND NOT EXISTS (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=m.company_id AND t.kind='TRANSFER' AND t.payment_id=m.id)
          UNION ALL
          SELECT f.id,f.date,CASE WHEN f.refund_direction='client' THEN 'REFUND' ELSE 'EXPENSE_REFUND' END,f.reason,
            COALESCE(r.category,m.category),COALESCE(r.routed_project,m.routed_project),COALESCE(r.routed_book,m.routed_book),
            COALESCE(r.book_name,m.book_name),r.contract_id,r.stage_id,r.engineering_collection_id,m.payable_id,f.receipt_id,f.payment_id,
            f.voucher_file_id,f.transaction_no,COALESCE(r.source_type,m.source_type),COALESCE(r.source_ref,m.source_ref),
            f.amount_cents,CASE WHEN f.refund_direction='client' THEN -f.amount_cents ELSE 0 END,
            CASE WHEN f.refund_direction='expense' THEN -f.amount_cents ELSE 0 END,-COALESCE(a.contract_cents,0)
          FROM fr_fin_refund f
          LEFT JOIN receipt_context r ON r.company_id=f.company_id AND r.id=f.receipt_id AND f.refund_direction='client'
          LEFT JOIN payment_context m ON m.company_id=f.company_id AND m.id=f.payment_id AND f.refund_direction='expense'
          LEFT JOIN contract_refund_claims a ON a.company_id=f.company_id AND a.refund_id=f.id
          WHERE f.company_id=(SELECT org FROM cfg) AND NOT f.deleted AND f.status='已核实' AND f.replaced_by_id IS NULL
            AND (f.refund_direction='client' OR (f.refund_direction='expense' AND f.funding_type='COMPANY'))
        ),
        classified AS (
          SELECT c.*, p.id project_id, p.name project_name,
            CASE WHEN p.id IS NOT NULL THEN 'PROJECT'
                 WHEN c.routed_book IS NOT NULL THEN 'PRELIMINARY'
                 WHEN c.routed_project IS NULL AND c.category IS NOT NULL
                   AND c.source_type='manual' AND c.contract_id IS NULL THEN 'COMPANY'
                 ELSE 'UNASSIGNED' END group_type,
            CASE WHEN c.contract_net<>0 THEN 'CONTRACT'
                 WHEN c.receipt_net<>0 AND (c.contract_id IS NOT NULL OR c.source_type IN ('business','engineering')
                      OR (p.id IS NULL AND c.routed_book IS NULL AND c.category IS NULL)) THEN 'UNCLAIMED'
                 WHEN c.receipt_net<>0 AND p.id IS NOT NULL THEN 'PROJECT_OTHER'
                 ELSE 'OTHER' END cash_class
          FROM cash_originals c LEFT JOIN fr_eng_project p ON p.company_id=(SELECT org FROM cfg) AND p.id=c.routed_project
        ),
        cash AS (
          SELECT c.*,
            CASE group_type WHEN 'PROJECT' THEN 'project:'||project_id WHEN 'PRELIMINARY' THEN 'book:'||routed_book
              WHEN 'COMPANY' THEN 'company:'||category ELSE 'unassigned' END group_key,
            CASE group_type WHEN 'PROJECT' THEN project_name WHEN 'PRELIMINARY' THEN book_name
              WHEN 'COMPANY' THEN category ELSE '待补归属' END label,
            CASE WHEN cash_class='PROJECT_OTHER' THEN receipt_net ELSE 0 END project_other_net,
            CASE WHEN cash_class IN ('UNCLAIMED','CONTRACT') THEN receipt_net-contract_net ELSE 0 END unclaimed_net
          FROM classified c
        )
        """;
}
