package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.franchise.finance.dal.FinTxnNoDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinTxnNoMapper;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.time.OffsetDateTime;
import java.util.List;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.TXN_NO_OCCUPIED;

/** Only missing proof on ordinary company cash originals. An upstream declaration, transfer or group bank reference is not editable here. */
@Service
public class FinEvidenceService {
    public record Original(String type,String id,String name,String date,String amountCents,
                           boolean missingNumber,boolean missingVoucher) {}
    public record Fill(String transactionNo,Long voucherFileId) {}
    private record Command(String type,long id,Fill fields) {}
    private final JdbcTemplate jdbc;
    private final FinProjectAccountingAccess access;
    private final FinReceiptService receipts;
    private final FinTxnNoMapper numbers;
    private final FranchiseCommands commands;
    public FinEvidenceService(JdbcTemplate jdbc,FinProjectAccountingAccess access,FinReceiptService receipts,
                              FinTxnNoMapper numbers,FranchiseCommands commands){
        this.jdbc=jdbc;this.access=access;this.receipts=receipts;this.numbers=numbers;this.commands=commands;
    }
    private static final String RECEIPTS="""
        SELECT r.* FROM fr_fin_receipt r WHERE r.company_id=? AND NOT r.deleted AND r.status='已登记'
          AND r.source_type='manual' AND r.source_ref IS NULL
          AND NOT EXISTS (SELECT FROM fr_sale_stage_receipt l WHERE l.company_id=r.company_id AND l.receipt_id=r.id)
          AND NOT EXISTS (SELECT FROM fr_eng_collection e WHERE e.company_id=r.company_id AND e.receipt_id=r.id)
          AND NOT EXISTS (SELECT FROM fr_fin_fund_movement f WHERE f.company_id=r.company_id AND f.receipt_id=r.id)
        """;
    private static final String PAYMENTS="""
        SELECT m.*,coalesce(q.stage,'付款') title FROM fr_fin_payment m
        JOIN fr_fin_payable q ON q.company_id=m.company_id AND q.id=m.payable_id
        WHERE m.company_id=? AND NOT m.deleted AND m.status='已核实' AND m.funding_type='COMPANY'
          AND coalesce(m.link_status,'LINKED')='LINKED' AND coalesce(m.pending_link_cents,0)=0
          AND NOT q.deleted AND q.source_type='manual' AND q.source_ref IS NULL AND q.payroll_record_id IS NULL
          AND NOT EXISTS (SELECT FROM fr_fin_fund_movement f WHERE f.company_id=m.company_id AND f.payment_id=m.id)
          AND NOT EXISTS (SELECT FROM fr_fin_purchase_allocation b WHERE b.company_id=m.company_id AND b.payment_id=m.id)
        """;
    private static final String SOURCES="WITH r AS NOT MATERIALIZED ("+RECEIPTS+"), m AS NOT MATERIALIZED ("+PAYMENTS+"""
        ), source AS (
        SELECT id,'receipt' type,name,received_date date,amount_cents,transaction_no,voucher_file_id,
           (method='bank' AND coalesce(trim(account_name),'')<>'现金') AS needs_number FROM r
        UNION ALL SELECT id,'payment',title,pay_date,amount_cents,transaction_no,voucher_file_id,false FROM m
        UNION ALL SELECT f.id,'refund',f.reason,f.date,f.amount_cents,f.transaction_no,f.voucher_file_id,false
          FROM fr_fin_refund f WHERE f.company_id=? AND NOT f.deleted AND f.status='已核实' AND f.replaced_by_id IS NULL
          AND ((f.refund_direction='client' AND EXISTS (SELECT FROM r WHERE r.id=f.receipt_id))
            OR (f.refund_direction='expense' AND f.funding_type='COMPANY' AND EXISTS(SELECT FROM m WHERE m.id=f.payment_id)))
        ) SELECT type,id::text,name,date::text,amount_cents::text,
          (needs_number AND nullif(trim(transaction_no),'') IS NULL) number_missing,voucher_file_id IS NULL voucher_missing FROM source
        """;
    private static final org.springframework.jdbc.core.RowMapper<Original> ROW=(rs,n)->new Original(rs.getString(1),
        rs.getString(2),rs.getString(3),rs.getString(4),rs.getString(5),rs.getBoolean(6),rs.getBoolean(7));
    public List<Original> missing(PostSnapshot post){
        requireFinance(post);
        return jdbc.query(SOURCES+" WHERE (needs_number AND nullif(trim(transaction_no),'') IS NULL OR voucher_file_id IS NULL)"
            +" ORDER BY source.date,source.type,source.id",ROW,post.orgId(),post.orgId(),post.orgId());
    }
    public Original original(PostSnapshot post,String type,long id){
        requireFinance(post);return scoped(post.orgId(),type,id);
    }
    private void requireFinance(PostSnapshot post){
        FinReceiptAccountService.requireFinance(post);access.require(post,true);
    }
    private Original scoped(long org,String type,long id){
        table(type);
        return jdbc.query(SOURCES+" WHERE type=? AND id=?",ROW,org,org,org,type,id).stream().findFirst()
            .orElseThrow(()->new ServiceException(404,"本笔收付不可在此补资料，请核对门店与资金原单"));
    }
    private static String table(String type){
        return switch(type){case "receipt"->"fr_fin_receipt";case "payment"->"fr_fin_payment";case "refund"->"fr_fin_refund";
            default->throw new ServiceException(400,"原单类型不正确");};
    }
    private void lockCommand(PostSnapshot post,String key){
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,post.orgId()+":fin-evidence:"+key);
    }
    private boolean own(cn.iocoder.yudao.module.platform.command.dal.CommandEventDO e,PostSnapshot post,String type,long id){
        return "fin-evidence-fill".equals(e.getCommand()) && ("fin-evidence-"+type).equals(e.getAggregateType())
            && java.util.Objects.equals(e.getAggregateId(),id) && java.util.Objects.equals(e.getActorUserId(),post.userId())
            && java.util.Objects.equals(e.getActorPostId(),post.postId()) && java.util.Objects.equals(e.getOrgId(),post.orgId());
    }
    @Transactional
    public boolean accepted(PostSnapshot post,String type,long id,String key){
        requireFinance(post);table(type);key=commands.requireIdempotencyKey(key);lockCommand(post,key);
        return commands.previous(post,key,"fin-evidence-fill",id).filter(e->own(e,post,type,id)).isPresent();
    }
    @Transactional
    public void fill(PostSnapshot post,String type,long id,String key,Fill fields){
        requireFinance(post);String table=table(type);key=commands.requireIdempotencyKey(key);
        String txn=FinReceiptService.normalize(fields==null?null:fields.transactionNo());
        Long file=fields==null?null:fields.voucherFileId();
        if(txn==null && file==null || txn!=null && txn.codePointCount(0,txn.length())>64)
            throw new ServiceException(400,"请选择缺少的凭据，或填写真实银行流水号（最多64字）");
        var input=new Command(type,id,new Fill(txn,file));lockCommand(post,key);
        var replay=commands.replayed(post,key,input);
        if(replay.isPresent()){
            if(!own(replay.get(),post,type,id))throw new ServiceException(403,"请使用原办理岗位核对");
            return;
        }
        if(jdbc.queryForList("SELECT id FROM "+table+" WHERE company_id=? AND id=? AND NOT deleted FOR UPDATE",post.orgId(),id).isEmpty())
            throw new ServiceException(404,"本笔原单不可办理");
        requireFinance(post); // A request may have waited for another writer while its role was revoked.
        Original row=scoped(post.orgId(),type,id);
        if(txn!=null&&!row.missingNumber()||file!=null&&!row.missingVoucher())
            throw new ServiceException(409,"该项无需补录，已有资料不会被覆盖，请刷新原单");
        if(file!=null)receipts.requireVoucherAsset(post,file);
        if(txn!=null){
            receipts.requireTxnNoFree(post.orgId(),txn,null);
            // Historical receipt/refund rows may predate permanent identity registration. Never reassign their references.
            if(Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT FROM fr_fin_receipt WHERE company_id=? AND transaction_no=?
                   UNION ALL SELECT FROM fr_fin_refund WHERE company_id=? AND transaction_no=?
                   UNION ALL SELECT FROM fr_fin_purchase_allocation WHERE company_id=? AND transaction_no=?)
                """,Boolean.class,post.orgId(),txn,post.orgId(),txn,post.orgId(),txn)))throw exception(TXN_NO_OCCUPIED);
            // Only a receipt explicitly registered as a bank transfer requires a bank reference.
            try {numbers.insert(new FinTxnNoDO().setCompanyId(post.orgId()).setTxnNo(txn).setOwnerType(type).setOwnerId(id).setClosed(false).setCreateTime(OffsetDateTime.now()));}
            catch(DuplicateKeyException duplicate){throw exception(TXN_NO_OCCUPIED);}
        }
        jdbc.update("UPDATE "+table+" SET transaction_no=coalesce(?,transaction_no),voucher_file_id=coalesce(?,voucher_file_id) WHERE company_id=? AND id=?",txn,file,post.orgId(),id);
        String aggregate="fin-evidence-"+type;
        long revision=jdbc.queryForObject("SELECT coalesce(max(revision),0)+1 FROM pf_command_event WHERE domain='franchise' AND org_id=? AND aggregate_type=? AND aggregate_id=?",Long.class,post.orgId(),aggregate,id);
        commands.record(post,aggregate,id,revision,"fin-evidence-fill",input,key);
    }
}
