package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.finance.dal.FinPaymentDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinPayableDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinPayableMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinPaymentMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinVoucherMapper;
import cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.OffsetDateTime;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception0;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.*;

/**
 * 应付与付款：付款登记即已核实（verify 独立复核为封存逻辑不建）；I-2 行锁内校验累计≤应付总额；
 * payable_id 强制关联；作废释放额度并留痕（void 仅 finance-lead）。
 */
@Service
@Slf4j
@org.springframework.context.annotation.Import({DesignFinanceLocks.class,FinTransactionIdentityGuard.class})
public class FinPaymentService {
    @Resource private DesignFinanceLocks designLocks;

    @Resource
    private FinPaymentMapper paymentMapper;
    @Resource
    private FinPayableMapper payableMapper;
    @Resource
    private FranchiseCommands commands;
    @Resource
    private cn.iocoder.yudao.module.franchise.api.AssetAccessPort assets;
    @Resource
    private FinVoucherMapper voucherFiles;
    @Resource
    private cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort serviceAccounts;
    @Resource
    private cn.iocoder.yudao.module.franchise.finance.dal.FinRefundMapper refundMapper;
    @Resource
    private cn.iocoder.yudao.module.franchise.finance.dal.FinTxnNoMapper transactionNumbers;
    @Resource private FinTransactionIdentityGuard transactionIdentity;
    @Resource private org.springframework.jdbc.core.JdbcTemplate jdbc;
    @Resource private org.springframework.beans.factory.ObjectProvider<cn.iocoder.yudao.module.franchise.api.CommissionPaymentReviewPort> commissionReviews;

    public record PayableCommand(long companyId, Long projectId, String stage, long totalCents,
                                 String recipient, String agreementRef) {
    }

    public record PaymentCommand(long payableId, long amountCents, LocalDate payDate,
                                 String transactionNo, Long voucherFileId, String fundingType, Long payerUserId, String payerName, String accountName) {
        public PaymentCommand(long payableId,long amountCents,LocalDate payDate,String transactionNo,Long voucherFileId) {
            this(payableId,amountCents,payDate,transactionNo,voucherFileId,"COMPANY",null,null,null);
        }
    }

    @Transactional
    public java.util.Map<String,String> registrationResult(PostSnapshot post, String key) {
        key = commands.requireIdempotencyKey(key);
        designLocks.command(post, key);
        String scoped="franchise:"+post.userId()+":"+key;
        var ids=jdbc.queryForList("""
                SELECT aggregate_id FROM pf_command_event WHERE domain='franchise' AND command='fin-payment-register'
                   AND aggregate_type='fin-payment' AND org_id=? AND actor_user_id=? AND actor_post_id=? AND idempotency_key=?
                """,Long.class,post.orgId(),post.userId(),post.postId(),scoped);
        return ids.isEmpty() ? java.util.Map.of("state","NOT_REGISTERED") : java.util.Map.of("paymentId",Long.toString(ids.get(0)));
    }

    private record LegacyPaymentCommand(long payableId,long amountCents,LocalDate payDate,String transactionNo,Long voucherFileId) {}

    public record EngineeringPayableUpdateCommand(long payableId,long projectId,String sourceRef,
                                                  String recipient,long totalCents,String basis) {}
    public record EngineeringExpenseVoidCommand(long payableId,long projectId,long expenseId,String sourceRef,String reason) {}

    /** 工程外事务持供应/费用原单锁；与付款共用应付行锁后复核无已核实付款，退回不解锁。 */
    @Transactional(propagation=org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void updateUnpaidEngineeringPayable(PostSnapshot post,String idempotencyKey,EngineeringPayableUpdateCommand cmd) {
        idempotencyKey=commands.requireIdempotencyKey(idempotencyKey);
        designLocks.command(post,idempotencyKey);
        if(commands.replayed(post,idempotencyKey,cmd).isPresent()) return;
        var payable=payableMapper.lockById(cmd.payableId());
        boolean expenseSource=cmd.sourceRef()!=null && cmd.sourceRef().startsWith("engineering-expense:");
        boolean sourceMatches;
        if(expenseSource) {
            sourceMatches=Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_eng_expense WHERE company_id=? AND project_id=? AND payable_id=?
                    AND status='REGISTERED' AND ('engineering-expense:' || project_id || ':' || id)=?)
                """,Boolean.class,post.orgId(),cmd.projectId(),cmd.payableId(),cmd.sourceRef()));
        } else {
            sourceMatches=Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_eng_supply WHERE company_id=? AND project_id=? AND payable_id=?
                    AND ('engineering-payable:' || project_id || ':' || id)=?)
                """,Boolean.class,post.orgId(),cmd.projectId(),cmd.payableId(),cmd.sourceRef()));
        }
        String expectedStage=expenseSource?"engineering_expense":"engineering";
        if(payable==null || payable.getCompanyId()!=post.orgId()
                || !java.util.Objects.equals(payable.getProjectId(),cmd.projectId())
                || !expectedStage.equals(payable.getStage()) || !sourceMatches
                || (payable.getSourceType()!=null && (!expectedStage.equals(payable.getSourceType())
                    || !java.util.Objects.equals(payable.getSourceRef(),cmd.sourceRef())))
                || !"进行中".equals(payable.getStatus())) throw exception(PAYABLE_NOT_FOUND);
        if(cmd.totalCents()<=0 || cn.hutool.core.util.StrUtil.isBlank(cmd.recipient())
                || cn.hutool.core.util.StrUtil.isBlank(cmd.basis())) throw exception(PAYMENT_EXCEED_PAYABLE);
        if(paymentMapper.selectActiveByPayable(cmd.payableId()).stream().anyMatch(p->p.getCompanyId()==post.orgId()))
            throw exception(PAYMENT_EXCEED_PAYABLE);
        recordEngineeringTermsChange(post,payable,cmd.totalCents(),cmd.basis());
        payableMapper.updateById(new FinPayableDO().setId(cmd.payableId()).setTotalCents(cmd.totalCents())
                .setRecipient(cmd.recipient()).setAgreementRef(cmd.basis())
                .setSourceType(expectedStage).setSourceRef(cmd.sourceRef()));
        long revision=jdbc.queryForObject("SELECT COALESCE(max(revision),0)+1 FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fin-payable' AND aggregate_id=?",Long.class,cmd.payableId());
        var audit=new java.util.LinkedHashMap<String,Object>();
        audit.put("payableId",cmd.payableId());audit.put("sourceRef",cmd.sourceRef());
        audit.put("previousRecipient",payable.getRecipient());audit.put("recipient",cmd.recipient());
        audit.put("previousBasis",payable.getAgreementRef());audit.put("basis",cmd.basis());
        audit.put("previousAmountCents",payable.getTotalCents());audit.put("amountCents",cmd.totalCents());
        commands.record(post,"fin-payable",cmd.payableId(),revision,"engineering-payable-unpaid-update",audit,idempotencyKey);
    }

    /** 已挂应付的工程费用只能在无有效付款时关闭；关闭与工程费用取消共用事务。 */
    @Transactional(propagation=org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void voidUnpaidEngineeringExpensePayable(PostSnapshot post,String idempotencyKey,EngineeringExpenseVoidCommand cmd) {
        idempotencyKey=commands.requireIdempotencyKey(idempotencyKey);
        designLocks.command(post,idempotencyKey);
        if(commands.replayed(post,idempotencyKey,cmd).isPresent()) return;
        var payable=payableMapper.lockById(cmd.payableId());
        boolean sourceMatches=Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM fr_eng_expense WHERE company_id=? AND project_id=? AND id=?
                AND payable_id=? AND status='REGISTERED' AND ('engineering-expense:' || project_id || ':' || id)=?)
            """,Boolean.class,post.orgId(),cmd.projectId(),cmd.expenseId(),cmd.payableId(),cmd.sourceRef()));
        if(payable==null || payable.getCompanyId()!=post.orgId()
                || !java.util.Objects.equals(payable.getProjectId(),cmd.projectId())
                || !"engineering_expense".equals(payable.getStage()) || !sourceMatches
                || (payable.getSourceType()!=null && (!"engineering_expense".equals(payable.getSourceType())
                    || !java.util.Objects.equals(payable.getSourceRef(),cmd.sourceRef())))
                || !"进行中".equals(payable.getStatus())) throw exception(PAYABLE_NOT_FOUND);
        if(cn.hutool.core.util.StrUtil.isBlank(cmd.reason())) throw exception(PAYMENT_EXCEED_PAYABLE);
        if(paymentMapper.selectActiveByPayable(cmd.payableId()).stream().anyMatch(p->p.getCompanyId()==post.orgId()))
            throw exception(PAYMENT_EXCEED_PAYABLE);
        payableMapper.updateById(new FinPayableDO().setId(cmd.payableId()).setStatus("已作废"));
        long revision=jdbc.queryForObject("SELECT COALESCE(max(revision),0)+1 FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fin-payable' AND aggregate_id=?",Long.class,cmd.payableId());
        commands.record(post,"fin-payable",cmd.payableId(),revision,"engineering-expense-payable-void",cmd,idempotencyKey);
    }

    public record EngineeringExpenseAmount(long payableId, long projectId, long expenseId, long totalCents) {}

    /** 工程已锁原费用行；同一应付行锁保护金额与登记付款的互斥。 */
    @Transactional(propagation=org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void syncUnpaidExpenseAmount(PostSnapshot post, String idempotencyKey, EngineeringExpenseAmount cmd) {
        idempotencyKey = commands.requireIdempotencyKey(idempotencyKey);
        designLocks.command(post,idempotencyKey);
        if (commands.replayed(post,idempotencyKey,cmd).isPresent()) return;
        var payable = payableMapper.lockById(cmd.payableId());
        String source = "engineering-expense:" + cmd.projectId() + ":" + cmd.expenseId();
        boolean sourceMatches = Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM fr_eng_expense e
                WHERE e.company_id=? AND e.project_id=? AND e.id=? AND e.payable_id=? AND e.status='REGISTERED')
            """, Boolean.class, post.orgId(), cmd.projectId(), cmd.expenseId(), cmd.payableId()));
        if (payable == null || payable.getCompanyId()!=post.orgId()
                || !java.util.Objects.equals(payable.getProjectId(),cmd.projectId())
                || !"engineering_expense".equals(payable.getStage()) || !sourceMatches
                || (payable.getSourceType()!=null && (!"engineering_expense".equals(payable.getSourceType())
                    || !java.util.Objects.equals(payable.getSourceRef(),source))))
            throw exception(PAYABLE_NOT_FOUND);
        if (cmd.totalCents()<=0) throw exception(PAYMENT_EXCEED_PAYABLE);
        // 已付沿用工程的成本修订路径，不改财务应付、付款或退款；退款净额变零不算从未付款。
        if (paymentMapper.selectActiveByPayable(cmd.payableId()).stream().anyMatch(p->p.getCompanyId()==post.orgId())) return;
        if (!"进行中".equals(payable.getStatus())) throw exception(PAYABLE_NOT_FOUND);
        if (java.util.Objects.equals(payable.getTotalCents(),cmd.totalCents())) return;
        recordEngineeringTermsChange(post,payable,cmd.totalCents(),"工程费用金额同步");
        payableMapper.updateById(new FinPayableDO().setId(cmd.payableId()).setTotalCents(cmd.totalCents()));
        long rev=jdbc.queryForObject("SELECT COALESCE(max(revision),0)+1 FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fin-payable' AND aggregate_id=?",Long.class,cmd.payableId());
        commands.record(post,"fin-payable",cmd.payableId(),rev,"engineering-expense-unpaid-sync",cmd,idempotencyKey);
    }

    /** 工程来源仍可更新未付款应付。已有财务版本时，将新业务金额写入同一历史。 */
    private void recordEngineeringTermsChange(PostSnapshot post, FinPayableDO payable, long amount, String reason) {
        if (java.util.Objects.equals(payable.getTotalCents(), amount)) return;
        jdbc.update("""
            INSERT INTO fr_fin_payable_terms(company_id,payable_id,version,effective_date,total_cents,due_date,kind,reason,operator_user_id)
            SELECT company_id,payable_id,version+1,?,?,?,'ADJUST',left(?,300),?
            FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=?
            ORDER BY version DESC LIMIT 1
            """,LocalDate.now(BusinessDateGuard.BUSINESS_ZONE),amount,payable.getDueDate(),reason,post.userId(),
                post.orgId(),payable.getId());
    }

    @Transactional
    public long registerPayable(PostSnapshot post, String idempotencyKey, PayableCommand cmd) {
        idempotencyKey = commands.requireIdempotencyKey(idempotencyKey);
        designLocks.command(post,idempotencyKey);
        var replayed = commands.replayed(post, idempotencyKey, cmd);
        if (replayed.isPresent()) {
            return replayed.get().getAggregateId();
        }
        if(cmd.totalCents()<=0 || cn.hutool.core.util.StrUtil.isBlank(cmd.recipient())) throw exception(PAYMENT_EXCEED_PAYABLE);
        if(cmd.projectId()!=null && !Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM fr_eng_project WHERE id=? AND company_id=?)",Boolean.class,cmd.projectId(),post.orgId()))) throw exception(ORG_MISMATCH);
        FinPayableDO payable = new FinPayableDO()
                .setCompanyId(post.orgId()).setProjectId(cmd.projectId()).setStage(cmd.stage())
                .setTotalCents(cmd.totalCents()).setRecipient(cmd.recipient())
                .setStatus("进行中").setAgreementRef(cmd.agreementRef());
        payableMapper.insert(payable);
        commands.record(post, "fin-payable", payable.getId(), 1, "fin-payable-register", cmd, idempotencyKey);
        return payable.getId();
    }

    /** 付款登记（登记即已核实）；I-2：Σ已核实（行锁内含本笔）≤ 应付总额 */
    @Transactional
    public long register(PostSnapshot post, String idempotencyKey, PaymentCommand cmd) {
        idempotencyKey = commands.requireIdempotencyKey(idempotencyKey);
        designLocks.command(post,idempotencyKey);
        Object fingerprint=(cmd.fundingType()==null || "COMPANY".equals(cmd.fundingType())) && cmd.payerUserId()==null && cmd.payerName()==null && cmd.accountName()==null
            ?new LegacyPaymentCommand(cmd.payableId(),cmd.amountCents(),cmd.payDate(),cmd.transactionNo(),cmd.voucherFileId()):cmd;
        var replayed = commands.replayed(post, idempotencyKey, fingerprint);
        if (replayed.isPresent()) {
            return replayed.get().getAggregateId();
        }
        if (cmd.payableId() <= 0) {
            throw exception(PAYMENT_PAYABLE_REQUIRED);
        }
        BusinessDateGuard.requireValid(cmd.payDate()); // M08-T05/R04
        if (cmd.voucherFileId() != null && cmd.voucherFileId() > 0) {
            FinReceiptService.requireVoucherAsset(post, cmd.voucherFileId(), assets, voucherFiles, serviceAccounts);
        }
        FinPayableDO source = payableMapper.selectById(cmd.payableId());
        if(source!=null) designLocks.source(source.getSourceType(),source.getSourceRef());
        // Engineering quantity adjustment locks project -> supply. Payment uses the same order
        // before locking the payable, so a pending finance re-approval cannot race a payment.
        // The original registration stores the authoritative link on fr_eng_supply,
        // not on fin_payable.source_ref (which is only set by later terms updates).
        boolean materialPayable = source != null && "engineering".equalsIgnoreCase(source.getStage())
                && ((source.getSourceRef() != null && source.getSourceRef().startsWith("engineering-payable:"))
                    || Boolean.TRUE.equals(jdbc.queryForObject("""
                        SELECT EXISTS(SELECT 1 FROM fr_eng_supply WHERE company_id=? AND payable_id=?)
                        """, Boolean.class, post.orgId(), source.getId())));
        if (materialPayable) {
            if (source.getProjectId() == null || jdbc.queryForList(
                    "SELECT id FROM fr_eng_project WHERE id=? AND company_id=? FOR UPDATE",
                    source.getProjectId(), post.orgId()).isEmpty()) {
                throw exception(FIN_SOURCE_FORBIDDEN);
            }
            var supplies = jdbc.queryForList("""
                    SELECT id,status,project_id FROM fr_eng_supply
                    WHERE company_id=? AND payable_id=? FOR UPDATE
                    """, post.orgId(), source.getId());
            if (supplies.size()!=1
                    || !java.util.Objects.equals(((Number) supplies.get(0).get("project_id")).longValue(), source.getProjectId())) {
                throw exception(FIN_SOURCE_FORBIDDEN);
            }
            if ("PENDING_TERMS".equals(supplies.get(0).get("status"))) {
                throw exception0(FIN_SOURCE_FORBIDDEN.getCode(), "材料数量已调整，待财务重新确认采购金额后才能付款");
            }
        }
        FinPayableDO payable = payableMapper.lockById(cmd.payableId());
        if (payable == null || payable.getCompanyId() != post.orgId()) {
            throw exception(PAYABLE_NOT_FOUND);
        }
        if ("已作废".equals(payable.getStatus())) throw exception(PAYABLE_VOIDED);
        if (FinFundMovementService.isMovementSource(payable.getSourceRef())) throw exception(FIN_SOURCE_FORBIDDEN);
        if ("performance".equals(payable.getStage()) && payable.getAgreementRef() != null
                && payable.getAgreementRef().startsWith("perf-commission:")) {
            var review = commissionReviews.getIfAvailable();
            if (review == null) throw exception(FIN_SOURCE_FORBIDDEN);
            review.requirePayable(post, payable.getId());
        }
        if(cmd.amountCents()<=0) throw exception(PAYMENT_EXCEED_PAYABLE);
        String funding=cmd.fundingType()==null?"COMPANY":cmd.fundingType();
        if(!java.util.Set.of("COMPANY","EMPLOYEE").contains(funding)) throw exception(FIN_SOURCE_FORBIDDEN);
        if("EMPLOYEE".equals(funding)) {
            if(!java.util.Set.of("design","manual").contains(String.valueOf(payable.getSourceType())) || cmd.payerUserId()==null || cn.hutool.core.util.StrUtil.isBlank(cmd.payerName())
                || !Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM pf_staff_post WHERE org_id=? AND user_id=? AND status='ACTIVE')",Boolean.class,post.orgId(),cmd.payerUserId()))) throw exception(FIN_SOURCE_FORBIDDEN);
        }
        String transactionNo=FinReceiptService.normalize(cmd.transactionNo());
        transactionIdentity.requireNoPayment(post.orgId(),transactionNo);
        if(transactionNo!=null && transactionNumbers.find(post.orgId(),transactionNo)!=null) {
            throw exception(TXN_NO_OCCUPIED);
        }
        // R2 P1-4：paid 有效账口径=Σ(amount-pending_link_cents)——PENDING_LINK 超额部分不计入
        // 有效余额（不冲减其他应付；reconcile 转正后计入）
        long paid = paymentMapper.selectActiveByPayable(cmd.payableId()).stream()
                .mapToLong(p -> amount(p) - (p.getPendingLinkCents() == null ? 0 : p.getPendingLinkCents())).sum();
        // M10-T05/R1 P1-4：超余额部分转「已核待关联现金」独立异常留痕（不拒绝——真实资金留痕优先，
        // 不绕有效账上限：有效账只计额度内部分；reconcile 后可转正）
        long expenseRefunded=paymentMapper.selectActiveByPayable(cmd.payableId()).stream()
            .mapToLong(p->Math.max(0,refundMapper.selectActiveByPayment(p.getId()).stream().mapToLong(r->r.getAmountCents()).sum()-(p.getPendingLinkCents()==null?0:p.getPendingLinkCents()))).sum();
        long effectiveTotal=payable.getTotalCents();
        if("reimbursement".equals(payable.getSourceType())) {
            // 原垫付行锁串行化报销与退款；公司报销不再结算平台费用。
            long originId=Long.parseLong(payable.getSourceRef());
            var origin=paymentMapper.lockById(originId);
            if(origin==null || !"已核实".equals(origin.getStatus()) || origin.getCompanyId()!=post.orgId()) throw exception(PAYABLE_NOT_FOUND);
            effectiveTotal=origin.getAmountCents()-refundMapper.selectActiveByPayment(originId).stream().filter(r->"EMPLOYEE".equals(r.getFundingType())).mapToLong(r->r.getAmountCents()).sum();
            long recovered=jdbc.queryForObject("SELECT COALESCE(sum(amount_cents),0) FROM fr_fin_receipt WHERE company_id=? AND source_ref=? AND status='已登记'",Long.class,post.orgId(),"employee-recovery:"+payable.getId());
            paid-=recovered;
            if(cmd.amountCents()>effectiveTotal-paid+expenseRefunded) throw exception(PAYMENT_EXCEED_PAYABLE);
        }
        long overCents = Math.max(0, paid-expenseRefunded + cmd.amountCents() - effectiveTotal);
        if("design".equals(payable.getSourceType())) {
            overCents=Math.max(0,paid-expenseRefunded+cmd.amountCents()-payable.getTotalCents());
            if(cmd.amountCents()<=0 || overCents>0) throw exception(PAYMENT_EXCEED_PAYABLE);
        }
        overCents=Math.min(cmd.amountCents(),overCents);
        long linkedCents = cmd.amountCents() - overCents;
        FinPaymentDO payment = new FinPaymentDO()
                .setPayableId(cmd.payableId()).setProjectId(payable.getProjectId()).setCompanyId(post.orgId())
                .setAmountCents(cmd.amountCents()).setStatus("已核实")
                .setFundingType(funding).setPayerUserId(cmd.payerUserId()).setPayerName(cmd.payerName()).setAccountName(cmd.accountName())
                .setPendingLinkCents(overCents)
                .setLinkStatus(overCents > 0 ? "PENDING_LINK" : "LINKED")
                .setPayDate(cmd.payDate()).setOperatorUserId(post.userId())
                .setTransactionNo(transactionNo)
                .setVoucherFileId(cmd.voucherFileId());
        paymentMapper.insert(payment);
        if(transactionNo!=null) {
            try {
                transactionNumbers.insert(new cn.iocoder.yudao.module.franchise.finance.dal.FinTxnNoDO()
                        .setCompanyId(post.orgId()).setTxnNo(transactionNo).setOwnerType("payment")
                        .setOwnerId(payment.getId()).setClosed(false).setCreateTime(OffsetDateTime.now()));
            } catch(org.springframework.dao.DuplicateKeyException occupied) {
                // 不同应付并发抢同一流水：唯一身份兜底，失败付款与本事务一起回滚。
                throw exception(TXN_NO_OCCUPIED);
            }
        }
        if("EMPLOYEE".equals(funding)) {
            FinPayableDO reimbursement=new FinPayableDO().setCompanyId(post.orgId()).setProjectId(payable.getProjectId())
                .setBookId(payable.getBookId()).setCategory("员工往来").setStage("design".equals(payable.getSourceType())?"设计费报销":payable.getStage()+"报销").setTotalCents(cmd.amountCents())
                .setRecipient(cmd.payerName()).setStatus("进行中").setSourceType("reimbursement").setSourceRef(String.valueOf(payment.getId()))
                .setBusinessDate(cmd.payDate()).setAgreementRef("原设计费垫付 "+payment.getId());
            payableMapper.insert(reimbursement);
        }
        commands.record(post, "fin-payment", payment.getId(), 1, "fin-payment-register", fingerprint, idempotencyKey);
        log.info("[register][companyId={} payment={} payable={} amount={}]", post.orgId(), payment.getId(), cmd.payableId(), cmd.amountCents());
        return payment.getId();
    }

    /** 作废（仅 finance-lead，权限码 franchise:fin:payment-void）；释放额度并留痕；重复作废幂等。
     * M08-T08/R2 P1：与支出退回共用付款行锁并在锁内拒绝作废存在有效退回的付款——
     * 封闭「退回持锁提交→作废无条件覆盖」与「作废先提交→退回状态复核拒绝」的双向交错。 */
    @Transactional
    public void void_(PostSnapshot post, long paymentId, String reason) {
        void_(post,paymentId,reason,null);
    }

    @Transactional
    public void void_(PostSnapshot post,long paymentId,String reason,String idempotencyKey) {
        boolean design=designLocks.designPayment(paymentId);
        if(design) {
            idempotencyKey=commands.requireIdempotencyKey(idempotencyKey);
            designLocks.command(post,idempotencyKey);
            var input=java.util.Map.of("paymentId",paymentId,"reason",reason);
            if(commands.replayed(post,idempotencyKey,input).isPresent()) return;
            designLocks.payment(paymentId);
        }
        payableMapper.lockBillsForPayment(post.orgId(), paymentId);
        FinPaymentDO payment = paymentMapper.lockById(paymentId);
        if (payment == null) {
            throw exception(PAYMENT_NOT_FOUND);
        }
        if (payment.getCompanyId() != post.orgId()) {
            throw exception(ORG_MISMATCH);
        }
        var original = payableMapper.selectById(payment.getPayableId());
        if (original != null && FinFundMovementService.isMovementSource(original.getSourceRef())) {
            // 早期接口允许在往来应付上追加付款。仅确认属于同一应付的非原单付款可单独核销。
            boolean additional=Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT EXISTS(SELECT 1 FROM fr_fin_fund_movement t JOIN fr_fin_payment p
                      ON p.company_id=t.company_id AND p.id=t.payment_id
                      WHERE t.company_id=? AND p.payable_id=? AND t.payment_id<>? AND 'fund-movement:'||t.id::text=?)
                    """,Boolean.class,post.orgId(),original.getId(),paymentId,original.getSourceRef()));
            if (!additional) throw exception(FIN_SOURCE_FORBIDDEN);
        }
        if ("已作废".equals(payment.getStatus())) {
            return; // 幂等
        }
        // 一笔实付拆分后只有首行持有银行流水号，所有分摊行都必须按批次关系保护。
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_fin_purchase_allocation WHERE company_id=? AND payment_id=?)
                """, Boolean.class, post.orgId(), paymentId))) {
            throw exception(PURCHASE_BATCH_PAYMENT_NOT_VOIDABLE);
        }
        if("EMPLOYEE".equals(payment.getFundingType()) && Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM fr_fin_payable q JOIN fr_fin_payment m ON m.payable_id=q.id WHERE q.company_id=? AND q.source_type='reimbursement' AND q.source_ref=? AND m.status='已核实')",Boolean.class,post.orgId(),String.valueOf(paymentId)))) throw exception(PAYMENT_HAS_ACTIVE_REFUND);
        if (!refundMapper.selectActiveByPayment(paymentId).isEmpty()) {
            throw exception(PAYMENT_HAS_ACTIVE_REFUND); // 先作废退回记录，再作废付款
        }
        if(designLocks.designPayment(paymentId) && designLocks.hasNetDesignReceipts(paymentId)) throw exception(PAYMENT_HAS_DESIGN_RECEIPT);
        paymentMapper.updateById(new FinPaymentDO().setId(paymentId).setStatus("已作废")
                .setVoidByUserId(post.userId()).setVoidReason(reason).setVoidedAt(OffsetDateTime.now()));
        if ("EMPLOYEE".equals(payment.getFundingType())) {
            jdbc.update("""
                UPDATE fr_fin_payable SET status='已作废',update_time=now()
                WHERE company_id=? AND source_type='reimbursement' AND source_ref=? AND status<>'已作废'
                """, post.orgId(), String.valueOf(paymentId));
        }
        if(design) commands.record(post,"fin-payment",paymentId,2,"fin-payment-void",java.util.Map.of("paymentId",paymentId,"reason",reason),idempotencyKey);
        log.info("[void][companyId={} payment={} by={} reason={}]", post.orgId(), paymentId, post.userId(), reason);
    }

    static long amount(FinPaymentDO payment) {
        return payment.getAmountCents() == null ? 0 : payment.getAmountCents();
    }

}
