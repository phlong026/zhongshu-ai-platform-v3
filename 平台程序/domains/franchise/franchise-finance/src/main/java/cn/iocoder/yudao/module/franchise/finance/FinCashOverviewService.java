package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.franchise.api.ContractCashSql;
import cn.iocoder.yudao.module.franchise.api.HomeCalendarRange;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.RECONCILIATION_MONTH_INVALID;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.REFERENCE_INVALID_FIN;

/** One row per company cash original, with its current effective attribution and business date. */
@Service
public class FinCashOverviewService {
    private static final ZoneId COMPANY_ZONE = ZoneId.of("Asia/Shanghai");
    private final JdbcTemplate jdbc;
    private final FinProjectAccountingAccess access;

    public FinCashOverviewService(JdbcTemplate jdbc, FinProjectAccountingAccess access) {
        this.jdbc = jdbc;
        this.access = access;
    }

    private record Window(LocalDate start, LocalDate end, LocalDate today, String range, String role) {
        static Window of(String period) {
            LocalDate today = LocalDate.now(COMPANY_ZONE);
            if (period == null || !period.matches("[0-9]{4}-[0-9]{2}")) throw exception(RECONCILIATION_MONTH_INVALID);
            try {
                LocalDate start = YearMonth.parse(period).atDay(1);
                if (start.getYear() == 0 || start.isAfter(today)) throw exception(RECONCILIATION_MONTH_INVALID);
                return new Window(start, start.plusMonths(1), today, null, null);
            } catch (DateTimeParseException ex) {
                throw exception(RECONCILIATION_MONTH_INVALID);
            }
        }

        static Window owner(PostSnapshot post, String period, String range, String asOf) {
            if (!Set.of("boss","owner").contains(post.roleCode())) {
                throw new ServiceException(403,"仅本公司老板可查看该期间资金");
            }
            return dated(period,range,asOf,"owner");
        }

        private static Window dated(String period,String range,String asOf,String role) {
            try {
                var window=HomeCalendarRange.at(range,asOf,HomeCalendarRange.today());
                if (!YearMonth.from(window.asOf()).toString().equals(period)) throw exception(RECONCILIATION_MONTH_INVALID);
                return new Window(window.startDate(),window.endDateExclusive(),window.asOf(),window.range(),role);
            } catch (IllegalArgumentException ex) {
                throw exception(RECONCILIATION_MONTH_INVALID);
            }
        }

        static Window select(PostSnapshot post,String period,String range,String asOf) {
            return range==null&&asOf==null?of(period):owner(post,period,range,asOf);
        }

        static Window select(PostSnapshot post,String period,String range,String asOf,String rangeView) {
            if (rangeView==null) return select(post,period,range,asOf);
            if (!"finance".equals(rangeView)) throw exception(RECONCILIATION_MONTH_INVALID);
            if (!FinProjectAccountingAccess.canConfirm(post)) {
                throw new ServiceException(403,"仅本公司财务可查看财务期间资金");
            }
            return dated(period,range,asOf,"finance");
        }

        void putRange(Map<String,Object> out,String period) {
            if(range!=null) out.putAll(Map.of("role",role,"period",period,"range",range,"asOf",today.toString(),
                    "startDate",start.toString(),"endDateExclusive",end.toString()));
        }

        Object[] args(long companyId) { return new Object[]{companyId, start, end, today}; }
    }

    private static final String CASH = """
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
          LEFT JOIN fr_fin_payment advance ON q.source_type='reimbursement'
            AND advance.company_id=q.company_id AND advance.id::text=q.source_ref
          LEFT JOIN fr_fin_payable original ON original.company_id=advance.company_id AND original.id=advance.payable_id
          LEFT JOIN LATERAL (
            SELECT min(p.id) project_id FROM fr_eng_project p
            WHERE p.company_id=m.company_id AND
              ((q.source_type='design' AND p.source_commission_id::text=split_part(q.source_ref,':',1))
               OR (original.source_type='design' AND p.source_commission_id::text=split_part(original.source_ref,':',1))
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

    private static final String SUMS = """
        COALESCE(sum(contract_net),0)::text AS "contractNetReceiptsCents",
        COALESCE(sum(project_other_net),0)::text AS "projectOtherNetReceiptsCents",
        COALESCE(sum(unclaimed_net),0)::text AS "unclaimedNetReceiptsCents",
        COALESCE(sum(receipt_net),0)::text AS "netReceiptsCents",
        COALESCE(sum(payment_net),0)::text AS "netPaymentsCents",
        COALESCE(sum(receipt_net-payment_net),0)::text AS "netCashCents",
        count(*) AS "recordCount"
        """;
    private static final String MONTH = "date >= (SELECT period_start FROM cfg) AND date < (SELECT period_end FROM cfg)"
            + " AND date <= (SELECT today FROM cfg)";
    private static final String ENTRY_PROJECTION = """
        SELECT c.id::text,c.date::text,c.type,c.title,c.group_key AS "groupKey",c.cash_class AS "cashClass",
          c.amount_cents::text AS "amountCents",c.contract_net::text AS "contractNetReceiptsCents",
          (c.receipt_net-c.payment_net)::text AS "netCashCents",c.project_id::text AS "projectId",c.routed_book::text AS "bookId",
          c.contract_id::text AS "contractId",c.stage_id::text AS "stageId",c.payable_id::text AS "payableId",
          c.receipt_id::text AS "receiptId",c.payment_id::text AS "paymentId",
          c.engineering_collection_id::text AS "engineeringCollectionId",c.voucher_file_id::text AS "voucherFileId",
          CASE WHEN c.contract_id IS NOT NULL THEN 'contract' WHEN c.engineering_collection_id IS NOT NULL THEN 'engineering_collection'
               WHEN c.payable_id IS NOT NULL THEN 'payable' END AS "sourceType",
          COALESCE(c.contract_id,c.engineering_collection_id,c.payable_id)::text AS "sourceId",
          CASE WHEN c.contract_id IS NOT NULL AND c.source_ref LIKE 'sale-allocation:%' THEN 'PRELIMINARY_DEPOSIT'
               WHEN c.contract_id IS NOT NULL THEN 'DIRECT_CONTRACT'
               WHEN c.engineering_collection_id IS NOT NULL THEN 'ENGINEERING' END AS "allocationKind",
          r.revision_version AS "receiptRevisionVersion",c.source_ref AS "sourceRef",c.category,
          -- 与财务待完善一致：仅现金收款免银行流水号；关联退款仍按退款原单核对。
          (c.voucher_file_id IS NULL OR ((c.type<>'RECEIPT' OR COALESCE(r.method,'bank')<>'cash')
            AND NULLIF(trim(c.transaction_no),'') IS NULL)) AS "missingEvidence"
        FROM cash c LEFT JOIN receipt_context r ON r.id=c.receipt_id
        """;

    @lombok.Value
    public static class CashPage {
        List<Map<String,Object>> list;
        long total;
        String revision;
    }

    // 管理口径与法定利润、现金流分开。结项首次确认计全额，后续修订仅在重确月计入差额。
    // 公司费用沿用项目成本确认口径，以原应付业务日归月，减掉分入项目的份额，不再按付款、报销重复扣。
    private static final String MANAGEMENT_SOURCES = """
        WITH cfg AS (SELECT ?::bigint org, ?::date begin_date, ?::date end_date),
        versions AS (
          SELECT a.id, a.project_id, a.version,
            a.snapshot->>'projectContributionProfitCents' amount,
            CASE WHEN a.version=1 THEN '0' ELSE prev.snapshot->>'projectContributionProfitCents' END previous
          FROM fr_fin_project_accounting a CROSS JOIN cfg
          LEFT JOIN fr_fin_project_accounting prev ON prev.company_id=a.company_id
            AND prev.project_id=a.project_id AND prev.version=a.version-1
          WHERE a.company_id=cfg.org
            AND a.confirmed_at >= (cfg.begin_date::timestamp AT TIME ZONE 'Asia/Shanghai')
            AND a.confirmed_at < (cfg.end_date::timestamp AT TIME ZONE 'Asia/Shanghai')
        ), changes AS (
          SELECT id,project_id,version,CASE WHEN amount ~ '^-?[0-9]+$' AND previous ~ '^-?[0-9]+$'
                  THEN amount::numeric - previous::numeric END delta FROM versions
        ), contributions AS (
          SELECT count(DISTINCT project_id) projects,
            count(*)-count(delta) missing, COALESCE(sum(delta),0) contribution FROM changes
        ), allocations AS (
        """ + FinCostAllocationService.SHARES.formatted("(SELECT org FROM cfg)") + """
        ), company_cost AS (
          SELECT q.id,q.company_id,q.payroll_record_id,q.total_cents,q.business_date,q.category,
                 q.total_cents - COALESCE((SELECT sum(a.amount_cents) FROM allocations a
                   WHERE a.company_id=q.company_id AND a.payable_id=q.id),0) amount,
                 q.business_date IS NOT NULL AND (NULLIF(trim(q.category),'') IS NOT NULL OR COALESCE('company'=(
                   SELECT e.payload::jsonb#>>'{assignment,scope}' FROM pf_command_event e
                   WHERE e.domain='franchise' AND e.org_id=q.company_id AND e.aggregate_type='fin-payable'
                     AND e.aggregate_id=q.id AND e.command='fin-payable-assign' ORDER BY e.revision DESC LIMIT 1
                 ),false)) assigned
          FROM fr_fin_payable q CROSS JOIN cfg
          WHERE q.company_id=cfg.org AND q.project_id IS NULL AND q.book_id IS NULL
            -- 旧登记入口未写来源及业务日。无法确定归属月时保留为缺失来源，不按创建日推算。
            AND (q.source_type='manual' OR q.source_type IS NULL)
            AND COALESCE(q.source_ref,'') NOT LIKE 'fund-movement:%'
            AND NOT q.deleted AND q.status<>'已作废'
            AND (q.business_date IS NULL OR (q.business_date<cfg.end_date
                 AND (q.business_date>=cfg.begin_date OR q.payroll_record_id IS NOT NULL)))
        ), edges AS (
          -- 两端各取当时最新的已确认项目快照。只冲回本月重叠额变化，不重算历史月份。
          SELECT -1 AS sign,begin_date AS cutoff FROM cfg UNION ALL SELECT 1,end_date FROM cfg
        ), confirmed_projects AS (
          SELECT DISTINCT ON (e.sign,a.project_id) e.sign,a.project_id,a.snapshot
          FROM fr_fin_project_accounting a CROSS JOIN cfg CROSS JOIN edges e
          WHERE a.company_id=cfg.org AND a.confirmed_at < (e.cutoff::timestamp AT TIME ZONE 'Asia/Shanghai')
          ORDER BY e.sign,a.project_id,a.version DESC
        ), confirmed_commissions AS (
          SELECT a.sign,a.project_id,line->>'payrollRecordId' AS record_id,line->>'userId' AS employee,
                 line->>'jobFamily' AS family,line->>'month' AS period,count(*) AS items,
                 sum(CASE WHEN line->>'amountCents' ~ '^[1-9][0-9]{0,18}$' THEN (line->>'amountCents')::numeric END) AS cents
          FROM confirmed_projects a CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(a.snapshot->'projectCommissionLines')='array'
                       AND a.snapshot->'projectCommissionLines'<>'[]'::jsonb THEN a.snapshot->'projectCommissionLines'
                 WHEN a.snapshot->>'projectCommissionCents' ~ '^[1-9][0-9]{0,18}$'
                   THEN jsonb_build_array(jsonb_build_object('amountCents',a.snapshot->>'projectCommissionCents'))
                 ELSE '[]'::jsonb END) line
          WHERE line->>'source' IS DISTINCT FROM 'CONTRACT'
          GROUP BY 1,2,3,4,5,6
        ), booked_wages AS (
          -- 分次发放按不可变的工资版本汇总，不能在每张应付上分别扣一次提成。
          SELECT e.sign,r.id,r.user_id,r.job_family,r.month,r.snapshot,sum(c.total_cents) AS booked,
                 bool_and(c.assigned AND c.amount=c.total_cents) AS intact
          FROM company_cost c JOIN edges e ON c.business_date<e.cutoff
          JOIN fr_fin_payroll_record r ON r.company_id=c.company_id AND r.id=c.payroll_record_id
          WHERE r.snapshot->>'calculationMode' IS DISTINCT FROM 'SCORECARD'
          GROUP BY e.sign,r.id
        ), commission_match AS (
          SELECT w.sign,w.id,c.project_id,c.record_id,c.cents,w.booked,
                 COALESCE(c.record_id=w.id::text AND w.intact AND w.booked::text=w.snapshot->>'totalCents'
                   AND c.employee=w.user_id::text AND c.family=w.job_family AND c.period=w.month
                   AND src.items=c.items AND src.cents=c.cents
                   AND sum(c.cents) OVER (PARTITION BY w.sign,w.id)<=w.booked,false) AS verified
          FROM booked_wages w JOIN confirmed_commissions c ON c.sign=w.sign AND
            (c.record_id=w.id::text OR c.record_id IS NULL
              OR (c.employee=w.user_id::text AND c.family=w.job_family AND c.period=w.month))
          CROSS JOIN LATERAL (
            SELECT count(*) AS items,
                   sum(CASE WHEN x->>'amountCents' ~ '^[1-9][0-9]{0,18}$' THEN (x->>'amountCents')::numeric END) AS cents
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.snapshot->'commissions')='array'
                  THEN w.snapshot->'commissions' ELSE '[]'::jsonb END) x
            WHERE x->>'projectId'=c.project_id::text
          ) src
          -- 同人同岗同月但版本不同只用于标记待核，绝不能用于冲减。
          WHERE c.record_id=w.id::text OR src.items>0
        ), changes_in_overlap AS (
          SELECT id,project_id,record_id,cents,booked,verified,sum(sign) AS direction
          FROM commission_match GROUP BY id,project_id,record_id,cents,booked,verified HAVING sum(sign)<>0
        ), payroll_adjustment AS (
          SELECT COALESCE(sum(direction*cents) FILTER (WHERE verified),0) AS adjustment,
                 count(*) FILTER (WHERE NOT verified) AS ambiguous FROM changes_in_overlap
        ), month_expenses AS (
          SELECT id,amount,assigned,payroll_record_id IS NOT NULL OR category='绩效薪酬' payroll,CASE
            WHEN amount<0 THEN 'OVER_ALLOCATED'
            WHEN NOT assigned AND amount<>0 THEN CASE WHEN business_date IS NULL THEN 'BUSINESS_DATE' ELSE 'ATTRIBUTION' END
            WHEN category='绩效薪酬' AND payroll_record_id IS NULL AND amount<>0
                 AND EXISTS (SELECT 1 FROM confirmed_commissions c WHERE c.sign=1
                   AND (c.period=substring(business_date::text,1,7)
                     OR EXISTS (SELECT 1 FROM versions v WHERE v.project_id=c.project_id)))
              THEN 'WAGE_REFERENCE' END reason
          FROM company_cost CROSS JOIN cfg WHERE business_date IS NULL OR business_date>=cfg.begin_date
        )
        """;
    private static final String MANAGEMENT = MANAGEMENT_SOURCES + """
        , expenses AS (
          SELECT COALESCE(sum(amount) FILTER (WHERE assigned),0) cost,count(reason) unresolved FROM month_expenses
        )
        SELECT projects AS "projectCount", missing+unresolved+ambiguous AS "incompleteCount",
               CASE WHEN missing=0 THEN contribution::text END AS "confirmedContributionCents",
               CASE WHEN unresolved+ambiguous=0 THEN adjustment::text END AS "payrollCommissionOverlapCents",
               CASE WHEN unresolved+ambiguous=0 THEN (cost-adjustment)::text END AS "companyExpenseCents",
               CASE WHEN missing+unresolved+ambiguous=0 THEN (contribution-cost+adjustment)::text END AS "profitCents"
        FROM contributions CROSS JOIN expenses CROSS JOIN payroll_adjustment
        """;

    // 来源与金额共用同一套待核条件。每项只计一次；工资仅指向可读的项目核算，不披露工资单标识、员工或金额。
    private static final String PROFIT_REVIEW = MANAGEMENT_SOURCES + """
        , review_sources AS (
          SELECT 'PROJECT_SNAPSHOT' kind,id::text id,project_id,version::text version,
                 'CONTRIBUTION' reason FROM changes WHERE delta IS NULL
          UNION ALL
          SELECT CASE WHEN payroll THEN 'PAYROLL' ELSE 'PAYABLE' END,
                 CASE WHEN NOT COALESCE(payroll,false) THEN id::text END,NULL,NULL,reason
            FROM month_expenses WHERE reason IS NOT NULL
          UNION ALL
          SELECT 'PAYROLL_MATCH',NULL,project_id,NULL,'COMMISSION_LINK'
            FROM changes_in_overlap WHERE NOT verified
        )
        SELECT n.total,r.kind AS "sourceType",CASE WHEN r.project_id IS NULL OR p.id IS NOT NULL THEN r.id END AS id,
               p.id::text AS "projectId",CASE WHEN p.id IS NOT NULL THEN r.version END AS version,r.reason
        FROM (SELECT count(*) total FROM review_sources) n LEFT JOIN (
          SELECT * FROM review_sources ORDER BY kind,id,project_id,version,reason LIMIT ? OFFSET ?
        ) r ON true
        LEFT JOIN fr_eng_project p ON p.company_id=(SELECT org FROM cfg) AND p.id=r.project_id
        ORDER BY r.kind,r.id,r.project_id,r.version,r.reason
        """;

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> profitReview(PostSnapshot post, String period, int pageNo, int pageSize) {
        return profitReview(post,period,pageNo,pageSize,null,null);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> profitReview(PostSnapshot post, String period, int pageNo, int pageSize,String range,String asOf) {
        access.require(post,false);
        if (!Set.of("boss","owner").contains(post.roleCode())) {
            throw new ServiceException(403,"仅本公司老板可查看经营利润待核来源");
        }
        if (pageNo<1 || pageSize<1 || pageSize>30) throw exception(REFERENCE_INVALID_FIN);
        Window window=Window.select(post,period,range,asOf);
        var rows=jdbc.queryForList(PROFIT_REVIEW,post.orgId(),window.start(),window.end(),pageSize,(long)(pageNo-1)*pageSize);
        long total=((Number)rows.get(0).get("total")).longValue();
        rows.forEach(row->row.remove("total"));
        access.require(post,false);
        var out=new LinkedHashMap<String,Object>(Map.of("period",period,"pageNo",pageNo,"pageSize",pageSize,"total",total,
                "list",rows.get(0).get("sourceType")==null ? List.of() : rows));
        window.putRange(out,period);
        return out;
    }

    private String cashRevision(Object[] args) {
        return jdbc.queryForObject(CASH + ", visible_cash AS (" + ENTRY_PROJECTION
                + " WHERE (" + MONTH + ") OR c.date IS NULL) "
                + "SELECT md5(COALESCE(string_agg(to_jsonb(v)::text, ',' ORDER BY v.type,v.id),'')) FROM visible_cash v",
                String.class,args);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> overview(PostSnapshot post, String period) {
        return overview(post,period,null,null);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> overview(PostSnapshot post,String period,String range,String asOf) {
        return overview(post,period,range,asOf,null);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> overview(PostSnapshot post,String period,String range,String asOf,String rangeView) {
        access.require(post,false);
        Window window = Window.select(post,period,range,asOf,rangeView);
        Object[] args = window.args(post.orgId());
        var result = new LinkedHashMap<String,Object>();
        result.put("period",period);
        result.put("periodStart",window.start().toString());
        result.put("periodEndExclusive",window.end().toString());
        result.put("asOf",window.today().toString());
        window.putRange(result,period);
        result.put("generatedAt",Instant.now().toString());
        result.put("revision",cashRevision(args));
        result.put("month",jdbc.queryForMap(CASH+"SELECT "+SUMS+" FROM cash WHERE "+MONTH,args));
        if (!"finance".equals(window.role())) {
            result.put("throughMonthEnd",jdbc.queryForMap(CASH+"SELECT "+SUMS+" FROM cash WHERE date < (SELECT period_end FROM cfg)"
                    +" AND date <= (SELECT today FROM cfg)",args));
            result.put("throughToday",jdbc.queryForMap(CASH+"SELECT "+SUMS+" FROM cash WHERE date <= (SELECT today FROM cfg)",args));
        }
        result.put("undated",jdbc.queryForMap(CASH+"SELECT "+SUMS+" FROM cash WHERE date IS NULL",args));
        result.put("groups",jdbc.queryForList(CASH+"""
            SELECT group_key AS "groupKey",group_type AS "groupType",label,project_id::text AS "projectId",
              CASE WHEN group_type='PRELIMINARY' THEN routed_book::text END AS "bookId",
              CASE WHEN group_type='COMPANY' THEN category END AS category,
            """+SUMS+" FROM cash WHERE "+MONTH+"""
              GROUP BY 1,2,3,4,5,6 ORDER BY group_type,label,group_key
            """,args));
        if (Set.of("boss","owner").contains(post.roleCode())) {
            var profit=jdbc.queryForMap(MANAGEMENT,post.orgId(),window.start(),window.end());
            profit.put("reviewAvailable",true);
            result.put("managementProfit",profit);
        }
        result.put("bankBalanceCents",null);
        result.put("companyProfitCents",null);
        result.put("missingSources",Map.of(
                "bankBalance","需要期初余额、全银行账户流水与已对账的期末余额",
                "companyProfit","需要公司收入确认、成本费用归集、期间调整和税费等完整会计账"));
        access.require(post,false);
        return result;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public CashPage entries(PostSnapshot post, String period, String groupKey, int pageNo, int pageSize) {
        access.require(post,false);
        return entries(post,Window.of(period),groupKey,pageNo,pageSize);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> ownerEntries(PostSnapshot post,String period,String groupKey,int pageNo,int pageSize,String range,String asOf) {
        return rangedEntries(post,period,groupKey,pageNo,pageSize,range,asOf,null);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> rangedEntries(PostSnapshot post,String period,String groupKey,int pageNo,int pageSize,String range,String asOf,String rangeView) {
        access.require(post,false);
        Window window=rangeView==null?Window.owner(post,period,range,asOf):Window.select(post,period,range,asOf,rangeView);
        var page=entries(post,window,groupKey,pageNo,pageSize);
        var out=new LinkedHashMap<String,Object>(Map.of("list",page.getList(),"total",page.getTotal(),"revision",page.getRevision(),
                "pageNo",pageNo,"pageSize",pageSize,"groupKey",groupKey));
        window.putRange(out,period);
        return out;
    }

    private CashPage entries(PostSnapshot post,Window window,String groupKey,int pageNo,int pageSize) {
        if (groupKey == null || groupKey.length()>100 || pageNo<1 || pageSize<1 || pageSize>100) {
            throw exception(REFERENCE_INVALID_FIN);
        }
        Object[] windowArgs = window.args(post.orgId());
        String revision = cashRevision(windowArgs);
        var args = new java.util.ArrayList<>(java.util.Arrays.asList(windowArgs));
        String where = " WHERE " + ("UNDATED".equals(groupKey) ? "date IS NULL" : MONTH);
        if (!"ALL".equals(groupKey) && !"UNDATED".equals(groupKey)) {
            where += " AND group_key=?";
            args.add(groupKey);
        }
        long total = jdbc.queryForObject(CASH+"SELECT count(*) FROM cash"+where,Long.class,args.toArray());
        args.add(pageSize);
        args.add((long)(pageNo-1)*pageSize);
        var rows = jdbc.queryForList(CASH+ENTRY_PROJECTION+where+" ORDER BY c.date DESC NULLS LAST,c.type,c.id DESC LIMIT ? OFFSET ?",
                args.toArray());
        access.require(post,false);
        return new CashPage(rows,total,revision);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> record(PostSnapshot post, String period, String type, long id, boolean undated) {
        return record(post,period,type,id,undated,null,null);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> record(PostSnapshot post,String period,String type,long id,boolean undated,String range,String asOf) {
        return record(post,period,type,id,undated,range,asOf,null);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> record(PostSnapshot post,String period,String type,long id,boolean undated,String range,String asOf,String rangeView) {
        access.require(post,false);
        Window window=Window.select(post,period,range,asOf,rangeView);
        if (id<=0 || type==null || !Set.of("RECEIPT","PAYMENT","REFUND","EXPENSE_REFUND").contains(type)) {
            throw exception(REFERENCE_INVALID_FIN);
        }
        var args=new java.util.ArrayList<>(java.util.Arrays.asList(window.args(post.orgId())));
        args.add(type);
        args.add(id);
        var rows=jdbc.queryForList(CASH+ENTRY_PROJECTION+" WHERE "+(undated?"date IS NULL":MONTH)+" AND c.type=? AND c.id=?",args.toArray());
        if (rows.size()!=1) throw exception(REFERENCE_INVALID_FIN);
        var row=rows.get(0);
        var revisions=jdbc.queryForList("""
            SELECT h.base_revision_version+1 AS version,h.create_time AS "changedAt",
                h.original_amount_cents::text AS "beforeAmountCents",h.new_amount_cents::text AS "afterAmountCents",
                e.payload::jsonb#>>'{before,receivedDate}' AS "beforeDate",e.payload::jsonb#>>'{after,receivedDate}' AS "afterDate",
                e.payload::jsonb#>>'{before,stageId}' AS "beforeStageId",e.payload::jsonb#>>'{after,stageId}' AS "afterStageId"
            FROM fr_fin_receipt_revision h JOIN fr_fin_receipt r ON r.id=h.receipt_id
            LEFT JOIN pf_command_event e ON e.org_id=r.company_id AND e.domain='franchise'
              AND e.aggregate_type='sale-receipt-correction' AND e.command='sale-receipt-correct'
              AND e.aggregate_id=r.id AND e.revision=h.base_revision_version+1
            WHERE r.company_id=? AND r.id=?::bigint ORDER BY h.base_revision_version DESC
            """,post.orgId(),row.get("receiptId"));
        access.require(post,false);
        var out=new LinkedHashMap<String,Object>(Map.of("row",row,"receiptRevisions",revisions));
        window.putRange(out,period);
        return out;
    }
}
