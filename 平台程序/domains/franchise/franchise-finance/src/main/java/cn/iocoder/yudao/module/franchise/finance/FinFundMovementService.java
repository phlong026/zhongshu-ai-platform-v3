package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.YearMonth;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Map;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.*;

/** 拆出往来余额，同时复用正式资金流水和凭证。 */
@Service
public class FinFundMovementService {
    static final String PREFIX = "fund-movement:";
    static final String RECOVERABLES = "'DEPOSIT_OUT','EMPLOYEE_OUT','LOAN_IN'";
    private final JdbcTemplate jdbc;
    private final FinReceiptService receipts;
    private final FinPaymentService payments;
    private final FranchiseCommands commands;

    public FinFundMovementService(JdbcTemplate jdbc, FinReceiptService receipts,
                                  FinPaymentService payments, FranchiseCommands commands) {
        this.jdbc = jdbc;
        this.receipts = receipts;
        this.payments = payments;
        this.commands = commands;
    }

    public enum Kind {
        DEPOSIT_OUT("可退押金"), DEPOSIT_BACK("押金收回"),
        EMPLOYEE_OUT("员工借支"), EMPLOYEE_BACK("借支归还"),
        LOAN_IN("股东借款"), LOAN_BACK("偿还股东借款"),
        TRANSFER("账户互转");

        final String label;

        Kind(String label) { this.label = label; }

        Kind origin() {
            return switch (this) {
                case DEPOSIT_BACK -> DEPOSIT_OUT;
                case EMPLOYEE_BACK -> EMPLOYEE_OUT;
                case LOAN_BACK -> LOAN_IN;
                default -> null;
            };
        }

        boolean incoming() { return this == DEPOSIT_BACK || this == EMPLOYEE_BACK || this == LOAN_IN || this == TRANSFER; }
        boolean outgoing() { return !incoming() || this == TRANSFER; }
    }

    public record Entry(Kind kind, Long originId, long amountCents, LocalDate date, String counterparty,
                        String fromAccount, String toAccount, String outgoingReference, String incomingReference,
                        Long voucherFileId, String note) {}

    private static final String MOVEMENT_FIELDS = """
            t.id::text AS id,t.kind,COALESCE(t.origin_id,t.return_of_id)::text AS "originId",t.business_date::text AS "businessDate",t.counterparty,
            t.amount_cents AS "amountCents",t.from_account AS "fromAccount",t.to_account AS "toAccount",
            t.receipt_id::text AS "receiptId",t.payment_id::text AS "paymentId",t.note,
            t.void_reason AS "voidReason",t.voided_at AS "voidedAt",t.void_user_id::text AS "voidUserId"
            """;
    private static final String MOVEMENT = "SELECT " + MOVEMENT_FIELDS + " FROM fr_fin_fund_movement t ";

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String, Object> detail(long company, long id) {
        var rows = jdbc.queryForList("SELECT " + MOVEMENT_FIELDS + """
                ,p.transaction_no AS "outgoingReference",r.transaction_no AS "incomingReference",
                p.voucher_file_id::text AS "outgoingVoucherId",r.voucher_file_id::text AS "incomingVoucherId"
                FROM fr_fin_fund_movement t
                LEFT JOIN fr_fin_payment p ON p.company_id=t.company_id AND p.id=t.payment_id
                LEFT JOIN fr_fin_receipt r ON r.company_id=t.company_id AND r.id=t.receipt_id
                WHERE t.company_id=? AND t.id=?
                """,company,id);
        if (rows.isEmpty()) throw exception(FIN_SOURCE_FORBIDDEN);
        Map<String,Object> row=rows.get(0);
        if ("TRANSFER".equals(row.get("kind"))) {
            var history=jdbc.queryForList("""
                SELECT id::text AS id,state,reason,evidence_file_id::text AS "evidenceFileId",
                    requested_by::text AS "requestedBy",requested_at AS "requestedAt",
                    reviewed_by::text AS "reviewedBy",reviewed_at AS "reviewedAt",review_reason AS "reviewReason",
                    original::text,proposed::text
                FROM fr_fin_transfer_correction WHERE company_id=? AND movement_id=? ORDER BY id DESC
                """,company,id);
            for (var revision:history) {
                revision.computeIfPresent("original",(key,json)->transferView(JsonUtils.parseObject(json.toString(),TransferTerms.class)));
                revision.computeIfPresent("proposed",(key,json)->transferView(JsonUtils.parseObject(json.toString(),TransferTerms.class)));
            }
            row.put("correctionVersion",history.stream().filter(r->"APPROVED".equals(r.get("state"))).findFirst()
                    .map(r->r.get("id")).orElse("0"));
            row.put("corrections",history);
            if (row.get("originId")==null && row.get("voidedAt")==null)
                row.put("returnableCents",((Number)row.get("amountCents")).longValue()-returnedCents(company,id,null));
        }
        row.put("reversalSupported",true);
        return row;
    }

    @Transactional(readOnly=true, isolation=Isolation.REPEATABLE_READ)
    public Map<String, Object> list(long company, String month) {
        YearMonth period;
        try {
            period = YearMonth.parse(month == null ? "" : month);
        } catch (DateTimeParseException e) {
            throw exception(RECONCILIATION_MONTH_INVALID);
        }
        var originals = jdbc.queryForList("""
            SELECT o.id::text,o.kind,o.business_date::text AS "businessDate",o.counterparty,o.amount_cents AS "amountCents",
              (o.amount_cents-COALESCE(s.cents,0)) AS "remainingCents"
            FROM fr_fin_fund_movement o LEFT JOIN (
              SELECT origin_id,sum(amount_cents) cents FROM fr_fin_fund_movement
              WHERE company_id=? AND origin_id IS NOT NULL AND voided_at IS NULL GROUP BY origin_id
            ) s ON s.origin_id=o.id
            WHERE o.company_id=? AND o.voided_at IS NULL AND o.kind IN (""" + RECOVERABLES + """
              ) AND o.amount_cents>COALESCE(s.cents,0)
            ORDER BY o.business_date DESC,o.id DESC
            """, company, company);
        var history = jdbc.queryForList(MOVEMENT + """
            WHERE company_id=? AND business_date>=? AND business_date<?
            ORDER BY business_date DESC,id DESC LIMIT 501
            """, company, period.atDay(1), period.plusMonths(1).atDay(1));
        var pending=jdbc.queryForList("""
            SELECT t.id::text AS id,t.business_date::text AS "businessDate",t.amount_cents AS "amountCents",
                t.from_account AS "fromAccount",t.to_account AS "toAccount"
            FROM fr_fin_transfer_correction c JOIN fr_fin_fund_movement t ON t.id=c.movement_id AND t.company_id=c.company_id
            WHERE c.company_id=? AND c.state='PENDING'
            ORDER BY c.id DESC
            """,company);
        return Map.of("openItems", originals, "entries", history.size()>500 ? history.subList(0,500) : history,
                "pendingCorrections",pending,"truncated", history.size()>500);
    }

    @Transactional
    public Map<String, String> register(PostSnapshot post, String key, Entry cmd) {
        long company = post.orgId();
        key = commands.requireIdempotencyKey(key);
        lock(company,key);
        if (cmd == null || cmd.kind() == null || cmd.amountCents() <= 0 || cmd.amountCents() > 1_000_000_000_000L
                || cmd.note() != null && cmd.note().length() > 300) throw exception(REFERENCE_INVALID_FIN);
        var replay = commands.replayed(post, key, cmd);
        if (replay.isPresent()) return Map.of("id", Long.toString(replay.get().getAggregateId()));

        BusinessDateGuard.requireValid(cmd.date());
        Kind kind = cmd.kind();
        String from = kind.outgoing() ? required(cmd.fromAccount()) : null;
        String to = kind.incoming() ? required(cmd.toAccount()) : null;
        if (kind == Kind.TRANSFER && (from.equalsIgnoreCase(to)
                || sameReference(cmd.outgoingReference(), cmd.incomingReference()))) throw exception(REFERENCE_INVALID_FIN);
        Long returnOf=kind==Kind.TRANSFER?cmd.originId():null;
        if (returnOf!=null) {
            if (cmd.voucherFileId()==null || (FinReceiptService.normalize(cmd.outgoingReference())==null
                    && FinReceiptService.normalize(cmd.incomingReference())==null)) throw exception(REFERENCE_INVALID_FIN);
            requireBankReturn(company,returnOf,null,new TransferTerms(cmd.amountCents(),cmd.date(),from,to));
        }
        String party = kind == Kind.TRANSFER ? "本公司账户" : counterparty(company, cmd);
        long id = IdWorker.getId();
        String ref = PREFIX+id;
        String inner = "fund-"+cn.hutool.crypto.digest.DigestUtil.sha256Hex(key);
        Long paid = null;
        Long received = null;
        if (kind.outgoing()) {
            long payable = payments.registerPayable(post, inner+"-q", new FinPaymentService.PayableCommand(
                    company, null, kind.label, cmd.amountCents(), party, kind.label));
            paid = payments.register(post, inner+"-p", new FinPaymentService.PaymentCommand(payable, cmd.amountCents(),
                    cmd.date(), cmd.outgoingReference(), cmd.voucherFileId(), "COMPANY", null, null, from));
            jdbc.update("""
                UPDATE fr_fin_payable SET category=?,business_date=?,source_type='manual',source_ref=?
                WHERE company_id=? AND id=?
                """, kind.label, cmd.date(), ref, company, payable);
        }
        if (kind.incoming()) {
            received = receipts.register(post, inner+"-r", new FinReceiptService.RegisterCommand("manual", null,
                    kind.label, cmd.amountCents(), cmd.date(), "other", cmd.incomingReference(), cmd.voucherFileId(),
                    null, null, null, null));
            jdbc.update("UPDATE fr_fin_receipt SET category=?,account_name=?,counterparty=?,source_ref=? WHERE company_id=? AND id=?",
                    kind.label, to, party, ref, company, received);
        }

        jdbc.update("""
            INSERT INTO fr_fin_fund_movement(id,company_id,kind,origin_id,business_date,amount_cents,counterparty,
              from_account,to_account,receipt_id,payment_id,operator_user_id,note,return_of_id)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, id, company, kind.name(), returnOf!=null?null:cmd.originId(), cmd.date(), cmd.amountCents(), party, from, to,
                received, paid, post.userId(), cmd.note(), returnOf);
        commands.record(post, "fin-fund-movement", id, 1, "fin-fund-movement-register", cmd, key);
        return Map.of("id", Long.toString(id));
    }

    public record TransferTerms(long amountCents, LocalDate businessDate, String fromAccount, String toAccount) {}
    public record TransferProposal(TransferTerms proposed, Long expectedVersion, Long evidenceFileId, String reason) {}
    public record TransferReview(Boolean approve, String reason) {}

    @Transactional
    public Map<String,Object> proposeTransferCorrection(PostSnapshot post,String key,long id,TransferProposal cmd) {
        if (!"store".equals(post.orgType()) || !List.of("finance","finance-lead").contains(post.roleCode()))
            throw exception(FIN_SOURCE_FORBIDDEN);
        if (cmd==null || cmd.proposed()==null || cmd.expectedVersion()==null || cmd.evidenceFileId()==null)
            throw exception(REFERENCE_INVALID_FIN);
        TransferTerms proposed=validatedTransfer(cmd.proposed());
        String reason=correctionReason(cmd.reason());
        long company=post.orgId();
        key=commands.requireIdempotencyKey(key);
        lock(company,key);
        var input=Map.of("movementId",id,"proposal",cmd);
        if (commands.replayed(post,key,input).isPresent()) return detail(company,id);
        var locked=lockTransfer(company,id);
        var current=detail(company,id);
        if (!current.get("correctionVersion").equals(cmd.expectedVersion().toString()))
            throw conflict("原转账已更正，请重新核对原单");
        if (pendingCorrection(company,id)) throw conflict("已有待复核的更正");
        TransferTerms original=terms(locked);
        requireCorrectableTransfer(company,id,locked,proposed);
        if (proposed.equals(original)) throw conflict("请填写有变化的转账资料");
        receipts.requireVoucherAsset(post,cmd.evidenceFileId());
        long correction=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_fin_transfer_correction(id,company_id,movement_id,original,proposed,reason,evidence_file_id,requested_by)
            VALUES(?,?,?,?::jsonb,?::jsonb,?,?,?)
            """,correction,company,id,JsonUtils.toJsonString(original),JsonUtils.toJsonString(proposed),reason,
                cmd.evidenceFileId(),post.userId());
        commands.record(post,"fin-transfer-correction",correction,1,"fin-transfer-correction-propose",input,key);
        return detail(company,id);
    }

    @Transactional
    public Map<String,Object> reviewTransferCorrection(PostSnapshot post,String key,long id,long correction,TransferReview cmd) {
        if (!"store".equals(post.orgType()) || !"finance-lead".equals(post.roleCode())) throw exception(FIN_SOURCE_FORBIDDEN);
        if (cmd==null || cmd.approve()==null) throw exception(REFERENCE_INVALID_FIN);
        String reason=correctionReason(cmd.reason());
        long company=post.orgId();
        key=commands.requireIdempotencyKey(key);
        lock(company,key);
        var input=Map.of("movementId",id,"correctionId",correction,"review",cmd);
        if (commands.replayed(post,key,input).isPresent()) return detail(company,id);
        var rows=jdbc.queryForList("""
            SELECT * FROM fr_fin_transfer_correction WHERE company_id=? AND movement_id=? AND id=?
                AND state='PENDING' FOR UPDATE
            """,company,id,correction);
        if (rows.size()!=1) throw conflict("更正已处理或无法访问，请重新核对原单");
        var revision=rows.get(0);
        if (((Number)revision.get("requested_by")).longValue()==post.userId()) throw exception(FIN_SOURCE_FORBIDDEN);
        if (cmd.approve()) {
            var locked=lockTransfer(company,id);
            TransferTerms original=readTerms(revision,"original");
            if (!original.equals(terms(locked))) throw conflict("原转账已变化，请驳回后重新提报");
            TransferTerms proposed=readTerms(revision,"proposed");
            requireCorrectableTransfer(company,id,locked,proposed);
            jdbc.update("""
                UPDATE fr_fin_fund_movement SET business_date=?,amount_cents=?,from_account=?,to_account=?
                WHERE company_id=? AND id=?
                """,proposed.businessDate(),proposed.amountCents(),proposed.fromAccount(),proposed.toAccount(),company,id);
            jdbc.update("""
                UPDATE fr_fin_payment SET pay_date=?,amount_cents=?,account_name=?,update_time=now()
                WHERE company_id=? AND id=?
                """,proposed.businessDate(),proposed.amountCents(),proposed.fromAccount(),company,locked.get("payment_id"));
            jdbc.update("""
                UPDATE fr_fin_receipt SET received_date=?,amount_cents=?,account_name=?,revision_version=revision_version+1,update_time=now()
                WHERE company_id=? AND id=?
                """,proposed.businessDate(),proposed.amountCents(),proposed.toAccount(),company,locked.get("receipt_id"));
            jdbc.update("""
                UPDATE fr_fin_payable SET business_date=?,total_cents=?,update_time=now()
                WHERE company_id=? AND id=?
                """,proposed.businessDate(),proposed.amountCents(),company,locked.get("payable_id"));
        }
        jdbc.update("""
            UPDATE fr_fin_transfer_correction SET state=?,reviewed_by=?,reviewed_at=now(),review_reason=?
            WHERE company_id=? AND id=?
            """,cmd.approve()?"APPROVED":"REJECTED",post.userId(),reason,company,correction);
        commands.record(post,"fin-transfer-correction",correction,2,"fin-transfer-correction-review",input,key);
        return detail(company,id);
    }

    private Map<String,Object> lockTransfer(long company,long id) {
        var roots=jdbc.queryForList("""
            SELECT COALESCE(return_of_id,id) FROM fr_fin_fund_movement WHERE company_id=? AND id=?
                AND kind='TRANSFER' AND voided_at IS NULL
            """,Long.class,company,id);
        if (roots.size()!=1) throw exception(FIN_SOURCE_FORBIDDEN);
        jdbc.queryForObject("SELECT id FROM fr_fin_fund_movement WHERE company_id=? AND id=? FOR UPDATE",Long.class,company,roots.get(0));
        var legs=jdbc.queryForList("""
            SELECT t.business_date,t.amount_cents,t.from_account,t.to_account,t.payment_id,t.receipt_id,t.return_of_id,
                q.id AS payable_id,p.transaction_no AS outgoing_reference,r.transaction_no AS incoming_reference,
                p.voucher_file_id AS outgoing_voucher,r.voucher_file_id AS incoming_voucher
            FROM fr_fin_fund_movement t
            JOIN fr_fin_payment p ON p.company_id=t.company_id AND p.id=t.payment_id
            JOIN fr_fin_payable q ON q.company_id=p.company_id AND q.id=p.payable_id
            JOIN fr_fin_receipt r ON r.company_id=t.company_id AND r.id=t.receipt_id
            WHERE t.company_id=? AND t.id=? AND t.voided_at IS NULL AND NOT q.deleted AND NOT p.deleted AND NOT r.deleted
                AND q.status IS DISTINCT FROM '已作废' AND p.status='已核实' AND r.status='已登记'
                AND q.source_ref=? AND r.source_ref=? AND p.funding_type='COMPANY' AND COALESCE(p.pending_link_cents,0)=0
                AND q.total_cents=t.amount_cents AND p.amount_cents=t.amount_cents AND r.amount_cents=t.amount_cents
                AND p.pay_date=t.business_date AND r.received_date=t.business_date
                AND p.account_name=t.from_account AND r.account_name=t.to_account
                AND NOT EXISTS (SELECT 1 FROM fr_fin_payment other WHERE other.company_id=q.company_id
                    AND other.payable_id=q.id AND other.id<>p.id AND NOT other.deleted AND other.status='已核实')
            FOR UPDATE OF t,q,p,r
            """,company,id,PREFIX+id,PREFIX+id);
        if (legs.size()!=1) throw conflict("原收付款需要人工核对，无法成对更正");
        var leg=legs.get(0);
        if (activeRefund(company,((Number)leg.get("receipt_id")).longValue(),((Number)leg.get("payment_id")).longValue()))
            throw conflict("原单存在退款关联，无法成对更正");
        if (leg.get("outgoing_reference")==null && leg.get("incoming_reference")==null
                && leg.get("outgoing_voucher")==null && leg.get("incoming_voucher")==null)
            throw conflict("原单缺少银行流水号或原凭据，请先核实原单");
        return leg;
    }

    private void requireCorrectableTransfer(long company,long id,Map<String,Object> movement,TransferTerms proposed) {
        var origin=(Long)movement.get("return_of_id");
        if (origin!=null) {
            requireBankReturn(company,origin,id,proposed);
        } else if (returnedCents(company,id,null)>0) {
            throw conflict("原转账已有银行回转，请先核对关联原单");
        }
    }

    private void requireBankReturn(long company,long id,Long exclude,TransferTerms returned) {
        var originals=jdbc.queryForList("""
            SELECT amount_cents,business_date,from_account,to_account FROM fr_fin_fund_movement
            WHERE company_id=? AND id=? AND kind='TRANSFER' AND return_of_id IS NULL AND voided_at IS NULL FOR UPDATE
            """,company,id);
        if (originals.size()!=1) throw exception(FIN_SOURCE_FORBIDDEN);
        if (pendingCorrection(company,id)) throw conflict("原转账有待复核的更正，请先处理");
        var original=terms(originals.get(0));
        if (!original.toAccount().equals(returned.fromAccount()) || !original.fromAccount().equals(returned.toAccount())
                || returned.businessDate().isBefore(original.businessDate())
                || returned.amountCents()>original.amountCents()-returnedCents(company,id,exclude))
            throw conflict("回转日期、账户或金额与原转账不符，请核对银行流水");
    }

    private long returnedCents(long company,long id,Long exclude) {
        return jdbc.queryForObject("""
            SELECT COALESCE(sum(amount_cents),0) FROM fr_fin_fund_movement
            WHERE company_id=? AND return_of_id=? AND voided_at IS NULL AND id IS DISTINCT FROM ?
            """,Long.class,company,id,exclude);
    }

    private boolean pendingCorrection(long company,long id) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS(SELECT 1 FROM fr_fin_transfer_correction WHERE company_id=? AND movement_id=? AND state='PENDING')
            """,Boolean.class,company,id));
    }

    private static TransferTerms terms(Map<String,Object> row) {
        return new TransferTerms(((Number)row.get("amount_cents")).longValue(),
                LocalDate.parse(row.get("business_date").toString()),(String)row.get("from_account"),(String)row.get("to_account"));
    }

    private static TransferTerms readTerms(Map<String,Object> row,String field) {
        return JsonUtils.parseObject(row.get(field).toString(),TransferTerms.class);
    }

    private static Map<String,Object> transferView(TransferTerms terms) {
        return Map.of("amountCents",terms.amountCents(),"businessDate",terms.businessDate().toString(),
                "fromAccount",terms.fromAccount(),"toAccount",terms.toAccount());
    }

    private static TransferTerms validatedTransfer(TransferTerms terms) {
        String from=required(terms.fromAccount());
        String to=required(terms.toAccount());
        if (from.equalsIgnoreCase(to) || terms.amountCents()<=0 || terms.amountCents()>1_000_000_000_000L)
            throw exception(REFERENCE_INVALID_FIN);
        return new TransferTerms(terms.amountCents(),BusinessDateGuard.requireValid(terms.businessDate()),from,to);
    }

    private static String correctionReason(String reason) {
        if (reason==null || reason.isBlank() || reason.trim().length()>300) throw exception(REFERENCE_INVALID_FIN);
        return reason.trim();
    }

    public record Reversal(String reason) {}

    @Transactional
    public Map<String, Object> reverse(PostSnapshot post, String key, long id, Reversal cmd) {
        if (!"store".equals(post.orgType()) || !"finance-lead".equals(post.roleCode())) throw exception(FIN_SOURCE_FORBIDDEN);
        if (cmd == null || cmd.reason()==null || cmd.reason().isBlank() || cmd.reason().trim().length()>200)
            throw exception(REFERENCE_INVALID_FIN);
        long company=post.orgId();
        String reason=cmd.reason().trim();
        key=commands.requireIdempotencyKey(key);
        lock(company,key);
        var input=Map.of("movementId",id,"reason",reason);
        if (commands.replayed(post,key,input).isPresent()) return detail(company,id);

        // 归还、撤销归还、撤销借支共用原单行锁，锁内重新核对余额和状态。
        var roots=jdbc.queryForList("SELECT COALESCE(origin_id,return_of_id,id) FROM fr_fin_fund_movement WHERE company_id=? AND id=?",
                Long.class,company,id);
        if (roots.isEmpty()) throw exception(FIN_SOURCE_FORBIDDEN);
        jdbc.queryForObject("SELECT id FROM fr_fin_fund_movement WHERE company_id=? AND id=? FOR UPDATE",Long.class,company,roots.get(0));
        var row=jdbc.queryForMap(MOVEMENT+" WHERE company_id=? AND id=? FOR UPDATE",company,id);
        if (row.get("voidedAt")!=null) throw conflict("往来单已撤销，请重新读取原单");
        if ("TRANSFER".equals(row.get("kind")) && pendingCorrection(company,id))
            throw conflict("请先处理该笔转账待复核的更正");
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_fin_fund_movement WHERE company_id=? AND (origin_id=? OR return_of_id=?) AND voided_at IS NULL)
                """,Boolean.class,company,id,id))) throw conflict("原单已有归还、偿还或银行回转，请先核对并处理关联记录");
        String ref=PREFIX+id;
        if (row.get("paymentId")!=null) {
            long payment=Long.parseLong((String)row.get("paymentId"));
            var payables=jdbc.queryForList("""
                    SELECT q.id FROM fr_fin_payable q JOIN fr_fin_payment p ON p.company_id=q.company_id AND p.payable_id=q.id
                    WHERE q.company_id=? AND q.source_ref=? AND p.id=? AND NOT q.deleted AND NOT p.deleted FOR UPDATE OF q,p
                    """,Long.class,company,ref,payment);
            if (payables.size()!=1 || activeRefund(company,null,payment)) throw conflict("付款已有变更，请核对关联记录");
            var otherPayments=jdbc.queryForList("""
                    SELECT id FROM fr_fin_payment WHERE company_id=? AND payable_id=? AND id<>? AND status='已核实' AND NOT deleted
                    ORDER BY id LIMIT 1
                    """,Long.class,company,payables.get(0),payment);
            if (!otherPayments.isEmpty()) throw conflict("另有已核实付款 "+otherPayments.get(0)+"，请先核对该笔付款");
            int paid=jdbc.update("""
                    UPDATE fr_fin_payment SET status='已作废',void_reason=?,void_by_user_id=?,voided_at=now(),update_time=now()
                    WHERE company_id=? AND id=? AND status='已核实'
                    """,reason,post.userId(),company,payment);
            if (paid!=1) throw conflict("付款状态已变化，请重新读取原单");
            jdbc.update("UPDATE fr_fin_payable SET status='已作废',update_time=now() WHERE company_id=? AND id=?",company,payables.get(0));
        }
        if (row.get("receiptId")!=null) {
            long receipt=Long.parseLong((String)row.get("receiptId"));
            var receipts=jdbc.queryForList("""
                    SELECT id FROM fr_fin_receipt WHERE company_id=? AND id=? AND source_ref=? AND status='已登记'
                      AND NOT deleted FOR UPDATE
                    """,Long.class,company,receipt,ref);
            if (receipts.isEmpty() || activeRefund(company,receipt,null)) throw conflict("收款已有变更，请核对关联记录");
            jdbc.update("""
                    UPDATE fr_fin_receipt SET status='已撤销',void_reason=?,void_by_user_id=?,revision_version=revision_version+1,update_time=now()
                    WHERE company_id=? AND id=?
                    """,reason,post.userId(),company,receipt);
        }
        jdbc.update("UPDATE fr_fin_fund_movement SET void_reason=?,void_user_id=?,voided_at=now() WHERE company_id=? AND id=?",
                reason,post.userId(),company,id);
        commands.record(post,"fin-fund-movement",id,2,"fin-fund-movement-reverse",input,key);
        return detail(company,id);
    }

    private boolean activeRefund(long company, Long receipt, Long payment) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM fr_fin_refund WHERE company_id=? AND (receipt_id=? OR payment_id=?)
                    AND status='已核实' AND replaced_by_id IS NULL AND NOT deleted)
                """, Boolean.class, company, receipt, payment));
    }

    private static cn.iocoder.yudao.framework.common.exception.ServiceException conflict(String message) {
        return new cn.iocoder.yudao.framework.common.exception.ServiceException(409,message);
    }

    @Transactional
    public Map<String, String> registrationResult(PostSnapshot post, String key) {
        key=commands.requireIdempotencyKey(key);
        lock(post.orgId(),key);
        var ids=jdbc.queryForList("""
            SELECT aggregate_id FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fin-fund-movement'
              AND command='fin-fund-movement-register' AND org_id=? AND actor_user_id=? AND actor_post_id=? AND idempotency_key=?
            """, Long.class, post.orgId(), post.userId(), post.postId(), "franchise:"+post.userId()+":"+key);
        return ids.isEmpty()?Map.of("state","NOT_REGISTERED"):Map.of("id",Long.toString(ids.get(0)));
    }

    private void lock(long company, String key) {
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", Object.class,company+":fin-wb:"+key);
    }

    private String counterparty(long company, Entry cmd) {
        Kind original = cmd.kind().origin();
        if ((original == null) != (cmd.originId() == null)) throw exception(REFERENCE_INVALID_FIN);
        if (original == null) return required(cmd.counterparty());
        // 先锁原单，再读已归还金额；并发归还不能超过同一原单余额。
        List<Map<String, Object>> matches = jdbc.queryForList("""
            SELECT counterparty,amount_cents,business_date FROM fr_fin_fund_movement
            WHERE company_id=? AND id=? AND kind=? AND voided_at IS NULL FOR UPDATE
            """, company, cmd.originId(), original.name());
        if (matches.isEmpty()) throw exception(REFERENCE_INVALID_FIN);
        var row = matches.get(0);
        long settled = jdbc.queryForObject("""
            SELECT COALESCE(sum(amount_cents),0) FROM fr_fin_fund_movement WHERE company_id=? AND origin_id=? AND voided_at IS NULL
            """, Long.class, company, cmd.originId());
        long total = ((Number) row.get("amount_cents")).longValue();
        if (cmd.amountCents() > total - settled || cmd.date().isBefore(LocalDate.parse(row.get("business_date").toString())))
            throw exception(REFERENCE_INVALID_FIN);
        return (String) row.get("counterparty");
    }

    static boolean isMovementSource(Object sourceRef) {
        return sourceRef instanceof String text && text.startsWith(PREFIX);
    }

    private static boolean sameReference(String left, String right) {
        return left != null && right != null && !left.isBlank() && left.trim().equals(right.trim());
    }

    private static String required(String text) {
        if (text == null || text.isBlank() || text.trim().length() > 100) throw exception(REFERENCE_INVALID_FIN);
        return text.trim();
    }
}
