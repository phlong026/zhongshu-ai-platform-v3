package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.annotation.JsonInclude;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.ArrayList;
import java.util.List;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.framework.common.exception.enums.GlobalErrorCodeConstants.FORBIDDEN;
import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.IDEMPOTENCY_KEY_REUSED;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.*;

@Service
public class FinReceiptAccountService {
    public record Account(String id, String name) {}
    public record Directory(List<Account> accounts, @JsonInclude(JsonInclude.Include.ALWAYS) String defaultId, boolean canManage) {}
    private record Mutation(String operation, String name, String accountId) {}
    private static final String DIRECTORY = "fin-receipt-account", PREF = "fin-receipt-account-pref";
    private final JdbcTemplate jdbc;
    private final FranchiseCommands commands;
    public FinReceiptAccountService(JdbcTemplate jdbc, FranchiseCommands commands) {
        this.jdbc=jdbc; this.commands=commands;
    }
    static void requireFinance(PostSnapshot post) {
        if (post == null || !"store".equals(post.orgType()) ||
                !("finance".equals(post.roleCode()) || "finance-lead".equals(post.roleCode())))
            throw exception(FORBIDDEN);
    }
    static long id(String value) {
        if (value==null || !value.matches("[1-9][0-9]{0,18}")) throw exception(RECEIPT_ACCOUNT_UNAVAILABLE);
        try { return Long.parseLong(value); }
        catch (NumberFormatException e) { throw exception(RECEIPT_ACCOUNT_UNAVAILABLE); }
    }
    static String alias(String input) {
        String s=input==null ? "" : input.strip();
        if (s.codePointCount(0,s.length())<2 || s.codePointCount(0,s.length())>32 ||
                !s.matches("[\\p{IsHan}A-Za-z0-9 ·（）()_-]+") ||
                s.codePoints().noneMatch(Character::isLetter) ||
                s.chars().filter(c->c>='0' && c<='9').count()>4)
            throw exception(RECEIPT_ACCOUNT_INVALID_NAME);
        return s;
    }
    @Transactional(readOnly=true)
    public Directory list(PostSnapshot post) {
        requireFinance(post);
        return jdbc.query("""
                SELECT a.id,a.name,p.account_id IS NOT NULL AS preferred
                FROM fr_fin_receipt_account a LEFT JOIN fr_fin_receipt_account_preference p
                  ON p.company_id=a.company_id AND p.user_id=? AND p.account_id=a.id
                WHERE a.company_id=? AND a.active ORDER BY a.created_at,a.id
                """,rs->{
            List<Account> accounts=new ArrayList<>();
            String preferred=null;
            while(rs.next()){
                String id=rs.getString("id");
                accounts.add(new Account(id,rs.getString("name")));
                if(rs.getBoolean("preferred")) preferred=id;
            }
            return new Directory(List.copyOf(accounts),preferred,true);
        },post.userId(),post.orgId());
    }
    // This low-volume maintenance lock serializes duplicate names, default switches and disable.
    private void lock(PostSnapshot post) {
        requireFinance(post);
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",
                Object.class, "fr-fin-receipt-directory:"+post.orgId());
    }
    private Long replay(PostSnapshot post,String key,String aggregate,Mutation input) {
        var event=commands.replayed(post,key,input);
        if (event.isEmpty()) return null;
        if (!aggregate.equals(event.get().getAggregateType()) || !input.operation().equals(event.get().getCommand()) ||
                !java.util.Objects.equals(event.get().getActorPostId(),post.postId()))
            throw exception(IDEMPOTENCY_KEY_REUSED);
        return event.get().getAggregateId();
    }
    @Transactional
    public String add(PostSnapshot post,String key,String value) {
        lock(post);
        key=commands.requireIdempotencyKey(key);
        String name=alias(value); var input=new Mutation("receipt-account-add",name,null);
        Long old=replay(post,key,DIRECTORY,input);
        if (old!=null) return old.toString();
        long id=IdWorker.getId();
        if(jdbc.update("INSERT INTO fr_fin_receipt_account(id,company_id,name) VALUES(?,?,?) ON CONFLICT DO NOTHING",
                id,post.orgId(),name)!=1) throw exception(RECEIPT_ACCOUNT_EXISTS);
        commands.record(post,DIRECTORY,id,1,input.operation(),input,key);
        return String.valueOf(id);
    }
    @Transactional
    public void disable(PostSnapshot post,String key,String accountId) {
        lock(post); key=commands.requireIdempotencyKey(key); long id=id(accountId);
        var input=new Mutation("receipt-account-disable",null,accountId);
        if(replay(post,key,DIRECTORY,input)!=null) return;
        if(jdbc.update("UPDATE fr_fin_receipt_account SET active=false WHERE id=? AND company_id=? AND active",
                id,post.orgId())!=1) throw exception(RECEIPT_ACCOUNT_UNAVAILABLE);
        commands.record(post,DIRECTORY,id,2,input.operation(),input,key);
    }
    @Transactional
    public void setDefault(PostSnapshot post,String key,String accountId) {
        lock(post); key=commands.requireIdempotencyKey(key);
        var input=new Mutation("receipt-account-default",null,accountId);
        if(replay(post,key,PREF,input)!=null) return;
        Long selected=accountId==null ? null : id(accountId);
        if(selected!=null && jdbc.queryForList(
                "SELECT id FROM fr_fin_receipt_account WHERE company_id=? AND id=? AND active",
                Long.class,post.orgId(),selected).isEmpty()) throw exception(RECEIPT_ACCOUNT_UNAVAILABLE);
        var result=jdbc.queryForMap("""
                INSERT INTO fr_fin_receipt_account_preference(id,company_id,user_id,account_id,revision)
                VALUES(?,?,?,?,1) ON CONFLICT(company_id,user_id) DO UPDATE SET account_id=excluded.account_id,
                    revision=fr_fin_receipt_account_preference.revision+1 RETURNING id,revision
                """,IdWorker.getId(),post.orgId(),post.userId(),selected);
        commands.record(post,PREF,((Number)result.get("id")).longValue(),
                ((Number)result.get("revision")).longValue(),input.operation(),input,key);
    }
    static long validateForReceipt(JdbcTemplate jdbc,PostSnapshot post,String accountId,String name) {
        requireFinance(post); long id=id(accountId);
        // Hold the active directory row until the receipt commits; disable cannot slip in between.
        if (jdbc.queryForList("SELECT id FROM fr_fin_receipt_account WHERE company_id=? AND id=? AND active AND name=? FOR SHARE",
                Long.class,post.orgId(),id,name).isEmpty()) throw exception(RECEIPT_ACCOUNT_UNAVAILABLE);
        return id;
    }
}
