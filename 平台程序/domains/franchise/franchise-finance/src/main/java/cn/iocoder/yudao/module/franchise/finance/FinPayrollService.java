package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.api.PayrollReadPort;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.YearMonth;
import java.util.*;

/** 月度核算与复核。保存版本不改变资金，付款登记单独核对。 */
@Service
public class FinPayrollService implements PayrollReadPort {
    private static final long MAX_CENTS=1_000_000_000_000L;
    private final JdbcTemplate jdbc;
    private final FranchiseCommands commands;
    private final FinProjectAccountingAccess access;
    private final FinWorkbenchService workbench;
    public FinPayrollService(JdbcTemplate jdbc,FranchiseCommands commands,FinProjectAccountingAccess access,FinWorkbenchService workbench) {
        this.jdbc=jdbc;this.commands=commands;this.access=access;this.workbench=workbench;
    }
    public record RuleCommand(String family,String effectiveMonth,long expectedVersion,String baseSalaryNote,
                              String assessmentNote,String commissionNote,String evidenceNote,boolean managementConfirmed) {}
    public record CommissionLine(long projectId,Long stageId,long amountCents,String basis) {}
    public record RecordCommand(long userId,String family,String month,long expectedVersion,Long ruleId,long baseSalaryCents,
                                long adjustmentCents,List<CommissionLine> commissions,String note,boolean manuallyConfirmed,
                                @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
                                PayrollIncentives.Input incentive) {
        public RecordCommand(long userId,String family,String month,long expectedVersion,Long ruleId,long baseSalaryCents,
                             long adjustmentCents,List<CommissionLine> commissions,String note,boolean manuallyConfirmed) {
            this(userId,family,month,expectedVersion,ruleId,baseSalaryCents,adjustmentCents,commissions,note,manuallyConfirmed,null);
        }
    }
    private record RulePayload(String operation,RuleCommand rule) {}
    private record RecordPayload(String operation,RecordCommand record) {}
    public record PayoutCommand(Long expectedRegistrationCount,long amountCents,LocalDate date,String accountName,
                                String transactionNo,Long voucherFileId) {}
    private record PayoutPayload(long payrollRecordId,PayoutCommand payment) {}

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> context(PostSnapshot post,String period) {
        access.require(post,false);String month=month(period);long tenant=tenant();
        var rules=new ArrayList<Map<String,Object>>();
        for(String family:List.of("BUSINESS","ENGINEERING","FINANCE")) {
            var item=new LinkedHashMap<String,Object>();item.put("family",family);
            var effective=effectiveRule(post.orgId(),family,month);item.put("effectiveRule",effective);
            item.put("status",effective==null?"UNCONFIGURED":"CONFIGURED");
            item.put("latestVersion",lastRuleVersion(post.orgId(),family));rules.add(item);
        }
        var staff=jdbc.queryForList("""
            SELECT DISTINCT u.id::text AS id,u.nickname AS name,
              CASE WHEN p.role_code IN ('sales','sales-lead') THEN 'BUSINESS' WHEN p.role_code IN ('finance','finance-lead') THEN 'FINANCE' ELSE 'ENGINEERING' END AS family, p.role_code AS role
            FROM pf_staff_post p JOIN system_users u ON u.id=p.user_id AND u.tenant_id=? AND u.status=0 AND u.deleted=0
            WHERE p.org_id=? AND p.status='ACTIVE' AND p.role_code IN ('sales','sales-lead','engineer','project-manager','finance','finance-lead')
            ORDER BY name,id,family,role
            """,tenant,post.orgId());
        var projects=jdbc.queryForList("SELECT id::text,name FROM fr_eng_project WHERE company_id=? ORDER BY name,id",post.orgId());
        access.require(post,false);
        return Map.of("companyId",Long.toString(post.orgId()),"month",month,"manualOnly",false,"schemes",PayrollIncentives.SCHEMES,"schemeVersion",PayrollIncentives.VERSION,
            "canWrite",FinProjectAccountingAccess.canConfirm(post),"rules",rules,"staff",staff,"projects",projects);
    }

    @Transactional
    public Map<String,Object> saveRule(PostSnapshot post,String key,RuleCommand cmd) {
        access.require(post,true);key=commands.requireIdempotencyKey(key);
        if(cmd==null)throw invalid("规则内容不能为空");
        String family=family(cmd.family()),month=month(cmd.effectiveMonth());
        if(cmd.expectedVersion()<0 || !cmd.managementConfirmed())throw invalid("请确认规则由管理层提供，不能自动推测薪酬规则");
        lock(post.orgId()+":payroll-rule:"+family);access.require(post,true);
        var payload=new RulePayload("payroll-rule",cmd);
        var replay=commands.replayed(post,key,payload);
        if(replay.isPresent()) {var old=rule(post.orgId(),replay.get().getAggregateId());access.require(post,true);return old;}
        String base=text(cmd.baseSalaryNote(),2000),assessment=text(cmd.assessmentNote(),2000),commission=text(cmd.commissionNote(),2000),evidence=text(cmd.evidenceNote(),1000);
        if(lastRuleVersion(post.orgId(),family)!=cmd.expectedVersion())throw conflict();
        long id=IdWorker.getId(),version=Math.addExact(cmd.expectedVersion(),1);
        jdbc.update("""
            INSERT INTO fr_fin_payroll_rule(id,company_id,job_family,version,effective_month,base_salary_note,assessment_note,commission_note,evidence_note,author_user_id,author_post_id)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)
            """,id,post.orgId(),family,version,month,base,assessment,commission,evidence,post.userId(),post.postId());
        commands.record(post,"fin-payroll-rule",id,version,"fin-payroll-rule-record",payload,key);access.require(post,true);
        return rule(post.orgId(),id);
    }

    @Transactional
    public Map<String,Object> saveRecord(PostSnapshot post,String key,RecordCommand cmd) {
        access.require(post,true);key=commands.requireIdempotencyKey(key);
        if(cmd==null || cmd.userId()<=0 || cmd.expectedVersion()<0 || !cmd.manuallyConfirmed())throw invalid("请核对员工、月份并确认人工核算金额");
        String family=family(cmd.family()),month=month(cmd.month());String note=text(cmd.note(),1000);
        if(cmd.baseSalaryCents()<0 || cmd.baseSalaryCents()>MAX_CENTS || cmd.adjustmentCents() < -MAX_CENTS || cmd.adjustmentCents()>MAX_CENTS)
            throw invalid("底薪或调整金额超出允许范围");
        if(cmd.commissions()==null || cmd.commissions().size()>30)throw invalid("提成明细最多30项，没有提成时请提交空明细");
        lock(post.orgId()+":payroll-rule:"+family);
        lock(post.orgId()+":payroll-employee:"+cmd.userId()+":"+month);
        lock(post.orgId()+":payroll-record:"+cmd.userId()+":"+family+":"+month);access.require(post,true);
        var payload=new RecordPayload("payroll-record",cmd);var replay=commands.replayed(post,key,payload);
        if(replay.isPresent()) {var old=detail(post.orgId(),replay.get().getAggregateId());access.require(post,true);return old;}
        var member=member(post.orgId(),cmd.userId(),family);var applied=effectiveRule(post.orgId(),family,month);
        String actualRule=applied==null?null:(String)applied.get("id");
        if(!Objects.equals(actualRule,cmd.ruleId()==null?null:cmd.ruleId().toString()))throw new ServiceException(409,"当前月份适用规则已有变化，请重新加载后核对");
        long previous=jdbc.queryForObject("SELECT COALESCE(max(version),0) FROM fr_fin_payroll_record WHERE company_id=? AND user_id=? AND job_family=? AND month=?",Long.class,post.orgId(),cmd.userId(),family,month);
        if(previous!=cmd.expectedVersion())throw conflict();
        if(cmd.incentive()!=null) {
            if(!cmd.commissions().isEmpty()) throw invalid("项目回款提成须由项目应付单单独结算");
            if(jdbc.queryForList("SELECT id FROM pf_staff_post WHERE org_id=? AND user_id=? AND role_code=? AND status='ACTIVE' FOR SHARE",
                    post.orgId(),cmd.userId(),cmd.incentive().role()).isEmpty()) throw invalid("所选考核岗位已变化");
            if(Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM (
                    SELECT DISTINCT ON (job_family) snapshot FROM fr_fin_payroll_record
                    WHERE company_id=? AND user_id=? AND month=? AND job_family<>?
                    ORDER BY job_family,version DESC
                ) other WHERE (snapshot->>'baseSalaryCents')::numeric>0)
                """,Boolean.class,post.orgId(),cmd.userId(),month,family)) && cmd.baseSalaryCents()>0)
                throw invalid("该员工当月已有其他岗位底薪，请只在主岗位计入");
        }
        var lines=new ArrayList<Map<String,Object>>();long commission=0;
        for(var line:cmd.commissions()) {
            if(line==null || line.projectId()<=0 || line.amountCents()<=0 || line.amountCents()>MAX_CENTS)throw invalid("请填写有效提成项目及人工核定金额");
            var evidence=projectEvidence(post.orgId(),line.projectId());
            var fact=new LinkedHashMap<String,Object>();fact.put("projectId",Long.toString(line.projectId()));fact.put("projectName",evidence.get("projectName"));
            fact.put("amountCents",Long.toString(line.amountCents()));fact.put("basis",text(line.basis(),1000));
            fact.put("stage",line.stageId()==null?null:stage(evidence,line.stageId()));
            lines.add(fact);commission=Math.addExact(commission,line.amountCents());
        }
        long total=Math.addExact(Math.addExact(cmd.baseSalaryCents(),commission),cmd.adjustmentCents());
        var snapshot=new LinkedHashMap<String,Object>();
        if(cmd.incentive()!=null) {
            var bonus=PayrollIncentives.calculate(family,cmd.incentive());
            long gross=Math.addExact(total,Long.parseLong((String)bonus.get("awardCents")));
            if(gross<0||gross>MAX_CENTS)throw invalid("请核对应发金额");
            total=gross-cmd.incentive().withholdingCents();
            snapshot.put("grossCents",Long.toString(gross));
            snapshot.put("incentive",bonus);
        }
        if(total<0 || total>MAX_CENTS || commission>MAX_CENTS)throw invalid("本月核算合计须在0至100亿元之间");
        snapshot.put("companyId",Long.toString(post.orgId()));
        snapshot.put("userId",Long.toString(cmd.userId()));snapshot.put("userName",member.get("name"));snapshot.put("family",family);snapshot.put("month",month);
        snapshot.put("baseSalaryCents",Long.toString(cmd.baseSalaryCents()));snapshot.put("commissionCents",Long.toString(commission));
        snapshot.put("adjustmentCents",Long.toString(cmd.adjustmentCents()));snapshot.put("totalCents",Long.toString(total));
        snapshot.put("rule",applied);snapshot.put("ruleStatus",applied==null?"UNCONFIGURED":"CONFIGURED");
        snapshot.put("commissions",lines);snapshot.put("calculationMode",cmd.incentive()==null?"MANUAL_ONLY":"SCORECARD");snapshot.put("cashFact",false);
        long id=IdWorker.getId(),version=Math.addExact(previous,1);
        jdbc.update("""
            INSERT INTO fr_fin_payroll_record(id,company_id,user_id,job_family,month,version,rule_id,snapshot,note,author_user_id,author_post_id)
            VALUES(?,?,?,?,?,?,?,?::jsonb,?,?,?)
            """,id,post.orgId(),cmd.userId(),family,month,version,cmd.ruleId(),JsonUtils.toJsonString(snapshot),note,post.userId(),post.postId());
        commands.record(post,"fin-payroll-record",id,version,"fin-payroll-manual-confirm",payload,key);
        member(post.orgId(),cmd.userId(),family);access.require(post,true);
        return detail(post.orgId(),id);
    }

    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> project(PostSnapshot post,long project) {
        access.require(post,false);var result=projectEvidence(post.orgId(),project);access.require(post,false);return result;
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> rules(PostSnapshot post,String family,int page,int size) {
        access.require(post,false);var result=rulesAuthorized(tenant(),post.orgId(),family,page,size);access.require(post,false);return result;
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> records(PostSnapshot post,String month,String family,int page,int size) {
        access.require(post,false);var result=recordsAuthorized(tenant(),post.orgId(),month,family,page,size);access.require(post,false);return result;
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> get(PostSnapshot post,long id) {
        access.require(post,false);var result=recordAuthorized(tenant(),post.orgId(),id);
        if(((Map<?,?>)result.get("snapshot")).containsKey("incentive")){
            var decision=reviewState(result);
            result.put("review",decision);
            result.put("canReview",reviewer(post,result) && "PENDING".equals(decision.get("status"))
                    && Long.toString(id).equals(((Map<?,?>)result.get("settlement")).get("currentRecordId")));
        }
        access.require(post,false);return result;
    }

    private Map<String,Object> reviewState(Map<String,Object> row) {
        var reviews=jdbc.queryForList("""
            SELECT CASE WHEN approved THEN 'APPROVED' ELSE 'RETURNED' END AS status,note,reviewer_id::text AS "reviewerId",
                   create_time AS "reviewedAt" FROM fr_fin_payroll_review WHERE company_id=? AND record_id=?
            """,Long.valueOf(row.get("companyId").toString()),Long.valueOf(row.get("id").toString()));
        return reviews.isEmpty()?Map.of("status","PENDING"):reviews.get(0);
    }

    private boolean reviewer(PostSnapshot post,Map<String,Object> row) {
        return Set.of("finance-lead","boss").contains(post.roleCode())
            && !Long.toString(post.userId()).equals(row.get("userId"))
            && !Long.toString(post.userId()).equals(row.get("authorId"));
    }

    public record Review(Boolean approve,String note) {}
    @Transactional
    public Map<String,Object> review(PostSnapshot post,long recordId,Review cmd) {
        access.require(post,false);
        if(cmd==null || cmd.approve()==null)throw invalid("请选择审核结果");
        String note=text(cmd.note(),500);
        var row=record(post.orgId(),recordId);
        if(!reviewer(post,row) || !((Map<?,?>)row.get("snapshot")).containsKey("incentive"))
            throw new ServiceException(403,"请由制表人与领薪人以外的财务负责人或老板复核");
        lock(post.orgId()+":payroll-record:"+row.get("userId")+":"+row.get("family")+":"+row.get("month"));
        if(!Long.toString(recordId).equals(settlement(row).get("currentRecordId")))throw conflict();
        var state=reviewState(row);
        if("PENDING".equals(state.get("status"))) {
            jdbc.update("INSERT INTO fr_fin_payroll_review(company_id,record_id,reviewer_id,post_id,approved,note) VALUES(?,?,?,?,?,?)",
                    post.orgId(),recordId,post.userId(),post.postId(),cmd.approve(),note);
        } else if(!Long.toString(post.userId()).equals(state.get("reviewerId"))||!note.equals(state.get("note"))
                ||!state.get("status").equals(cmd.approve()?"APPROVED":"RETURNED")) throw conflict();
        access.require(post,false);
        return reviewState(row);
    }
    @Transactional
    public Map<String,String> registerPayment(PostSnapshot post,long recordId,String key,PayoutCommand cmd) {
        access.require(post,true);
        key=commands.requireIdempotencyKey(key);
        if(cmd==null || cmd.expectedRegistrationCount()==null || cmd.expectedRegistrationCount()<0
            || cmd.amountCents()<=0 || cmd.amountCents()>MAX_CENTS || cmd.accountName()==null || cmd.accountName().isBlank())
            throw invalid("请核对原单次数、实际付款金额和付款账户");
        lock(post.orgId()+":payroll-payment-key:"+key);
        var row=record(post.orgId(),recordId);
        lock(post.orgId()+":payroll-record:"+row.get("userId")+":"+row.get("family")+":"+row.get("month"));
        access.require(post,true);
        var payload=new PayoutPayload(recordId,cmd);
        var replay=commands.replayed(post,key,payload);
        if(replay.isPresent()) {
            var event=replay.get();
            if(!"fin-payroll-payment-register".equals(event.getCommand()) || !Objects.equals(event.getActorPostId(),post.postId()))
                throw new ServiceException(409,"原登记属于其他岗位或业务，请重新核对");
            access.require(post,true);
            return Map.of("id",event.getAggregateId().toString(),"payrollRecordId",Long.toString(recordId));
        }
        // 工资锁仅串行化工资入口。直接按原单付款、作废、退回同样持应付行锁；
        // 先按 ID 锁定，再用新的 READ COMMITTED 语句读取等待期间已提交的流水。
        Object[] scope={post.orgId(),Long.valueOf(row.get("userId").toString()),row.get("family"),row.get("month")};
        jdbc.queryForList("SELECT q.id "+PAYROLL_BILLS+" ORDER BY q.id FOR UPDATE OF q",Long.class,scope);
        var settlement=settlement(row);
        if(!Long.toString(recordId).equals(settlement.get("currentRecordId")) || !cmd.expectedRegistrationCount().equals(settlement.get("registrationCount")))
            throw new ServiceException(409,"核算版本或已登记原单已有变化，请刷新后核对");
        if(((Map<?,?>)row.get("snapshot")).containsKey("incentive")) {
            if(!"APPROVED".equals(reviewState(row).get("status"))) throw invalid("本版工资须先由另一人复核通过");
            if(cmd.amountCents()>Long.parseLong(settlement.get("unpaidCents").toString()))throw invalid("付款超过本版未发金额");
        }
        Long original=originalForPayout(scope,cmd.amountCents(),Long.parseLong(settlement.get("dueCents").toString()));
        String employee=String.valueOf(((Map<?,?>)row.get("snapshot")).get("userName"));
        var entry=new FinWorkbenchService.EntryCommand("company","expense",row.get("month")+" 绩效薪酬","绩效薪酬",cmd.amountCents(),
            cmd.date(),employee,cmd.accountName().trim(),cmd.transactionNo(),cmd.voucherFileId());
        // 原单与归属在同一事务提交。外层回执负责重试，专用内部键不会领用既有普通支出。
        long payment=workbench.registerPayrollPayment(post,"payroll-wb-"+UUID.randomUUID(),entry,original);
        if(original==null) {
            int linked=jdbc.update("""
                UPDATE fr_fin_payable q SET payroll_record_id=? FROM fr_fin_payment p
                WHERE p.id=? AND p.company_id=? AND q.company_id=p.company_id AND q.id=p.payable_id
                  AND q.payroll_record_id IS NULL AND q.source_type='manual' AND p.funding_type='COMPANY'
                  AND p.status='已核实' AND NOT p.deleted
                """,recordId,payment,post.orgId());
            if(linked!=1)throw conflict();
        }
        commands.record(post,"fin-payroll-payment",payment,1,"fin-payroll-payment-register",payload,key);
        access.require(post,true);
        return Map.of("id",Long.toString(payment),"payrollRecordId",Long.toString(recordId));
    }

    private static final String PAYROLL_BILLS = """
        FROM fr_fin_payable q JOIN fr_fin_payroll_record r ON r.company_id=q.company_id AND r.id=q.payroll_record_id
        WHERE r.company_id=? AND r.user_id=? AND r.job_family=? AND r.month=?
          AND NOT q.deleted AND q.status<>'已作废'
        """;
    private static final String PAYROLL_BALANCES = """
        SELECT q.id,q.total_cents,
          q.source_type='manual' AND q.project_id IS NULL AND q.book_id IS NULL AND q.source_ref IS NULL
            AND NOT EXISTS (SELECT 1 FROM fr_fin_payment p WHERE p.company_id=q.company_id AND p.payable_id=q.id
              AND p.status='已核实' AND NOT p.deleted AND (p.funding_type<>'COMPANY' OR p.pending_link_cents>0)) AS eligible,
          q.total_cents-COALESCE((SELECT sum(p.amount_cents-GREATEST(COALESCE(p.pending_link_cents,0),
            COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f
              WHERE f.company_id=p.company_id AND f.payment_id=p.id AND f.refund_direction='expense'
                AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL),0)))
            FROM fr_fin_payment p WHERE p.company_id=q.company_id AND p.payable_id=q.id
              AND p.status='已核实' AND NOT p.deleted),0) AS remaining
        """ + PAYROLL_BILLS;

    /** 只复用归属明确的未结原单。不按姓名/金额猜单，不把一笔银行交易拆成多笔。 */
    private Long originalForPayout(Object[] scope,long amount,long due) {
        Long original=null;
        long cost=0;
        for(var bill:jdbc.queryForList(PAYROLL_BALANCES,scope)) {
            long remaining=((Number)bill.get("remaining")).longValue();
            cost=Math.addExact(cost,((Number)bill.get("total_cents")).longValue());
            if(!Boolean.TRUE.equals(bill.get("eligible")) || remaining<0)
                throw invalid("工资原应付存在异常归属或待关联款项，请先核对原单");
            if(remaining==0)continue;
            if(original!=null || amount>remaining)
                throw invalid("存在多张未结工资原应付或付款超过单笔余额，请按原单核对后登记");
            original=((Number)bill.get("id")).longValue();
        }
        if(original!=null && cost>due)
            throw invalid("工资原应付合计超过本版核算金额，请先核对应付并按原单更正");
        return original;
    }

    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Map<String,String> paymentResult(PostSnapshot post,long recordId,String key) {
        access.require(post,true);key=commands.requireIdempotencyKey(key);
        lock(post.orgId()+":payroll-payment-key:"+key);
        var ids=jdbc.queryForList("""
            SELECT e.aggregate_id FROM pf_command_event e
            WHERE e.domain='franchise' AND e.command='fin-payroll-payment-register' AND e.aggregate_type='fin-payroll-payment'
              AND e.org_id=? AND e.actor_user_id=? AND e.actor_post_id=? AND e.idempotency_key=?
              AND e.payload::jsonb->>'payrollRecordId'=?
            """,Long.class,post.orgId(),post.userId(),post.postId(),"franchise:"+post.userId()+":"+key,Long.toString(recordId));
        access.require(post,true);
        return ids.isEmpty()?Map.of("state","NOT_REGISTERED"):Map.of("id",Long.toString(ids.get(0)),"payrollRecordId",Long.toString(recordId));
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> latest(PostSnapshot post,long user,String selectedFamily,String selectedMonth) {
        access.require(post,false);String family=family(selectedFamily),month=month(selectedMonth);
        var rows=jdbc.queryForList("SELECT *,snapshot::text AS facts FROM fr_fin_payroll_record WHERE company_id=? AND user_id=? AND job_family=? AND month=? ORDER BY version DESC LIMIT 1",post.orgId(),user,family,month);
        var result=new LinkedHashMap<String,Object>();result.put("record",rows.isEmpty()?null:recordRow(rows.get(0)));
        access.require(post,false);return result;
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> history(PostSnapshot post,long id,int page,int size) {
        access.require(post,false);var result=historyAuthorized(tenant(),post.orgId(),id,page,size);access.require(post,false);return result;
    }

    @Override @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> rulesAuthorized(long tenant,long company,String selectedFamily,int page,int size) {
        access.company(tenant,company);page(page,size);String family=optionalFamily(selectedFamily);
        String from=" FROM fr_fin_payroll_rule WHERE company_id=? AND (?::text IS NULL OR job_family=?)";
        long total=jdbc.queryForObject("SELECT count(*)"+from,Long.class,company,family,family);
        var rows=jdbc.queryForList("SELECT *"+from+" ORDER BY version DESC,id DESC LIMIT ? OFFSET ?",company,family,family,size,(long)(page-1)*size).stream().map(this::ruleRow).toList();
        access.company(tenant,company);return page(rows,total,page,size);
    }
    @Override @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> recordsAuthorized(long tenant,long company,String selectedMonth,String selectedFamily,int page,int size) {
        access.company(tenant,company);page(page,size);String month=selectedMonth==null?null:month(selectedMonth),family=optionalFamily(selectedFamily);
        String cte="WITH latest AS (SELECT DISTINCT ON(user_id,job_family,month) * FROM fr_fin_payroll_record WHERE company_id=? AND (?::text IS NULL OR month=?) AND (?::text IS NULL OR job_family=?) ORDER BY user_id,job_family,month,version DESC) ";
        cte+="""
            , reviewed AS (
                SELECT l.*,CASE WHEN l.snapshot->>'calculationMode'='SCORECARD' THEN
                    CASE WHEN r.approved IS NULL THEN 'PENDING' WHEN r.approved THEN 'APPROVED' ELSE 'RETURNED' END
                    END AS review_status
                FROM latest l LEFT JOIN fr_fin_payroll_review r ON r.company_id=l.company_id AND r.record_id=l.id
            )
            """;
        var stats=jdbc.queryForMap(cte+"SELECT count(*) AS total,md5(COALESCE(string_agg(id::text||COALESCE(review_status,''),',' ORDER BY id),'')) AS revision FROM reviewed",company,month,month,family,family);
        var rows=jdbc.queryForList(cte+"SELECT *,snapshot::text AS facts FROM reviewed ORDER BY month DESC,user_id,job_family LIMIT ? OFFSET ?",company,month,month,family,family,size,(long)(page-1)*size).stream().map(this::recordRow).toList();
        access.company(tenant,company);
        var result=new java.util.LinkedHashMap<>(page(rows,((Number)stats.get("total")).longValue(),page,size));
        result.put("revision",stats.get("revision"));
        return result;
    }
    @Override @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> recordAuthorized(long tenant,long company,long id) {
        access.company(tenant,company);var result=detail(company,id);
        access.company(tenant,company);return result;
    }
    @Override @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> historyAuthorized(long tenant,long company,long id,int page,int size) {
        access.company(tenant,company);page(page,size);var anchor=record(company,id);
        String from=" FROM fr_fin_payroll_record WHERE company_id=? AND user_id=? AND job_family=? AND month=?";
        long user=Long.parseLong((String)anchor.get("userId"));String family=(String)anchor.get("family"),month=(String)anchor.get("month");
        long total=jdbc.queryForObject("SELECT count(*)"+from,Long.class,company,user,family,month);
        var rows=jdbc.queryForList("SELECT *,snapshot::text AS facts"+from+" ORDER BY version DESC LIMIT ? OFFSET ?",company,user,family,month,size,(long)(page-1)*size).stream().map(this::recordRow).toList();
        access.company(tenant,company);return page(rows,total,page,size);
    }

    private Map<String,Object> projectEvidence(long company,long project) {
        var projects=jdbc.queryForList("SELECT id::text,name FROM fr_eng_project WHERE company_id=? AND id=?",company,project);
        if(projects.isEmpty())throw new ServiceException(404,"工程不属于当前公司");
        var stages=jdbc.queryForList("""
            SELECT s.id::text AS "stageId",s.contract_id::text AS "contractId",s.stage AS "stageKey",COALESCE(s.label,s.stage) AS label,
              s.sequence,s.trigger_type AS trigger,s.trigger_node_index AS "nodeIndex",s.plan_version AS "planVersion",s.amount_cents::text AS "expectedCents",
              COALESCE(n.collected,0)::text AS "netCollectedCents"
            FROM fr_eng_project p JOIN fr_sale_contract c ON c.id=p.sale_contract_id AND c.company_id=p.company_id AND c.status='SIGNED' AND NOT c.deleted
            JOIN fr_sale_payment_stage s ON s.contract_id=c.id AND s.company_id=c.company_id AND NOT s.deleted
            LEFT JOIN (%s) n ON n.stage_id=s.id AND n.company_id=s.company_id
            WHERE p.company_id=? AND p.id=? ORDER BY s.sequence,s.id
            """.formatted(UnifiedStageAccountPort.STAGE_NET),company,project);
        return Map.of("projectId",Long.toString(project),"projectName",projects.get(0).get("name"),"stages",stages);
    }
    @SuppressWarnings("unchecked") private Map<String,Object> stage(Map<String,Object> project,long id) {
        return ((List<Map<String,Object>>)project.get("stages")).stream().filter(row->Long.toString(id).equals(row.get("stageId"))).findFirst()
            .orElseThrow(()->invalid("付款节点已变更或不属于所选工程，请重新加载"));
    }
    private Map<String,Object> member(long company,long user,String family) {
        String roles="FINANCE".equals(family)?"'finance','finance-lead'":"BUSINESS".equals(family)?"'sales','sales-lead'":"'engineer','project-manager'";
        var rows=jdbc.queryForList("SELECT DISTINCT u.id,u.nickname AS name FROM pf_staff_post p JOIN system_users u ON u.id=p.user_id AND u.tenant_id=? AND u.status=0 AND u.deleted=0 WHERE p.org_id=? AND p.user_id=? AND p.status='ACTIVE' AND p.role_code IN ("+roles+")",tenant(),company,user);
        if(rows.size()!=1)throw new ServiceException(403,"员工不属于本公司当前岗位，请重新选择");
        return rows.get(0);
    }
    private long lastRuleVersion(long company,String family) {return jdbc.queryForObject("SELECT COALESCE(max(version),0) FROM fr_fin_payroll_rule WHERE company_id=? AND job_family=?",Long.class,company,family);}
    private Map<String,Object> effectiveRule(long company,String family,String month) {
        var rows=jdbc.queryForList("SELECT * FROM fr_fin_payroll_rule WHERE company_id=? AND job_family=? AND effective_month<=? ORDER BY effective_month DESC,version DESC LIMIT 1",company,family,month);
        return rows.isEmpty()?null:ruleRow(rows.get(0));
    }
    private Map<String,Object> rule(long company,long id) {
        var rows=jdbc.queryForList("SELECT * FROM fr_fin_payroll_rule WHERE company_id=? AND id=?",company,id);
        if(rows.isEmpty())throw new ServiceException(404,"薪酬规则不存在或无权查看");return ruleRow(rows.get(0));
    }
    private Map<String,Object> ruleRow(Map<String,Object> row) {
        var result=new LinkedHashMap<String,Object>();result.put("id",row.get("id").toString());result.put("companyId",row.get("company_id").toString());
        result.put("family",row.get("job_family"));result.put("version",row.get("version"));result.put("effectiveMonth",row.get("effective_month"));
        result.put("baseSalaryNote",row.get("base_salary_note"));result.put("assessmentNote",row.get("assessment_note"));
        result.put("commissionNote",row.get("commission_note"));result.put("evidenceNote",row.get("evidence_note"));
        result.put("calculationMode","MANUAL_ONLY");result.put("createdAt",row.get("create_time"));return result;
    }
    private Map<String,Object> detail(long company,long id) {
        var result=record(company,id);
        result.put("settlement",settlement(result));
        return result;
    }
    private Map<String,Object> settlement(Map<String,Object> row) {
        long company=Long.parseLong((String)row.get("companyId")),user=Long.parseLong((String)row.get("userId"));
        return jdbc.queryForMap("""
            WITH versions AS (
                SELECT id,version,snapshot FROM fr_fin_payroll_record WHERE company_id=? AND user_id=? AND job_family=? AND month=?
            ), latest AS (
                SELECT id,(snapshot->>'totalCents')::numeric AS due FROM versions ORDER BY version DESC LIMIT 1
            ), originals AS (
                SELECT q.id FROM fr_fin_payable q JOIN versions v ON v.id=q.payroll_record_id WHERE q.company_id=?
            ), registrations AS (
                -- 复用原应付后仍须使旧表单失效。作废不删除登记历史，重试也不增加次数。
                SELECT p.id,p.amount_cents,p.pay_date,p.status,p.deleted,p.funding_type
                FROM fr_fin_payment p JOIN originals q ON q.id=p.payable_id WHERE p.company_id=?
            ), paid AS (
                SELECT id,amount_cents,pay_date FROM registrations
                WHERE status='已核实' AND NOT deleted AND funding_type='COMPANY'
            ), sums AS (
                SELECT COALESCE((SELECT sum(amount_cents) FROM paid),0) AS gross,
                    COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f JOIN paid p ON p.id=f.payment_id
                        WHERE f.company_id=? AND f.status='已核实' AND NOT f.deleted AND f.replaced_by_id IS NULL
                          AND f.refund_direction='expense' AND f.funding_type='COMPANY'),0) AS refunded
            )
            SELECT id::text AS "currentRecordId",due::text AS "dueCents",gross::text AS "grossCents",refunded::text AS "refundedCents",
                (gross-refunded)::text AS "paidCents",greatest(due-gross+refunded,0)::text AS "unpaidCents",
                greatest(gross-refunded-due,0)::text AS "overpaidCents",(SELECT count(*) FROM paid) AS "paymentCount",
                (SELECT count(*) FROM registrations) AS "registrationCount",
                (SELECT id::text FROM paid ORDER BY pay_date DESC NULLS LAST,id DESC LIMIT 1) AS "latestPaymentId" FROM latest CROSS JOIN sums
            """,company,user,row.get("family"),row.get("month"),company,company,company);
    }
    private Map<String,Object> record(long company,long id) {
        var rows=jdbc.queryForList("SELECT *,snapshot::text AS facts FROM fr_fin_payroll_record WHERE company_id=? AND id=?",company,id);
        if(rows.isEmpty())throw new ServiceException(404,"薪酬核算记录不存在或无权查看");return recordRow(rows.get(0));
    }
    private Map<String,Object> recordRow(Map<String,Object> row) {
        var result=new LinkedHashMap<String,Object>();result.put("id",row.get("id").toString());result.put("companyId",row.get("company_id").toString());
        result.put("authorId",row.get("author_user_id").toString());result.put("userId",row.get("user_id").toString());result.put("family",row.get("job_family"));result.put("month",row.get("month"));
        result.put("version",row.get("version"));result.put("note",row.get("note"));result.put("createdAt",row.get("create_time"));
        if(row.get("review_status")!=null)result.put("reviewStatus",row.get("review_status"));
        result.put("snapshot",JsonUtils.parseObject(row.get("facts").toString(),Map.class));return result;
    }
    private void lock(String key){jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?,0))",Object.class,key);}
    private static long tenant(){Long value=TenantContextHolder.getTenantId();if(value==null)throw new ServiceException(401,"缺少当前租户");return value;}
    private static String family(String value){if(!Set.of("BUSINESS","ENGINEERING","FINANCE").contains(value==null?"":value))throw invalid("请选择业务、工程或财务岗位");return value;}
    private static String optionalFamily(String value){return value==null?null:family(value);}
    private static String month(String value){try{if(value==null || !value.matches("[0-9]{4}-(0[1-9]|1[0-2])"))throw new IllegalArgumentException();return YearMonth.parse(value).toString();}catch(Exception e){throw invalid("月份须为有效的YYYY-MM");}}
    private static String text(String value,int max){if(value==null || value.isBlank() || value.length()>max)throw invalid("请填写完整说明，并控制在"+max+"字以内");return value.trim();}
    private static void page(int page,int size){if(page<1 || page>100000 || size<1 || size>100)throw invalid("分页参数无效");}
    private static Map<String,Object> page(List<Map<String,Object>> rows,long total,int page,int size){return Map.of("list",rows,"total",total,"pageNo",page,"pageSize",size,"readOnly",true);}
    private static ServiceException invalid(String message){return new ServiceException(400,message);}
    private static ServiceException conflict(){return new ServiceException(409,"薪酬规则或核算版本已有变化，请刷新后重新核对");}
}
