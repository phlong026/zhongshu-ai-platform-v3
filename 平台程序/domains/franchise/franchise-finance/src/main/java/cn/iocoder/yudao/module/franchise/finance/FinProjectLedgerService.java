package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.pojo.PageResult;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.annotation.Isolation;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.franchise.org.ProjectLedgerVisibility;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.ORG_MISMATCH;

@Service
public class FinProjectLedgerService {
    private final JdbcTemplate jdbc;
    public FinProjectLedgerService(JdbcTemplate jdbc) { this.jdbc=jdbc; }
    public record Details(String name,String category,String counterparty,String accountName,
                          String transactionNo,String voucherFileId,String note,String engineeringAmountCents,
                          String effectivePayableAmountCents,String revisionDifferenceCents,
                          String payablePaidCents,String payableRemainingCents,String payableHold,String postedRemainingCents) {
        public Details(String name,String category,String counterparty,String accountName,String transactionNo,
                       String voucherFileId,String note,String engineeringAmountCents,String effectivePayableAmountCents,
                       String revisionDifferenceCents,String payablePaidCents,String payableRemainingCents) {
            this(name,category,counterparty,accountName,transactionNo,voucherFileId,note,engineeringAmountCents,
                    effectivePayableAmountCents,revisionDifferenceCents,payablePaidCents,payableRemainingCents,null,null);
        }
        public Details(String name,String category,String counterparty,String accountName,String transactionNo,
                       String voucherFileId,String note,String engineeringAmountCents,
                       String effectivePayableAmountCents,String revisionDifferenceCents) {
            this(name,category,counterparty,accountName,transactionNo,voucherFileId,note,engineeringAmountCents,
                    effectivePayableAmountCents,revisionDifferenceCents,null,null);
        }
        public Details(String name,String category,String counterparty,String accountName,String transactionNo,String voucherFileId,String note) {
            this(name,category,counterparty,accountName,transactionNo,voucherFileId,note,null,null,null);
        }
    }
    public record Row(long id,String type,LocalDate occurredOn,long amountCents,String sourceRef,String status,
                      String originalExpenseId,String recordId,Details details) {}
    public record Summary(long receivableCents,long receivedCents,long refundedCents,long paidCents,long expenseRefundedCents,long payableCents) {}
    public record Ledger(Summary summary,PageResult<Row> entries,String projectName,String revision) {
        public Ledger(Summary summary,PageResult<Row> entries,String projectName) {
            this(summary,entries,projectName,null);
        }
    }
    private record LedgerRevision(long total,String revision) {}
    public record Project(long projectId,String name,String status,Long sourceCommissionId) {}
    public PageResult<Project> projects(long org,int pageNo,int pageSize,String keyword) {
        String term=keyword==null || keyword.isBlank()?null:keyword.trim();
        String filter=" FROM fr_eng_project WHERE company_id=? AND (?::text IS NULL OR name ILIKE ? OR id::text=?)";
        long total=jdbc.queryForObject("SELECT count(*)"+filter,Long.class,org,term,term==null?null:"%"+term+"%",term);
        var rows=jdbc.query("SELECT id,name,status,source_commission_id"+filter+" ORDER BY create_time DESC,id DESC LIMIT ? OFFSET ?",
                (rs,n)->new Project(rs.getLong(1),rs.getString(2),rs.getString(3),rs.getObject(4,Long.class)),org,term,term==null?null:"%"+term+"%",term,pageSize,(long)(pageNo-1)*pageSize);
        return new PageResult<>(rows,total);
    }

    /** 汇总与明细始终使用相同范围，前置设计费用沿工程真实来源委托，不回填虚构project_id。 */
    private static final String PROJECT = "WITH project AS (SELECT id,company_id,source_commission_id,sale_contract_id FROM fr_eng_project WHERE id=? AND company_id=?), ";
    private static final String PAYABLES = """
        payables AS (SELECT p.* FROM fr_fin_payable p JOIN project x ON p.company_id=x.company_id
          WHERE NOT p.deleted AND (p.book_id IN(SELECT id FROM fr_fin_book WHERE company_id=x.company_id AND project_id=x.id) OR p.project_id=x.id OR (p.project_id IS NULL AND p.book_id IS NULL AND p.source_type='design' AND split_part(p.source_ref,':',1)=x.source_commission_id::text) OR (p.project_id IS NULL AND p.book_id IS NULL AND p.source_type='reimbursement' AND EXISTS(SELECT 1 FROM fr_fin_payment m JOIN fr_fin_payable b ON b.id=m.payable_id AND b.company_id=m.company_id WHERE m.id::text=p.source_ref AND m.company_id=x.company_id AND b.source_type='design' AND split_part(b.source_ref,':',1)=x.source_commission_id::text))))
        """;
    /** 应付 ID → 有效成本；工程结算另计未挂应付的原费用，并按这些 ID 去重。 */
    public java.util.Map<Long,Long> costAmounts(long org, long projectId) {
        var costs = new java.util.LinkedHashMap<Long,Long>();
        jdbc.query(PROJECT + PAYABLES + " SELECT id,total_cents FROM payables WHERE source_type IS DISTINCT FROM 'reimbursement' AND status<>'已作废'",
                (org.springframework.jdbc.core.RowCallbackHandler) rs -> costs.put(rs.getLong(1), rs.getLong(2)), projectId, org);
        return costs;
    }
    private static final String ALLOCATIONS = """
        chosen AS (SELECT id,company_id FROM project),
        active_allocations AS (
        """ + FinCostAllocationService.SHARES.formatted("(SELECT company_id FROM project)") + """
        ), project_allocations AS (
        """ + FinCostAllocationService.PROJECT_SHARES + ")";

    public long allocatedCostCents(long org, long project) {
        return jdbc.queryForObject(PROJECT + ALLOCATIONS + " SELECT COALESCE(sum(amount_cents),0) FROM project_allocations",
                Long.class, project, org);
    }

    private static final String SCOPE=PROJECT + ALLOCATIONS + ", " + """
        expected_stages AS (SELECT s.id,s.company_id,s.contract_id,s.stage,s.amount_cents,s.status,c.signed_date
          FROM project x JOIN fr_sale_contract c ON c.id=x.sale_contract_id AND c.company_id=x.company_id AND c.status='SIGNED' AND NOT c.deleted
          JOIN fr_sale_payment_stage s ON s.contract_id=c.id AND s.company_id=c.company_id
          WHERE NOT s.deleted AND s.amount_cents>0),
        """ + PAYABLES + """
        , unlinked_expenses AS (SELECT e.* FROM fr_eng_expense e JOIN project p ON p.company_id=e.company_id AND p.id=e.project_id
          WHERE e.status='REGISTERED' AND e.payable_id IS NULL),
        payments AS (SELECT m.*,p.source_ref ledger_source_ref FROM fr_fin_payment m JOIN project x ON m.company_id=x.company_id
          LEFT JOIN fr_fin_payable p ON p.id=m.payable_id AND p.company_id=x.company_id
          WHERE m.status='已核实' AND NOT m.deleted AND (m.project_id=x.id OR m.payable_id IN(SELECT id FROM payables))),
        receipts AS (SELECT r.* FROM fr_fin_receipt r JOIN project x ON r.company_id=x.company_id
          WHERE r.status IN('已登记','待登记') AND NOT r.deleted AND (r.book_id IN(SELECT id FROM fr_fin_book WHERE company_id=x.company_id AND project_id=x.id) OR r.project_id=x.id
            OR EXISTS(SELECT 1 FROM fr_sale_stage_receipt s WHERE s.company_id=x.company_id AND s.contract_id=x.sale_contract_id AND s.receipt_id=r.id)
            OR EXISTS(SELECT 1 FROM fr_eng_collection c WHERE c.company_id=x.company_id AND c.project_id=x.id AND c.receipt_id=r.id))),
        ledger AS (
          SELECT id,'PAYABLE'::text type,create_time::date occurred_on,total_cents amount_cents,source_ref,status FROM payables
          UNION ALL SELECT id,'ALLOCATED_COST',business_date,amount_cents,payable_id::text,'已确认' FROM project_allocations
          UNION ALL SELECT id,'CONFIRMED_ENGINEERING_COST',(create_time AT TIME ZONE 'Asia/Shanghai')::date,amount_cents,NULL,'已确认' FROM unlinked_expenses
          UNION ALL SELECT id,CASE WHEN funding_type='EMPLOYEE' THEN 'ADVANCE' ELSE 'PAYMENT' END,pay_date,amount_cents,ledger_source_ref,status FROM payments
          UNION ALL SELECT id,'RECEIVABLE',signed_date,amount_cents,'contract:'||contract_id||':'||stage,status FROM expected_stages
          UNION ALL SELECT r.id,CASE WHEN r.status='待登记' THEN 'PENDING_RECEIPT' ELSE 'RECEIPT' END,r.received_date,r.amount_cents,r.source_ref,r.status FROM receipts r
            WHERE r.status='已登记' OR NOT EXISTS(SELECT 1 FROM fr_sale_stage_receipt s JOIN expected_stages e ON e.id=s.stage_id AND e.company_id=s.company_id WHERE s.receipt_id=r.id)
          UNION ALL SELECT f.id,CASE WHEN f.refund_direction='expense' AND f.funding_type='EMPLOYEE' THEN 'EMPLOYEE_REFUND' WHEN f.refund_direction='expense' THEN 'EXPENSE_REFUND' ELSE 'REFUND' END,f.date,f.amount_cents,
            CASE WHEN f.refund_direction='expense' THEN (SELECT ledger_source_ref FROM payments WHERE id=f.payment_id)
              ELSE (SELECT source_ref FROM receipts WHERE id=f.receipt_id) END,f.status
            FROM fr_fin_refund f WHERE f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL AND f.company_id=? AND
              (f.payment_id IN(SELECT id FROM payments) OR f.receipt_id IN(SELECT id FROM receipts WHERE status='已登记'))
        ), qs AS (SELECT * FROM payables),
        ms AS (SELECT * FROM payments),
        rs AS (SELECT * FROM receipts WHERE status='已登记'),
        fs AS (SELECT f.* FROM fr_fin_refund f JOIN project p ON f.company_id=p.company_id
          WHERE f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
            AND f.payment_id IN(SELECT id FROM ms)),
        """ + FinWorkbenchService.PAYABLE_AMOUNTS;
    // Read each original by its ledger type and existing scoped set; IDs from different tables are not interchangeable.
    private static final String DETAILS = """
        SELECT l.*,l.id::text AS record_id,COALESCE(e.id,linked.id)::text AS original_expense_id,
          COALESCE(r.name,e.name,linked.name,q.stage,f.reason,a.stage) AS name,COALESCE(r.category,e.purpose,q.category,a.category) AS category,
          COALESCE(e.amount_cents,linked.amount_cents)::text AS engineering_amount_cents,
          CASE WHEN linked.id IS NOT NULL AND q.status<>'已作废' THEN q.total_cents::text END AS effective_payable_amount_cents,
          CASE WHEN linked.id IS NOT NULL AND q.status<>'已作废' THEN (linked.amount_cents-q.total_cents)::text END AS revision_difference_cents,
          ps.paid_cents::text AS payable_paid_cents, ps.remaining_cents::text AS payable_remaining_cents,
          ps.hold AS payable_hold,ps.posted_cents::text AS posted_remaining_cents,
          COALESCE(r.counterparty,q.recipient,original_receipt.counterparty) AS counterparty,
          COALESCE(m.account_name,r.account_name) AS account_name,
          COALESCE(m.transaction_no,r.transaction_no,f.transaction_no) AS transaction_no,
          COALESCE(m.voucher_file_id,r.voucher_file_id,f.voucher_file_id)::text AS voucher_file_id,
          COALESCE((SELECT c.payload::jsonb#>>'{supplement,note}' FROM pf_command_event c
            WHERE c.domain='franchise' AND c.org_id=(SELECT company_id FROM project) AND c.aggregate_id=l.id
              AND c.aggregate_type='fin-supplement-'||CASE WHEN l.type IN('RECEIPT','PENDING_RECEIPT') THEN 'receipt'
                WHEN l.type IN('PAYMENT','ADVANCE') THEN 'payment'
                WHEN l.type IN('REFUND','EXPENSE_REFUND','EMPLOYEE_REFUND') THEN 'refund' END
              AND NULLIF(trim(c.payload::jsonb#>>'{supplement,note}'),'') IS NOT NULL
            ORDER BY c.revision DESC LIMIT 1),e.note,a.basis,a.reason) AS note
        FROM ledger l
        LEFT JOIN project_allocations a ON l.type='ALLOCATED_COST' AND a.id=l.id
        LEFT JOIN payments m ON l.type IN('PAYMENT','ADVANCE') AND m.id=l.id
        LEFT JOIN receipts r ON l.type IN('RECEIPT','PENDING_RECEIPT') AND r.id=l.id
        LEFT JOIN unlinked_expenses e ON l.type='CONFIRMED_ENGINEERING_COST' AND e.id=l.id
        LEFT JOIN fr_fin_refund f ON l.type IN('REFUND','EXPENSE_REFUND','EMPLOYEE_REFUND')
          AND f.id=l.id AND f.company_id=(SELECT company_id FROM project)
        LEFT JOIN payments original_payment ON original_payment.id=f.payment_id
        LEFT JOIN receipts original_receipt ON original_receipt.id=f.receipt_id
        LEFT JOIN payables q ON q.id=CASE WHEN l.type='PAYABLE' THEN l.id ELSE COALESCE(m.payable_id,original_payment.payable_id) END
        LEFT JOIN payable_amounts ps ON l.type='PAYABLE' AND ps.id=l.id
        LEFT JOIN LATERAL (
          SELECT e.* FROM fr_eng_expense e JOIN project p ON p.company_id=e.company_id AND p.id=e.project_id
          WHERE l.type='PAYABLE' AND e.payable_id=q.id AND e.status='REGISTERED'
          ORDER BY (q.source_ref=concat('engineering-expense:',e.project_id,':',e.id)) DESC NULLS LAST,e.id LIMIT 1
        ) linked ON true
        """;
    private static final String ORDER = " ORDER BY l.occurred_on DESC NULLS LAST,l.id DESC,l.type DESC LIMIT ? OFFSET ?";
    private static final String PAYMENT_ROWS = " WHERE l.type IN ('PAYABLE','PAYMENT','EXPENSE_REFUND')";
    private static final String TRANSACTION_ROWS = " WHERE l.type IN ('PAYMENT','EXPENSE_REFUND')";
    private static final String PAYABLE_ROWS = " WHERE l.type='PAYABLE'";

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Ledger page(long org,long project,int pageNo,int pageSize) {
        return pageInSection(org, project, pageNo, pageSize, "");
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Ledger pageInSection(long org, long project, int pageNo, int pageSize, String section) {
        String filter = switch (section) {
            case "" -> "";
            case "payables" -> PAYABLE_ROWS;
            case "payments" -> TRANSACTION_ROWS;
            default -> throw new ServiceException(400, "未知的账目分类");
        };
        var projectNames=jdbc.queryForList("SELECT name FROM fr_eng_project WHERE id=? AND company_id=?",String.class,project,org);
        if(projectNames.isEmpty()) throw exception(ORG_MISMATCH);
        Summary summary=jdbc.queryForObject(SCOPE+"""
            SELECT COALESCE(sum(amount_cents) FILTER(WHERE type='RECEIVABLE'),0),
              COALESCE(sum(amount_cents) FILTER(WHERE type='RECEIPT'),0),
              COALESCE(sum(amount_cents) FILTER(WHERE type='REFUND'),0),
              COALESCE(sum(amount_cents) FILTER(WHERE type='PAYMENT'),0),
              COALESCE(sum(amount_cents) FILTER(WHERE type='EXPENSE_REFUND'),0),
              COALESCE(sum(amount_cents) FILTER(WHERE type='PAYABLE' AND status<>'已作废' AND id NOT IN(SELECT id FROM payables WHERE source_type='reimbursement')),0)
                + COALESCE(sum(amount_cents) FILTER(WHERE type IN ('CONFIRMED_ENGINEERING_COST','ALLOCATED_COST')),0) FROM ledger
            """,(rs,n)->new Summary(rs.getLong(1),rs.getLong(2),rs.getLong(3),rs.getLong(4),rs.getLong(5),rs.getLong(6)),project,org,org);
        // Hash only scoped pagination facts and live payable balances, not private row details.
        // Stable type/ID ordering makes the revision independent of the requested page and page size.
        var revision=jdbc.queryForObject(SCOPE+"""
            SELECT count(*),md5(COALESCE(string_agg(md5(jsonb_build_array(l.type,l.id,l.occurred_on,l.amount_cents,
              l.status,ps.paid_cents,ps.remaining_cents,ps.hold,ps.posted_cents)::text),'' ORDER BY l.type,l.id),''))
            FROM ledger l LEFT JOIN payable_amounts ps ON l.type='PAYABLE' AND ps.id=l.id
            """+filter,(rs,n)->new LedgerRevision(rs.getLong(1),rs.getString(2)),project,org,org);
        return new Ledger(summary, rows(org, project, pageNo, pageSize, filter, false, revision.total()),
                projectNames.get(0), revision.revision());
    }

    private PageResult<Row> rows(long org, long project, int pageNo, int pageSize, String filter, boolean limited) {
        long total=jdbc.queryForObject(SCOPE+"SELECT count(*) FROM ledger l"+filter,Long.class,project,org,org);
        return rows(org, project, pageNo, pageSize, filter, limited, total);
    }

    private PageResult<Row> rows(long org, long project, int pageNo, int pageSize, String filter, boolean limited, long total) {
        var rows=jdbc.query(SCOPE+DETAILS+filter+ORDER,
                (rs,n)->new Row(rs.getLong("id"),rs.getString("type"),rs.getObject("occurred_on",LocalDate.class),rs.getLong("amount_cents"),limited ? null : rs.getString("source_ref"),rs.getString("status"),
                        limited ? null : rs.getString("original_expense_id"),rs.getString("record_id"),
                        limited ? new Details(rs.getString("name"), rs.getString("category"), null, null, null, null, null,
                                null, null, null, rs.getString("payable_paid_cents"), rs.getString("payable_remaining_cents"),
                                rs.getString("payable_hold"),rs.getString("posted_remaining_cents"))
                                : new Details(rs.getString("name"),rs.getString("category"),rs.getString("counterparty"),rs.getString("account_name"),
                                rs.getString("transaction_no"),rs.getString("voucher_file_id"),rs.getString("note"),
                                rs.getString("engineering_amount_cents"),rs.getString("effective_payable_amount_cents"),
                                rs.getString("revision_difference_cents"),
                                rs.getString("payable_paid_cents"),rs.getString("payable_remaining_cents"),
                                rs.getString("payable_hold"),rs.getString("posted_remaining_cents"))),project,org,org,pageSize,(long)(pageNo-1)*pageSize);
        return new PageResult<>(rows,total);
    }

    // 付款授权只能看应付构成，不能因查看待核状态获得工程成本、利润、收款人或凭据。
    public record PayableSplit(String postedOutstandingCents, String materialReviewCents, String materialReviewCount,
                               String otherHoldCents, String otherHoldCount, String actionableOutstandingCents) {}
    public record ManagerSummary(String receivedCents, String receivableCents, String payableOutstandingCents,
                                 String confirmedCostCents, String grossProfitCents, String companyNetPaidCents,
                                 PayableSplit payableSplit) {}
    public record ManagerLedger(ManagerSummary summary, PageResult<Row> entries, String projectName, List<String> sections,
                                FinProjectAccountingService.ManagerBreakdown breakdown) {}
    public record ManagerAccess(String managerUserId, List<String> sections) {}
    private record ProjectScope(String name, Long manager, Long viewer, int mask) {
        int activeMask() {
            return manager != null && manager.equals(viewer) ? mask : 0;
        }
    }

    private ProjectScope projectScope(long company, long project) {
        return jdbc.query("""
                SELECT name,manager_user_id,ledger_viewer_user_id,ledger_visibility FROM fr_eng_project
                WHERE id=? AND company_id=?
                """, (rs, n) -> new ProjectScope(rs.getString(1), rs.getObject(2, Long.class),
                        rs.getObject(3, Long.class), rs.getInt(4)), project, company)
                .stream().findFirst().orElseThrow(() -> exception(ORG_MISMATCH));
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public ManagerLedger managerPage(PostSnapshot post, long project, int page, int size, String section,
                                     FinProjectAccountingService accounting) {
        ProjectScope scope = projectScope(post.orgId(), project);
        if (!ProjectLedgerVisibility.isCurrentManager(post, scope.manager()))
            throw new ServiceException(403, "仅项目负责人可查看本项目账本");
        int mask = scope.activeMask();
        var facts = accounting.readAuthorized(post.orgId(), project);
        boolean payments = ProjectLedgerVisibility.PAYMENTS.contains(mask);
        boolean costs = ProjectLedgerVisibility.COST.contains(mask);
        var summary = new ManagerSummary(text(facts, "contractNetReceiptsCents"),
                facts.get("contractId") == null ? null : text(facts, "receivableCents"),
                payments ? text(facts, "payableOutstandingCents") : null,
                costs ? text(facts, "confirmedCostCents") : null,
                ProjectLedgerVisibility.PROFIT.contains(mask) ? text(facts, "grossProfitCents") : null,
                payments ? text(facts, "companyNetPaidCents") : null,
                payments ? new PayableSplit(text(facts, "postedOutstandingCents"),
                        text(facts, "materialReviewCents"), text(facts, "materialReviewCount"),
                        text(facts, "otherHoldCents"), text(facts, "otherHoldCount"),
                        text(facts, "actionableOutstandingCents")) : null);
        boolean canReadBreakdown = switch (section) {
            case "" -> false;
            case "receipts", "receivables" -> true;
            case "payments", "payables" -> payments;
            case "costs" -> costs;
            default -> throw new ServiceException(400,"未知的账目分类");
        };
        PageResult<Row> entries = section.isEmpty() && payments ? rows(post.orgId(), project, page, size, PAYMENT_ROWS, true)
                : new PageResult<>(List.of(), 0L);
        var breakdown = canReadBreakdown ? accounting.managerBreakdown(post.orgId(), project, page, size, section) : null;
        return new ManagerLedger(summary, entries, scope.name(), ProjectLedgerVisibility.sections(mask), breakdown);
    }

    private static String text(Map<String, Object> facts, String key) {
        return Objects.toString(facts.get(key), null);
    }

    public ManagerAccess managerAccess(PostSnapshot post, long project) {
        requireCompanyOwner(post);
        ProjectScope scope = projectScope(post.orgId(), project);
        return new ManagerAccess(Objects.toString(scope.manager(), ""), ProjectLedgerVisibility.sections(scope.activeMask()));
    }

    @Transactional
    public ManagerAccess saveManagerAccess(PostSnapshot post, long project, long manager, List<String> sections) {
        requireCompanyOwner(post);
        int mask;
        try {
            mask = ProjectLedgerVisibility.mask(sections);
        } catch (IllegalArgumentException e) {
            throw new ServiceException(400, e.getMessage());
        }
        int updated = jdbc.update("""
                UPDATE fr_eng_project SET ledger_viewer_user_id=manager_user_id,ledger_visibility=?
                WHERE id=? AND company_id=? AND manager_user_id=?
                """, mask, project, post.orgId(), manager);
        if (updated != 1) throw new ServiceException(409, "项目负责人或项目归属已变化，请刷新后重试");
        return new ManagerAccess(Long.toString(manager), ProjectLedgerVisibility.sections(mask));
    }

    private static void requireCompanyOwner(PostSnapshot post) {
        if (!"store".equals(post.orgType()) || !List.of("boss", "owner").contains(post.roleCode()))
            throw new ServiceException(403, "仅本公司老板可管理项目账本查看权限");
    }
}
