package cn.iocoder.yudao.module.franchise.performance.content;

import cn.hutool.crypto.digest.DigestUtil;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.api.AssetAccessPort;
import cn.iocoder.yudao.module.franchise.api.PerformancePayablePort;
import cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.franchise.performance.PerformancePermissions;
import cn.iocoder.yudao.module.franchise.performance.content.ContractCommissionFacts.Contract;
import cn.iocoder.yudao.module.franchise.performance.content.ContractCommissionFacts.Receipt;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoProvider;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.*;
import java.util.stream.Collectors;

/** The same projection drives the boss view, finance tasks, release confirmation and payment guard. */
@Service
public class ContractCommissionService implements TodoProvider {
    private static final ZoneId SHANGHAI=ZoneId.of("Asia/Shanghai");
    private final Clock clock;
    private final JdbcTemplate jdbc;
    private final FranchiseCommands commands;
    private final PerformancePayablePort payables;
    private final CurrentPost current;
    private final SystemDirectory directory;
    private final AssetAccessPort assets;
    private final StoreServiceAccountPort accounts;

    @Autowired
    public ContractCommissionService(JdbcTemplate jdbc, FranchiseCommands commands, PerformancePayablePort payables,
                                     CurrentPost current, SystemDirectory directory, AssetAccessPort assets,
                                     StoreServiceAccountPort accounts) {
        this(jdbc,commands,payables,current,directory,assets,accounts,Clock.systemUTC());
    }

    ContractCommissionService(JdbcTemplate jdbc, FranchiseCommands commands, PerformancePayablePort payables,
                              CurrentPost current, SystemDirectory directory, AssetAccessPort assets,
                              StoreServiceAccountPort accounts, Clock clock) {
        this.clock=clock;
        this.jdbc=jdbc;
        this.commands=commands;
        this.payables=payables;
        this.current=current;
        this.directory=directory;
        this.assets=assets;
        this.accounts=accounts;
    }

    public record ConfirmRule(String contractId, String family, String assigneeUserId, String rateBps,
                              String evidenceId, String note, String expected, boolean confirmed) {}
    public record ConfirmRelease(String ruleId, String expected, boolean confirmed, String factKey) {
        public ConfirmRelease(String ruleId,String expected,boolean confirmed) {this(ruleId,expected,confirmed,null);}
    }
    public record ConfirmReview(String ruleId, String expected, String evidenceId, String note, boolean confirmed, String factKey) {
        public ConfirmReview(String ruleId,String expected,String evidenceId,String note,boolean confirmed) {
            this(ruleId,expected,evidenceId,note,confirmed,null);
        }
    }
    private record LegacyReview(String ruleId,String expected,String evidenceId,String note,boolean confirmed) {}
    record Staff(String userId, String name, String family) {}
    private record Rule(String id, String contractId, String projectId, String family, String assigneeUserId,
                        String name, int rateBps, long signedCents, String termsHash, String evidenceId,
                        List<Receipt> checked, List<String> checkedReturns, String storeRateId) {
        boolean automatic() {return storeRateId!=null;}
        String displayId() {return automatic() ? "store:"+contractId+":"+family : id;}
    }
    private record Bill(String ruleId, int installment, String payableId, long amountCents, long paidCents,
                        long returnedCents, String adjustments, boolean valid, String factKey, String reviewedSignature) {}
    record Difference(String factKey,String label,String payableId,String receiptId,long confirmedCents,long effectiveCents,
                      long paidCents,String refundRefs,boolean reviewDue,String signature) {}
    private record State(Contract contract, Rule rule, List<Bill> bills, long total, long eligible, long released,
                         long next, boolean changed, String blocked, String expected, List<String> returns, List<StoreCommissionFacts.Claim> due, List<Difference> differences) {
        boolean independent() {return rule.automatic() && !engineering();}
        boolean overpaid() {return !rule.automatic() && released>eligible;}
        boolean held() {return changed || !blocked.isEmpty() || overpaid();}
        boolean holdBill(Bill bill) {return held() || differences.stream().anyMatch(d->d.payableId().equals(bill.payableId()));}
        boolean engineering() {return "ENGINEERING".equals(rule.family());}
        String title() {return engineering() ? "工程提成" : "业务提成";}
        String status() {
            if (!blocked.isEmpty()) return blocked;
            if (overpaid()) return "已核算超出当前可发金额，暂停付款";
            if (changed) return "原收付有变化，待财务核对";
            if (next>0 || !due.isEmpty()) return "待财务核算";
            if (!differences.isEmpty()) return "个别到账有提成差异，保留原应付";
            if (bills.stream().anyMatch(b -> b.paidCents()<b.amountCents())) return "待付款";
            if (rule.automatic() && !engineering() && contract.net(null)<contract.signedCents()) return "等待后续回款";
            if (released==total) return "已付清";
            if (!engineering()) return "等待后续回款";
            if (!contract.topped()) return "等待主体结构封顶";
            if (contract.toppingTerms().isEmpty()) return "封顶对应的合同期次待核实";
            if (!contract.toppingPaid()) return "等待封顶对应款项收齐";
            if (!contract.delivered()) return "等待工程交付";
            return "等待全部回款";
        }
    }
    private static String digest(Object value) {return DigestUtil.sha256Hex(JsonUtils.toJsonString(value));}
    private static ServiceException invalid(String message) {return new ServiceException(400,message);}
    private static ServiceException stale() {return new ServiceException(409,"提成依据或办理状态已变化，请刷新后核对原单");}
    private static ServiceException denied() {return new ServiceException(403,"当前工作身份不能办理这笔提成");}
    private static long id(String value) {
        try {
            long n=Long.parseLong(value);
            if (n>0 && Long.toString(n).equals(value)) return n;
        } catch (NumberFormatException ignored) { }
        throw invalid("请选择有效原单和人员，比例须为有效数字");
    }

    private boolean permitted(PostSnapshot post) {
        return FranchiseRoles.atStore(post) && (FranchiseRoles.isBoss(post) || FranchiseRoles.has(post,"finance"))
                && directory.roleHasPermission(post.roleCode(),PerformancePermissions.COMMISSION);
    }
    private void access(PostSnapshot post,boolean write) {
        Long tenant=TenantContextHolder.getTenantId();
        if (tenant==null || !Objects.equals(SecurityFrameworkUtils.getLoginUserId(),post.userId())
                || !permitted(post) || !post.equals(current.require())) throw denied();
        var active=jdbc.queryForList("""
            SELECT s.id FROM pf_staff_post s
            JOIN system_users u ON u.id=s.user_id AND u.tenant_id=? AND u.status=0 AND u.deleted=0
            JOIN system_dept d ON d.id=s.org_id AND d.tenant_id=u.tenant_id AND d.status=0 AND d.deleted=0
            JOIN pf_org_unit o ON o.dept_id=d.id AND o.org_id=d.id AND o.kind='ORG' AND o.org_type='store' AND o.status='ACTIVE'
            WHERE s.id=? AND s.org_id=? AND s.user_id=? AND s.role_code=? AND s.status='ACTIVE'
            """+(write?" FOR SHARE":""),Long.class,tenant,post.postId(),post.orgId(),post.userId(),post.roleCode());
        if (active.isEmpty()) throw denied();
    }
    private List<Staff> staff(long company,boolean lock) {
        return jdbc.query("""
            SELECT u.id,u.nickname,CASE WHEN s.role_code IN ('sales','sales-lead') THEN 'BUSINESS' ELSE 'ENGINEERING' END AS family
            FROM pf_staff_post s JOIN system_users u ON u.id=s.user_id
            WHERE s.org_id=? AND s.status='ACTIVE' AND s.role_code IN ('sales','sales-lead','engineer','project-manager')
              AND u.tenant_id=? AND u.status=0 AND u.deleted=0 AND NULLIF(btrim(u.nickname),'') IS NOT NULL
            ORDER BY u.nickname,u.id,s.id
            """+(lock?" FOR SHARE":""),(rs,i)->new Staff(rs.getString("id"),rs.getString("nickname"),rs.getString("family")),
                company,TenantContextHolder.getTenantId()).stream().distinct().toList();
    }
    private List<Rule> rules(long org,Long contractId) {
        return jdbc.query("""
            SELECT * FROM fr_perf_contract_rule WHERE company_id=? AND (?::bigint IS NULL OR contract_id=?)
            ORDER BY id DESC
            """,(rs,i)->new Rule(rs.getString("id"),rs.getString("contract_id"),rs.getString("project_id"),
                rs.getString("family"),rs.getString("assignee_user_id"),rs.getString("assignee_name"),
                rs.getInt("rate_bps"),rs.getLong("signed_cents"),rs.getString("terms_hash"),rs.getString("evidence_id"),
                JsonUtils.parseArray(rs.getString("checked_receipts"),Receipt.class),
                JsonUtils.parseArray(rs.getString("checked_returns"),String.class),rs.getString("store_rate_id")),org,contractId,contractId);
    }
    private Map<String,List<Bill>> bills(long org,Long contractId) {
        String sql="""
            SELECT b.rule_id,b.installment,b.payable_id,b.amount_cents,b.fact_key,b.review_signature,cash.paid_cents,cash.applied_return_cents,
              (SELECT string_agg(concat_ws(':',pm.id,pm.status,pm.deleted,ret.id,ret.amount_cents),',' ORDER BY pm.id,ret.id)
                FROM fr_fin_payment pm LEFT JOIN fr_fin_refund ret ON ret.company_id=pm.company_id AND ret.payment_id=pm.id
                  AND ret.refund_direction='expense' AND ret.status='已核实' AND ret.replaced_by_id IS NULL AND NOT ret.deleted
                WHERE pm.company_id=b.company_id AND pm.payable_id=b.payable_id
                  AND (pm.status<>'已核实' OR pm.deleted OR ret.id IS NOT NULL)) AS adjustments,
              q.stage='performance' AND q.source_type='performance' AND q.source_ref=concat_ws(':','perf-commission','contract',x.contract_id,x.family,x.assignee_user_id,b.installment,b.id)
              AND q.agreement_ref=q.source_ref AND q.total_cents=b.amount_cents AND q.recipient=x.assignee_name
              AND q.status IN ('进行中','已结清') AND NOT q.deleted
              AND (q.project_id IS NULL AND x.family='BUSINESS' OR EXISTS(
                  SELECT 1 FROM fr_eng_project p WHERE p.company_id=x.company_id AND p.id=q.project_id AND p.sale_contract_id=x.contract_id))
              AND cash.paid_cents BETWEEN 0 AND b.amount_cents AS valid
            FROM fr_perf_contract_release b JOIN fr_perf_contract_rule x ON x.id=b.rule_id AND x.company_id=b.company_id
            LEFT JOIN fr_fin_payable q ON q.id=b.payable_id AND q.company_id=b.company_id
            CROSS JOIN LATERAL (
            """+CommissionReleaseFacts.paymentTotals("pm.company_id=b.company_id AND pm.payable_id=b.payable_id")+"""
            ) cash WHERE b.company_id=? AND (?::bigint IS NULL OR x.contract_id=?) ORDER BY b.rule_id,b.installment
            """;
        return jdbc.query(sql,(rs,i) -> new Bill(rs.getString("rule_id"),rs.getInt("installment"),
                rs.getString("payable_id"),rs.getLong("amount_cents"),rs.getLong("paid_cents"),
                rs.getLong("applied_return_cents"),rs.getString("adjustments"),rs.getBoolean("valid"),rs.getString("fact_key"),rs.getString("review_signature")),org,contractId,contractId)
                .stream().collect(Collectors.groupingBy(Bill::ruleId));
    }

    // Round once per cumulative entitlement, not once per receipt. The last installment takes the residual cent.
    static long share(long total,long numerator,long denominator) {
        return BigDecimal.valueOf(total).multiply(BigDecimal.valueOf(numerator))
                .divide(BigDecimal.valueOf(denominator),0,RoundingMode.HALF_UP).longValueExact();
    }
    private State calculate(Contract c,Rule r,List<Bill> bills,List<Staff> staff,StoreCommissionFacts.Source source) {
        boolean engineering="ENGINEERING".equals(r.family());
        long total=share(r.signedCents(),r.rateBps(),10000);
        long released=bills.stream().mapToLong(Bill::amountCents).sum();
        var returns=bills.stream().filter(b -> b.adjustments()!=null)
                .map(b -> b.payableId()+":"+b.adjustments()).toList();
        String blocked=c.problem();
        if (!c.termsHash().equals(r.termsHash()) || engineering && !Objects.equals(r.projectId(),c.projectId()))
            blocked="原签约或付款计划已变更，待核实";
        // A name on a rule or payable is an audit snapshot, not part of the beneficiary's identity.
        if (r.assigneeUserId()==null) blocked="提成归属待核原单";
        else if (r.automatic() && (source==null || !r.assigneeUserId().equals(engineering?source.managerId():source.signerId())))
            blocked="原签约或工程归属已变化，待核原单";
        else if (staff.stream().noneMatch(member -> member.userId().equals(r.assigneeUserId())
                && member.family().equals(r.family()))) blocked="提成归属人员或岗位有变，待核实";
        boolean independent=r.automatic() && !engineering;
        if (!r.automatic() && bills.stream().anyMatch(b -> !b.valid())) blocked="原应付状态待核实";
        boolean changed=!r.automatic() && (!c.receipts().containsAll(r.checked()) || !returns.equals(r.checkedReturns()));
        long eligible=0;
        List<StoreCommissionFacts.Claim> due=List.of();
        List<Difference> differences=List.of();
        if (blocked.isEmpty() && r.automatic()) {
            var facts=StoreCommissionFacts.eligible(c,engineering,r.rateBps(),total);
            var byKey=facts.stream().collect(Collectors.toMap(StoreCommissionFacts.Claim::key,StoreCommissionFacts.Claim::amountCents));
            eligible=facts.stream().mapToLong(StoreCommissionFacts.Claim::amountCents).sum();
            if (!engineering) total=eligible; // Business amounts are actual receipts, not a projected contract total.
            var receiptByKey=c.receipts().stream().collect(Collectors.toMap(rp->"receipt:"+rp.receiptId(),rp->rp));
            differences=bills.stream().filter(b->!b.valid() || b.adjustments()!=null
                    || !Objects.equals(byKey.get(b.factKey()),b.amountCents())).map(b->{
                var receipt=receiptByKey.get(b.factKey());
                long effective=byKey.getOrDefault(b.factKey(),0L);
                var basis=engineering ? c.receipts() : receipt;
                String check=digest(Arrays.asList(b.payableId(),b.amountCents(),b.paidCents(),b.adjustments(),b.valid(),effective,basis));
                String receiptId=independent ? b.factKey().substring("receipt:".length()) : null;
                String label=factLabel(b);
                String refundRefs=independent ? receipt==null?"":receipt.refunds() : c.receipts().stream()
                        .map(Receipt::refunds).filter(ref->!ref.isBlank()).collect(Collectors.joining(","));
                return new Difference(b.factKey(),label,b.payableId(),receiptId,b.amountCents(),
                        effective,b.paidCents(),refundRefs,!check.equals(b.reviewedSignature()),check);
            }).toList();
            Set<String> issued=bills.stream().map(Bill::factKey).collect(Collectors.toSet());
            var remaining=facts.stream().filter(f->!issued.contains(f.key()) && f.amountCents()>0).toList();
            // Do not release delivery before the first engineering half has been confirmed.
            due=engineering && remaining.size()>1 ? remaining.subList(0,1) : remaining;
            if (changed || !blocked.isEmpty()) due=List.of();
        } else if (blocked.isEmpty()) {
            if (!engineering) eligible=share(total,Math.min(c.net(null),c.signedCents()),c.signedCents());
            else if (c.toppingPaid()) eligible=c.delivered() && c.net(null)==c.signedCents() ? total : total/2;
        }
        long next=r.automatic() ? 0 : Math.max(0,eligible-released);
        if (engineering && bills.isEmpty()) next=Math.min(next,total/2);
        String expected=digest(List.of(c,r,bills,eligible,next,blocked,due,differences));
        return new State(c,r,bills,total,eligible,released,changed || !blocked.isEmpty()?0:next,changed,blocked,expected,returns,due,differences);
    }

    private List<State> project(long org,Long contractId,List<Contract> contracts,List<Staff> members) {
        var byId=contracts.stream().collect(Collectors.toMap(Contract::contractId,c->c));
        var bills=bills(org,contractId);
        var known=rules(org,contractId);
        var results=new ArrayList<State>();
        if (contracts.isEmpty()) return results;
        var sources=StoreCommissionFacts.sources(jdbc,org,contractId);
        for (var rule:known) {
            var c=byId.get(rule.contractId());
            if (c==null) throw stale();
            results.add(calculate(c,rule,bills.getOrDefault(rule.id(),List.of()),members,sources.get(rule.contractId())));
        }
        for (var c:contracts) {
            var source=sources.get(c.contractId());
            if (source==null || c.historical()) continue;
            // Once a contract has a manually confirmed legacy rule, continue its original claim plan.
            if (known.stream().anyMatch(r->r.contractId().equals(c.contractId()) && !r.automatic())) continue;
            for (String family : List.of("BUSINESS","ENGINEERING")) {
                if (known.stream().anyMatch(r->r.contractId().equals(c.contractId()) && r.family().equals(family))) continue;
                boolean engineering="ENGINEERING".equals(family);
                var user=engineering ? source.managerId() : source.signerId();
                var rate=engineering ? source.engineeringBps() : source.businessBps();
                if (rate==0 || engineering && c.projectId()==null) continue;
                if (!engineering && c.receipts().isEmpty()) continue;
                var member=members.stream().filter(m->m.family().equals(family) && m.userId().equals(user)).findFirst();
                var rule=new Rule(null,c.contractId(),c.projectId(),family,member.map(Staff::userId).orElse(null),
                        member.map(Staff::name).orElse("待核实"),rate,c.signedCents(),c.termsHash(),null,List.of(),List.of(),source.rateId());
                results.add(calculate(c,rule,List.of(),members,source));
            }
        }
        return results;
    }
    private List<State> configured(long org) {
        var contracts=ContractCommissionFacts.read(jdbc,org,null,StoreCommissionFacts.enabled(jdbc,org));
        return contracts.isEmpty()?List.of():project(org,null,contracts,staff(org,false));
    }
    private static String factLabel(Bill b) {
        String fact=b.factKey();
        return fact==null?"第"+b.installment()+"笔":switch(fact) {
            case "topping" -> "封顶验收提成（50%）";
            case "delivery" -> "工程交付提成（50%）";
            default -> "到账原单 "+fact.substring("receipt:".length());
        };
    }
    private static Map<String,Object> billView(State state,Bill b) {
        return Map.of("payableId",b.payableId(),"label",state.title()+" · "+factLabel(b),
                "amountCents",b.amountCents(),"paidCents",b.paidCents(),"returnedCents",b.returnedCents(),"eligible",!state.holdBill(b),
                "reviewDue",state.holdBill(b),"holdReason",state.holdBill(b)?(state.held()?state.status():"此笔原业务或应付有差异，暂停付款"):"","contractCommission",true);
    }
    private static Map<String,Object> row(State s) {
        var result=new LinkedHashMap<String,Object>();
        var rule=s.rule();
        result.put("ruleId",rule.displayId());result.put("contractId",rule.contractId());result.put("family",rule.family());
        result.put("title",s.title());result.put("name",s.contract().name());result.put("assignee",rule.name());
        result.put("signedCents",rule.signedCents());result.put("rateBps",rule.rateBps());result.put("evidenceId",rule.evidenceId());
        result.put("totalCents",s.total());result.put("releasedCents",s.released());result.put("nextCents",s.next());
        result.put("eligibleCents",s.blocked().isEmpty()?s.eligible():null);
        result.put("status",s.status());result.put("reviewDue",s.changed() && s.blocked().isEmpty() && s.released()<=s.eligible());
        result.put("bills",s.bills().stream().map(b->billView(s,b)).toList());
        result.put("expected",s.expected());result.put("due",s.due());result.put("differences",s.differences());
        return result;
    }
    private static Map<String,Object> summary(Contract c) {
        var result=new LinkedHashMap<String,Object>();
        result.put("contractId",c.contractId());result.put("projectId",c.projectId());result.put("name",c.name());
        result.put("signedCents",c.signedCents());result.put("signedDate",c.signedDate());result.put("planVersion",c.planVersion());
        result.put("netCents",c.problem().isEmpty()?c.net(null):null);result.put("problem",c.problem());
        result.put("stages",c.stages().stream().map(s->Map.of("stageId",s.stageId(),"label",s.label(),"sequence",s.sequence(),
                "expectedCents",s.amountCents(),"netCents",c.net(s.stageId()),"topping",c.toppingTerms().contains(s))).toList());
        result.put("receipts",c.receipts());result.put("topped",c.topped());result.put("delivered",c.delivered());
        result.put("expected",digest(c));
        return result;
    }
    public record SaveStoreRates(Integer expectedVersion, String businessBps, String engineeringBps) {}
    public record RateVersion(int version, int businessBps, int engineeringBps, String effectiveDate) {}
    public record StoreRates(String companyId, String postId, int version, Integer businessBps, Integer engineeringBps,
                             RateVersion current, RateVersion pending, String policyMode) {}

    private StoreRates latestRates(PostSnapshot post,OffsetDateTime now) {
        var rows=jdbc.query("""
            WITH versions AS (
                SELECT revision,business_bps,engineering_bps,effective_at,effective_at<=? AS active,
                    ((effective_at AT TIME ZONE 'Asia/Shanghai')::date)::text AS effective_date
                FROM fr_perf_store_commission_rate WHERE company_id=?
            )
            SELECT DISTINCT ON (active) revision,business_bps,engineering_bps,effective_date,active
            FROM versions ORDER BY active,effective_at DESC,revision DESC
            """,(rs,i)->Map.entry(rs.getBoolean("active"),new RateVersion(rs.getInt("revision"),rs.getInt("business_bps"),
                    rs.getInt("engineering_bps"),rs.getString("effective_date"))),now,post.orgId());
        RateVersion current=null,pending=null;
        for (var row:rows) {
            if (row.getKey()) current=row.getValue();
            else pending=row.getValue();
        }
        var latest=pending==null?current:pending;
        return new StoreRates(Long.toString(post.orgId()),Long.toString(post.postId()),latest==null?0:latest.version(),
                latest==null?null:latest.businessBps(),latest==null?null:latest.engineeringBps(),current,pending,"NEXT_SHANGHAI_DAY");
    }

    private OffsetDateTime shanghaiNow() {
        return clock.instant().atZone(SHANGHAI).toOffsetDateTime();
    }

    @Transactional(readOnly=true)
    public StoreRates storeRates(PostSnapshot post) {
        PerfSupport.requireBoss(post);
        access(post,false);
        return latestRates(post,shanghaiNow());
    }

    @Transactional
    public StoreRates saveStoreRates(PostSnapshot post,SaveStoreRates input,String key) {
        PerfSupport.requireBoss(post);
        access(post,true);
        key=commands.requireIdempotencyKey(key);
        if (input==null || input.expectedVersion()==null || input.expectedVersion()<0)
            throw invalid("请先读取当前提成比例");
        int business=basisPoints(input.businessBps()), engineering=basisPoints(input.engineeringBps());
        jdbc.queryForObject(PerformancePayablePort.LOCK_CLAIMS,Object.class,post.orgId()+":contract-commission");
        // Sample the clock after the lock. A replay only reads the snapshot and never reassigns its date.
        var now=shanghaiNow();
        if (replayed(post,key,"store-commission-rates",input)) return latestRates(post,now);
        var latest=latestRates(post,now);
        if (input.expectedVersion()!=latest.version()) throw new ServiceException(409,"提成比例已由其他人修改，请重新打开页面");
        if (Objects.equals(latest.businessBps(),business) && Objects.equals(latest.engineeringBps(),engineering)) return latest;
        long policyId=IdWorker.getId();
        var effective=now.toLocalDate().plusDays(1).atStartOfDay(SHANGHAI).toOffsetDateTime();
        jdbc.update("""
            INSERT INTO fr_perf_store_commission_rate(id,company_id,revision,business_bps,engineering_bps,
                                                       author_user_id,author_post_id,effective_at)
            VALUES(?,?,?,?,?,?,?,?)
            """,policyId,post.orgId(),latest.version()+1,business,engineering,post.userId(),post.postId(),effective);
        commands.record(post,"store-commission-rates",policyId,1,"store-commission-rates",input,key);
        return latestRates(post,now);
    }

    private static int basisPoints(String value) {
        if (value==null || !value.matches("0|[1-9][0-9]{0,3}|10000")) throw invalid("请输入 0–100% 的比例，最多两位小数");
        return Integer.parseInt(value);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> dashboard(PostSnapshot post) {
        access(post,false);
        boolean boss="boss".equals(post.roleCode());
        var contracts=ContractCommissionFacts.read(jdbc,post.orgId(),null,boss || StoreCommissionFacts.enabled(jdbc,post.orgId()));
        var members=staff(post.orgId(),false);
        var rows=project(post.orgId(),null,contracts,members);
        return Map.of("companyId",Long.toString(post.orgId()),"postId",Long.toString(post.postId()),
                "contracts",contracts.stream().filter(c->boss || rows.stream().anyMatch(r->r.contract().contractId().equals(c.contractId())))
                        .map(ContractCommissionService::summary).toList(),
                "rows",rows.stream().map(ContractCommissionService::row).toList(),"staff",boss?members:List.of());
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<Map<String,Object>> paymentRows(PostSnapshot post) {
        PerfSupport.requireFinance(post);
        access(post,false);
        return configured(post.orgId()).stream().map(s->Map.<String,Object>of("contractCommission",true,
                "stages",s.bills().stream().map(b->billView(s,b)).toList())).toList();
    }

    @Override public String domain() {return "fr-contract-commission";}
    @Override @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<TodoItem> list(PostSnapshot post) {
        if (!FranchiseRoles.has(post,"finance") || !permitted(post)
                || !directory.roleHasPermission(post.roleCode(),"franchise:fin:register")) return List.of();
        access(post,false);
        var tasks=new ArrayList<TodoItem>();
        for (var s:configured(post.orgId())) {
            String key=domain()+":"+s.rule().displayId();
            String label=s.title()+" · "+s.contract().name()+" · "+s.rule().name();
            String path="/pages/admin/commission/index?ruleId="+s.rule().displayId()+"&contractId="+s.rule().contractId()
                    +"&org="+post.orgId()+"&post="+post.postId();
            if (s.overpaid() || !s.blocked().isEmpty()) {
                tasks.add(new TodoItem(domain(),key,"查看"+label,"暂停核算",null,true,null,path,null));
            } else if (s.changed()) {
                tasks.add(new TodoItem(domain(),key,"核对"+label,"待核对",null,true,null,path,null));
            } else if (!s.held()) {
                if (s.next()>0) tasks.add(new TodoItem(domain(),key,"核算"+label,"待核算",s.next(),true,null,path,null));
                for (var fact:s.due()) tasks.add(new TodoItem(domain(),key+":"+fact.key(),"核算"+label+" · "+fact.label(),
                        "待核算",fact.amountCents(),true,null,path+"&commissionFact="+fact.key(),null));
                for (var d:s.differences()) if (d.reviewDue()) {
                    tasks.add(new TodoItem(domain(),key+":difference:"+d.factKey(),"核对"+label+" · "+d.label(),
                            "提成差异待核对",null,true,null,path+"&commissionFact="+d.factKey(),null));
                }
                for (Bill b:s.bills()) if (b.paidCents()<b.amountCents() && !s.holdBill(b)) {
                    tasks.add(new TodoItem(domain(),key+":"+b.payableId(),"登记"+label,"待付款",
                            b.amountCents()-b.paidCents(),true,null,path+"&payableId="+b.payableId(),null));
                }
            }
        }
        return tasks;
    }

    // Activation, new legacy policies and legacy payroll commission lines compete for the same claim.
    static void excludeContractRule(JdbcTemplate jdbc,long org,long projectId) {
        jdbc.queryForObject(PerformancePayablePort.LOCK_CLAIMS,Object.class,org+":contract-commission");
        if (Boolean.TRUE.equals(jdbc.queryForObject(PerformancePayablePort.HAS_CONTRACT_RULE,Boolean.class,org,projectId))
                || StoreCommissionFacts.reservesProject(jdbc,org,projectId))
            throw invalid("该合同已按签约比例单独核算，不能重复建立旧提成规则");
    }

    private void proof(PostSnapshot post,String evidenceId,String note) {
        if (note==null || note.isBlank() || note.length()>500) throw invalid("请填写核对说明（不超过500字）");
        var actor=new AssetAccessPort.Actor(post.orgId(),accounts.requireServiceAccount(post.orgId()),post.userId(),post.postId());
        if (!assets.validateReference(actor,id(evidenceId),Set.of("FIN_VOUCHER"))) throw invalid("请上传本店可用的财务凭据");
    }
    private void finance(PostSnapshot post) {
        PerfSupport.requireFinance(post);
        access(post,true);
        if (!directory.roleHasPermission(post.roleCode(),"franchise:fin:register")) throw denied();
    }
    private boolean replayed(PostSnapshot post,String key,String name,Object input) {
        var old=commands.replayed(post,key,input);
        if (old.isEmpty()) return false;
        if (!name.equals(old.get().getCommand()) || !Objects.equals(old.get().getActorPostId(),post.postId())) throw stale();
        return true;
    }
    // Keep the order used by the project/receipt writers. Payment already owns the payable lock;
    // approval never locks an existing payable, so it cannot reverse that order.
    private Contract original(long org,long contractId) {
        jdbc.queryForList("""
            SELECT id FROM fr_eng_project WHERE company_id=? AND sale_contract_id=? ORDER BY id FOR UPDATE
            """,Long.class,org,contractId);
        if (jdbc.queryForList("SELECT id FROM fr_sale_contract WHERE company_id=? AND id=? FOR UPDATE",
                Long.class,org,contractId).isEmpty()) throw denied();
        jdbc.queryForList("""
            SELECT f.id FROM fr_fin_receipt f JOIN fr_sale_stage_receipt a
              ON a.company_id=f.company_id AND a.receipt_id=f.id
            WHERE a.company_id=? AND a.contract_id=? ORDER BY f.id FOR UPDATE OF f
            """,Long.class,org,contractId);
        var facts=ContractCommissionFacts.read(jdbc,org,contractId,true);
        if (facts.size()!=1) throw stale();
        return facts.get(0);
    }
    private State locked(long org,long ruleId) {
        var contractIds=jdbc.queryForList("SELECT contract_id FROM fr_perf_contract_rule WHERE company_id=? AND id=?",
                Long.class,org,ruleId);
        if (contractIds.isEmpty()) throw denied();
        long contractId=contractIds.get(0);
        Contract c=original(org,contractId);
        return project(org,contractId,List.of(c),staff(org,true)).stream()
                .filter(s->s.rule().id().equals(Long.toString(ruleId))).findFirst().orElseThrow(ContractCommissionService::stale);
    }
    @Transactional
    public boolean saveRule(PostSnapshot post,ConfirmRule input,String key) {
        PerfSupport.requireBoss(post);
        access(post,true);
        key=commands.requireIdempotencyKey(key);
        if (input==null || !input.confirmed()) throw invalid("请核对合同、人员、比例及既往发放情况");
        long org=post.orgId(), contractId=id(input.contractId());
        jdbc.queryForObject(PerformancePayablePort.LOCK_CLAIMS,Object.class,org+":contract-commission");
        if (replayed(post,key,"contract-commission-rule",input)) return true;
        if (StoreCommissionFacts.sources(jdbc,org,contractId).containsKey(input.contractId()))
            throw invalid("该合同已使用门店提成比例，不再单独设置");
        Contract c=original(org,contractId);
        if (!digest(c).equals(input.expected())) throw stale();
        if (!c.problem().isEmpty()) throw invalid(c.problem());
        boolean engineering="ENGINEERING".equals(input.family());
        if (engineering && c.projectId()==null) throw invalid("工程建档后才可确认工程提成");
        var member=staff(org,true).stream().filter(m -> m.userId().equals(input.assigneeUserId()) && m.family().equals(input.family()))
                .findFirst().orElseThrow(ContractCommissionService::denied);
        long rate=id(input.rateBps());
        if (rate>10000 || share(c.signedCents(),rate,10000)<(engineering?2:1)) throw invalid("请核对提成比例及可分配金额");
        if (rules(org,contractId).stream().anyMatch(r -> r.family().equals(input.family()))) throw stale();
        proof(post,input.evidenceId(),input.note());
        long ruleId=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_perf_contract_rule(id,company_id,contract_id,project_id,family,assignee_user_id,
              assignee_name,rate_bps,signed_cents,plan_version,terms_hash,author_user_id,author_post_id,evidence_id,note)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,ruleId,org,contractId,c.projectId()==null?null:id(c.projectId()),input.family(),id(member.userId()),
                member.name(),rate,c.signedCents(),c.planVersion(),c.termsHash(),post.userId(),post.postId(),id(input.evidenceId()),input.note().trim());
        commands.record(post,"contract-commission",ruleId,1,"contract-commission-rule",input,key);
        return true;
    }

    private void checked(long org,long ruleId,State state) {
        jdbc.update("""
            UPDATE fr_perf_contract_rule SET checked_receipts=?::jsonb,checked_returns=?::jsonb WHERE company_id=? AND id=?
            """,JsonUtils.toJsonString(state.contract().receipts()),JsonUtils.toJsonString(state.returns()),org,ruleId);
    }

    private State lockedForAction(long org,String displayedId) {
        if (displayedId!=null && displayedId.startsWith("store:")) {
            var parts=displayedId.split(":");
            if (parts.length!=3) throw denied();
            long contractId=id(parts[1]);
            Contract c=original(org,contractId);
            return project(org,contractId,List.of(c),staff(org,true)).stream()
                    .filter(state->state.rule().displayId().equals(displayedId)).findFirst().orElseThrow(ContractCommissionService::stale);
        }
        return locked(org,id(displayedId));
    }

    private long freezeRule(PostSnapshot post,State s) {
        var r=s.rule();
        if (r.id()!=null) return id(r.id());
        long ruleId=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_perf_contract_rule(id,company_id,contract_id,project_id,family,assignee_user_id,
                assignee_name,rate_bps,signed_cents,plan_version,terms_hash,author_user_id,author_post_id,evidence_id,note,store_rate_id)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?)
            """,ruleId,post.orgId(),id(r.contractId()),r.projectId()==null?null:id(r.projectId()),r.family(),id(r.assigneeUserId()),
                r.name(),r.rateBps(),r.signedCents(),s.contract().planVersion(),r.termsHash(),post.userId(),post.postId(),
                "按正式原单及门店提成版本核算",id(r.storeRateId()));
        return ruleId;
    }

    @Transactional
    public boolean release(PostSnapshot post,ConfirmRelease input,String key) {
        finance(post);
        key=commands.requireIdempotencyKey(key);
        if (input==null || !input.confirmed()) throw invalid("请确认本次核算金额");
        // Shares the claim lock with legacy rules and payroll to prevent competing first confirmations.
        jdbc.queryForObject(PerformancePayablePort.LOCK_CLAIMS,Object.class,post.orgId()+":contract-commission");
        Object replayInput=input.factKey()==null ? new LegacyRelease(input.ruleId(),input.expected(),input.confirmed()) : input;
        if (replayed(post,key,"contract-commission-release",replayInput)) return true;
        var s=lockedForAction(post.orgId(),input.ruleId());
        if (!s.expected().equals(input.expected()) || s.held()) throw stale();
        var fact=s.due().stream().filter(f->f.key().equals(input.factKey())).findFirst().orElse(null);
        if (s.rule().automatic() ? fact==null : input.factKey()!=null || s.next()<=0) throw stale();
        long amount=fact==null?s.next():fact.amountCents();
        long ruleId=freezeRule(post,s);
        long releaseId=IdWorker.getId();
        int number=s.bills().size()+1;
        String source="contract:"+s.contract().contractId()+":"+s.rule().family()+":"+s.rule().assigneeUserId()+":"+number+":"+releaseId;
        Long projectId=s.contract().projectId()==null?null:id(s.contract().projectId());
        long payableId=payables.registerPayable(post,new PerformancePayablePort.PayableCommand(projectId,"contract:"+releaseId,
                s.rule().name(),amount,"perf-commission:"+source,s.title()+" · "+(fact==null?"第"+number+"笔":fact.label())));
        jdbc.update("""
            INSERT INTO fr_perf_contract_release(id,company_id,rule_id,installment,amount_cents,cumulative_cents,
                receipts,payable_id,author_user_id,author_post_id,fact_key) VALUES(?,?,?,?,?,?,?::jsonb,?,?,?,?)
            """,releaseId,post.orgId(),ruleId,number,amount,s.released()+amount,
                JsonUtils.toJsonString(s.contract().receipts()),payableId,post.userId(),post.postId(),input.factKey());
        checked(post.orgId(),ruleId,s);
        commands.record(post,"contract-commission-release",releaseId,1,"contract-commission-release",replayInput,key);
        return true;
    }

    // Preserve the exact request fingerprint of already confirmed legacy releases.
    private record LegacyRelease(String ruleId,String expected,boolean confirmed) {}

    @Transactional
    public boolean review(PostSnapshot post,ConfirmReview input,String key) {
        finance(post);
        key=commands.requireIdempotencyKey(key);
        if (input==null || !input.confirmed()) throw invalid("请核对原单与收付凭据");
        Object replayInput=input.factKey()==null
                ? new LegacyReview(input.ruleId(),input.expected(),input.evidenceId(),input.note(),input.confirmed()) : input;
        if (replayed(post,key,"contract-commission-review",replayInput)) return true;
        var s=lockedForAction(post.orgId(),input.ruleId());
        if (s.rule().id()==null || !s.expected().equals(input.expected()) || !s.blocked().isEmpty()) throw stale();
        long ruleId=id(s.rule().id());
        if (input.factKey()!=null) {
            var difference=s.differences().stream().filter(d->d.factKey().equals(input.factKey()) && d.reviewDue())
                    .findFirst().orElseThrow(ContractCommissionService::stale);
            proof(post,input.evidenceId(),input.note());
            jdbc.update("""
                UPDATE fr_perf_contract_release SET review_signature=? WHERE company_id=? AND rule_id=? AND fact_key=?
                """,difference.signature(),post.orgId(),ruleId,difference.factKey());
            // Recording a review never changes an original posting or reopens payment for a known difference.
            commands.record(post,"contract-commission",ruleId,PerfSupport.nextAggregateRevision(jdbc,"contract-commission",ruleId),
                    "contract-commission-review",replayInput,key);
            return true;
        }
        if (!s.changed()) throw stale();
        if (s.released()>s.eligible()) throw invalid("原核算额高于当前可发金额，不能解除暂停");
        proof(post,input.evidenceId(),input.note());
        checked(post.orgId(),ruleId,s);
        commands.record(post,"contract-commission",ruleId,PerfSupport.nextAggregateRevision(jdbc,"contract-commission",ruleId),
                "contract-commission-review",replayInput,key);
        return true;
    }

    @Transactional
    public void requirePayable(PostSnapshot post,long payableId) {
        finance(post);
        var rules=jdbc.queryForList("SELECT rule_id FROM fr_perf_contract_release WHERE company_id=? AND payable_id=?",
                Long.class,post.orgId(),payableId);
        if (rules.isEmpty()) throw denied();
        var s=locked(post.orgId(),rules.get(0));
        if (s.bills().stream().noneMatch(b -> b.payableId().equals(Long.toString(payableId))
                && b.paidCents()<b.amountCents() && !s.holdBill(b))) throw stale();
    }
}
