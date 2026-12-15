package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.time.LocalDate;
import java.util.*;

/** 对账绑定公司、工程、供应事项、原应付及实际收付快照。对账动作本身不入账。 */
@Service
public class PurchaseCheckService {
    private final JdbcTemplate jdbc;
    private final FinProjectAccountingAccess access;
    private final FranchiseCommands commands;
    private final FinPaymentService payments;
    public PurchaseCheckService(JdbcTemplate jdbc,FinProjectAccountingAccess access,FranchiseCommands commands,FinPaymentService payments) {
        this.jdbc=jdbc;this.access=access;this.commands=commands;this.payments=payments;
    }
    public record Check(String snapshot,long revision,String action,String note) {}
    public record Allocation(long supplyId,String snapshot,long amountCents) {}
    public record Transfer(String account,String transactionNo,LocalDate date,long totalCents,List<Allocation> lines,
                           @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
                           Long voucherFileId) {
        public Transfer(String account,String transactionNo,LocalDate date,long totalCents,List<Allocation> lines) {
            this(account,transactionNo,date,totalCents,lines,null);
        }
    }

    private static final String SQL="""
        WITH facts AS (
          SELECT p.id::text AS "projectId",p.name AS "projectName",s.id::text AS "supplyId",m.id::text AS "materialId",
                 m.material_plan_id::text AS "planId",m.name,m.spec,m.unit,m.quantity,s.supplier,s.basis,
                 s.terms_user_id::text AS "buyerId",s.unit_price_cents::text AS "priceCents",s.freight_cents::text AS "freightCents",
                 s.payable_id::text AS "payableId",q.total_cents::text AS "dueCents",q.status AS "payableStatus",
                 a.received,a.defective,a.arrivals,mv.returned,mv.movements,
                 pay.paid::text AS "paidCents",pay.pending::text AS "pendingCents",pay.transfers,
                 (q.total_cents-pay.paid)::text AS "balanceCents",
                 CASE WHEN s.status='CANCELLED' OR m.status='CANCELLED' THEN '取消待核'
                      WHEN s.payable_id IS NULL THEN '待补价'
                      WHEN s.status='PENDING_TERMS' THEN '待重核价'
                      WHEN q.id IS NULL OR q.status='已作废' OR q.stage IS DISTINCT FROM 'engineering'
                        OR q.recipient IS DISTINCT FROM s.supplier OR m.quantity<>s.quantity
                        OR s.unit_price_cents<=0 OR nullif(trim(s.basis),'') IS NULL
                        OR (q.source_ref IS NOT NULL AND q.source_ref<>('engineering-payable:'||s.project_id||':'||s.id))
                        OR EXISTS(SELECT 1 FROM fr_eng_supply other WHERE other.payable_id=q.id AND other.company_id=q.company_id AND other.id<>s.id)
                        THEN '应付不符'
                      WHEN pay.pending>0 OR pay.paid>q.total_cents OR pay.paid<0 THEN '付款待核'
                      WHEN mv.unsettled THEN '退料待核'
                      WHEN round(m.quantity*s.unit_price_cents)+s.freight_cents-mv.settled_reduction<>q.total_cents THEN '应付不符'
                      WHEN a.defective THEN '待质检'
                      WHEN a.received>m.quantity THEN '超收待核'
                      WHEN a.received<m.quantity THEN '待收齐'
                      WHEN pay.paid<q.total_cents THEN '待付款'
                      ELSE '账实相符' END AS result
          FROM fr_eng_supply s
          JOIN fr_eng_material m ON m.id=s.material_id AND m.project_id=s.project_id AND m.company_id=s.company_id
          JOIN fr_eng_project p ON p.id=s.project_id AND p.company_id=s.company_id
          LEFT JOIN fr_fin_payable q ON q.id=s.payable_id AND q.project_id=p.id AND q.company_id=s.company_id AND NOT q.deleted
          CROSS JOIN LATERAL (
            SELECT coalesce(sum(actual_quantity) FILTER(WHERE ok),0) received,coalesce(bool_or(NOT ok),false) defective,
                   md5(string_agg(proof,',' ORDER BY id)) arrivals
            FROM (SELECT r.id,r.actual_quantity,to_jsonb(r)::text proof,
                     (coalesce(r.quality,'')='OK' OR strpos(coalesce(r.quality_resolution::text,''),'"更换后合格"')>0) ok
                  FROM fr_eng_supply_receipt r WHERE r.supply_id=s.id AND r.company_id=s.company_id AND r.project_id=p.id
                    AND actual_quantity IS NOT NULL) receipts
          ) a
          CROSS JOIN LATERAL (
            SELECT coalesce(sum(v.quantity),0) returned,md5(string_agg(to_jsonb(v)::text,',' ORDER BY v.id)) movements,
                   coalesce(bool_or(k.unsettled),false) unsettled,
                   coalesce(sum(settled.settled_cents) FILTER(WHERE NOT k.unsettled AND settled.outcome IN ('ADJUSTMENT','REFUND')),0) settled_reduction
            FROM fr_eng_material_movement v
            CROSS JOIN LATERAL (SELECT
            """ + MaterialReturnResolutionSql.PENDING + """
              AS unsettled) k
            LEFT JOIN LATERAL (SELECT r.outcome,r.settled_cents FROM fr_fin_material_return_resolution r
                WHERE r.company_id=v.company_id AND r.movement_id=v.id ORDER BY r.version DESC LIMIT 1) settled ON NOT k.unsettled
            WHERE v.company_id=s.company_id AND v.project_id=p.id AND v.material_id=m.id AND v.kind='RETURN'
          ) mv
          CROSS JOIN LATERAL (
            SELECT coalesce(sum(t.amount_cents-greatest(coalesce(t.pending_link_cents,0),ref.amount)),0) paid,
                   coalesce(sum(greatest(coalesce(t.pending_link_cents,0)-ref.amount,0)),0) pending,
                   md5(string_agg(to_jsonb(t)::text||coalesce(ref.proof,''),',' ORDER BY t.id)) transfers
            FROM fr_fin_payment t CROSS JOIN LATERAL (
               SELECT coalesce(sum(f.amount_cents),0) amount,md5(string_agg(to_jsonb(f)::text,',' ORDER BY f.id)) proof
               FROM fr_fin_refund f WHERE f.payment_id=t.id AND f.company_id=t.company_id AND f.status='已核实'
               AND NOT f.deleted AND f.replaced_by_id IS NULL
            ) ref WHERE t.payable_id=q.id AND t.company_id=q.company_id AND t.status='已核实' AND NOT t.deleted
          ) pay
          WHERE s.company_id=? AND s.payer='STORE' AND (?::bigint IS NULL OR s.id=?)
            AND (s.payable_id IS NOT NULL OR (s.status<>'CANCELLED' AND m.status<>'CANCELLED'))
            AND strpos(lower(concat_ws(' ',p.name,m.name,m.spec,s.supplier)),lower(?))>0
        ), snapshot AS (
          SELECT facts.*,md5(to_jsonb(facts)::text) AS snapshot FROM facts
        ), queue AS (
          SELECT x.*,coalesce(last.revision,0) AS revision,last.note AS "lastNote",last.actor_id::text AS "lastActor",
                 CASE WHEN result IN ('待补价','待重核价') THEN 'PRICE'
                      WHEN result IN ('待收齐','待付款') THEN 'OPEN'
                      WHEN result<>'账实相符' THEN 'DIFF'
                      WHEN last.snapshot_id IS DISTINCT FROM x.snapshot THEN 'MATCH'
                      WHEN last.action='APPROVE' THEN 'DONE'
                      WHEN last.action='SUBMIT' THEN 'REVIEW' ELSE 'RETURNED' END AS state
          FROM snapshot x LEFT JOIN LATERAL (
            SELECT * FROM fr_fin_purchase_check c WHERE c.company_id=? AND c.supply_id=x."supplyId"::bigint ORDER BY revision DESC LIMIT 1
          ) last ON true
        )
        SELECT *,count(*) OVER() AS count FROM queue
        WHERE (?='ALL' OR state=? OR (?='TODO' AND state<>'DONE'))
        ORDER BY (state='DONE'),"supplyId"::bigint DESC LIMIT 25 OFFSET ?
        """;
    private List<Map<String,Object>> rows(PostSnapshot post,Long id,String query,String state,int page) {
        return jdbc.queryForList(SQL,post.orgId(),id,id,query,post.orgId(),state,state,state,(page-1)*25);
    }
    private Map<String,Object> row(PostSnapshot post,long id) {
        return rows(post,id,"","ALL",1).stream().findFirst().orElseThrow(()->invalid("供应明细不存在或已变更"));
    }
    private static ServiceException invalid(String reason){return new ServiceException(400,reason);}
    private boolean canReview(PostSnapshot post,Map<String,Object> line) {
        String user=Long.toString(post.userId());
        return "REVIEW".equals(line.get("state")) && Set.of("finance-lead","boss").contains(post.roleCode())
                && !user.equals(line.get("lastActor")) && !user.equals(line.get("buyerId"))
                && !Boolean.TRUE.equals(jdbc.queryForObject("""
                     SELECT EXISTS(SELECT 1 FROM fr_fin_payment WHERE company_id=? AND payable_id=? AND operator_user_id=?
                              AND status='已核实' AND NOT deleted)
                     """,Boolean.class,post.orgId(),Long.valueOf(line.get("payableId").toString()),post.userId()));
    }

    @Transactional(readOnly=true)
    public Map<String,Object> list(PostSnapshot post,String query,String state,int page) {
        access.require(post,false);
        if(page<1||page>100000||query.length()>80)throw invalid("请检查查询条件");
        var items=rows(post,null,query.trim(),state,page);
        boolean write=FinProjectAccountingAccess.canConfirm(post);
        for(var line:items) {
            line.put("canReview",canReview(post,line));
            line.put("canSubmit",write&&Set.of("MATCH","RETURNED").contains(line.get("state")));
            line.put("canPay",write&&"OPEN".equals(line.get("state"))&&Long.parseLong(line.get("balanceCents").toString())>0);
        }
        access.require(post,false);
        return Map.of("rows",items,"count",items.isEmpty()?0:items.get(0).get("count"),"canWrite",write,"page",page);
    }

    private Map<String,Object> lock(PostSnapshot post,long id,String expected) {
        // Same project / supply / payable order as quantity correction and registration.
        var projects=jdbc.queryForList("""
            SELECT p.id FROM fr_eng_project p JOIN fr_eng_supply s ON s.project_id=p.id AND s.company_id=p.company_id
            WHERE s.company_id=? AND s.id=? FOR UPDATE OF p
            """,Long.class,post.orgId(),id);
        if(projects.isEmpty())throw invalid("找不到本公司的供货记录");
        jdbc.queryForList("SELECT id FROM fr_eng_supply WHERE company_id=? AND id=? FOR UPDATE",post.orgId(),id);
        jdbc.queryForList("SELECT id FROM fr_fin_payable WHERE company_id=? AND id=(SELECT payable_id FROM fr_eng_supply WHERE id=?) FOR UPDATE",post.orgId(),id);
        var line=row(post,id);
        if(!line.get("snapshot").equals(expected))throw new ServiceException(409,"采购、收货或付款已变化，请刷新核对");
        return line;
    }

    @Transactional
    public void check(PostSnapshot post,long id,Check cmd) {
        access.require(post,false);
        if(cmd==null||cmd.note()==null||cmd.note().isBlank()||cmd.note().length()>500)throw invalid("请填写核对依据");
        var line=lock(post,id,cmd.snapshot());
        boolean submit="SUBMIT".equals(cmd.action());
        long rev=((Number)line.get("revision")).longValue();
        if(rev!=cmd.revision())throw new ServiceException(409,"对账进度已变化，请刷新");
        if(submit) {
            access.require(post,true);
            if(!Set.of("MATCH","RETURNED").contains(line.get("state")))throw invalid("请先处理数量或金额差异");
        } else if(!("APPROVE".equals(cmd.action())||"RETURN".equals(cmd.action()))||!canReview(post,line))
            throw new ServiceException(403,"请由经办人以外的财务负责人或老板复核");
        jdbc.update("""
            INSERT INTO fr_fin_purchase_check(company_id,supply_id,snapshot_id,action,actor_id,post_id,note,revision,facts)
            VALUES(?,?,?,?,?,?,?,?,?::jsonb)
            """,post.orgId(),id,cmd.snapshot(),cmd.action(),post.userId(),post.postId(),cmd.note().trim(),rev+1,JsonUtils.toJsonString(line));
        access.require(post,submit);
    }

    public record BatchRequest(String operation,Transfer transfer) {}
    @Transactional
    public Map<String,Object> allocate(PostSnapshot post,Transfer cmd,String key) {
        access.require(post,true);
        key=commands.requireIdempotencyKey(key);
        if(cmd==null||cmd.lines()==null||cmd.lines().size()<2||cmd.lines().size()>20||cmd.lines().stream().anyMatch(Objects::isNull)
                ||cmd.account()==null||cmd.account().isBlank()||cmd.account().length()>80||cmd.date()==null
                ||cmd.voucherFileId()!=null&&cmd.voucherFileId()<=0
                ||cmd.transactionNo()==null||cmd.transactionNo().isBlank()||cmd.transactionNo().length()>100||cmd.totalCents()<=0)
            throw invalid("请核对同项目、同供应商的分配明细、付款账户及真实银行流水");
        var payload=new BatchRequest("purchase-transfer",cmd);
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,post.orgId()+":purchase-transfer:"+key);
        var replay=commands.replayed(post,key,payload);
        if(replay.isPresent()){
            if(!Objects.equals(replay.get().getActorPostId(),post.postId()))throw invalid("请用原工作身份核实");
            return Map.of("batchId",replay.get().getAggregateId().toString());
        }
        var lines=cmd.lines().stream().sorted(Comparator.comparingLong(Allocation::supplyId)).toList();
        if(lines.stream().map(Allocation::supplyId).distinct().count()!=lines.size())throw invalid("同一供应事项不能重复分配");
        var targets=new ArrayList<Long>();
        long total=0;
        String project=null,supplier=null;
        for(var part:lines) {
            var line=lock(post,part.supplyId(),part.snapshot());
            if(!"OPEN".equals(line.get("state"))||part.amountCents()<=0||part.amountCents()>10000000000L
                    ||part.amountCents()>Long.parseLong((String)line.get("balanceCents")))throw invalid("分配金额超过原单可付余额或存在未核异常");
            if(project==null){project=(String)line.get("projectId");supplier=(String)line.get("supplier");}
            if(!project.equals(line.get("projectId"))||supplier==null||!supplier.equals(line.get("supplier")))
                throw invalid("仅支持同一项目、同一供应商的合并付款");
            total+=part.amountCents();
            targets.add(Long.valueOf((String)line.get("payableId")));
        }
        if(total!=cmd.totalCents())throw invalid("分配合计与银行实付不一致");
        long batch=IdWorker.getId();
        for(int i=0;i<lines.size();i++) {
            var part=lines.get(i);
            // The bank identity is claimed once. Every split points to that same immutable reference.
            long payment=payments.register(post,"purchase-"+batch+"-"+i,new FinPaymentService.PaymentCommand(
                targets.get(i),part.amountCents(),cmd.date(),i==0?cmd.transactionNo().trim():null,cmd.voucherFileId(),"COMPANY",null,null,cmd.account().trim()));
            if(!Boolean.TRUE.equals(jdbc.queryForObject("""
               SELECT EXISTS(SELECT 1 FROM fr_fin_payment WHERE id=? AND company_id=? AND payable_id=? AND amount_cents=?
                 AND coalesce(pending_link_cents,0)=0 AND status='已核实' AND NOT deleted)
               """,Boolean.class,payment,post.orgId(),targets.get(i),part.amountCents())))throw invalid("应付余额发生变化，请核对原单");
            jdbc.update("""
                INSERT INTO fr_fin_purchase_allocation(company_id,batch_id,supply_id,payment_id,transaction_no,amount_cents,total_cents)
                VALUES(?,?,?,?,?,?,?)
                """,post.orgId(),batch,part.supplyId(),payment,cmd.transactionNo().trim(),part.amountCents(),total);
        }
        commands.record(post,"fin-purchase-transfer",batch,1,"purchase-allocate",payload,key);
        access.require(post,true);
        return Map.of("batchId",Long.toString(batch));
    }

    @Transactional(readOnly=true)
    public Map<String,Object> history(PostSnapshot post,long id) {
        access.require(post,false);
        var line=row(post,id);
        var checks=jdbc.queryForList("""
          SELECT action,note,revision,actor_id::text AS "actorId",to_char(create_time AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS time
          FROM fr_fin_purchase_check WHERE company_id=? AND supply_id=? ORDER BY revision DESC
          """,post.orgId(),id);
        var entries=jdbc.queryForList("""
          SELECT m.id::text,m.amount_cents::text AS amount, m.status, m.pay_date::text AS date,
                 coalesce(a.transaction_no,m.transaction_no) AS txn,a.total_cents::text AS "batchTotal",
                 coalesce((SELECT sum(r.amount_cents) FROM fr_fin_refund r WHERE r.payment_id=m.id AND r.company_id=m.company_id
                         AND r.status='已核实' AND NOT r.deleted AND r.replaced_by_id IS NULL),0)::text AS refunded
          FROM fr_fin_payment m LEFT JOIN fr_fin_purchase_allocation a ON a.payment_id=m.id AND a.company_id=m.company_id
          WHERE m.company_id=? AND m.project_id=? AND m.payable_id=? AND NOT m.deleted ORDER BY m.pay_date DESC,m.id DESC
          """,post.orgId(),Long.valueOf((String)line.get("projectId")),line.get("payableId")==null?null:Long.valueOf((String)line.get("payableId")));
        access.require(post,false);
        return Map.of("checks",checks,"entries",entries);
    }
}
