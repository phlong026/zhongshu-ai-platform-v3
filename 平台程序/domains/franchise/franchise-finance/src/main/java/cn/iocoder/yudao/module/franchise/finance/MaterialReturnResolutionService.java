package cn.iocoder.yudao.module.franchise.finance;

import cn.hutool.crypto.digest.DigestUtil;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommandKeys;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT;
import static cn.iocoder.yudao.module.franchise.finance.MaterialReturnResolutionSql.ELIGIBLE;
import static cn.iocoder.yudao.module.franchise.finance.MaterialReturnResolutionSql.PENDING;
import static cn.iocoder.yudao.module.franchise.finance.MaterialReturnResolutionSql.SOURCE;

/** Confirms or reopens a physical return using existing evidence only. Does not mutate cash, purchasing or payable facts. */
@Service
public class MaterialReturnResolutionService {
    private final JdbcTemplate jdbc;
    private final FinProjectAccountingAccess access;
    private final FranchiseCommands commands;
    private final SystemDirectory permissions;

    public MaterialReturnResolutionService(JdbcTemplate jdbc, FinProjectAccountingAccess access, FranchiseCommands commands,
                                            SystemDirectory permissions) {
        this.jdbc=jdbc;
        this.access=access;
        this.commands=commands;
        this.permissions=permissions;
    }

    private static final String AGGREGATE = "fin-material-return";

    private record Source(long movement, long project, String projectName, String materialName, String quantity, String unit,
                          Long supply, String supplier, Long payable, Long total, boolean eligible, boolean pending) {}
    private record Term(long version, long amount, String kind, LocalDate effectiveDate) {}
    private record Payment(long id, long amount, long unlinked, String funding) {}
    private record Refund(long id, long payment, long amount, LocalDate date, String txnTail, String funding, Long ownerMovement) {}
    private record Adjustment(long version, long after, long reduction) {}
    private record Basis(Source src, long version, List<Payment> payments, List<Term> terms, List<Refund> refunds,
                         long paid, long unlinked, Adjustment adjustment, boolean partialOffsetProven, String token) {
        boolean sane() { return src.eligible && paid>=0 && paid<=src.total && unlinked==0
                && payments.stream().allMatch(p->"COMPANY".equals(p.funding))
                && refunds.stream().allMatch(f->"COMPANY".equals(f.funding)); }
        boolean none() { return sane() && adjustment==null && refunds.stream().allMatch(f->f.ownerMovement!=null); }
        boolean adjustmentOnly() {
            return sane() && adjustment!=null && (payments.isEmpty() || partialOffsetProven
                    && refunds.stream().allMatch(f->f.ownerMovement!=null && f.ownerMovement!=src.movement));
        }
        long supplementRemaining() { return sane() && src.pending ? src.total-paid : 0; }
        List<Refund> availableRefunds() {
            if (!sane() || adjustment==null) return List.of();
            List<Refund> unresolved=refunds.stream().filter(f->f.ownerMovement==null || f.ownerMovement==src.movement).toList();
            return unresolved.size()==1 && unresolved.get(0).amount==adjustment.reduction?unresolved:List.of();
        }
    }

    public record Confirmation(String snapshot, Long expectedVersion, String outcome, Long refundId,
                               Boolean wholeReturnConfirmed, String reason) {}
    private record Intent(String movementId, Confirmation decision) {}
    public record Reopen(String snapshot, Long expectedVersion, String reason) {}
    public record RefundOption(String refundId, String paymentId, long amountCents, LocalDate date, String txnTail) {}
    public record Detail(String movementId, String projectId, String projectName, String materialName, String quantity, String unit,
                         String supplier, String payableId, Long payableCents, long paidCents,
                         long version, String snapshot, String state, boolean canConfirmNone, boolean canConfirmAdjustment,
                         Long reductionCents, boolean canReopen, boolean canSupplementPayment, Long supplementRemainingCents,
                         List<RefundOption> refundOptions,
                         List<Map<String,Object>> history) {}
    public record Result(String movementId, long version) {}
    public record Summary(String movementId, String materialName, String quantity, String unit, boolean pending) {}
    public record ReturnPage(List<Summary> items, boolean more) {}

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public ReturnPage forSupply(PostSnapshot post,long supply,int page) {
        access.require(post,false);
        if (page<1 || page>10000) throw invalid("退料分页参数无效");
        var rows=jdbc.query("""
            SELECT v.id,m.name AS material_name,v.quantity::text AS quantity,m.unit,
            """ + PENDING + " AS pending " + SOURCE + """
            WHERE v.company_id=? AND s.id=? AND v.kind='RETURN' AND v.settlement_status='PENDING_SETTLE'
            ORDER BY v.create_time DESC,v.id DESC LIMIT 26 OFFSET ?
            """,(r,i)->new Summary(id(r.getLong("id")),r.getString("material_name"),r.getString("quantity"),
                r.getString("unit"),r.getBoolean("pending")),post.orgId(),supply,(page-1)*25);
        return new ReturnPage(List.copyOf(rows.subList(0,Math.min(rows.size(),25))),rows.size()>25);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Detail detail(PostSnapshot post, long movement) {
        access.require(post,false);
        Basis b=basis(post.orgId(),movement);
        Source o=b.src;
        boolean write=canConfirm(post);
        boolean usable=write && o.eligible && o.pending;
        String state=!o.eligible?"SOURCE_UNVERIFIED":o.pending?"PENDING_SETTLE":"SETTLED";
        var history=jdbc.queryForList("""
            SELECT version,outcome,settled_cents AS "settledCents",refund_id::text AS "refundId",
                   terms_version AS "termsVersion",reason,actor_user_id::text AS "actorId",created_at AS "recordedAt"
            FROM fr_fin_material_return_resolution WHERE company_id=? AND movement_id=?
            ORDER BY version DESC LIMIT 20
            """,post.orgId(),movement);
        var refunds=usable?b.availableRefunds().stream().map(f->new RefundOption(id(f.id),id(f.payment),f.amount,f.date,f.txnTail)).toList()
                :List.<RefundOption>of();
        long supplementRemaining=usable?b.supplementRemaining():0;
        return new Detail(id(o.movement),id(o.project),o.projectName,o.materialName,o.quantity,o.unit,o.supplier,id(o.payable),
                o.total,b.paid,b.version,b.token,state,usable&&b.none(),usable&&b.adjustmentOnly(),
                b.adjustment==null?null:b.adjustment.reduction,write&&o.eligible&&!o.pending,
                supplementRemaining>0,supplementRemaining>0?supplementRemaining:null,refunds,history);
    }

    void requireSupplementPermission(PostSnapshot post) {
        access.require(post,true);
        if (!canConfirm(post)) throw new ServiceException(403,"当前岗位不能登记实际付款");
    }

    /** The caller holds the original project, supply and payable; confirmation/refund writers share those locks. */
    @Transactional(propagation=org.springframework.transaction.annotation.Propagation.MANDATORY)
    public void verifyPaymentSupplement(PostSnapshot post,long payable,long amount,FinPaymentService.MaterialReturnSupplement intent) {
        requireSupplementPermission(post);
        Basis b=basis(post.orgId(),intent.movementId());
        if (!b.src.eligible || !b.src.pending || !Objects.equals(b.src.payable,payable)
                || b.version!=intent.expectedVersion() || !b.token.equals(intent.snapshot())) {
            throw exception(STATE_VERSION_CONFLICT);
        }
        if (amount<=0 || amount>b.supplementRemaining()) {
            throw exception(cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.PAYMENT_EXCEED_PAYABLE);
        }
    }

    @Transactional
    public Result confirm(PostSnapshot post, long movement, String key, Confirmation cmd) {
        if (cmd==null || !Boolean.TRUE.equals(cmd.wholeReturnConfirmed) || cmd.outcome==null
                || !List.of("NONE","ADJUSTMENT","REFUND").contains(cmd.outcome)
                || ("REFUND".equals(cmd.outcome)!=(cmd.refundId!=null))) throw invalid("请选择有证据的退料结算结果");
        return record(post,movement,key,cmd);
    }

    @Transactional
    public Result reopen(PostSnapshot post, long movement, String key, Reopen cmd) {
        if (cmd==null) throw invalid("请填写重新核实原因");
        return record(post,movement,key,new Confirmation(cmd.snapshot,cmd.expectedVersion,"REOPEN",null,null,cmd.reason));
    }

    private Result record(PostSnapshot post, long movement, String key, Confirmation cmd) {
        requireConfirm(post);
        key=commands.requireIdempotencyKey(key);
        if (cmd.reason==null || cmd.reason.isBlank() || cmd.reason.trim().length()>300)
            throw invalid("请填写处理依据（不超过300字）");
        long lock=FranchiseCommandKeys.lockKey(new FranchiseCommandKeys.PostKeyScope("franchise",post.userId()),key);
        jdbc.queryForObject("SELECT 1 FROM (SELECT pg_advisory_xact_lock(?)) s",Integer.class,lock);
        String action="REOPEN".equals(cmd.outcome)?"fin-material-return-reopen":"fin-material-return-confirm";
        var input=new Intent(id(movement),cmd);
        var replayed=commands.replayed(post,key,input);
        if (replayed.isPresent()) {
            var event=replayed.get();
            if (!action.equals(event.getCommand()) || !AGGREGATE.equals(event.getAggregateType()))
                throw exception(STATE_VERSION_CONFLICT);
            return new Result(id(movement),event.getRevision());
        }

        long org=post.orgId();
        Source before=source(org,movement);
        if (!before.eligible) throw invalid("原供应或应付无法唯一核对，暂不结案");
        // Align with engineering's project→supply and finance's payable→payment/refund lock order.
        requireLock("SELECT id FROM fr_eng_project WHERE company_id=? AND id=? FOR UPDATE",org,before.project);
        requireLock("SELECT id FROM fr_eng_supply WHERE company_id=? AND id=? FOR UPDATE",org,before.supply);
        requireLock("SELECT id FROM fr_fin_payable WHERE company_id=? AND id=? FOR UPDATE",org,before.payable);
        requireLock("SELECT id FROM fr_eng_material_movement WHERE company_id=? AND id=? FOR UPDATE",org,movement);
        Basis b=basis(org,movement);
        requireConfirm(post);
        if (!b.src.eligible || !Objects.equals(before.supply,b.src.supply) || !Objects.equals(before.payable,b.src.payable)
                || !Objects.equals(cmd.expectedVersion,b.version) || !Objects.equals(cmd.snapshot,b.token)
                || ("REOPEN".equals(cmd.outcome)==b.src.pending)) throw exception(STATE_VERSION_CONFLICT);

        Adjustment selected=null;
        long cents=0;
        switch (cmd.outcome) {
            case "REOPEN" -> { /* Only append the decision to reopen; keep historical evidence claims. */ }
            case "NONE" -> {
                if (!b.none()) throw invalid("仍有未核清的退款或余额，不能选择无账务变化");
            }
            case "ADJUSTMENT" -> {
                if (!b.adjustmentOnly()) throw invalid("不能证明整笔退料仅冲减同一原应付的未付余额");
                selected=b.adjustment;
                cents=selected.reduction;
            }
            case "REFUND" -> {
                if (b.availableRefunds().stream().noneMatch(f->Objects.equals(cmd.refundId,f.id)))
                    throw invalid("请选择同一原付款的有效支出退回，并与已入账的应付调减逐分核对");
                selected=b.adjustment;
                cents=selected.reduction;
            }
            default -> throw invalid("未知结算结果");
        }
        if (selected!=null) claim(org,movement,"TERM",b.src.payable,selected.version);
        if (cmd.refundId!=null) claim(org,movement,"REFUND",cmd.refundId,0);
        long version=b.version+1;
        jdbc.update("""
            INSERT INTO fr_fin_material_return_resolution
              (company_id,movement_id,version,supply_id,payable_id,outcome,settled_cents,terms_version,
               terms_total_cents,refund_id,basis_snapshot,reason,actor_user_id,actor_post_id)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,org,movement,version,b.src.supply,b.src.payable,cmd.outcome,cents,selected==null?null:selected.version,
                selected==null?null:selected.after,cmd.refundId,b.token,cmd.reason.trim(),post.userId(),post.postId());
        commands.record(post,AGGREGATE,movement,version,action,input,key);
        return new Result(id(movement),version);
    }

    private boolean canConfirm(PostSnapshot post) {
        return FinProjectAccountingAccess.canConfirm(post)
                && permissions.roleHasPermission(post.roleCode(),FinPermissions.REGISTER);
    }

    private void requireConfirm(PostSnapshot post) {
        access.require(post,true);
        if (!canConfirm(post)) throw new ServiceException(403,"当前岗位只能查看退料，不能确认结算");
    }

    private void requireLock(String sql, long org, long id) {
        if (jdbc.queryForList(sql,org,id).isEmpty()) throw exception(STATE_VERSION_CONFLICT);
    }

    private void claim(long org, long movement, String kind, long source, long version) {
        jdbc.update("""
            INSERT INTO fr_fin_material_return_claim(company_id,evidence_kind,source_id,source_version,movement_id)
              VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING
            """,org,kind,source,version,movement);
        Long owner=jdbc.queryForObject("""
            SELECT movement_id FROM fr_fin_material_return_claim
            WHERE company_id=? AND evidence_kind=? AND source_id=? AND source_version=?
            """,Long.class,org,kind,source,version);
        if (!Objects.equals(owner,movement)) throw invalid("该退款或调减已用于另一条退料，不能重复结案");
    }

    private Source source(long org, long movement) {
        var rows=jdbc.query("""
            SELECT v.id AS movement_id,p.id AS project_id,p.name AS project_name,m.name AS material_name,
                   v.quantity::text AS quantity,m.unit,s.id AS supply_id,s.supplier,q.id AS payable_id,q.total_cents,
            """ + "COALESCE(" + ELIGIBLE + ",false) AS eligible," + PENDING + " AS pending " + SOURCE + """
            WHERE v.company_id=? AND v.id=? AND v.kind='RETURN' AND v.settlement_status='PENDING_SETTLE'
            """,(r,i)->new Source(r.getLong("movement_id"),r.getLong("project_id"),r.getString("project_name"),
                r.getString("material_name"),r.getString("quantity"),r.getString("unit"),r.getObject("supply_id",Long.class),
                r.getString("supplier"),r.getObject("payable_id",Long.class),r.getObject("total_cents",Long.class),
                r.getBoolean("eligible"),r.getBoolean("pending")),org,movement);
        if (rows.size()!=1) throw new ServiceException(404,"未找到本公司的退料原单");
        return rows.get(0);
    }

    private Basis basis(long org, long movement) {
        Source src=source(org,movement);
        long version=Objects.requireNonNull(jdbc.queryForObject("""
            SELECT COALESCE(max(version),0) FROM fr_fin_material_return_resolution WHERE company_id=? AND movement_id=?
            """,Long.class,org,movement));
        if (!src.eligible) return new Basis(src,version,List.of(),List.of(),List.of(),0,0,null,false,"");
        var terms=jdbc.query("""
            SELECT version,total_cents,kind,effective_date FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=?
            ORDER BY effective_date DESC,(kind='ADJUST') DESC,version DESC
            """,(r,i)->new Term(r.getLong("version"),r.getLong("total_cents"),r.getString("kind"),
                r.getObject("effective_date",LocalDate.class)),org,src.payable);
        var payments=jdbc.query("""
            SELECT id,amount_cents,COALESCE(pending_link_cents,0) AS unlinked,COALESCE(funding_type,'COMPANY') AS funding
            FROM fr_fin_payment WHERE company_id=? AND payable_id=? AND status='已核实' AND NOT deleted ORDER BY id
            """,(r,i)->new Payment(r.getLong("id"),r.getLong("amount_cents"),r.getLong("unlinked"),r.getString("funding")),org,src.payable);
        var refunds=jdbc.query("""
            SELECT f.id,f.payment_id,f.amount_cents,f.date,right(f.transaction_no,8) AS txn_tail,COALESCE(f.funding_type,'COMPANY') AS funding,c.movement_id
            FROM fr_fin_refund f JOIN fr_fin_payment p ON p.id=f.payment_id AND p.company_id=f.company_id
            LEFT JOIN fr_fin_material_return_claim c ON c.company_id=f.company_id AND c.evidence_kind='REFUND'
              AND c.source_id=f.id AND c.source_version=0
            WHERE f.company_id=? AND p.payable_id=? AND p.status='已核实' AND NOT p.deleted
              AND f.refund_direction='expense' AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
            ORDER BY f.id
            """,(r,i)->new Refund(r.getLong("id"),r.getLong("payment_id"),r.getLong("amount_cents"),
                r.getObject("date",LocalDate.class),r.getString("txn_tail"),r.getString("funding"),r.getObject("movement_id",Long.class)),org,src.payable);

        var amountByPayment=refunds.stream().collect(java.util.stream.Collectors.groupingBy(Refund::payment,
                java.util.stream.Collectors.summingLong(Refund::amount)));
        long paid=0,unlinked=0;
        for (Payment p:payments) {
            long returned=amountByPayment.getOrDefault(p.id,0L);
            paid+=p.amount-Math.max(p.unlinked,returned);
            unlinked+=Math.max(0,p.unlinked-returned);
        }
        Adjustment a=adjustment(org,src,terms);
        boolean partialOffset=!payments.isEmpty() && a!=null && exactReturnOffset(org,src,a);
        String token=DigestUtil.sha256Hex(JsonUtils.toJsonString(List.of(src,version,terms,payments,refunds,a==null?"":a,partialOffset)));
        return new Basis(src,version,payments,terms,refunds,paid,unlinked,a,partialOffset,token);
    }

    // Without a cash refund, a partially paid purchase needs an identifiable return of this value.
    private boolean exactReturnOffset(long org, Source src, Adjustment a) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
            SELECT EXISTS (SELECT 1 FROM fr_eng_supply s
              JOIN fr_fin_payable q ON q.company_id=s.company_id AND q.id=s.payable_id
              JOIN fr_eng_material m ON m.id=s.material_id AND m.project_id=s.project_id AND m.company_id=s.company_id
              JOIN fr_eng_material_movement r ON r.company_id=s.company_id AND r.project_id=s.project_id AND r.material_id=s.material_id
              JOIN fr_fin_payable_terms t ON t.company_id=q.company_id AND t.payable_id=q.id AND t.version=?
              CROSS JOIN LATERAL (
                SELECT bool_or(k.pending AND round(v.quantity*s.unit_price_cents)=?) competing,
                       coalesce(sum(last.settled_cents) FILTER (WHERE NOT k.pending AND last.outcome IN ('REFUND','ADJUSTMENT')),0) settled
                FROM fr_eng_material_movement v
                CROSS JOIN LATERAL (SELECT
            """ + PENDING + """
                    AS pending) k
                LEFT JOIN LATERAL (SELECT x.settled_cents,x.outcome FROM fr_fin_material_return_resolution x
                    WHERE x.company_id=v.company_id AND x.movement_id=v.id ORDER BY x.version DESC LIMIT 1) last ON NOT k.pending
                WHERE v.company_id=r.company_id AND v.project_id=r.project_id AND v.material_id=r.material_id
                  AND v.id<>r.id AND v.kind='RETURN' AND v.settlement_status='PENDING_SETTLE'
              ) other
              WHERE s.company_id=? AND s.id=? AND q.id=? AND r.id=? AND t.created_at>=r.create_time
                AND nullif(btrim(s.supplier),'')=q.recipient AND s.terms_at IS NOT NULL AND nullif(btrim(s.basis),'') IS NOT NULL
                AND s.unit_price_cents>0 AND r.quantity>0 AND round(r.quantity*s.unit_price_cents)=?
                AND NOT coalesce(other.competing,false) AND m.quantity=s.quantity
                AND round(m.quantity*s.unit_price_cents)+s.freight_cents-other.settled=q.total_cents+?)
            """,Boolean.class,a.version,a.reduction,org,src.supply,src.payable,src.movement,a.reduction,a.reduction));
    }

    private Adjustment adjustment(long org, Source src, List<Term> terms) {
        if (terms.size()<2) return null;
        Term current=terms.get(0);
        if (!"ADJUST".equals(current.kind) || current.amount!=src.total || current.version<=0) return null;
        // Terms already follow effective business order: a later CORRECT restates the original basis.
        Term before=terms.get(1);
        if ("LEGACY".equals(before.kind) || before.amount<=current.amount) return null;
        List<Long> occupied=jdbc.queryForList("""
            SELECT movement_id FROM fr_fin_material_return_claim
            WHERE company_id=? AND evidence_kind='TERM' AND source_id=? AND source_version=?
            """,Long.class,org,src.payable,current.version);
        if (!occupied.isEmpty() && !Objects.equals(occupied.get(0),src.movement)) return null;
        return new Adjustment(current.version,current.amount,before.amount-current.amount);
    }

    private static String id(Long id) { return id==null?null:id.toString(); }
    private static ServiceException invalid(String message) { return new ServiceException(400,message); }
}
