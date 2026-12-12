package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.annotation.JsonInclude;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.annotation.Isolation;
import java.time.LocalDate;
import java.util.*;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.*;

/** 账本归属及组合登记。沿用原收付命令、流水身份、凭证和审计，不维护第二套现金余额。 */
@Service
public class FinWorkbenchService implements cn.iocoder.yudao.module.franchise.api.FinanceBookProjectPort {
    private final JdbcTemplate jdbc;
    private final FinReceiptService receipts;
    private final FinPaymentService payments;
    private final FranchiseCommands commands;
    private FinProjectAccountingService accounting;
    @org.springframework.beans.factory.annotation.Autowired(required=false)
    public void setAccounting(FinProjectAccountingService accounting) { this.accounting=accounting; }
    public FinWorkbenchService(JdbcTemplate jdbc,@org.springframework.context.annotation.Lazy FinReceiptService receipts,
                               @org.springframework.context.annotation.Lazy FinPaymentService payments,FranchiseCommands commands) {
        this.jdbc=jdbc;this.receipts=receipts;this.payments=payments;this.commands=commands;
    }
    public record BookCommand(String name,Long customerId,Long commissionId) {
        public BookCommand(String name){this(name,null,null);}
    }
    private record LegacyBookCommand(String name) {}
    public record BookSource(Long customerId,Long commissionId) {}
    public enum PayableChange { ADJUST, CORRECT }
    public record PayableAdjustment(Long totalCents,String reason,LocalDate dueDate,PayableChange kind,
                                    LocalDate effectiveDate,Long evidenceFileId,Long expectedVersion,
                                    @JsonInclude(JsonInclude.Include.NON_NULL) String materialReviewId) {
        public PayableAdjustment(Long totalCents,String reason,LocalDate dueDate,PayableChange kind,
                                 LocalDate effectiveDate,Long evidenceFileId,Long expectedVersion) {
            this(totalCents,reason,dueDate,kind,effectiveDate,evidenceFileId,expectedVersion,null);
        }
        public PayableAdjustment(long totalCents,String reason,LocalDate dueDate) {
            this(totalCents,reason,dueDate,null,null,null,null,null);
        }
    }
    private record LegacyPayableAdjustment(long totalCents,String reason,LocalDate dueDate) {}
    public record EntryCommand(String scope,String type,String name,String category,long amountCents,
        LocalDate date,String counterparty,String accountName,String transactionNo,Long voucherFileId,String fundingType,Long payerUserId,String payerName,
        @JsonInclude(JsonInclude.Include.NON_NULL) String independentReason,
        @JsonInclude(JsonInclude.Include.NON_NULL) Long initialPaymentCents,
        @JsonInclude(JsonInclude.Include.NON_NULL) String afterSaleReference,
        @JsonInclude(JsonInclude.Include.NON_NULL) LocalDate paymentDate) {
        public EntryCommand(String scope,String type,String name,String category,long amountCents,LocalDate date,String counterparty,
                            String accountName,String transactionNo,Long voucherFileId,String fundingType,Long payerUserId,String payerName,
                            String independentReason,Long initialPaymentCents,String afterSaleReference) {
            this(scope,type,name,category,amountCents,date,counterparty,accountName,transactionNo,voucherFileId,fundingType,payerUserId,payerName,
                    independentReason,initialPaymentCents,afterSaleReference,null);
        }
        public EntryCommand(String scope,String type,String name,String category,long amountCents,LocalDate date,String counterparty,
                            String accountName,String transactionNo,Long voucherFileId,String fundingType,Long payerUserId,String payerName,
                            String independentReason,Long initialPaymentCents) {
            this(scope,type,name,category,amountCents,date,counterparty,accountName,transactionNo,voucherFileId,fundingType,payerUserId,payerName,independentReason,initialPaymentCents,null);
        }
        public EntryCommand(String scope,String type,String name,String category,long amountCents,LocalDate date,String counterparty,
                            String accountName,String transactionNo,Long voucherFileId,String fundingType,Long payerUserId,String payerName,String independentReason) {
            this(scope,type,name,category,amountCents,date,counterparty,accountName,transactionNo,voucherFileId,fundingType,payerUserId,payerName,independentReason,null);
        }
        public EntryCommand(String scope,String type,String name,String category,long amountCents,LocalDate date,String counterparty,
                            String accountName,String transactionNo,Long voucherFileId,String fundingType,Long payerUserId,String payerName) {
            this(scope,type,name,category,amountCents,date,counterparty,accountName,transactionNo,voucherFileId,fundingType,payerUserId,payerName,null);
        }
        public EntryCommand(String scope,String type,String name,String category,long amountCents,LocalDate date,String counterparty,String accountName,String transactionNo,Long voucherFileId){this(scope,type,name,category,amountCents,date,counterparty,accountName,transactionNo,voucherFileId,"COMPANY",null,null);}
    }
    public static final class DuplicateExpenseReview extends RuntimeException {
        private final List<Map<String,Object>> candidates;
        DuplicateExpenseReview(List<Map<String,Object>> candidates) {
            super(DUPLICATE_EXPENSE_REVIEW.getMsg());
            this.candidates=candidates;
        }
        public List<Map<String,Object>> candidates() { return candidates; }
    }
    record Scope(Long projectId,Long bookId) {}

    public List<Map<String,Object>> books(long org,String keyword) {
        String term="%"+(keyword==null?"":keyword.trim())+"%";
        var rows=jdbc.queryForList("""
            SELECT 'company' AS scope,'公司日常账' AS name,'公司日常' AS status,NULL::text AS project_id,NULL::text AS sale_contract_id,
              NULL::text AS customer_id,NULL::text AS commission_id,NULL::text AS book_id
            UNION ALL SELECT 'project:'||p.id,p.name,p.status,p.id::text,p.sale_contract_id::text,p.customer_id::text,p.source_commission_id::text,
              (SELECT b.id::text FROM fr_fin_book b WHERE b.company_id=p.company_id AND b.project_id=p.id) FROM fr_eng_project p
              WHERE p.company_id=? AND p.name ILIKE ?
            UNION ALL SELECT 'book:'||b.id,b.name,'前期账本',b.project_id::text,NULL::text,b.customer_id::text,b.commission_id::text,b.id::text FROM fr_fin_book b
              WHERE b.company_id=? AND b.project_id IS NULL AND b.name ILIKE ? ORDER BY scope
            """,org,term,org,term);
        return rows;
    }
    @Transactional
    public long createBook(PostSnapshot post,String key,BookCommand cmd) {
        key=commands.requireIdempotencyKey(key);
        lock(post,key);
        Object input=cmd.customerId()==null && cmd.commissionId()==null?new LegacyBookCommand(cmd.name()):cmd;
        var replay=commands.replayed(post,key,input);if(replay.isPresent())return replay.get().getAggregateId();
        if(cmd.name()==null || cmd.name().isBlank() || cmd.name().length()>160)throw exception(REFERENCE_INVALID_FIN);
        var source=requireBookSource(post.orgId(),new BookSource(cmd.customerId(),cmd.commissionId()));
        lockBookCustomer(post.orgId(),source.customerId());
        long id=IdWorker.getId();
        jdbc.update("INSERT INTO fr_fin_book(id,company_id,name,customer_id,commission_id) VALUES(?,?,?,?,?)",id,post.orgId(),cmd.name().trim(),source.customerId(),source.commissionId());
        commands.record(post,"fin-book",id,1,"fin-book-create",input,key);
        var projects=matchingBookProjects(post.orgId(),source,id);
        if(projects.size()==1)linkPendingBooks(post,projects.get(0));
        return id;
    }
    @Transactional
    public void linkProject(PostSnapshot post,long book,long project,String key) {
        linkProject(post,book,project,key,null);
    }
    @Transactional
    public void linkProject(PostSnapshot post,long book,long project,String key,BookSource source) {
        key=commands.requireIdempotencyKey(key);lock(post,key);
        Object cmd=source==null || source.customerId()==null && source.commissionId()==null
                ?Map.of("bookId",book,"projectId",project):Map.of("bookId",book,"projectId",project,"source",source);
        if(commands.replayed(post,key,cmd).isPresent())return;
        applyBookProject(post,book,project,source);
        commands.record(post,"fin-book",book,IdWorker.getId(),"fin-book-link-project",cmd,key);
    }

    public Map<String,Object> bookSources(long org,String keyword,Long customerId) {
        String term="%"+(keyword==null?"":keyword.trim())+"%";
        var rows=jdbc.queryForList("""
            SELECT c.id::text,c.name,c.phone,m.id::text AS commission_id FROM fr_customer c
            LEFT JOIN fr_commission m ON m.company_id=c.company_id AND m.customer_id=c.id
            WHERE c.company_id=? AND (?::bigint IS NULL OR c.id=?) AND (c.name ILIKE ? OR c.phone ILIKE ?)
            ORDER BY c.name,c.id LIMIT 51
            """,org,customerId,customerId,term,term);
        return Map.of("items",rows.stream().limit(50).toList(),"hasMore",rows.size()>50);
    }

    private BookSource requireBookSource(long org,BookSource source) {
        if(source==null || source.customerId()==null || source.customerId()<=0)throw new cn.iocoder.yudao.framework.common.exception.ServiceException(400,"请明确前期账本的来源客户");
        if(!Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM fr_customer WHERE company_id=? AND id=?)",Boolean.class,org,source.customerId())))throw exception(ORG_MISMATCH);
        if(source.commissionId()!=null && !Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM fr_commission WHERE company_id=? AND id=? AND customer_id=?)",Boolean.class,org,source.commissionId(),source.customerId())))throw exception(ORG_MISMATCH);
        return source;
    }

    private void lockBookCustomer(long org,long customer) {
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,"fin-book-customer:"+org+":"+customer);
    }

    /** No date/status heuristic: a source or already allocated original contract must identify one project. */
    private List<Long> matchingBookProjects(long org,BookSource source,long book) {
        return jdbc.queryForList("""
            SELECT p.id FROM fr_eng_project p WHERE p.company_id=? AND p.customer_id=?
              AND (?::bigint IS NULL OR p.source_commission_id=?)
              AND NOT EXISTS(SELECT 1 FROM fr_fin_receipt r JOIN fr_sale_stage_receipt s
                ON s.company_id=r.company_id AND s.receipt_id=r.id
                WHERE r.company_id=p.company_id AND r.book_id=? AND s.contract_id IS DISTINCT FROM p.sale_contract_id)
            ORDER BY p.id
            """,Long.class,org,source.customerId(),source.commissionId(),source.commissionId(),book);
    }

    /** Called by both filing and new-book commands; the customer lock prevents the two from missing each other. */
    @Override @Transactional
    public void linkPendingBooks(PostSnapshot post,long project) {
        var projects=jdbc.queryForList("SELECT customer_id,source_commission_id FROM fr_eng_project WHERE company_id=? AND id=?",post.orgId(),project);
        if(projects.isEmpty() || projects.get(0).get("customer_id")==null)return;
        long customer=((Number)projects.get(0).get("customer_id")).longValue();
        lockBookCustomer(post.orgId(),customer);
        var pending=jdbc.queryForList("SELECT id,customer_id,commission_id FROM fr_fin_book WHERE company_id=? AND customer_id=? AND project_id IS NULL ORDER BY id",post.orgId(),customer);
        var eligible=new ArrayList<Map<String,Object>>();
        for(var book:pending){
            var source=new BookSource((Long)book.get("customer_id"),(Long)book.get("commission_id"));
            var matches=matchingBookProjects(post.orgId(),source,((Number)book.get("id")).longValue());
            if(matches.size()==1 && matches.get(0)==project)eligible.add(book);
        }
        // Existing schema permits one preliminary book per project. Never pick one arbitrarily.
        if(eligible.size()!=1)return;
        var book=eligible.get(0);long id=((Number)book.get("id")).longValue();
        try {
            applyBookProject(post,id,project,new BookSource((Long)book.get("customer_id"),(Long)book.get("commission_id")));
        } catch(cn.iocoder.yudao.framework.common.exception.ServiceException conflict) {
            return; // An inconsistent historical book stays available for explicit source verification.
        }
        commands.record(post,"fin-book",id,IdWorker.getId(),"fin-book-auto-link",Map.of("bookId",id,"projectId",project),"fin-book-auto:"+id+":"+project);
    }

    private void applyBookProject(PostSnapshot post,long book,long project,BookSource supplied) {
        // Project advisory lock precedes book/receipt locks; never take a contract lock after the book.
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,"fin-book-project:"+post.orgId()+":"+project);
        var rows=jdbc.queryForList("SELECT * FROM fr_fin_book WHERE id=? AND company_id=? FOR UPDATE",book,post.orgId());
        if(rows.isEmpty() || (rows.get(0).get("project_id")!=null && ((Number)rows.get(0).get("project_id")).longValue()!=project))throw exception(ORG_MISMATCH);
        var prior=rows.get(0);
        Long customer=supplied!=null && supplied.customerId()!=null?supplied.customerId():(Long)prior.get("customer_id");
        Long commission=supplied!=null && supplied.commissionId()!=null?supplied.commissionId():(Long)prior.get("commission_id");
        if(prior.get("customer_id")!=null && !Objects.equals(prior.get("customer_id"),customer)
                || prior.get("commission_id")!=null && !Objects.equals(prior.get("commission_id"),commission))throw exception(ORG_MISMATCH);
        var source=requireBookSource(post.orgId(),new BookSource(customer,commission));
        var projects=jdbc.queryForList("SELECT customer_id,source_commission_id,sale_contract_id FROM fr_eng_project WHERE company_id=? AND id=?",post.orgId(),project);
        if(projects.isEmpty() || !Objects.equals(projects.get(0).get("customer_id"),source.customerId())
                || source.commissionId()!=null && !Objects.equals(projects.get(0).get("source_commission_id"),source.commissionId()))throw exception(ORG_MISMATCH);
        Long contract=(Long)projects.get(0).get("sale_contract_id");
        boolean conflict=Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM fr_fin_book WHERE company_id=? AND project_id=? AND id<>?)
              OR EXISTS(SELECT 1 FROM fr_fin_receipt r WHERE r.company_id=? AND r.book_id=? AND (
                (r.project_id IS NOT NULL AND r.project_id<>?) OR (r.customer_id IS NOT NULL AND r.customer_id<>?)
                OR EXISTS(SELECT 1 FROM fr_sale_stage_receipt s WHERE s.company_id=r.company_id AND s.receipt_id=r.id AND s.contract_id IS DISTINCT FROM ?)))
              OR EXISTS(SELECT 1 FROM fr_fin_payable q WHERE q.company_id=? AND q.book_id=? AND q.project_id IS NOT NULL AND q.project_id<>?)
              OR EXISTS(SELECT 1 FROM fr_fin_payment m JOIN fr_fin_payable q ON q.company_id=m.company_id AND q.id=m.payable_id
                WHERE q.company_id=? AND q.book_id=? AND m.project_id IS NOT NULL AND m.project_id<>?)
            """,Boolean.class,post.orgId(),project,book,post.orgId(),book,project,customer,contract,
                post.orgId(),book,project,post.orgId(),book,project));
        if(conflict)throw new cn.iocoder.yudao.framework.common.exception.ServiceException(409,"原账已关联其他项目或合同，请核对原单，不能搬移账目");
        jdbc.update("UPDATE fr_fin_book SET project_id=?,customer_id=?,commission_id=? WHERE id=?",project,customer,commission,book);
        jdbc.update("UPDATE fr_fin_receipt SET project_id=?,customer_id=COALESCE(customer_id,?) WHERE company_id=? AND book_id=?",project,customer,post.orgId(),book);
        jdbc.update("UPDATE fr_fin_payable SET project_id=? WHERE company_id=? AND book_id=?",project,post.orgId(),book);
        jdbc.update("UPDATE fr_fin_payment SET project_id=? WHERE company_id=? AND payable_id IN(SELECT id FROM fr_fin_payable WHERE company_id=? AND book_id=?)",project,post.orgId(),post.orgId(),book);
    }
    Scope scope(long org,String value) {
        if("company".equals(value))return new Scope(null,null);
        if(value==null || !value.matches("(project|book):[0-9]+"))throw exception(REFERENCE_INVALID_FIN);
        long id=Long.parseLong(value.substring(value.indexOf(':')+1));
        if(value.startsWith("project:")) {
            if(!Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM fr_eng_project WHERE id=? AND company_id=?)",Boolean.class,id,org)))throw exception(ORG_MISMATCH);
            return new Scope(id,null);
        }
        var rows=jdbc.queryForList("SELECT project_id FROM fr_fin_book WHERE id=? AND company_id=?",id,org);
        if(rows.isEmpty())throw exception(ORG_MISMATCH);
        return new Scope((Long)rows.get(0).get("project_id"),id);
    }
    private Scope writeScope(long org,String value) {
        // Filing and allocation also lock the original book before touching its cash rows.
        if(value!=null && value.matches("book:[0-9]+"))
            jdbc.queryForList("SELECT id FROM fr_fin_book WHERE company_id=? AND id=? FOR UPDATE",org,Long.parseLong(value.substring(5)));
        return scope(org,value);
    }
    @Transactional
    public Map<String,String> registrationResult(PostSnapshot post,String key) {
        key=commands.requireIdempotencyKey(key);lock(post,key);
        var ids=jdbc.queryForList("""
            SELECT aggregate_id FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fin-workbench-entry'
              AND command='fin-workbench-register' AND org_id=? AND actor_user_id=? AND actor_post_id=? AND idempotency_key=?
            """,Long.class,post.orgId(),post.userId(),post.postId(),"franchise:"+post.userId()+":"+key);
        return ids.isEmpty()?Map.of("state","NOT_REGISTERED"):Map.of("id",Long.toString(ids.get(0)));
    }
    @Transactional
    public long register(PostSnapshot post,String key,EntryCommand cmd) {
        return register(post,key,cmd,true);
    }

    // The payroll service has locked and verified its own original record and expected payout count.
    long registerPayrollPayment(PostSnapshot post,String key,EntryCommand cmd) {
        if (!"company".equals(cmd.scope()) || !"expense".equals(cmd.type())) throw exception(REFERENCE_INVALID_FIN);
        return register(post,key,cmd,false);
    }

    private long register(PostSnapshot post,String key,EntryCommand cmd,boolean reviewManualExpense) {
        key=commands.requireIdempotencyKey(key);lock(post,key);
        var replay=commands.replayed(post,key,cmd);if(replay.isPresent())return replay.get().getAggregateId();
        validateEntry(cmd);
        Scope scope=writeScope(post.orgId(),cmd.scope());
        if (cmd.afterSaleReference()!=null) {
            if (scope.projectId()==null || !cmd.scope().equals("project:"+scope.projectId()) ||
                    jdbc.queryForList("SELECT id FROM fr_eng_project WHERE company_id=? AND id=? AND status='ARCHIVED' FOR SHARE",
                            post.orgId(), scope.projectId()).isEmpty()) throw exception(FIN_SOURCE_FORBIDDEN);
            if ("payable".equals(cmd.type())) receipts.requireVoucherAsset(post,cmd.voucherFileId());
        }
        String inner="wb-"+cn.hutool.crypto.digest.DigestUtil.sha256Hex(key);
        long id;
        if("receipt".equals(cmd.type())) {
            id=receipts.register(post,inner,new FinReceiptService.RegisterCommand("manual",null,cmd.name(),cmd.amountCents(),cmd.date(),"other",cmd.transactionNo(),cmd.voucherFileId(),scope.projectId(),null,null,null));
            jdbc.update("UPDATE fr_fin_receipt SET book_id=?,category=?,account_name=?,counterparty=? WHERE id=? AND company_id=?",scope.bookId(),cmd.category(),cmd.accountName(),cmd.counterparty(),id,post.orgId());
        } else if("expense".equals(cmd.type()) || "payable".equals(cmd.type())) {
            // Different request keys can describe the same expense; the second writer must see the first commit.
            if (reviewManualExpense) {
                String candidateScope=scope.projectId()!=null ? "project:"+scope.projectId() : cmd.scope();
                jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,
                        post.orgId()+":fin-wb-expense:"+candidateScope);
                var candidates=expenseCandidates(post.orgId(),scope,cmd);
                if(!candidates.isEmpty() && (cmd.independentReason()==null || cmd.independentReason().isBlank())) {
                    throw new DuplicateExpenseReview(candidates);
                }
            }
            long payable=payments.registerPayable(post,inner+"-q",new FinPaymentService.PayableCommand(post.orgId(),scope.projectId(),cmd.name(),cmd.amountCents(),cmd.counterparty(),cmd.name()));
            jdbc.update("UPDATE fr_fin_payable SET book_id=?,category=?,business_date=?,source_type='manual' WHERE id=? AND company_id=?",scope.bookId(),cmd.category(),cmd.date(),payable,post.orgId());
            if (cmd.afterSaleReference()!=null) {
                jdbc.update("""
                        INSERT INTO fr_fin_after_sale_expense(payable_id,company_id,project_id,service_reference,voucher_file_id,operator_user_id)
                        VALUES(?,?,?,?,?,?)
                        """,payable,post.orgId(),scope.projectId(),cmd.afterSaleReference().trim(),cmd.voucherFileId(),post.userId());
                jdbc.update("UPDATE fr_fin_payable SET source_ref=? WHERE company_id=? AND id=?","after-sale:"+payable,post.orgId(),payable);
            }
            id="payable".equals(cmd.type())?payable:payments.register(post,inner+"-p",new FinPaymentService.PaymentCommand(payable,
                    cmd.initialPaymentCents()==null?cmd.amountCents():cmd.initialPaymentCents(),
                    cmd.paymentDate()==null?cmd.date():cmd.paymentDate(),cmd.transactionNo(),cmd.voucherFileId(),cmd.fundingType(),cmd.payerUserId(),cmd.payerName(),cmd.accountName()));
        } else throw exception(FIN_SOURCE_FORBIDDEN);
        commands.record(post,"fin-workbench-entry",id,1,"fin-workbench-register",cmd,key);return id;
    }

    @Transactional(readOnly=true)
    public List<Map<String,Object>> expenseCandidates(PostSnapshot post,EntryCommand cmd) {
        validateEntry(cmd);
        return "receipt".equals(cmd.type()) ? List.of() : expenseCandidates(post.orgId(),scope(post.orgId(),cmd.scope()),cmd);
    }

    private static void validateEntry(EntryCommand cmd) {
        if(cmd==null || cmd.type()==null || !Set.of("receipt","expense","payable").contains(cmd.type())
                || cmd.amountCents()<=0 || cmd.amountCents()>1_000_000_000_000L
                || cmd.name()==null || cmd.name().isBlank() || cmd.category()==null || cmd.category().isBlank()
                || (!"payable".equals(cmd.type()) && (cmd.accountName()==null || cmd.accountName().isBlank()))
                || (!"receipt".equals(cmd.type()) && (cmd.counterparty()==null || cmd.counterparty().isBlank()))
                || (cmd.independentReason()!=null && cmd.independentReason().trim().length()>500)) {
            throw exception(REFERENCE_INVALID_FIN);
        }
        if (cmd.initialPaymentCents()!=null && (!"expense".equals(cmd.type()) || cmd.initialPaymentCents()<=0
                || cmd.initialPaymentCents()>=cmd.amountCents() || "EMPLOYEE".equals(cmd.fundingType())))
            throw exception(REFERENCE_INVALID_FIN);
        if (cmd.afterSaleReference()!=null && ("receipt".equals(cmd.type()) || !"售后返修".equals(cmd.category())
                || cmd.afterSaleReference().isBlank() || cmd.afterSaleReference().trim().length()>200))
            throw exception(REFERENCE_INVALID_FIN);
        BusinessDateGuard.requireValid(cmd.date());
        if(cmd.paymentDate()!=null) {
            if(cmd.afterSaleReference()==null || !"expense".equals(cmd.type()))throw exception(REFERENCE_INVALID_FIN);
            BusinessDateGuard.requireValid(cmd.paymentDate());
        }
    }

    private static final String PROJECT_EXPENSE_CANDIDATES = """
              SELECT 'ENGINEERING_EXPENSE' type,e.id,e.project_id,e.payable_id,e.name label,
                     (e.create_time AT TIME ZONE 'Asia/Shanghai')::date date,e.amount_cents
              FROM fr_eng_expense e CROSS JOIN input i
              LEFT JOIN payables q ON q.id=e.payable_id
              WHERE e.company_id=i.org AND e.project_id=i.project AND e.status='REGISTERED'
                AND lower(trim(e.name))=i.title AND (e.amount_cents=i.amount
                  OR (i.is_payment AND q.total_cents>=i.amount AND lower(trim(q.recipient))=i.counterparty))
              UNION ALL
              SELECT 'SUPPLY',s.id,s.project_id,s.payable_id,m.name,
                     (COALESCE(s.terms_at,s.create_time) AT TIME ZONE 'Asia/Shanghai')::date,
                     round(s.quantity*s.unit_price_cents)::bigint+s.freight_cents
              FROM fr_eng_supply s JOIN fr_eng_material m ON m.company_id=s.company_id AND m.id=s.material_id
              CROSS JOIN input i LEFT JOIN payables q ON q.id=s.payable_id
              WHERE s.company_id=i.org AND s.project_id=i.project AND s.status<>'CANCELLED'
                AND lower(trim(m.name))=i.title AND lower(trim(s.supplier))=i.counterparty
                AND (round(s.quantity*s.unit_price_cents)+s.freight_cents=i.amount OR (i.is_payment AND q.total_cents>=i.amount))
            """;

    private List<Map<String,Object>> expenseCandidates(long org,Scope scope,EntryCommand cmd) {
        String upstream=scope.projectId()==null ? """
            SELECT NULL::text type,NULL::bigint id,NULL::bigint project_id,NULL::bigint payable_id,
                   NULL::text label,NULL::date date,NULL::bigint amount_cents WHERE false
            """ : PROJECT_EXPENSE_CANDIDATES;
        return jdbc.queryForList("""
            WITH input AS (
              SELECT ?::bigint org,?::bigint project,?::bigint book,?::bigint amount,?::date occurred,
                     lower(trim(?)) title,lower(trim(?)) counterparty,?::boolean is_payment,?::text txn,
                     nullif(lower(trim(?::text)),'') AS service_reference,?::date AS paid_on
            ), payables AS (
              SELECT q.* FROM fr_fin_payable q CROSS JOIN input i
              LEFT JOIN fr_fin_book b ON b.company_id=q.company_id AND b.id=q.book_id
              WHERE q.company_id=i.org AND NOT q.deleted AND q.status<>'已作废'
                AND q.source_type IS DISTINCT FROM 'reimbursement'
                AND (CASE WHEN i.project IS NOT NULL THEN COALESCE(b.project_id,q.project_id)=i.project
                          WHEN i.book IS NOT NULL THEN q.book_id=i.book
                          ELSE q.project_id IS NULL AND q.book_id IS NULL END)
            ), upstream AS (
            """+upstream+"""
            ), candidates AS (
              SELECT * FROM upstream
              UNION ALL
              SELECT 'PAYABLE',q.id,q.project_id,q.id,COALESCE(q.stage,q.recipient),q.business_date,q.total_cents
              FROM payables q CROSS JOIN input i
              WHERE NOT EXISTS (SELECT 1 FROM upstream u WHERE u.payable_id=q.id)
                AND (EXISTS (SELECT 1 FROM fr_fin_after_sale_expense a
                       WHERE a.company_id=i.org AND a.project_id=i.project AND a.payable_id=q.id
                         AND lower(trim(a.service_reference))=i.service_reference)
                  OR (lower(trim(q.stage))=i.title AND lower(trim(q.recipient))=i.counterparty
                AND ((q.total_cents=i.amount AND COALESCE(q.business_date,(q.create_time AT TIME ZONE 'Asia/Shanghai')::date)=i.occurred)
                  OR (i.is_payment AND EXISTS (SELECT 1 FROM fr_fin_payment m
                      WHERE m.company_id=q.company_id AND m.payable_id=q.id AND NOT m.deleted AND m.status='已核实'
                        AND (m.transaction_no=i.txn OR (i.txn IS NULL AND m.amount_cents=i.amount AND m.pay_date=i.paid_on))))
                  OR (i.is_payment AND q.status='进行中' AND q.total_cents>=i.amount))))
            )
            SELECT type,id::text,project_id::text AS "projectId",payable_id::text AS "payableId",label,date::text,
                   amount_cents::text AS "amountCents"
            FROM candidates ORDER BY CASE WHEN type='PAYABLE' THEN 1 ELSE 0 END,date DESC NULLS LAST,id DESC LIMIT 20
            """,org,scope.projectId(),scope.bookId(),cmd.amountCents(),cmd.date(),cmd.name(),cmd.counterparty(),
                "expense".equals(cmd.type()),FinReceiptService.normalize(cmd.transactionNo()),cmd.afterSaleReference(),
                cmd.paymentDate()==null?cmd.date():cmd.paymentDate());
    }
    private void lock(PostSnapshot post,String key) {
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,post.orgId()+":fin-wb:"+key);
    }
    // Cancelled procurement is tracked separately from ordinary payables. Identify the
    // current cancellation event, never a previous cancellation of the same line.
    private static final String MATERIAL_REVIEW_ID = """
        (SELECT a.id::text
         FROM fr_eng_supply s
         JOIN LATERAL (
           SELECT e.id,e.payload::jsonb->>'quantity' AS quantity
           FROM pf_command_event e
           WHERE e.domain='franchise' AND e.org_id=s.company_id
             AND e.aggregate_type='fr-eng-project' AND e.aggregate_id=s.project_id
             AND e.command='eng-material-adjust' AND e.payload::jsonb->>'materialId'=s.material_id::text
           ORDER BY e.revision DESC LIMIT 1
         ) a ON a.quantity ~ '^0([.]0+)?
         WHERE q.stage='engineering' AND NOT q.deleted AND q.status='进行中'
           AND s.company_id=q.company_id AND s.project_id=q.project_id AND s.payable_id=q.id
           AND s.status='CANCELLED' AND s.quantity=0
           AND NOT EXISTS (SELECT 1 FROM pf_command_event e
             WHERE e.domain='franchise' AND e.org_id=q.company_id
               AND e.aggregate_type='fin-material-review' AND e.aggregate_id=a.id
               AND e.command='fin-payable-material-review')
         ORDER BY a.id DESC LIMIT 1)
        """;

    public List<cn.iocoder.yudao.module.franchise.finance.dal.FinPayableDO> annotatePayableReviews(
            long org,List<cn.iocoder.yudao.module.franchise.finance.dal.FinPayableDO> rows) {
        if (rows.stream().noneMatch(q->"engineering".equals(q.getStage()) && "进行中".equals(q.getStatus()))) return rows;
        var ids=new HashMap<Long,String>();
        jdbc.query("SELECT q.id,"+MATERIAL_REVIEW_ID+" AS review_id FROM fr_fin_payable q WHERE q.company_id=? "
                        +"AND q.stage='engineering' AND q.status='进行中' AND NOT q.deleted",
                (org.springframework.jdbc.core.RowCallbackHandler) r -> {
                    if(r.getString("review_id")!=null) ids.put(r.getLong("id"),r.getString("review_id"));
                },org);
        for (var row:rows) {
            String review=ids.get(row.getId());
            if (review!=null) row.setMaterialReviewId(review).setStatus("待核实");
        }
        return rows;
    }

    private String pendingMaterialReview(long org,long id) {
        return jdbc.queryForObject("SELECT "+MATERIAL_REVIEW_ID+" FROM fr_fin_payable q WHERE q.company_id=? AND q.id=?",
                String.class,org,id);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> payableTerms(PostSnapshot post,long id) {
        var q=payableForTerms(post.orgId(),id,false);
        var history=termHistory(post.orgId(),id);
        var result=new LinkedHashMap<String,Object>();
        result.put("originalDate",q.get("original_date").toString());
        result.put("totalCents",q.get("total_cents"));
        result.put("dueDate",Objects.toString(q.get("due_date"),null));
        result.put("version",termVersion(history));
        result.put("history",history);
        result.put("historyUnverified",legacyTerms(history));
        result.put("materialReviewId",pendingMaterialReview(post.orgId(),id));
        result.put("canCorrect","store".equals(post.orgType()) && "finance-lead".equals(post.roleCode())
                && !legacyTerms(history));
        return result;
    }

    private List<Map<String,Object>> termHistory(long org,long id) {
        return jdbc.queryForList("""
            SELECT version,kind,effective_date::text AS "effectiveDate",total_cents AS "totalCents",due_date::text AS "dueDate",
                reason,evidence_file_id::text AS "evidenceFileId",operator_user_id::text AS "operatorId",created_at AS "recordedAt"
            FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=? ORDER BY version DESC
            """,org,id);
    }

    private static long termVersion(List<Map<String,Object>> history) {
        return history.isEmpty()?0:((Number)history.get(0).get("version")).longValue();
    }

    private static boolean legacyTerms(List<Map<String,Object>> history) {
        return !history.isEmpty() && "LEGACY".equals(history.get(history.size()-1).get("kind"));
    }

    private Map<String,Object> payableForTerms(long org,long id,boolean lock) {
        var rows=jdbc.queryForList("""
            SELECT q.*,COALESCE(q.business_date,(q.create_time AT TIME ZONE 'Asia/Shanghai')::date) original_date
            FROM fr_fin_payable q WHERE q.id=? AND q.company_id=? AND NOT q.deleted
            """+(lock?" FOR UPDATE":""),id,org);
        if(rows.isEmpty())throw exception(ORG_MISMATCH);
        var q=rows.get(0);
        if(Set.of("design","reimbursement","performance").contains(String.valueOf(q.get("source_type")))
                || "已作废".equals(q.get("status")) || FinFundMovementService.isMovementSource(q.get("source_ref")))
            throw exception(FIN_SOURCE_FORBIDDEN);
        return q;
    }

    @Transactional
    public void adjustPayable(PostSnapshot post,long id,String key,PayableAdjustment cmd) {
        key=commands.requireIdempotencyKey(key);lock(post,key);
        if (cmd==null || cmd.totalCents()==null) throw exception(REFERENCE_INVALID_FIN);
        boolean reviewing=cmd.materialReviewId()!=null;
        if (reviewing && (cmd.kind()!=PayableChange.ADJUST || !"store".equals(post.orgType()))) throw exception(FIN_SOURCE_FORBIDDEN);
        boolean legacy=!reviewing && cmd.kind()==null && cmd.effectiveDate()==null && cmd.evidenceFileId()==null && cmd.expectedVersion()==null;
        Object adjustment=legacy ? new LegacyPayableAdjustment(cmd.totalCents(),cmd.reason(),cmd.dueDate()) : cmd;
        var input=Map.of("payableId",id,"adjustment",adjustment);
        if(commands.replayed(post,key,input).isPresent())return;
        long org=post.orgId();
        if (reviewing) {
            var source=payableForTerms(org,id,false);
            if (!"engineering".equals(source.get("stage")) || source.get("project_id")==null
                    || jdbc.queryForList("SELECT id FROM fr_eng_project WHERE company_id=? AND id=? FOR UPDATE",
                            org,source.get("project_id")).isEmpty()) throw exception(FIN_SOURCE_FORBIDDEN);
            jdbc.queryForList("SELECT id FROM fr_eng_supply WHERE company_id=? AND project_id=? AND payable_id=? FOR UPDATE",
                    org,source.get("project_id"),id);
        }
        var q=payableForTerms(org,id,true);
        if (reviewing && !Objects.equals(cmd.materialReviewId(),pendingMaterialReview(org,id)))
            throw exception(STATE_VERSION_CONFLICT);
        if (cmd.totalCents()<0 || cmd.totalCents()>1_000_000_000_000L || cmd.reason()==null
                || cmd.reason().isBlank() || cmd.reason().trim().length()>300) throw exception(REFERENCE_INVALID_FIN);
        var history=termHistory(org,id);
        long version=termVersion(history);
        if (!legacy && (cmd.kind()==null || cmd.expectedVersion()==null || cmd.expectedVersion()!=version))
            throw exception(STATE_VERSION_CONFLICT);
        LocalDate original=LocalDate.parse(q.get("original_date").toString());
        LocalDate effective;
        if (cmd.kind()==PayableChange.CORRECT) {
            if (!"store".equals(post.orgType()) || !"finance-lead".equals(post.roleCode()) || legacyTerms(history))
                throw exception(FIN_SOURCE_FORBIDDEN);
            if (cmd.evidenceFileId()==null || cmd.effectiveDate()!=null) throw exception(REFERENCE_INVALID_FIN);
            effective=original;
        } else {
            effective=legacy?LocalDate.now(BusinessDateGuard.BUSINESS_ZONE):BusinessDateGuard.requireValid(cmd.effectiveDate());
            LocalDate lastEffective=history.stream().filter(r -> Set.of("ADJUST","LEGACY").contains(r.get("kind")))
                    .map(r -> LocalDate.parse(r.get("effectiveDate").toString())).max(LocalDate::compareTo).orElse(original);
            if (effective.isBefore(lastEffective)) throw exception(REFERENCE_INVALID_FIN);
        }
        receipts.requireVoucherAsset(post,cmd.evidenceFileId());
        if (history.isEmpty()) {
            jdbc.update("""
                INSERT INTO fr_fin_payable_terms(company_id,payable_id,version,effective_date,total_cents,due_date,kind)
                VALUES(?,?,0,?,?,?,'ORIGINAL')
                """,org,id,original,q.get("total_cents"),q.get("due_date"));
        }
        jdbc.update("""
            INSERT INTO fr_fin_payable_terms(company_id,payable_id,version,effective_date,total_cents,due_date,kind,
                reason,evidence_file_id,operator_user_id)
            VALUES(?,?,?,?,?,?,?,?,?,?)
            """,org,id,version+1,effective,cmd.totalCents(),cmd.dueDate(),cmd.kind()==PayableChange.CORRECT?"CORRECT":"ADJUST",
                cmd.reason().trim(),cmd.evidenceFileId(),post.userId());
        // On the original day, a distinct subsequent business adjustment takes precedence over original-entry corrections.
        var current=jdbc.queryForMap("""
            SELECT total_cents,due_date FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=?
            ORDER BY effective_date DESC,(kind='ADJUST') DESC,version DESC LIMIT 1
            """,org,id);
        long newTotal=((Number)current.get("total_cents")).longValue();
        if (newTotal<FinCostAllocationService.assigned(jdbc,org,id)) throw exception(FIN_SOURCE_FORBIDDEN);
        jdbc.update("UPDATE fr_fin_payable SET total_cents=?,due_date=? WHERE company_id=? AND id=?",
                newTotal,current.get("due_date"),org,id);
        long revision=jdbc.queryForObject("""
            SELECT COALESCE(max(revision),0)+1 FROM pf_command_event
            WHERE domain='franchise' AND aggregate_type='fin-payable' AND aggregate_id=?
            """,Long.class,id);
        if (reviewing) {
            commands.record(post,"fin-material-review",Long.parseLong(cmd.materialReviewId()),1,
                    "fin-payable-material-review",input,key);
        } else {
            commands.record(post,"fin-payable",id,revision,"fin-payable-adjust",input,key);
        }
    }
    public record Assignment(String scope,String reason,String expectedScope) {
        public Assignment(String scope,String reason){this(scope,reason,null);}
    }
    private record LegacyAssignment(String scope,String reason) {}
    @Transactional
    public void assignPayable(PostSnapshot post,long id,String key,Assignment cmd){
        key=commands.requireIdempotencyKey(key);lock(post,key);
        // Keep the exact historical fingerprint for old-client retries already recorded before this check.
        Object assignment=cmd.expectedScope()==null ? new LegacyAssignment(cmd.scope(),cmd.reason()) : cmd;
        var input=Map.of("payableId",id,"assignment",assignment);
        if(commands.replayed(post,key,input).isPresent())return;
        Scope s=writeScope(post.orgId(),cmd.scope());
        var rows=jdbc.queryForList("SELECT * FROM fr_fin_payable WHERE id=? AND company_id=? AND NOT deleted FOR UPDATE",id,post.orgId());
        if(rows.isEmpty() || cmd.reason()==null || cmd.reason().isBlank())throw exception(REFERENCE_INVALID_FIN);
        var source=rows.get(0);
        // Original engineering obligations stay with their source, including rows predating source_type.
        boolean engineering=Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM fr_eng_supply WHERE company_id=? AND payable_id=?)
                OR EXISTS(SELECT 1 FROM fr_eng_expense WHERE company_id=? AND payable_id=?)
            """,Boolean.class,post.orgId(),id,post.orgId(),id));
        // Only a true manual payable without an upstream source may be assigned or corrected.
        // Existing project/book attribution is correctable; engineering-linked rows are rejected above.
        Object sourceRef=source.get("source_ref");
        if(engineering || !"manual".equals(source.get("source_type"))
                || sourceRef!=null && !String.valueOf(sourceRef).isBlank()
                || "已作废".equals(source.get("status")))throw exception(FIN_SOURCE_FORBIDDEN);
        if (FinCostAllocationService.assigned(jdbc, post.orgId(), id)>0) throw exception(FIN_SOURCE_FORBIDDEN);
        // Verify exactly what was displayed when the form opened, while the original payable is locked.
        String actualScope=Objects.toString(source.get("project_id"),"")+":"+Objects.toString(source.get("book_id"),"");
        // Older clients can still assign a genuinely unassigned expense, but cannot overwrite an existing scope.
        if(!actualScope.equals(Objects.toString(cmd.expectedScope(),":")))throw exception(STATE_VERSION_CONFLICT);
        jdbc.update("UPDATE fr_fin_payable SET book_id=?,project_id=? WHERE company_id=? AND (id=? OR (source_type='reimbursement' AND source_ref IN(SELECT id::text FROM fr_fin_payment WHERE payable_id=? AND company_id=?)))",s.bookId(),s.projectId(),post.orgId(),id,id,post.orgId());
        jdbc.update("UPDATE fr_fin_payment SET project_id=? WHERE company_id=? AND payable_id IN(SELECT id FROM fr_fin_payable WHERE id=? OR (company_id=? AND source_type='reimbursement' AND source_ref IN(SELECT id::text FROM fr_fin_payment WHERE payable_id=? AND company_id=?)))",s.projectId(),post.orgId(),id,post.orgId(),id,post.orgId());
        // Carry the original employee recovery only if it still belongs to the expense's old scope.
        jdbc.update("""
            UPDATE fr_fin_receipt r SET book_id=?,project_id=?
            FROM fr_fin_payable q JOIN fr_fin_payment m ON m.company_id=q.company_id AND m.id::text=q.source_ref
            WHERE r.company_id=q.company_id AND q.company_id=? AND m.payable_id=?
              AND q.source_type='reimbursement' AND NOT q.deleted
              AND m.funding_type='EMPLOYEE' AND r.source_type='manual' AND NOT r.deleted
              AND r.source_ref='employee-recovery:'||q.id
              AND r.book_id IS NOT DISTINCT FROM ?::bigint AND r.project_id IS NOT DISTINCT FROM ?::bigint
              AND EXISTS (SELECT 1 FROM pf_command_event e WHERE e.domain='franchise' AND e.org_id=r.company_id
                AND e.aggregate_type='fin-employee-recovery' AND e.command='fin-employee-recovery' AND e.aggregate_id=r.id)
            """,s.bookId(),s.projectId(),post.orgId(),id,source.get("book_id"),source.get("project_id"));
        long revision=jdbc.queryForObject("SELECT COALESCE(max(revision),0)+1 FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fin-payable' AND aggregate_id=?",Long.class,id);
        commands.record(post,"fin-payable",id,revision,"fin-payable-assign",input,key);
    }
    /** 三种范围共享原单集合。原费用确认即计成本，挂应付后由原应付承接；现金明细继续取实际收付原单。 */
    static String cte() { return """
        WITH scope_input AS (SELECT ?::bigint company_id,?::bigint project_id),
        chosen AS (SELECT p.id,p.company_id,p.source_commission_id,p.sale_contract_id FROM fr_eng_project p
          JOIN scope_input i ON i.company_id=p.company_id AND i.project_id=p.id),
        qs AS (SELECT q.* FROM fr_fin_payable q WHERE q.company_id=? AND (
          q.book_id IN(SELECT id FROM fr_fin_book WHERE company_id=q.company_id AND (id=? OR project_id=?))
          OR q.project_id=? OR (q.project_id IS NULL AND q.book_id IS NULL AND q.source_type='design' AND split_part(q.source_ref,':',1) IN(SELECT source_commission_id::text FROM chosen))
          OR (q.project_id IS NULL AND q.book_id IS NULL AND q.source_type='reimbursement' AND EXISTS(SELECT 1 FROM fr_fin_payment a JOIN fr_fin_payable b ON b.id=a.payable_id AND b.company_id=a.company_id WHERE a.id::text=q.source_ref AND a.company_id=q.company_id AND b.source_type='design' AND split_part(b.source_ref,':',1) IN(SELECT source_commission_id::text FROM chosen)))
          OR (? AND q.project_id IS NULL AND q.book_id IS NULL AND (q.source_type='manual' OR (q.source_type='reimbursement' AND EXISTS(SELECT 1 FROM fr_fin_payment a JOIN fr_fin_payable b ON b.id=a.payable_id AND b.company_id=a.company_id WHERE a.id::text=q.source_ref AND a.company_id=q.company_id AND b.project_id IS NULL AND b.book_id IS NULL AND b.source_type='manual')))))),
        engineering_expenses AS (SELECT e.* FROM fr_eng_expense e JOIN chosen p ON p.company_id=e.company_id AND p.id=e.project_id),
        active_allocations AS (
        """ + FinCostAllocationService.SHARES.formatted("(SELECT company_id FROM scope_input)") + """
        ),
        project_allocations AS (
        """ + FinCostAllocationService.PROJECT_SHARES + """
        ),
        scoped_costs AS (
          SELECT q.id,q.business_date,q.category,q.total_cents - COALESCE((
               SELECT sum(a.amount_cents) FROM active_allocations a WHERE a.payable_id=q.id AND a.company_id=q.company_id
             ),0) AS amount_cents
          FROM qs q WHERE NOT q.deleted AND q.source_type IS DISTINCT FROM 'reimbursement' AND q.status<>'已作废'
            AND COALESCE(q.source_ref,'') NOT LIKE 'fund-movement:%'
        ),
        confirmed_cost AS (
          SELECT (SELECT COALESCE(sum(amount_cents),0) FROM scoped_costs)
            + (SELECT COALESCE(sum(amount_cents),0) FROM project_allocations)
            + (SELECT COALESCE(sum(amount_cents),0) FROM engineering_expenses WHERE status='REGISTERED' AND payable_id IS NULL) AS cents),
        rs AS (SELECT r.* FROM fr_fin_receipt r WHERE r.company_id=? AND NOT r.deleted AND r.status='已登记' AND (
          r.book_id IN(SELECT id FROM fr_fin_book WHERE company_id=r.company_id AND (id=? OR project_id=?)) OR r.project_id=?
          OR EXISTS(SELECT 1 FROM fr_sale_stage_receipt s JOIN chosen c ON c.sale_contract_id=s.contract_id WHERE s.receipt_id=r.id AND s.company_id=r.company_id)
          OR EXISTS(SELECT 1 FROM fr_eng_collection e JOIN chosen c ON c.id=e.project_id AND c.company_id=e.company_id WHERE e.receipt_id=r.id)
          OR (? AND r.project_id IS NULL AND r.book_id IS NULL AND r.category IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM fr_sale_stage_receipt s WHERE s.company_id=r.company_id AND s.receipt_id=r.id)))),
        ms AS (SELECT m.*,q.stage,q.recipient,q.category,q.source_type,q.source_ref FROM fr_fin_payment m JOIN qs q ON q.id=m.payable_id AND q.company_id=m.company_id WHERE m.status='已核实' AND NOT m.deleted),
        fs AS (SELECT f.* FROM fr_fin_refund f WHERE f.company_id=? AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL AND (f.payment_id IN(SELECT id FROM ms) OR f.receipt_id IN(SELECT id FROM rs))),
        entries AS (
          SELECT r.id,'RECEIPT' AS type,r.received_date AS date,r.amount_cents,r.name,r.category,r.source_ref,r.status FROM rs r
          UNION ALL SELECT m.id,CASE WHEN m.funding_type='EMPLOYEE' THEN 'ADVANCE' ELSE 'PAYMENT' END,m.pay_date,m.amount_cents,COALESCE(m.stage,m.recipient),m.category,m.source_ref,m.status FROM ms m
          UNION ALL SELECT f.id,CASE WHEN f.refund_direction='expense' THEN 'EXPENSE_REFUND' ELSE 'REFUND' END,f.date,f.amount_cents,f.reason,NULL,NULL,f.status FROM fs f
          UNION ALL SELECT q.id,'PAYABLE',q.business_date,q.total_cents,COALESCE(q.stage,q.recipient),q.category,q.source_ref,q.status FROM qs q WHERE NOT q.deleted AND COALESCE(q.source_ref,'') NOT LIKE 'fund-movement:%'
          UNION ALL SELECT a.id,'ALLOCATED_COST',a.business_date,a.amount_cents,a.stage,a.category,
                           a.payable_id::text,'已确认' FROM project_allocations a
          UNION ALL SELECT e.id,'CONFIRMED_ENGINEERING_COST',(e.create_time AT TIME ZONE 'Asia/Shanghai')::date,e.amount_cents,e.name,e.purpose,NULL,'已确认'
             FROM engineering_expenses e WHERE e.status='REGISTERED' AND e.payable_id IS NULL),
        """ + PAYABLE_AMOUNTS + """
        , payable_balance AS (SELECT COALESCE(sum(remaining_cents),0) AS cents FROM payable_amounts)
        """; }

    // Shared by the workbench totals and the individual project ledger rows.
    static final String PAYABLE_AMOUNTS = """
        payable_amounts AS (
          SELECT q.id, paid.cents AS paid_cents, CASE WHEN
        """ + MATERIAL_REVIEW_ID + """
            IS NOT NULL THEN 0 ELSE GREATEST(0,
            CASE WHEN q.source_type='reimbursement' THEN advance.amount_cents
              - COALESCE((SELECT sum(f.amount_cents) FROM fs f
                 WHERE f.payment_id=advance.id AND f.funding_type='EMPLOYEE'),0)
              + COALESCE((SELECT sum(r.amount_cents) FROM rs r WHERE r.source_ref='employee-recovery:'||q.id),0)
              ELSE q.total_cents END - paid.cents) END AS remaining_cents
          FROM qs q
          LEFT JOIN fr_fin_payment advance ON q.source_type='reimbursement'
            AND advance.id::text=q.source_ref AND advance.company_id=q.company_id
            AND advance.status='已核实' AND advance.funding_type='EMPLOYEE'
          CROSS JOIN LATERAL (
            SELECT COALESCE(sum(CASE WHEN q.source_type='reimbursement' THEN m.amount_cents-returns.cents
              ELSE LEAST(m.amount_cents-COALESCE(m.pending_link_cents,0),m.amount_cents-returns.cents) END),0) AS cents
            FROM ms m CROSS JOIN LATERAL (
              SELECT COALESCE(sum(f.amount_cents),0) AS cents FROM fs f WHERE f.payment_id=m.id
            ) returns WHERE m.payable_id=q.id
          ) paid
          WHERE NOT q.deleted AND q.status<>'已作废'
            AND (q.source_type IS DISTINCT FROM 'reimbursement' OR advance.id IS NOT NULL))
        """;

    private static final String EXTERNAL_CASH = """
        , external_receipts AS (SELECT r.* FROM rs r WHERE NOT EXISTS
            (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=r.company_id AND t.kind='TRANSFER' AND t.receipt_id=r.id)),
          external_payments AS (SELECT m.* FROM ms m WHERE NOT EXISTS
            (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=m.company_id AND t.kind='TRANSFER' AND t.payment_id=m.id))
        """;

    private static Object[] withPeriod(Object[] args,java.time.YearMonth month) {
        Object[] out=Arrays.copyOf(args,args.length+2);
        out[args.length]=month.atDay(1);
        out[args.length+1]=month.plusMonths(1).atDay(1);
        return out;
    }

    static Object[] args(long org,Scope s,boolean company) {
        return new Object[]{org,s.projectId(),org,s.bookId(),s.projectId(),s.projectId(),company,org,s.bookId(),s.projectId(),s.projectId(),company,org};
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> ledger(long org,String value) {
        return ledger(org,value,null);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> ledger(long org,String value,String month) {
        Scope s=scope(org,value);
        boolean company="company".equals(value);
        Object[] args=args(org,s,company);
        java.time.YearMonth period = null;
        if (company && month!=null) {
            try {
                period=java.time.YearMonth.parse(month);
                BusinessDateGuard.requireValid(period.atDay(1));
            } catch (java.time.DateTimeException invalid) {
                throw exception(RECONCILIATION_MONTH_INVALID);
            }
        }
        var summary=jdbc.queryForMap(cte()+EXTERNAL_CASH+"""
            SELECT (SELECT COALESCE(sum(amount_cents),0) FROM external_receipts) AS received_cents,
              (SELECT COALESCE(sum(amount_cents),0) FROM external_payments WHERE funding_type='COMPANY') AS paid_cents,
              (SELECT COALESCE(sum(amount_cents),0) FROM fs WHERE refund_direction='client') AS refunded_cents,
              (SELECT COALESCE(sum(amount_cents),0) FROM fs WHERE refund_direction='expense' AND funding_type='COMPANY') AS expense_refunded_cents,
              (SELECT cents FROM confirmed_cost) AS committed_cents,
              (SELECT cents FROM payable_balance) AS outstanding_cents
            """,args);
        Map<String,Object> monthSummary = null;
        if (period!=null) monthSummary=jdbc.queryForMap(cte()+EXTERNAL_CASH+"""
            , period AS (SELECT ?::date AS start_day,?::date AS end_day)
            SELECT
              ((SELECT COALESCE(sum(amount_cents),0) FROM external_receipts,period WHERE received_date>=start_day AND received_date<end_day)
               + (SELECT COALESCE(sum(amount_cents),0) FROM fs,period WHERE date>=start_day AND date<end_day
                  AND refund_direction='expense' AND funding_type='COMPANY'))::text AS "incomingCents",
              ((SELECT COALESCE(sum(amount_cents),0) FROM external_payments,period WHERE pay_date>=start_day AND pay_date<end_day
                  AND funding_type='COMPANY')
               + (SELECT COALESCE(sum(amount_cents),0) FROM fs,period WHERE date>=start_day AND date<end_day
                  AND refund_direction='client'))::text AS "outgoingCents",
              (SELECT COALESCE(sum(amount_cents),0)::text FROM scoped_costs,period
                WHERE business_date>=start_day AND business_date<end_day) AS "costCents",
              true AS "externalTransfersExcluded"
            """, withPeriod(args,period));
        String entryPeriod = period==null ? "" : " WHERE e.date>=?::date AND e.date<?::date ";
        // 多取一条作为截断哨兵：恰好500笔时不应误报仍有未展示记录。
        var entries=jdbc.queryForList(cte()+"""
            SELECT e.id::text,e.type,e.date,e.amount_cents,e.name,e.category,e.source_ref,e.status,q.id::text AS payable_id,
              CASE WHEN e.type='ALLOCATED_COST' THEN 'allocation' ELSE COALESCE(q.source_type,r.source_type) END source_type,COALESCE(q.recipient,r.counterparty) counterparty,
              COALESCE(m.account_name,r.account_name) account_name,COALESCE(m.transaction_no,r.transaction_no,f.transaction_no) transaction_no,
              COALESCE(m.voucher_file_id,r.voucher_file_id,f.voucher_file_id,af.voucher_file_id)::text voucher_file_id,
              af.service_reference AS after_sale_reference,
              CASE WHEN e.type IN ('PAYMENT','ADVANCE') THEN EXISTS (SELECT 1 FROM fr_fin_fund_movement t
                WHERE t.company_id=m.company_id AND t.payment_id=m.id) END AS fund_movement_leg,
              COALESCE(m.funding_type,f.funding_type,'COMPANY') funding_type,
              original.id::text AS original_expense_id,original.amount_cents::text AS engineering_amount_cents,
              (SELECT amount_cents FROM scoped_costs WHERE id=q.id AND e.type='PAYABLE') AS retained_cost_cents,
              CASE WHEN original.id IS NOT NULL AND q.status<>'已作废' THEN q.total_cents::text END AS effective_payable_amount_cents,
              CASE WHEN original.id IS NOT NULL AND q.status<>'已作废' THEN (original.amount_cents-q.total_cents)::text END AS revision_difference_cents,
              COALESCE((SELECT c.payload::jsonb#>>'{supplement,note}' FROM pf_command_event c
                WHERE c.domain='franchise' AND c.org_id=COALESCE(m.company_id,r.company_id,f.company_id) AND c.aggregate_id=e.id
                  AND c.aggregate_type='fin-supplement-'||CASE WHEN e.type='RECEIPT' THEN 'receipt'
                    WHEN e.type IN ('PAYMENT','ADVANCE') THEN 'payment' ELSE 'refund' END
                  AND NULLIF(trim(c.payload::jsonb#>>'{supplement,note}'),'') IS NOT NULL
                ORDER BY c.revision DESC LIMIT 1), original.note) note
            FROM entries e LEFT JOIN ms m ON e.type IN ('PAYMENT','ADVANCE') AND m.id=e.id
            LEFT JOIN qs q ON q.id=CASE WHEN e.type='PAYABLE' THEN e.id ELSE m.payable_id END
            LEFT JOIN fr_fin_after_sale_expense af ON af.company_id=q.company_id AND af.payable_id=q.id
            LEFT JOIN rs r ON e.type='RECEIPT' AND r.id=e.id
            LEFT JOIN fs f ON e.type IN ('REFUND','EXPENSE_REFUND') AND f.id=e.id
            LEFT JOIN LATERAL (
              SELECT c.* FROM engineering_expenses c WHERE c.status='REGISTERED' AND
                ((e.type='CONFIRMED_ENGINEERING_COST' AND c.id=e.id) OR (e.type='PAYABLE' AND c.payable_id=q.id))
              ORDER BY (q.source_ref=concat('engineering-expense:',c.project_id,':',c.id)) DESC NULLS LAST,c.id LIMIT 1
            ) original ON true
            """+entryPeriod+" ORDER BY e.date DESC NULLS LAST,e.id DESC LIMIT 501", period==null?args:withPeriod(args,period));
        boolean truncated=entries.size()>500;
        if(truncated) entries=new ArrayList<>(entries.subList(0,500));
        // 历史工程应付曾共用 engineering 阶段，按原材料/费用事项补齐显示名称。
        // 只修饰读取结果，不改金额、原单或付款事实；组织隔离保持与账本一致。
        if(entries.stream().anyMatch(e -> Set.of("engineering", "engineering_expense").contains(String.valueOf(e.get("name"))))) {
            var names = new HashMap<String,String>();
            jdbc.queryForList("""
                SELECT payable_id::text AS id,name FROM fr_eng_expense WHERE company_id=? AND payable_id IS NOT NULL
                UNION ALL
                SELECT s.payable_id::text AS id,m.name FROM fr_eng_supply s
                JOIN fr_eng_material m ON m.id=s.material_id AND m.company_id=s.company_id
                WHERE s.company_id=? AND s.payable_id IS NOT NULL
                """, org, org).forEach(row -> names.put(String.valueOf(row.get("id")), String.valueOf(row.get("name"))));
            entries.forEach(e -> {
                String name=names.get(String.valueOf(e.get("payable_id")));
                if(name!=null && Set.of("PAYABLE","PAYMENT","ADVANCE").contains(String.valueOf(e.get("type")))) e.put("name",name);
            });
        }
        long receivable=0;
        if(s.projectId()!=null)receivable=jdbc.queryForObject("""
            SELECT COALESCE(sum(GREATEST(0,t.amount_cents-COALESCE((SELECT sum(r.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f WHERE f.receipt_id=r.id AND f.company_id=r.company_id AND f.status='已核实' AND NOT f.deleted),0))
              FROM fr_sale_stage_receipt x JOIN fr_fin_receipt r ON r.id=x.receipt_id AND r.company_id=x.company_id WHERE x.stage_id=t.id AND x.company_id=t.company_id AND r.status='已登记' AND NOT r.deleted),0))),0)
            FROM fr_sale_payment_stage t JOIN fr_eng_project p ON p.sale_contract_id=t.contract_id AND p.company_id=t.company_id
            JOIN fr_sale_contract c ON c.id=t.contract_id AND c.company_id=t.company_id AND c.status='SIGNED' AND NOT c.deleted
            WHERE p.id=? AND p.company_id=? AND NOT t.deleted
            """,Long.class,s.projectId(),org);
        summary.put("receivable_cents",receivable);
        var result=new LinkedHashMap<String,Object>();
        result.put("summary",summary);result.put("entries",entries);result.put("scope",value);result.put("truncated",truncated);
        if (monthSummary!=null) result.put("monthSummary",monthSummary);
        result.put("ledgerBusinessVersion",1);
        result.put("allocationSourcesPaged",true);
        result.put("archivedAfterSaleEnabled",true);
        result.put("archivedAfterSalePaymentDateEnabled",true);
        if(s.bookId()!=null)result.put("book",jdbc.queryForMap("SELECT id::text,name,customer_id::text,commission_id::text,project_id::text FROM fr_fin_book WHERE company_id=? AND id=?",org,s.bookId()));
        // Employee balances use the complete scoped obligations, independently of the recent cash-entry window.
        result.put("reimbursementIds",jdbc.queryForList(cte()+"""
            SELECT q.id::text FROM qs q JOIN fr_fin_payment m ON m.company_id=q.company_id AND m.id::text=q.source_ref
            WHERE q.source_type='reimbursement' AND NOT q.deleted AND q.status<>'已作废'
              AND NOT m.deleted AND m.status='已核实' AND m.funding_type='EMPLOYEE'
            ORDER BY m.pay_date,q.id
            """,String.class,args));
        if(s.projectId()!=null && accounting!=null)result.put("accounting",accounting.readAuthorized(org,s.projectId()));
        return result;
    }
    public List<Map<String,Object>> reimbursements(long org) {
        return jdbc.queryForList("""
            SELECT q.id::text AS payable_id,q.project_id::text,q.book_id::text,q.recipient,q.stage,m.id::text AS origin_payment_id,
              m.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f WHERE f.payment_id=m.id AND f.status='已核实' AND f.funding_type='EMPLOYEE'),0) AS eligible_cents,
              COALESCE((SELECT sum(LEAST(p.amount_cents-COALESCE(p.pending_link_cents,0),p.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f WHERE f.payment_id=p.id AND f.status='已核实'),0))) FROM fr_fin_payment p WHERE p.payable_id=q.id AND p.status='已核实'),0) AS reimbursed_cents,
              COALESCE((SELECT sum(r.amount_cents) FROM fr_fin_receipt r WHERE r.company_id=q.company_id AND r.source_ref='employee-recovery:'||q.id AND r.status='已登记'),0) AS recovered_cents,
              m.pay_date,m.payer_name,m.status AS origin_status
            FROM fr_fin_payable q JOIN fr_fin_payment m ON m.company_id=q.company_id AND m.id::text=q.source_ref
            WHERE q.company_id=? AND q.source_type='reimbursement' AND q.status<>'已作废' AND m.status='已核实' AND m.funding_type='EMPLOYEE' ORDER BY m.pay_date,q.id
            """,org);
    }
    public record Recovery(long amountCents,LocalDate date,String accountName,String transactionNo,Long voucherFileId) {}
    public record Supplement(String type,String note,Long voucherFileId) {}
    @Transactional
    public void supplement(PostSnapshot post,long id,String key,Supplement cmd){
        key=commands.requireIdempotencyKey(key);lock(post,key);
        var input=Map.of("id",id,"supplement",cmd);if(commands.replayed(post,key,input).isPresent())return;
        String table=switch(cmd.type()){case "receipt"->"fr_fin_receipt";case "payment"->"fr_fin_payment";case "refund"->"fr_fin_refund";default->throw exception(FIN_SOURCE_FORBIDDEN);};
        var rows=jdbc.queryForList("SELECT id FROM "+table+" WHERE id=? AND company_id=? FOR UPDATE",id,post.orgId());
        if(rows.isEmpty())throw exception(ORG_MISMATCH);
        if((cmd.note()==null||cmd.note().isBlank()) && cmd.voucherFileId()==null)throw exception(REFERENCE_INVALID_FIN);
        if (cmd.voucherFileId()!=null && !"refund".equals(cmd.type())) {
            String leg="receipt".equals(cmd.type())?"receipt_id":"payment_id";
            boolean originalEvidence=Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_fin_fund_movement t
                    JOIN %s e ON e.id=t.%s AND e.company_id=t.company_id
                    WHERE t.company_id=? AND e.id=? AND t.kind='TRANSFER' AND e.voucher_file_id IS NOT NULL)
                """.formatted(table,leg),Boolean.class,post.orgId(),id));
            if (originalEvidence) throw exception(FIN_SOURCE_FORBIDDEN);
        }
        receipts.requireVoucherAsset(post,cmd.voucherFileId());
        if(cmd.voucherFileId()!=null)jdbc.update("UPDATE "+table+" SET voucher_file_id=? WHERE id=? AND company_id=?",cmd.voucherFileId(),id,post.orgId());
        long revision=jdbc.queryForObject("SELECT COALESCE(max(revision),0)+1 FROM pf_command_event WHERE domain='franchise' AND aggregate_type=? AND aggregate_id=?",Long.class,"fin-supplement-"+cmd.type(),id);
        commands.record(post,"fin-supplement-"+cmd.type(),id,revision,"fin-supplement",input,key);
    }
    @Transactional
    public long recoverEmployee(PostSnapshot post,long id,String key,Recovery cmd){
        key=commands.requireIdempotencyKey(key);lock(post,key);
        var input=Map.of("payableId",id,"recovery",cmd);var prior=commands.replayed(post,key,input);if(prior.isPresent())return prior.get().getAggregateId();
        var qs=jdbc.queryForList("SELECT * FROM fr_fin_payable WHERE id=? AND company_id=? AND source_type='reimbursement' FOR UPDATE",id,post.orgId());
        if(qs.isEmpty())throw exception(ORG_MISMATCH);var q=qs.get(0);
        if ("已作废".equals(q.get("status"))) throw exception(PAYABLE_VOIDED);
        jdbc.queryForList("SELECT id FROM fr_fin_payment WHERE id::text=? AND company_id=? FOR UPDATE",q.get("source_ref"),post.orgId());
        var row=reimbursements(post.orgId()).stream().filter(r->String.valueOf(id).equals(r.get("payable_id")))
                .findFirst().orElseThrow(() -> exception(PAYABLE_NOT_FOUND));
        long recoverable=((Number)row.get("reimbursed_cents")).longValue()-((Number)row.get("eligible_cents")).longValue()-((Number)row.get("recovered_cents")).longValue();
        if(cmd.amountCents()<=0 || cmd.amountCents()>recoverable || cmd.accountName()==null || cmd.accountName().isBlank())throw exception(PAYMENT_EXCEED_PAYABLE);
        long receipt=receipts.register(post,"recover-"+cn.hutool.crypto.digest.DigestUtil.sha256Hex(key),new FinReceiptService.RegisterCommand("manual","employee-recovery:"+id,"员工归还 · "+q.get("recipient"),cmd.amountCents(),cmd.date(),"other",cmd.transactionNo(),cmd.voucherFileId(),(Long)q.get("project_id"),null,null,null));
        jdbc.update("UPDATE fr_fin_receipt SET book_id=?,category='员工往来',account_name=? WHERE id=?",q.get("book_id"),cmd.accountName(),receipt);
        commands.record(post,"fin-employee-recovery",receipt,1,"fin-employee-recovery",input,key);return receipt;
    }
    public List<Map<String,Object>> staff(long org) {
        return jdbc.queryForList("SELECT DISTINCT p.user_id::text AS id,COALESCE(u.nickname,p.user_id::text) AS name FROM pf_staff_post p LEFT JOIN system_users u ON u.id=p.user_id WHERE p.org_id=? AND p.status='ACTIVE' ORDER BY name",org);
    }
}


         WHERE q.stage='engineering' AND NOT q.deleted AND q.status='进行中'
           AND s.company_id=q.company_id AND s.project_id=q.project_id AND s.payable_id=q.id
           AND s.status='CANCELLED'
           AND NOT EXISTS (SELECT 1 FROM pf_command_event e
             WHERE e.domain='franchise' AND e.org_id=q.company_id
               AND e.aggregate_type='fin-material-review' AND e.aggregate_id=a.id
               AND e.command='fin-payable-material-review')
         ORDER BY a.id DESC LIMIT 1)
        """;

    public List<cn.iocoder.yudao.module.franchise.finance.dal.FinPayableDO> annotatePayableReviews(
            long org,List<cn.iocoder.yudao.module.franchise.finance.dal.FinPayableDO> rows) {
        if (rows.stream().noneMatch(q->"engineering".equals(q.getStage()) && "进行中".equals(q.getStatus()))) return rows;
        var ids=new HashMap<Long,String>();
        jdbc.query("SELECT q.id,"+MATERIAL_REVIEW_ID+" AS review_id FROM fr_fin_payable q WHERE q.company_id=? "
                        +"AND q.stage='engineering' AND q.status='进行中' AND NOT q.deleted",
                (org.springframework.jdbc.core.RowCallbackHandler) r -> {
                    if(r.getString("review_id")!=null) ids.put(r.getLong("id"),r.getString("review_id"));
                },org);
        for (var row:rows) {
            String review=ids.get(row.getId());
            if (review!=null) row.setMaterialReviewId(review).setStatus("待核实");
        }
        return rows;
    }

    private String pendingMaterialReview(long org,long id) {
        return jdbc.queryForObject("SELECT "+MATERIAL_REVIEW_ID+" FROM fr_fin_payable q WHERE q.company_id=? AND q.id=?",
                String.class,org,id);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> payableTerms(PostSnapshot post,long id) {
        var q=payableForTerms(post.orgId(),id,false);
        var history=termHistory(post.orgId(),id);
        var result=new LinkedHashMap<String,Object>();
        result.put("originalDate",q.get("original_date").toString());
        result.put("totalCents",q.get("total_cents"));
        result.put("dueDate",Objects.toString(q.get("due_date"),null));
        result.put("version",termVersion(history));
        result.put("history",history);
        result.put("historyUnverified",legacyTerms(history));
        result.put("materialReviewId",pendingMaterialReview(post.orgId(),id));
        result.put("canCorrect","store".equals(post.orgType()) && "finance-lead".equals(post.roleCode())
                && !legacyTerms(history));
        return result;
    }

    private List<Map<String,Object>> termHistory(long org,long id) {
        return jdbc.queryForList("""
            SELECT version,kind,effective_date::text AS "effectiveDate",total_cents AS "totalCents",due_date::text AS "dueDate",
                reason,evidence_file_id::text AS "evidenceFileId",operator_user_id::text AS "operatorId",created_at AS "recordedAt"
            FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=? ORDER BY version DESC
            """,org,id);
    }

    private static long termVersion(List<Map<String,Object>> history) {
        return history.isEmpty()?0:((Number)history.get(0).get("version")).longValue();
    }

    private static boolean legacyTerms(List<Map<String,Object>> history) {
        return !history.isEmpty() && "LEGACY".equals(history.get(history.size()-1).get("kind"));
    }

    private Map<String,Object> payableForTerms(long org,long id,boolean lock) {
        var rows=jdbc.queryForList("""
            SELECT q.*,COALESCE(q.business_date,(q.create_time AT TIME ZONE 'Asia/Shanghai')::date) original_date
            FROM fr_fin_payable q WHERE q.id=? AND q.company_id=? AND NOT q.deleted
            """+(lock?" FOR UPDATE":""),id,org);
        if(rows.isEmpty())throw exception(ORG_MISMATCH);
        var q=rows.get(0);
        if(Set.of("design","reimbursement","performance").contains(String.valueOf(q.get("source_type")))
                || "已作废".equals(q.get("status")) || FinFundMovementService.isMovementSource(q.get("source_ref")))
            throw exception(FIN_SOURCE_FORBIDDEN);
        return q;
    }

    @Transactional
    public void adjustPayable(PostSnapshot post,long id,String key,PayableAdjustment cmd) {
        key=commands.requireIdempotencyKey(key);lock(post,key);
        if (cmd==null || cmd.totalCents()==null) throw exception(REFERENCE_INVALID_FIN);
        boolean reviewing=cmd.materialReviewId()!=null;
        if (reviewing && (cmd.kind()!=PayableChange.ADJUST || !"store".equals(post.orgType()))) throw exception(FIN_SOURCE_FORBIDDEN);
        boolean legacy=!reviewing && cmd.kind()==null && cmd.effectiveDate()==null && cmd.evidenceFileId()==null && cmd.expectedVersion()==null;
        Object adjustment=legacy ? new LegacyPayableAdjustment(cmd.totalCents(),cmd.reason(),cmd.dueDate()) : cmd;
        var input=Map.of("payableId",id,"adjustment",adjustment);
        if(commands.replayed(post,key,input).isPresent())return;
        long org=post.orgId();
        if (reviewing) {
            var source=payableForTerms(org,id,false);
            if (!"engineering".equals(source.get("stage")) || source.get("project_id")==null
                    || jdbc.queryForList("SELECT id FROM fr_eng_project WHERE company_id=? AND id=? FOR UPDATE",
                            org,source.get("project_id")).isEmpty()) throw exception(FIN_SOURCE_FORBIDDEN);
            jdbc.queryForList("SELECT id FROM fr_eng_supply WHERE company_id=? AND project_id=? AND payable_id=? FOR UPDATE",
                    org,source.get("project_id"),id);
        }
        var q=payableForTerms(org,id,true);
        if (reviewing && !Objects.equals(cmd.materialReviewId(),pendingMaterialReview(org,id)))
            throw exception(STATE_VERSION_CONFLICT);
        if (cmd.totalCents()<0 || cmd.totalCents()>1_000_000_000_000L || cmd.reason()==null
                || cmd.reason().isBlank() || cmd.reason().trim().length()>300) throw exception(REFERENCE_INVALID_FIN);
        var history=termHistory(org,id);
        long version=termVersion(history);
        if (!legacy && (cmd.kind()==null || cmd.expectedVersion()==null || cmd.expectedVersion()!=version))
            throw exception(STATE_VERSION_CONFLICT);
        LocalDate original=LocalDate.parse(q.get("original_date").toString());
        LocalDate effective;
        if (cmd.kind()==PayableChange.CORRECT) {
            if (!"store".equals(post.orgType()) || !"finance-lead".equals(post.roleCode()) || legacyTerms(history))
                throw exception(FIN_SOURCE_FORBIDDEN);
            if (cmd.evidenceFileId()==null || cmd.effectiveDate()!=null) throw exception(REFERENCE_INVALID_FIN);
            effective=original;
        } else {
            effective=legacy?LocalDate.now(BusinessDateGuard.BUSINESS_ZONE):BusinessDateGuard.requireValid(cmd.effectiveDate());
            LocalDate lastEffective=history.stream().filter(r -> Set.of("ADJUST","LEGACY").contains(r.get("kind")))
                    .map(r -> LocalDate.parse(r.get("effectiveDate").toString())).max(LocalDate::compareTo).orElse(original);
            if (effective.isBefore(lastEffective)) throw exception(REFERENCE_INVALID_FIN);
        }
        receipts.requireVoucherAsset(post,cmd.evidenceFileId());
        if (history.isEmpty()) {
            jdbc.update("""
                INSERT INTO fr_fin_payable_terms(company_id,payable_id,version,effective_date,total_cents,due_date,kind)
                VALUES(?,?,0,?,?,?,'ORIGINAL')
                """,org,id,original,q.get("total_cents"),q.get("due_date"));
        }
        jdbc.update("""
            INSERT INTO fr_fin_payable_terms(company_id,payable_id,version,effective_date,total_cents,due_date,kind,
                reason,evidence_file_id,operator_user_id)
            VALUES(?,?,?,?,?,?,?,?,?,?)
            """,org,id,version+1,effective,cmd.totalCents(),cmd.dueDate(),cmd.kind()==PayableChange.CORRECT?"CORRECT":"ADJUST",
                cmd.reason().trim(),cmd.evidenceFileId(),post.userId());
        // On the original day, a distinct subsequent business adjustment takes precedence over original-entry corrections.
        var current=jdbc.queryForMap("""
            SELECT total_cents,due_date FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=?
            ORDER BY effective_date DESC,(kind='ADJUST') DESC,version DESC LIMIT 1
            """,org,id);
        long newTotal=((Number)current.get("total_cents")).longValue();
        if (newTotal<FinCostAllocationService.assigned(jdbc,org,id)) throw exception(FIN_SOURCE_FORBIDDEN);
        jdbc.update("UPDATE fr_fin_payable SET total_cents=?,due_date=? WHERE company_id=? AND id=?",
                newTotal,current.get("due_date"),org,id);
        long revision=jdbc.queryForObject("""
            SELECT COALESCE(max(revision),0)+1 FROM pf_command_event
            WHERE domain='franchise' AND aggregate_type='fin-payable' AND aggregate_id=?
            """,Long.class,id);
        if (reviewing) {
            commands.record(post,"fin-material-review",Long.parseLong(cmd.materialReviewId()),1,
                    "fin-payable-material-review",input,key);
        } else {
            commands.record(post,"fin-payable",id,revision,"fin-payable-adjust",input,key);
        }
    }
    public record Assignment(String scope,String reason,String expectedScope) {
        public Assignment(String scope,String reason){this(scope,reason,null);}
    }
    private record LegacyAssignment(String scope,String reason) {}
    @Transactional
    public void assignPayable(PostSnapshot post,long id,String key,Assignment cmd){
        key=commands.requireIdempotencyKey(key);lock(post,key);
        // Keep the exact historical fingerprint for old-client retries already recorded before this check.
        Object assignment=cmd.expectedScope()==null ? new LegacyAssignment(cmd.scope(),cmd.reason()) : cmd;
        var input=Map.of("payableId",id,"assignment",assignment);
        if(commands.replayed(post,key,input).isPresent())return;
        Scope s=writeScope(post.orgId(),cmd.scope());
        var rows=jdbc.queryForList("SELECT * FROM fr_fin_payable WHERE id=? AND company_id=? AND NOT deleted FOR UPDATE",id,post.orgId());
        if(rows.isEmpty() || cmd.reason()==null || cmd.reason().isBlank())throw exception(REFERENCE_INVALID_FIN);
        var source=rows.get(0);
        // Original engineering obligations stay with their source, including rows predating source_type.
        boolean engineering=Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM fr_eng_supply WHERE company_id=? AND payable_id=?)
                OR EXISTS(SELECT 1 FROM fr_eng_expense WHERE company_id=? AND payable_id=?)
            """,Boolean.class,post.orgId(),id,post.orgId(),id));
        // Only a true manual payable without an upstream source may be assigned or corrected.
        // Existing project/book attribution is correctable; engineering-linked rows are rejected above.
        Object sourceRef=source.get("source_ref");
        if(engineering || !"manual".equals(source.get("source_type"))
                || sourceRef!=null && !String.valueOf(sourceRef).isBlank()
                || "已作废".equals(source.get("status")))throw exception(FIN_SOURCE_FORBIDDEN);
        if (FinCostAllocationService.assigned(jdbc, post.orgId(), id)>0) throw exception(FIN_SOURCE_FORBIDDEN);
        // Verify exactly what was displayed when the form opened, while the original payable is locked.
        String actualScope=Objects.toString(source.get("project_id"),"")+":"+Objects.toString(source.get("book_id"),"");
        // Older clients can still assign a genuinely unassigned expense, but cannot overwrite an existing scope.
        if(!actualScope.equals(Objects.toString(cmd.expectedScope(),":")))throw exception(STATE_VERSION_CONFLICT);
        jdbc.update("UPDATE fr_fin_payable SET book_id=?,project_id=? WHERE company_id=? AND (id=? OR (source_type='reimbursement' AND source_ref IN(SELECT id::text FROM fr_fin_payment WHERE payable_id=? AND company_id=?)))",s.bookId(),s.projectId(),post.orgId(),id,id,post.orgId());
        jdbc.update("UPDATE fr_fin_payment SET project_id=? WHERE company_id=? AND payable_id IN(SELECT id FROM fr_fin_payable WHERE id=? OR (company_id=? AND source_type='reimbursement' AND source_ref IN(SELECT id::text FROM fr_fin_payment WHERE payable_id=? AND company_id=?)))",s.projectId(),post.orgId(),id,post.orgId(),id,post.orgId());
        // Carry the original employee recovery only if it still belongs to the expense's old scope.
        jdbc.update("""
            UPDATE fr_fin_receipt r SET book_id=?,project_id=?
            FROM fr_fin_payable q JOIN fr_fin_payment m ON m.company_id=q.company_id AND m.id::text=q.source_ref
            WHERE r.company_id=q.company_id AND q.company_id=? AND m.payable_id=?
              AND q.source_type='reimbursement' AND NOT q.deleted
              AND m.funding_type='EMPLOYEE' AND r.source_type='manual' AND NOT r.deleted
              AND r.source_ref='employee-recovery:'||q.id
              AND r.book_id IS NOT DISTINCT FROM ?::bigint AND r.project_id IS NOT DISTINCT FROM ?::bigint
              AND EXISTS (SELECT 1 FROM pf_command_event e WHERE e.domain='franchise' AND e.org_id=r.company_id
                AND e.aggregate_type='fin-employee-recovery' AND e.command='fin-employee-recovery' AND e.aggregate_id=r.id)
            """,s.bookId(),s.projectId(),post.orgId(),id,source.get("book_id"),source.get("project_id"));
        long revision=jdbc.queryForObject("SELECT COALESCE(max(revision),0)+1 FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fin-payable' AND aggregate_id=?",Long.class,id);
        commands.record(post,"fin-payable",id,revision,"fin-payable-assign",input,key);
    }
    /** 三种范围共享原单集合。原费用确认即计成本，挂应付后由原应付承接；现金明细继续取实际收付原单。 */
    static String cte() { return """
        WITH scope_input AS (SELECT ?::bigint company_id,?::bigint project_id),
        chosen AS (SELECT p.id,p.company_id,p.source_commission_id,p.sale_contract_id FROM fr_eng_project p
          JOIN scope_input i ON i.company_id=p.company_id AND i.project_id=p.id),
        qs AS (SELECT q.* FROM fr_fin_payable q WHERE q.company_id=? AND (
          q.book_id IN(SELECT id FROM fr_fin_book WHERE company_id=q.company_id AND (id=? OR project_id=?))
          OR q.project_id=? OR (q.project_id IS NULL AND q.book_id IS NULL AND q.source_type='design' AND split_part(q.source_ref,':',1) IN(SELECT source_commission_id::text FROM chosen))
          OR (q.project_id IS NULL AND q.book_id IS NULL AND q.source_type='reimbursement' AND EXISTS(SELECT 1 FROM fr_fin_payment a JOIN fr_fin_payable b ON b.id=a.payable_id AND b.company_id=a.company_id WHERE a.id::text=q.source_ref AND a.company_id=q.company_id AND b.source_type='design' AND split_part(b.source_ref,':',1) IN(SELECT source_commission_id::text FROM chosen)))
          OR (? AND q.project_id IS NULL AND q.book_id IS NULL AND (q.source_type='manual' OR (q.source_type='reimbursement' AND EXISTS(SELECT 1 FROM fr_fin_payment a JOIN fr_fin_payable b ON b.id=a.payable_id AND b.company_id=a.company_id WHERE a.id::text=q.source_ref AND a.company_id=q.company_id AND b.project_id IS NULL AND b.book_id IS NULL AND b.source_type='manual')))))),
        engineering_expenses AS (SELECT e.* FROM fr_eng_expense e JOIN chosen p ON p.company_id=e.company_id AND p.id=e.project_id),
        active_allocations AS (
        """ + FinCostAllocationService.SHARES.formatted("(SELECT company_id FROM scope_input)") + """
        ),
        project_allocations AS (
        """ + FinCostAllocationService.PROJECT_SHARES + """
        ),
        scoped_costs AS (
          SELECT q.id,q.business_date,q.category,q.total_cents - COALESCE((
               SELECT sum(a.amount_cents) FROM active_allocations a WHERE a.payable_id=q.id AND a.company_id=q.company_id
             ),0) AS amount_cents
          FROM qs q WHERE NOT q.deleted AND q.source_type IS DISTINCT FROM 'reimbursement' AND q.status<>'已作废'
            AND COALESCE(q.source_ref,'') NOT LIKE 'fund-movement:%'
        ),
        confirmed_cost AS (
          SELECT (SELECT COALESCE(sum(amount_cents),0) FROM scoped_costs)
            + (SELECT COALESCE(sum(amount_cents),0) FROM project_allocations)
            + (SELECT COALESCE(sum(amount_cents),0) FROM engineering_expenses WHERE status='REGISTERED' AND payable_id IS NULL) AS cents),
        rs AS (SELECT r.* FROM fr_fin_receipt r WHERE r.company_id=? AND NOT r.deleted AND r.status='已登记' AND (
          r.book_id IN(SELECT id FROM fr_fin_book WHERE company_id=r.company_id AND (id=? OR project_id=?)) OR r.project_id=?
          OR EXISTS(SELECT 1 FROM fr_sale_stage_receipt s JOIN chosen c ON c.sale_contract_id=s.contract_id WHERE s.receipt_id=r.id AND s.company_id=r.company_id)
          OR EXISTS(SELECT 1 FROM fr_eng_collection e JOIN chosen c ON c.id=e.project_id AND c.company_id=e.company_id WHERE e.receipt_id=r.id)
          OR (? AND r.project_id IS NULL AND r.book_id IS NULL AND r.category IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM fr_sale_stage_receipt s WHERE s.company_id=r.company_id AND s.receipt_id=r.id)))),
        ms AS (SELECT m.*,q.stage,q.recipient,q.category,q.source_type,q.source_ref FROM fr_fin_payment m JOIN qs q ON q.id=m.payable_id AND q.company_id=m.company_id WHERE m.status='已核实' AND NOT m.deleted),
        fs AS (SELECT f.* FROM fr_fin_refund f WHERE f.company_id=? AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL AND (f.payment_id IN(SELECT id FROM ms) OR f.receipt_id IN(SELECT id FROM rs))),
        entries AS (
          SELECT r.id,'RECEIPT' AS type,r.received_date AS date,r.amount_cents,r.name,r.category,r.source_ref,r.status FROM rs r
          UNION ALL SELECT m.id,CASE WHEN m.funding_type='EMPLOYEE' THEN 'ADVANCE' ELSE 'PAYMENT' END,m.pay_date,m.amount_cents,COALESCE(m.stage,m.recipient),m.category,m.source_ref,m.status FROM ms m
          UNION ALL SELECT f.id,CASE WHEN f.refund_direction='expense' THEN 'EXPENSE_REFUND' ELSE 'REFUND' END,f.date,f.amount_cents,f.reason,NULL,NULL,f.status FROM fs f
          UNION ALL SELECT q.id,'PAYABLE',q.business_date,q.total_cents,COALESCE(q.stage,q.recipient),q.category,q.source_ref,q.status FROM qs q WHERE NOT q.deleted AND COALESCE(q.source_ref,'') NOT LIKE 'fund-movement:%'
          UNION ALL SELECT a.id,'ALLOCATED_COST',a.business_date,a.amount_cents,a.stage,a.category,
                           a.payable_id::text,'已确认' FROM project_allocations a
          UNION ALL SELECT e.id,'CONFIRMED_ENGINEERING_COST',(e.create_time AT TIME ZONE 'Asia/Shanghai')::date,e.amount_cents,e.name,e.purpose,NULL,'已确认'
             FROM engineering_expenses e WHERE e.status='REGISTERED' AND e.payable_id IS NULL),
        """ + PAYABLE_AMOUNTS + """
        , payable_balance AS (SELECT COALESCE(sum(remaining_cents),0) AS cents FROM payable_amounts)
        """; }

    // Shared by the workbench totals and the individual project ledger rows.
    static final String PAYABLE_AMOUNTS = """
        payable_amounts AS (
          SELECT q.id, paid.cents AS paid_cents, CASE WHEN
        """ + MATERIAL_REVIEW_ID + """
            IS NOT NULL THEN 0 ELSE GREATEST(0,
            CASE WHEN q.source_type='reimbursement' THEN advance.amount_cents
              - COALESCE((SELECT sum(f.amount_cents) FROM fs f
                 WHERE f.payment_id=advance.id AND f.funding_type='EMPLOYEE'),0)
              + COALESCE((SELECT sum(r.amount_cents) FROM rs r WHERE r.source_ref='employee-recovery:'||q.id),0)
              ELSE q.total_cents END - paid.cents) END AS remaining_cents
          FROM qs q
          LEFT JOIN fr_fin_payment advance ON q.source_type='reimbursement'
            AND advance.id::text=q.source_ref AND advance.company_id=q.company_id
            AND advance.status='已核实' AND advance.funding_type='EMPLOYEE'
          CROSS JOIN LATERAL (
            SELECT COALESCE(sum(CASE WHEN q.source_type='reimbursement' THEN m.amount_cents-returns.cents
              ELSE LEAST(m.amount_cents-COALESCE(m.pending_link_cents,0),m.amount_cents-returns.cents) END),0) AS cents
            FROM ms m CROSS JOIN LATERAL (
              SELECT COALESCE(sum(f.amount_cents),0) AS cents FROM fs f WHERE f.payment_id=m.id
            ) returns WHERE m.payable_id=q.id
          ) paid
          WHERE NOT q.deleted AND q.status<>'已作废'
            AND (q.source_type IS DISTINCT FROM 'reimbursement' OR advance.id IS NOT NULL))
        """;

    private static final String EXTERNAL_CASH = """
        , external_receipts AS (SELECT r.* FROM rs r WHERE NOT EXISTS
            (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=r.company_id AND t.kind='TRANSFER' AND t.receipt_id=r.id)),
          external_payments AS (SELECT m.* FROM ms m WHERE NOT EXISTS
            (SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=m.company_id AND t.kind='TRANSFER' AND t.payment_id=m.id))
        """;

    private static Object[] withPeriod(Object[] args,java.time.YearMonth month) {
        Object[] out=Arrays.copyOf(args,args.length+2);
        out[args.length]=month.atDay(1);
        out[args.length+1]=month.plusMonths(1).atDay(1);
        return out;
    }

    static Object[] args(long org,Scope s,boolean company) {
        return new Object[]{org,s.projectId(),org,s.bookId(),s.projectId(),s.projectId(),company,org,s.bookId(),s.projectId(),s.projectId(),company,org};
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> ledger(long org,String value) {
        return ledger(org,value,null);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> ledger(long org,String value,String month) {
        Scope s=scope(org,value);
        boolean company="company".equals(value);
        Object[] args=args(org,s,company);
        java.time.YearMonth period = null;
        if (company && month!=null) {
            try {
                period=java.time.YearMonth.parse(month);
                BusinessDateGuard.requireValid(period.atDay(1));
            } catch (java.time.DateTimeException invalid) {
                throw exception(RECONCILIATION_MONTH_INVALID);
            }
        }
        var summary=jdbc.queryForMap(cte()+EXTERNAL_CASH+"""
            SELECT (SELECT COALESCE(sum(amount_cents),0) FROM external_receipts) AS received_cents,
              (SELECT COALESCE(sum(amount_cents),0) FROM external_payments WHERE funding_type='COMPANY') AS paid_cents,
              (SELECT COALESCE(sum(amount_cents),0) FROM fs WHERE refund_direction='client') AS refunded_cents,
              (SELECT COALESCE(sum(amount_cents),0) FROM fs WHERE refund_direction='expense' AND funding_type='COMPANY') AS expense_refunded_cents,
              (SELECT cents FROM confirmed_cost) AS committed_cents,
              (SELECT cents FROM payable_balance) AS outstanding_cents
            """,args);
        Map<String,Object> monthSummary = null;
        if (period!=null) monthSummary=jdbc.queryForMap(cte()+EXTERNAL_CASH+"""
            , period AS (SELECT ?::date AS start_day,?::date AS end_day)
            SELECT
              ((SELECT COALESCE(sum(amount_cents),0) FROM external_receipts,period WHERE received_date>=start_day AND received_date<end_day)
               + (SELECT COALESCE(sum(amount_cents),0) FROM fs,period WHERE date>=start_day AND date<end_day
                  AND refund_direction='expense' AND funding_type='COMPANY'))::text AS "incomingCents",
              ((SELECT COALESCE(sum(amount_cents),0) FROM external_payments,period WHERE pay_date>=start_day AND pay_date<end_day
                  AND funding_type='COMPANY')
               + (SELECT COALESCE(sum(amount_cents),0) FROM fs,period WHERE date>=start_day AND date<end_day
                  AND refund_direction='client'))::text AS "outgoingCents",
              (SELECT COALESCE(sum(amount_cents),0)::text FROM scoped_costs,period
                WHERE business_date>=start_day AND business_date<end_day) AS "costCents",
              true AS "externalTransfersExcluded"
            """, withPeriod(args,period));
        String entryPeriod = period==null ? "" : " WHERE e.date>=?::date AND e.date<?::date ";
        // 多取一条作为截断哨兵：恰好500笔时不应误报仍有未展示记录。
        var entries=jdbc.queryForList(cte()+"""
            SELECT e.id::text,e.type,e.date,e.amount_cents,e.name,e.category,e.source_ref,e.status,q.id::text AS payable_id,
              CASE WHEN e.type='ALLOCATED_COST' THEN 'allocation' ELSE COALESCE(q.source_type,r.source_type) END source_type,COALESCE(q.recipient,r.counterparty) counterparty,
              COALESCE(m.account_name,r.account_name) account_name,COALESCE(m.transaction_no,r.transaction_no,f.transaction_no) transaction_no,
              COALESCE(m.voucher_file_id,r.voucher_file_id,f.voucher_file_id,af.voucher_file_id)::text voucher_file_id,
              af.service_reference AS after_sale_reference,
              CASE WHEN e.type IN ('PAYMENT','ADVANCE') THEN EXISTS (SELECT 1 FROM fr_fin_fund_movement t
                WHERE t.company_id=m.company_id AND t.payment_id=m.id) END AS fund_movement_leg,
              COALESCE(m.funding_type,f.funding_type,'COMPANY') funding_type,
              original.id::text AS original_expense_id,original.amount_cents::text AS engineering_amount_cents,
              (SELECT amount_cents FROM scoped_costs WHERE id=q.id AND e.type='PAYABLE') AS retained_cost_cents,
              CASE WHEN original.id IS NOT NULL AND q.status<>'已作废' THEN q.total_cents::text END AS effective_payable_amount_cents,
              CASE WHEN original.id IS NOT NULL AND q.status<>'已作废' THEN (original.amount_cents-q.total_cents)::text END AS revision_difference_cents,
              COALESCE((SELECT c.payload::jsonb#>>'{supplement,note}' FROM pf_command_event c
                WHERE c.domain='franchise' AND c.org_id=COALESCE(m.company_id,r.company_id,f.company_id) AND c.aggregate_id=e.id
                  AND c.aggregate_type='fin-supplement-'||CASE WHEN e.type='RECEIPT' THEN 'receipt'
                    WHEN e.type IN ('PAYMENT','ADVANCE') THEN 'payment' ELSE 'refund' END
                  AND NULLIF(trim(c.payload::jsonb#>>'{supplement,note}'),'') IS NOT NULL
                ORDER BY c.revision DESC LIMIT 1), original.note) note
            FROM entries e LEFT JOIN ms m ON e.type IN ('PAYMENT','ADVANCE') AND m.id=e.id
            LEFT JOIN qs q ON q.id=CASE WHEN e.type='PAYABLE' THEN e.id ELSE m.payable_id END
            LEFT JOIN fr_fin_after_sale_expense af ON af.company_id=q.company_id AND af.payable_id=q.id
            LEFT JOIN rs r ON e.type='RECEIPT' AND r.id=e.id
            LEFT JOIN fs f ON e.type IN ('REFUND','EXPENSE_REFUND') AND f.id=e.id
            LEFT JOIN LATERAL (
              SELECT c.* FROM engineering_expenses c WHERE c.status='REGISTERED' AND
                ((e.type='CONFIRMED_ENGINEERING_COST' AND c.id=e.id) OR (e.type='PAYABLE' AND c.payable_id=q.id))
              ORDER BY (q.source_ref=concat('engineering-expense:',c.project_id,':',c.id)) DESC NULLS LAST,c.id LIMIT 1
            ) original ON true
            """+entryPeriod+" ORDER BY e.date DESC NULLS LAST,e.id DESC LIMIT 501", period==null?args:withPeriod(args,period));
        boolean truncated=entries.size()>500;
        if(truncated) entries=new ArrayList<>(entries.subList(0,500));
        // 历史工程应付曾共用 engineering 阶段，按原材料/费用事项补齐显示名称。
        // 只修饰读取结果，不改金额、原单或付款事实；组织隔离保持与账本一致。
        if(entries.stream().anyMatch(e -> Set.of("engineering", "engineering_expense").contains(String.valueOf(e.get("name"))))) {
            var names = new HashMap<String,String>();
            jdbc.queryForList("""
                SELECT payable_id::text AS id,name FROM fr_eng_expense WHERE company_id=? AND payable_id IS NOT NULL
                UNION ALL
                SELECT s.payable_id::text AS id,m.name FROM fr_eng_supply s
                JOIN fr_eng_material m ON m.id=s.material_id AND m.company_id=s.company_id
                WHERE s.company_id=? AND s.payable_id IS NOT NULL
                """, org, org).forEach(row -> names.put(String.valueOf(row.get("id")), String.valueOf(row.get("name"))));
            entries.forEach(e -> {
                String name=names.get(String.valueOf(e.get("payable_id")));
                if(name!=null && Set.of("PAYABLE","PAYMENT","ADVANCE").contains(String.valueOf(e.get("type")))) e.put("name",name);
            });
        }
        long receivable=0;
        if(s.projectId()!=null)receivable=jdbc.queryForObject("""
            SELECT COALESCE(sum(GREATEST(0,t.amount_cents-COALESCE((SELECT sum(r.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f WHERE f.receipt_id=r.id AND f.company_id=r.company_id AND f.status='已核实' AND NOT f.deleted),0))
              FROM fr_sale_stage_receipt x JOIN fr_fin_receipt r ON r.id=x.receipt_id AND r.company_id=x.company_id WHERE x.stage_id=t.id AND x.company_id=t.company_id AND r.status='已登记' AND NOT r.deleted),0))),0)
            FROM fr_sale_payment_stage t JOIN fr_eng_project p ON p.sale_contract_id=t.contract_id AND p.company_id=t.company_id
            JOIN fr_sale_contract c ON c.id=t.contract_id AND c.company_id=t.company_id AND c.status='SIGNED' AND NOT c.deleted
            WHERE p.id=? AND p.company_id=? AND NOT t.deleted
            """,Long.class,s.projectId(),org);
        summary.put("receivable_cents",receivable);
        var result=new LinkedHashMap<String,Object>();
        result.put("summary",summary);result.put("entries",entries);result.put("scope",value);result.put("truncated",truncated);
        if (monthSummary!=null) result.put("monthSummary",monthSummary);
        result.put("ledgerBusinessVersion",1);
        result.put("allocationSourcesPaged",true);
        result.put("archivedAfterSaleEnabled",true);
        result.put("archivedAfterSalePaymentDateEnabled",true);
        if(s.bookId()!=null)result.put("book",jdbc.queryForMap("SELECT id::text,name,customer_id::text,commission_id::text,project_id::text FROM fr_fin_book WHERE company_id=? AND id=?",org,s.bookId()));
        // Employee balances use the complete scoped obligations, independently of the recent cash-entry window.
        result.put("reimbursementIds",jdbc.queryForList(cte()+"""
            SELECT q.id::text FROM qs q JOIN fr_fin_payment m ON m.company_id=q.company_id AND m.id::text=q.source_ref
            WHERE q.source_type='reimbursement' AND NOT q.deleted AND q.status<>'已作废'
              AND NOT m.deleted AND m.status='已核实' AND m.funding_type='EMPLOYEE'
            ORDER BY m.pay_date,q.id
            """,String.class,args));
        if(s.projectId()!=null && accounting!=null)result.put("accounting",accounting.readAuthorized(org,s.projectId()));
        return result;
    }
    public List<Map<String,Object>> reimbursements(long org) {
        return jdbc.queryForList("""
            SELECT q.id::text AS payable_id,q.project_id::text,q.book_id::text,q.recipient,q.stage,m.id::text AS origin_payment_id,
              m.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f WHERE f.payment_id=m.id AND f.status='已核实' AND f.funding_type='EMPLOYEE'),0) AS eligible_cents,
              COALESCE((SELECT sum(LEAST(p.amount_cents-COALESCE(p.pending_link_cents,0),p.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f WHERE f.payment_id=p.id AND f.status='已核实'),0))) FROM fr_fin_payment p WHERE p.payable_id=q.id AND p.status='已核实'),0) AS reimbursed_cents,
              COALESCE((SELECT sum(r.amount_cents) FROM fr_fin_receipt r WHERE r.company_id=q.company_id AND r.source_ref='employee-recovery:'||q.id AND r.status='已登记'),0) AS recovered_cents,
              m.pay_date,m.payer_name,m.status AS origin_status
            FROM fr_fin_payable q JOIN fr_fin_payment m ON m.company_id=q.company_id AND m.id::text=q.source_ref
            WHERE q.company_id=? AND q.source_type='reimbursement' AND q.status<>'已作废' AND m.status='已核实' AND m.funding_type='EMPLOYEE' ORDER BY m.pay_date,q.id
            """,org);
    }
    public record Recovery(long amountCents,LocalDate date,String accountName,String transactionNo,Long voucherFileId) {}
    public record Supplement(String type,String note,Long voucherFileId) {}
    @Transactional
    public void supplement(PostSnapshot post,long id,String key,Supplement cmd){
        key=commands.requireIdempotencyKey(key);lock(post,key);
        var input=Map.of("id",id,"supplement",cmd);if(commands.replayed(post,key,input).isPresent())return;
        String table=switch(cmd.type()){case "receipt"->"fr_fin_receipt";case "payment"->"fr_fin_payment";case "refund"->"fr_fin_refund";default->throw exception(FIN_SOURCE_FORBIDDEN);};
        var rows=jdbc.queryForList("SELECT id FROM "+table+" WHERE id=? AND company_id=? FOR UPDATE",id,post.orgId());
        if(rows.isEmpty())throw exception(ORG_MISMATCH);
        if((cmd.note()==null||cmd.note().isBlank()) && cmd.voucherFileId()==null)throw exception(REFERENCE_INVALID_FIN);
        if (cmd.voucherFileId()!=null && !"refund".equals(cmd.type())) {
            String leg="receipt".equals(cmd.type())?"receipt_id":"payment_id";
            boolean originalEvidence=Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_fin_fund_movement t
                    JOIN %s e ON e.id=t.%s AND e.company_id=t.company_id
                    WHERE t.company_id=? AND e.id=? AND t.kind='TRANSFER' AND e.voucher_file_id IS NOT NULL)
                """.formatted(table,leg),Boolean.class,post.orgId(),id));
            if (originalEvidence) throw exception(FIN_SOURCE_FORBIDDEN);
        }
        receipts.requireVoucherAsset(post,cmd.voucherFileId());
        if(cmd.voucherFileId()!=null)jdbc.update("UPDATE "+table+" SET voucher_file_id=? WHERE id=? AND company_id=?",cmd.voucherFileId(),id,post.orgId());
        long revision=jdbc.queryForObject("SELECT COALESCE(max(revision),0)+1 FROM pf_command_event WHERE domain='franchise' AND aggregate_type=? AND aggregate_id=?",Long.class,"fin-supplement-"+cmd.type(),id);
        commands.record(post,"fin-supplement-"+cmd.type(),id,revision,"fin-supplement",input,key);
    }
    @Transactional
    public long recoverEmployee(PostSnapshot post,long id,String key,Recovery cmd){
        key=commands.requireIdempotencyKey(key);lock(post,key);
        var input=Map.of("payableId",id,"recovery",cmd);var prior=commands.replayed(post,key,input);if(prior.isPresent())return prior.get().getAggregateId();
        var qs=jdbc.queryForList("SELECT * FROM fr_fin_payable WHERE id=? AND company_id=? AND source_type='reimbursement' FOR UPDATE",id,post.orgId());
        if(qs.isEmpty())throw exception(ORG_MISMATCH);var q=qs.get(0);
        if ("已作废".equals(q.get("status"))) throw exception(PAYABLE_VOIDED);
        jdbc.queryForList("SELECT id FROM fr_fin_payment WHERE id::text=? AND company_id=? FOR UPDATE",q.get("source_ref"),post.orgId());
        var row=reimbursements(post.orgId()).stream().filter(r->String.valueOf(id).equals(r.get("payable_id")))
                .findFirst().orElseThrow(() -> exception(PAYABLE_NOT_FOUND));
        long recoverable=((Number)row.get("reimbursed_cents")).longValue()-((Number)row.get("eligible_cents")).longValue()-((Number)row.get("recovered_cents")).longValue();
        if(cmd.amountCents()<=0 || cmd.amountCents()>recoverable || cmd.accountName()==null || cmd.accountName().isBlank())throw exception(PAYMENT_EXCEED_PAYABLE);
        long receipt=receipts.register(post,"recover-"+cn.hutool.crypto.digest.DigestUtil.sha256Hex(key),new FinReceiptService.RegisterCommand("manual","employee-recovery:"+id,"员工归还 · "+q.get("recipient"),cmd.amountCents(),cmd.date(),"other",cmd.transactionNo(),cmd.voucherFileId(),(Long)q.get("project_id"),null,null,null));
        jdbc.update("UPDATE fr_fin_receipt SET book_id=?,category='员工往来',account_name=? WHERE id=?",q.get("book_id"),cmd.accountName(),receipt);
        commands.record(post,"fin-employee-recovery",receipt,1,"fin-employee-recovery",input,key);return receipt;
    }
    public List<Map<String,Object>> staff(long org) {
        return jdbc.queryForList("SELECT DISTINCT p.user_id::text AS id,COALESCE(u.nickname,p.user_id::text) AS name FROM pf_staff_post p LEFT JOIN system_users u ON u.id=p.user_id WHERE p.org_id=? AND p.status='ACTIVE' ORDER BY name",org);
    }
}

