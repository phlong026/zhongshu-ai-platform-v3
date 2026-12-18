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
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.*;
import java.util.stream.Collectors;

/** The same projection drives the boss view, finance tasks, release confirmation and payment guard. */
@Service
public class ContractCommissionService implements TodoProvider {
    private final JdbcTemplate jdbc;
    private final FranchiseCommands commands;
    private final PerformancePayablePort payables;
    private final CurrentPost current;
    private final SystemDirectory directory;
    private final AssetAccessPort assets;
    private final StoreServiceAccountPort accounts;

    public ContractCommissionService(JdbcTemplate jdbc, FranchiseCommands commands, PerformancePayablePort payables,
                                     CurrentPost current, SystemDirectory directory, AssetAccessPort assets,
                                     StoreServiceAccountPort accounts) {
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
    public record ConfirmRelease(String ruleId, String expected, boolean confirmed) {}
    public record ConfirmReview(String ruleId, String expected, String evidenceId, String note, boolean confirmed) {}
    record Staff(String userId, String name, String family) {}
    private record Rule(String id, String contractId, String projectId, String family, String assigneeUserId,
                        String name, int rateBps, long signedCents, String termsHash, String evidenceId,
                        List<Receipt> checked, List<String> checkedReturns) {}
    private record Bill(String ruleId, int installment, String payableId, long amountCents, long paidCents,
                        long returnedCents, String adjustments, boolean valid) {}
    private record State(Contract contract, Rule rule, List<Bill> bills, long total, long eligible, long released,
                         long next, boolean changed, String blocked, String expected, List<String> returns) {
        boolean held() {return changed || !blocked.isEmpty() || released>eligible;}
        boolean engineering() {return "ENGINEERING".equals(rule.family());}
        String title() {return engineering() ? "工程提成" : "业务提成";}
        String status() {
            if (!blocked.isEmpty()) return blocked;
            if (released>eligible) return "已核算超出当前可发金额，暂停付款";
            if (changed) return "原收付有变化，待财务核对";
            if (next>0) return "待财务核算";
            if (bills.stream().anyMatch(b -> b.paidCents()<b.amountCents())) return "待付款";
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
                JsonUtils.parseArray(rs.getString("checked_returns"),String.class)),org,contractId,contractId);
    }
    private Map<String,List<Bill>> bills(long org,Long contractId) {
        String sql="""
            SELECT b.rule_id,b.installment,b.payable_id,b.amount_cents,cash.paid_cents,cash.applied_return_cents,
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
                rs.getLong("applied_return_cents"),rs.getString("adjustments"),rs.getBoolean("valid")),org,contractId,contractId)
                .stream().collect(Collectors.groupingBy(Bill::ruleId));
    }

    // Round once per cumulative entitlement, not once per receipt. The last installment takes the residual cent.
    static long share(long total,long numerator,long denominator) {
        return BigDecimal.valueOf(total).multiply(BigDecimal.valueOf(numerator))
                .divide(BigDecimal.valueOf(denominator),0,RoundingMode.HALF_UP).longValueExact();
    }
    private State calculate(Contract c,Rule r,List<Bill> bills,List<Staff> staff) {
        boolean engineering="ENGINEERING".equals(r.family());
        long total=share(r.signedCents(),r.rateBps(),10000);
        long released=bills.stream().mapToLong(Bill::amountCents).sum();
        var returns=bills.stream().filter(b -> b.adjustments()!=null)
                .map(b -> b.payableId()+":"+b.adjustments()).toList();
        String blocked=c.problem();
        if (!c.termsHash().equals(r.termsHash()) || engineering && !Objects.equals(r.projectId(),c.projectId()))
            blocked="原签约或付款计划已变更，待核实";
        // A name on a rule or payable is an audit snapshot, not part of the beneficiary's identity.
        if (staff.stream().noneMatch(member -> member.userId().equals(r.assigneeUserId())
                && member.family().equals(r.family()))) blocked="提成归属人员或岗位有变，待核实";
        if (bills.stream().anyMatch(b -> !b.valid())) blocked="原应付状态待核实";
        boolean changed=!c.receipts().containsAll(r.checked()) || !returns.equals(r.checkedReturns());
        long eligible=0;
        if (blocked.isEmpty()) {
            if (!engineering) eligible=share(total,Math.min(c.net(null),c.signedCents()),c.signedCents());
            else if (c.toppingPaid()) eligible=c.delivered() && c.net(null)==c.signedCents() ? total : total/2;
        }
        long next=Math.max(0,eligible-released);
        if (engineering && bills.isEmpty()) next=Math.min(next,total/2);
        String expected=digest(List.of(c,r,bills,eligible,next,blocked));
        return new State(c,r,bills,total,eligible,released,changed || !blocked.isEmpty()?0:next,changed,blocked,expected,returns);
    }

    private List<State> project(long org,Long contractId,List<Contract> contracts,List<Staff> members) {
        var byId=contracts.stream().collect(Collectors.toMap(Contract::contractId,c->c));
        var bills=bills(org,contractId);
        return rules(org,contractId).stream().map(r -> {
            var c=byId.get(r.contractId());
            if (c==null) throw stale();
            return calculate(c,r,bills.getOrDefault(r.id(),List.of()),members);
        }).toList();
    }
    private List<State> configured(long org) {
        var contracts=ContractCommissionFacts.read(jdbc,org,null,false);
        return contracts.isEmpty()?List.of():project(org,null,contracts,staff(org,false));
    }
    private static Map<String,Object> billView(State state,Bill b) {
        return Map.of("payableId",b.payableId(),"label",state.title()+" · 第"+b.installment()+"笔",
                "amountCents",b.amountCents(),"paidCents",b.paidCents(),"returnedCents",b.returnedCents(),"eligible",!state.held(),
                "reviewDue",state.held(),"holdReason",state.held()?state.status():"","contractCommission",true);
    }
    private static Map<String,Object> row(State s) {
        var result=new LinkedHashMap<String,Object>();
        var rule=s.rule();
        result.put("ruleId",rule.id());result.put("contractId",rule.contractId());result.put("family",rule.family());
        result.put("title",s.title());result.put("name",s.contract().name());result.put("assignee",rule.name());
        result.put("signedCents",rule.signedCents());result.put("rateBps",rule.rateBps());result.put("evidenceId",rule.evidenceId());
        result.put("totalCents",s.total());result.put("releasedCents",s.released());result.put("nextCents",s.next());
        result.put("eligibleCents",s.blocked().isEmpty()?s.eligible():null);
        result.put("status",s.status());result.put("reviewDue",s.changed() && s.blocked().isEmpty() && s.released()<=s.eligible());
        result.put("bills",s.bills().stream().map(b->billView(s,b)).toList());
        result.put("expected",s.expected());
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
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> dashboard(PostSnapshot post) {
        access(post,false);
        boolean boss="boss".equals(post.roleCode());
        var contracts=ContractCommissionFacts.read(jdbc,post.orgId(),null,boss);
        var members=staff(post.orgId(),false);
        var rows=project(post.orgId(),null,contracts,members);
        return Map.of("companyId",Long.toString(post.orgId()),"postId",Long.toString(post.postId()),
                "contracts",contracts.stream().map(ContractCommissionService::summary).toList(),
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
            String key=domain()+":"+s.rule().id();
            String label=s.title()+" · "+s.contract().name()+" · "+s.rule().name();
            String path="/pages/admin/commission/index?ruleId="+s.rule().id()+"&contractId="+s.rule().contractId()
                    +"&org="+post.orgId()+"&post="+post.postId();
            if (s.released()>s.eligible() || !s.blocked().isEmpty()) {
                tasks.add(new TodoItem(domain(),key,"查看"+label,"暂停核算",null,true,null,path,null));
            } else if (s.changed()) {
                tasks.add(new TodoItem(domain(),key,"核对"+label,"待核对",null,true,null,path,null));
            } else if (!s.held()) {
                if (s.next()>0) tasks.add(new TodoItem(domain(),key,"核算"+label,"待核算",s.next(),true,null,path,null));
                for (Bill b:s.bills()) if (b.paidCents()<b.amountCents()) {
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
        if (Boolean.TRUE.equals(jdbc.queryForObject(PerformancePayablePort.HAS_CONTRACT_RULE,Boolean.class,org,projectId)))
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

    private void checked(long org,State state) {
        jdbc.update("""
            UPDATE fr_perf_contract_rule SET checked_receipts=?::jsonb,checked_returns=?::jsonb WHERE company_id=? AND id=?
            """,JsonUtils.toJsonString(state.contract().receipts()),JsonUtils.toJsonString(state.returns()),org,id(state.rule().id()));
    }

    @Transactional
    public boolean release(PostSnapshot post,ConfirmRelease input,String key) {
        finance(post);
        key=commands.requireIdempotencyKey(key);
        if (input==null || !input.confirmed()) throw invalid("请确认本次核算金额");
        long ruleId=id(input.ruleId());
        var s=locked(post.orgId(),ruleId);
        if (replayed(post,key,"contract-commission-release",input)) return true;
        if (!s.expected().equals(input.expected()) || s.held() || s.next()<=0) throw stale();
        long releaseId=IdWorker.getId();
        int number=s.bills().size()+1;
        String source="contract:"+s.contract().contractId()+":"+s.rule().family()+":"+s.rule().assigneeUserId()+":"+number+":"+releaseId;
        Long projectId=s.contract().projectId()==null?null:id(s.contract().projectId());
        long payableId=payables.registerPayable(post,new PerformancePayablePort.PayableCommand(projectId,"contract:"+releaseId,
                s.rule().name(),s.next(),"perf-commission:"+source,s.title()+" · 第"+number+"笔"));
        jdbc.update("""
            INSERT INTO fr_perf_contract_release(id,company_id,rule_id,installment,amount_cents,cumulative_cents,
                receipts,payable_id,author_user_id,author_post_id) VALUES(?,?,?,?,?,?,?::jsonb,?,?,?)
            """,releaseId,post.orgId(),ruleId,number,s.next(),s.released()+s.next(),
                JsonUtils.toJsonString(s.contract().receipts()),payableId,post.userId(),post.postId());
        checked(post.orgId(),s);
        commands.record(post,"contract-commission-release",releaseId,1,"contract-commission-release",input,key);
        return true;
    }

    @Transactional
    public boolean review(PostSnapshot post,ConfirmReview input,String key) {
        finance(post);
        key=commands.requireIdempotencyKey(key);
        if (input==null || !input.confirmed()) throw invalid("请核对原单与收付凭据");
        long ruleId=id(input.ruleId());
        var s=locked(post.orgId(),ruleId);
        if (replayed(post,key,"contract-commission-review",input)) return true;
        if (!s.expected().equals(input.expected()) || !s.blocked().isEmpty() || !s.changed()) throw stale();
        if (s.released()>s.eligible()) throw invalid("原核算额高于当前可发金额，不能解除暂停");
        proof(post,input.evidenceId(),input.note());
        checked(post.orgId(),s);
        commands.record(post,"contract-commission",ruleId,PerfSupport.nextAggregateRevision(jdbc,"contract-commission",ruleId),
                "contract-commission-review",input,key);
        return true;
    }

    @Transactional
    public void requirePayable(PostSnapshot post,long payableId) {
        finance(post);
        var rules=jdbc.queryForList("SELECT rule_id FROM fr_perf_contract_release WHERE company_id=? AND payable_id=?",
                Long.class,post.orgId(),payableId);
        if (rules.isEmpty()) throw denied();
        var s=locked(post.orgId(),rules.get(0));
        if (s.held() || s.bills().stream().noneMatch(b -> b.payableId().equals(Long.toString(payableId))
                && b.paidCents()<b.amountCents())) throw stale();
    }
}
