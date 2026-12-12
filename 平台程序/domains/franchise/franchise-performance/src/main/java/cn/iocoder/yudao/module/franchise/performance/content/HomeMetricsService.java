package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import static cn.iocoder.yudao.module.franchise.api.EngineeringRectificationAssignments.ROUTING;
import static cn.iocoder.yudao.module.franchise.api.EngineeringRectificationAssignments.STATE_LABEL;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import java.time.*;
import cn.iocoder.yudao.module.franchise.api.ContractCashSql;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort;
import java.util.*;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.*;

/** 首页数字与明细共享同一个事实查询。月份只约束月度成果，未结事项按今天计算。
 * JDBC 显式组织隔离；岗位范围与 CRM / 工程原单一致；不使用绩效调整数替代业务事实。
 */
@Service
public class HomeMetricsService {
    private final JdbcTemplate jdbc;
    public HomeMetricsService(JdbcTemplate jdbc) { this.jdbc=jdbc; }
    record Metric(String label,String unit,boolean monthly,String note,String sql) {}
    private static final String CUSTOMER="SELECT c.id::text id,c.name title,COALESCE(c.summary,'') subtitle,(c.create_time AT TIME ZONE 'Asia/Shanghai')::date date,0::bigint amount,'customer' source_type,c.id::text source_id,c.id::text customer_id,NULL::text project_id FROM customers c WHERE ";
    private static final String PROJECT="SELECT p.id::text id,p.name title,COALESCE(p.customer_name,'') subtitle,(p.create_time AT TIME ZONE 'Asia/Shanghai')::date date,0::bigint amount,'project' source_type,p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id FROM projects p WHERE ";
    private static final String BASELINE_END="COALESCE(n.baseline_end_date,n.end_date)";
    /** 八步流程已标记流失的客户：不再计入待跟进与跟进商机。 */
    private static final String LOST=" EXISTS(SELECT 1 FROM fr_customer_workflow w WHERE w.customer_id=c.id AND w.company_id=c.company_id AND w.status='LOST')";
    /** 实际接待：与客户已到店列表一样要求发生日期；月窗自然排除空日期，不以步骤完成或附件齐备为前置。旧 VISIT 同口径计入。 */
    private static final String VISITS="""
            SELECT c.id::text id,c.name title,COALESCE(c.summary,'') subtitle,max(v.visited_on) date,0::bigint amount,'customer' source_type,c.id::text source_id,c.id::text customer_id,NULL::text project_id
            FROM customers c JOIN (
              SELECT w.customer_id,s.occurred_on AS visited_on FROM fr_customer_workflow_step s JOIN fr_customer_workflow w ON w.id=s.workflow_id AND w.company_id=s.company_id
              WHERE s.step_code='INTRODUCTION' AND s.occurred_on>=(SELECT begin_date FROM cfg) AND s.occurred_on<(SELECT end_date FROM cfg)
              UNION ALL
              SELECT f.customer_id,f.occurred_on FROM fr_customer_follow f
              WHERE f.contact_kind='VISIT' AND f.occurred_on>=(SELECT begin_date FROM cfg) AND f.occurred_on<(SELECT end_date FROM cfg)
            ) v ON v.customer_id=c.id GROUP BY c.id,c.name,c.summary
            """;
    private static final String NODE="SELECT n.id::text id,p.name title,n.name subtitle,%s date,0::bigint amount,'node' source_type,n.milestone milestone,n.id::text source_id,p.customer_id::text customer_id,p.id::text project_id FROM fr_eng_plan_node n JOIN projects p ON p.id=n.project_id AND p.company_id=n.company_id WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER') AND n.status<>'DONE' AND ";
    private static final String CONTRACT="SELECT s.id::text id,c.name title,'施工合同'::text subtitle,s.signed_date date,s.total_cents amount,'contract'::text source_type,s.id::text source_id,c.id::text customer_id,NULL::text project_id FROM fr_sale_contract s JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id WHERE NOT s.deleted AND s.status='SIGNED' AND s.signed_date >= (SELECT begin_date FROM cfg) AND s.signed_date < (SELECT end_date FROM cfg)";
    private static final String COMMISSION="SELECT s.id::text id,c.name title,s.status subtitle,(s.create_time AT TIME ZONE 'Asia/Shanghai')::date date,0::bigint amount,'commission' source_type,s.id::text source_id,c.id::text customer_id,NULL::text project_id FROM fr_commission s JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id WHERE ";
    // A converted legacy commission keeps its original first-submission month; later external versions are not new orders.
    private static final String FIRST_COMMISSION="""
            SELECT s.id::text id,c.name title,s.status subtitle,
                   (COALESCE(v.create_time,e.created_at) AT TIME ZONE 'Asia/Shanghai')::date date,
                   0::bigint amount,'commission' source_type,s.id::text source_id,c.id::text customer_id,NULL::text project_id
            FROM fr_commission s JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id
            LEFT JOIN fr_commission_submission v ON v.commission_id=s.id AND v.company_id=s.company_id AND v.version=1
            LEFT JOIN fr_commission_external_version e ON e.commission_id=s.id AND e.company_id=s.company_id
                 AND e.customer_id=s.customer_id AND e.version=1 AND e.action='REGISTER'
            WHERE
            """;
    private static final String HANDOVER="SELECT h.id::text id,s.customer_name title,h.status subtitle,(h.create_time AT TIME ZONE 'Asia/Shanghai')::date date,0::bigint amount,'handover' source_type,s.id::text source_id,s.customer_id::text customer_id,NULL::text project_id FROM fr_commission_handover h JOIN fr_commission s ON s.id=h.commission_id AND s.company_id=h.company_id WHERE h.company_id=(SELECT org FROM cfg) AND h.version=s.handover_version AND ";
    private static final String CUSTOMER_HANDOVER = """
            SELECT h.id::text id,c.name title,h.status subtitle,(h.created_at AT TIME ZONE 'Asia/Shanghai')::date date,
                   0::bigint amount,'customer_handover' source_type,h.id::text source_id,c.id::text customer_id,NULL::text project_id
            FROM fr_customer_engineering_handover h JOIN customers c ON c.id=h.customer_id AND c.company_id=h.company_id
            WHERE h.tenant_id=(SELECT d.tenant_id FROM system_dept d WHERE d.id=c.company_id AND d.status=0 AND d.deleted=0)
                AND NOT EXISTS (SELECT 1 FROM fr_customer_engineering_handover newer WHERE newer.tenant_id=h.tenant_id
                 AND newer.company_id=h.company_id AND newer.customer_id=h.customer_id AND newer.version>h.version) AND
            """;
    private static final String SIGNED_CUSTOMER_HANDOVER = """
            SELECT c.id::text id,c.name title,'待移交' subtitle,MAX(k.signed_date) date,0::bigint amount,
                   'customer_handover' source_type,c.id::text source_id,c.id::text customer_id,NULL::text project_id
            FROM customers c JOIN fr_sale_contract k ON k.company_id=c.company_id AND k.customer_id=c.id
            WHERE k.status='SIGNED' AND NOT k.deleted AND k.signed_date IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM fr_customer_engineering_handover h JOIN system_dept d
                    ON d.id=h.company_id AND d.tenant_id=h.tenant_id
                    WHERE h.customer_id=c.id AND h.company_id=c.company_id)
                AND NOT EXISTS (SELECT 1 FROM fr_commission s JOIN fr_commission_handover h ON s.id=h.commission_id
                    AND s.company_id=h.company_id AND s.handover_version=h.version WHERE s.company_id=c.company_id
                    AND s.customer_id=c.id AND h.status IN ('PENDING','ACCEPTED'))
            GROUP BY c.id,c.name
            """;
    private static String month(String date) { if(date.endsWith("create_time")||date.endsWith("published_at"))date="("+date+" AT TIME ZONE 'Asia/Shanghai')"; return date+">=(SELECT begin_date FROM cfg) AND "+date+"<(SELECT end_date FROM cfg)"; }
    private static String cash(String kind,boolean customersOnly) {
        String select=customersOnly
                ? "SELECT id,title,subtitle,date,contract_amount AS amount,source_type,source_id,customer_id,project_id"
                : "SELECT *";
        String q=select+" FROM external_cash WHERE kind='"+kind+"' AND "+month("date");
        if(customersOnly) q+=" AND contract_amount<>0 AND customer_id IN (SELECT id::text FROM customers)";
        return q;
    }
    private Map<String,Metric> definitions(String role,PostSnapshot post) {
        var m=new LinkedHashMap<String,Metric>();
        if(role.equals("business")||role.equals("owner")) {
            add(m,"signed","本月合同签约","元",true,"已签署且未作废的施工合同，按签署日期统计。",CONTRACT);
            add(m,"customerNet","本月净回款","元",true,"有效合同期次或工程原单关联的财务实收减客户退款，按各笔有效发生日归月。",cash("RECEIPT",true)+" UNION ALL "+cash("REFUND",true));
            add(m,"newCustomers","本月新增","人",true,"本月登记的客户，每位客户只计一次。",CUSTOMER+month("c.create_time"));
            add(m,"visits","实际接待","人",true,"按实际发生日期统计本月到店客户并去重；店面讲解待补资料仍计入，空草稿、电话、预约和普通跟进不计入。",VISITS);
            String author=post.roleCode().equals("sales")?" AND author_user_id="+post.userId():post.roleCode().equals("sales-lead")&&post.teamId()!=null?" AND author_user_id IN (SELECT owner_user_id FROM customers)":"";
            add(m,"publications","发布内容","条",true,"已登记发布成功的内容，按实际发布时间统计。","SELECT id::text,title,platform subtitle,(published_at AT TIME ZONE 'Asia/Shanghai')::date date,0::bigint amount,'publication' source_type,work_id::text source_id,NULL::text customer_id,NULL::text project_id FROM fr_content_publication WHERE company_id=(SELECT org FROM cfg) AND status='published' AND "+month("published_at")+author);
            add(m,"opportunities","跟进商机","项",false,"有跟进记录、未流失且尚未签署施工合同的客户。",CUSTOMER+"c.last_follow_at IS NOT NULL AND NOT"+LOST+" AND NOT EXISTS(SELECT 1 FROM fr_sale_contract s WHERE s.company_id=c.company_id AND s.customer_id=c.id AND s.status='SIGNED' AND NOT s.deleted)");
            add(m,"budgets","待确认预算","项",false,"每位客户最新的预算版本，尚未登记客户确认且未签施工合同。","SELECT b.id::text id,c.name title,b.title||' · V'||b.version subtitle,(b.create_time AT TIME ZONE 'Asia/Shanghai')::date date,COALESCE(b.total_cents,0) amount,'budget' source_type,b.id::text source_id,c.id::text customer_id,NULL::text project_id FROM customers c JOIN LATERAL (SELECT * FROM fr_customer_scheme b WHERE b.customer_id=c.id AND b.company_id=c.company_id AND b.kind='BUDGET' ORDER BY version DESC LIMIT 1) b ON true WHERE b.confirmed_at IS NULL AND NOT EXISTS(SELECT 1 FROM fr_sale_contract s WHERE s.customer_id=c.id AND s.company_id=c.company_id AND s.status='SIGNED' AND NOT s.deleted)");
            add(m,"designs","设计办理中","单",false,"已提交、尚未完成工程接收的有效设计委托。",COMMISSION+"s.status NOT IN ('DRAFT','ACCEPTED','CANCELLED','VOID')");
            add(m,"commissions","设计委托","单",true,"外部委托按首次登记、旧委托按首次提交计入当月；变更、重试和旧单转换不重复计数。",FIRST_COMMISSION+month("(COALESCE(v.create_time,e.created_at) AT TIME ZONE 'Asia/Shanghai')"));
            add(m,"followups","待跟进","人",false,"尚未首次跟进，或约定的下次跟进日期已到（含今天）的客户；已流失不计入。",CUSTOMER.replace("(c.create_time AT TIME ZONE 'Asia/Shanghai')::date date","c.next_visit_date date")+"NOT"+LOST+" AND (c.last_follow_at IS NULL OR c.next_visit_date<=(SELECT today FROM cfg))");
            String legacyReady = COMMISSION+"s.status IN ('EXTERNAL_READY','DISPATCHED','HANDOVER_RETURNED') AND NOT EXISTS "
                    +"(SELECT 1 FROM fr_sale_contract k WHERE k.company_id=c.company_id AND k.customer_id=c.id AND k.status='SIGNED' AND NOT k.deleted AND k.signed_date IS NOT NULL)";
            add(m,"handover","待移交","项",false,"已签约待首次移交、工程退回待补充的客户及待移交的历史业务。",
                    SIGNED_CUSTOMER_HANDOVER+" UNION ALL "+CUSTOMER_HANDOVER+"h.status='RETURNED' UNION ALL "+legacyReady);
        }
        if(role.equals("engineering")||role.equals("owner")) {
            add(m,"building","在建项目","个",false,"当前处于施工中的工程。",PROJECT+"p.status='IN_PROGRESS'");
            add(m,"preparing","待开工","个",false,"已建档或已接收、尚未正式开工的工程。",PROJECT+"p.status='PENDING_START'");
            String pending = "h.status='PENDING'" + (role.equals("engineering") ? " AND h.manager_user_id="+post.userId() : "");
            add(m,"receiving","待接收","个",false,"已提交给工程接收人的最新待办。",HANDOVER+pending+" UNION ALL "+CUSTOMER_HANDOVER+pending);
            add(m,"nextNodes","近7天节点","个",false,"今天至未来6天计划到期、尚未完成的施工节点。",NODE.formatted("n.end_date")+"n.end_date BETWEEN (SELECT today FROM cfg) AND (SELECT today+6 FROM cfg)");
            add(m,"toDeliver","待交付","个",false,"施工节点已完成、尚未登记交付的项目。",PROJECT+"p.status='READY_DELIVER'");
            add(m,"delivered","本月交付","个",true,"按工程交付登记日期统计，每个项目计一次。","SELECT p.id::text id,p.name title,COALESCE(p.customer_name,'') subtitle,e.delivered_at date,0::bigint amount,'project' source_type,p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id FROM projects p JOIN fr_eng_closure e ON e.project_id=p.id AND e.company_id=p.company_id WHERE "+month("e.delivered_at"));
            add(m,"overdueNodes","逾期节点","个",false,"原计划完成日已过且未完成的节点，旧计划使用已登记的结束日。",NODE.formatted(BASELINE_END)+BASELINE_END+"<(SELECT today FROM cfg)");
            add(m,"materials","待到货材料","单",false,"采购资料齐全且无需财务重新确认、累计合格到货量仍不足的有效供货单；与工程材料待到货口径一致。","""
                SELECT s.id::text id,p.name title,COALESCE(s.supplier,'待补供应商') subtitle,s.promise_date date,
                       0::bigint amount,'material' source_type,s.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM fr_eng_supply s JOIN projects p ON p.id=s.project_id AND p.company_id=s.company_id
                JOIN fr_eng_material m ON m.id=s.material_id AND m.project_id=p.id AND m.company_id=p.company_id
                WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER')
                  AND m.status<>'CANCELLED' AND s.status<>'CANCELLED'
                  AND NOT (s.payable_id IS NOT NULL AND s.status='PENDING_TERMS')
                  AND coalesce(s.supplier,'') !~ '^[[:space:]]*
            String ownIssue=Set.of("engineer","project-manager").contains(post.roleCode())?" AND routing.handler="+post.userId():"";
            add(m,"rectifications","待整改","项",false,"待处理材料质检与未销项施工整改。工程岗位查看本人办理的整改，待分派单由项目负责人承接。","""
                SELECT r.id::text id,p.name title,'材料质检不合格 · 待处置' subtitle,r.occurred_at date,0::bigint amount,
                       'quality' source_type,r.supply_id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM fr_eng_supply_receipt r JOIN projects p ON p.id=r.project_id AND p.company_id=r.company_id
                WHERE r.quality='REJECTED' AND r.quality_resolution->>'result' IS DISTINCT FROM '更换后合格'
                UNION ALL SELECT r.id::text,p.name,r.title||CASE r.state WHEN 'REVIEW' THEN ' · 待复验' ELSE ' · 待整改' END||
                """+STATE_LABEL+"""
                       ,r.due_date,0::bigint,'issue',r.id::text,p.customer_id::text,p.id::text
                FROM fr_eng_rectification r JOIN projects p ON p.id=r.project_id AND p.company_id=r.company_id
                """+ROUTING+" WHERE r.state<>'CLOSED'"+ownIssue);
            add(m,"projectDue","到期款未收","个",false,"有到期未收施工合同款的项目，每个项目计一次；明细显示待收余额。","""
                SELECT p.id::text id,p.name title,(array_agg(d.subtitle ORDER BY t.due,d.id))[1] subtitle,
                    (array_agg(d.stage_code ORDER BY t.due,d.id))[1] stage_code,(array_agg(d.id ORDER BY t.due,d.id))[1] stage_id,
                    (array_agg(CASE WHEN d.date IS NULL THEN 'ENGINEERING_ESTIMATE' ELSE d.date_source END
                        ORDER BY t.due,d.id))[1] date_source,
                    min(t.due) date,sum(d.amount)::bigint amount,'project-receivable' source_type,
                    p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM projects p JOIN debts d ON d.project_id=p.id::text
                CROSS JOIN LATERAL (SELECT COALESCE(d.date,(
                    SELECT CASE WHEN d.stage_code IN ('SIGN_AFTER','START','first') THEN n.start_date ELSE n.end_date END
                    FROM fr_eng_plan_node n WHERE n.company_id=p.company_id AND n.project_id=p.id AND
                       (d.stage_code IN ('SIGN_AFTER','START','first') OR
                       (d.stage_code IN ('CAP_DONE','TOPPING') AND n.milestone='TOPPING') OR
                       (d.stage_code='BASE_DONE' AND n.status='DONE' AND COALESCE(n.milestone,'') NOT IN ('START','TOPPING')))
                    ORDER BY n.node_index,n.id LIMIT 1)) due) t
                WHERE d.amount>0 AND t.due<=(SELECT today FROM cfg) GROUP BY p.id,p.name,p.customer_id
                """);
            if (role.equals("owner")) {
                add(m,"projectDueReview","待确认项目归属","元",false,
                        "有待收余额但尚无同公司合同与工程的可核对原单关系，暂不计入项目到期待收。",
                        "SELECT * FROM debts WHERE source_type='receivable' AND project_id IS NULL AND amount>0");
            }
            add(m,"attention","需关注工程","个",false,"在办项目按逾期节点、未销项整改及材料质量异常去重，明细列出实际原因。","""
                SELECT p.id::text id,p.name title,reason.subtitle,(p.create_time AT TIME ZONE 'Asia/Shanghai')::date date,
                       0::bigint amount,'project' source_type,p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM projects p CROSS JOIN LATERAL (
                    SELECT concat_ws(' · ',
                      CASE WHEN EXISTS(SELECT 1 FROM fr_eng_plan_node n WHERE n.project_id=p.id AND n.company_id=p.company_id
                        AND n.status<>'DONE' AND COALESCE(n.baseline_end_date,n.end_date)<(SELECT today FROM cfg)) THEN '节点逾期' END,
                      CASE WHEN EXISTS(SELECT 1 FROM fr_eng_rectification i WHERE i.project_id=p.id AND i.company_id=p.company_id
                        AND i.state<>'CLOSED') THEN '整改未销项' END,
                      CASE WHEN EXISTS(SELECT 1 FROM fr_eng_supply_receipt r WHERE r.project_id=p.id AND r.company_id=p.company_id
                        AND r.quality='REJECTED' AND r.quality_resolution->>'result' IS DISTINCT FROM '更换后合格') THEN '材料质量异常' END
                    ) subtitle
                ) reason WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER') AND reason.subtitle<>''
                """);
        }
        if(role.equals("finance")||role.equals("owner")) {
            add(m,"received","已登记收款","元",true,"财务已登记的公司收款，包含经营收款及员工归还等。",cash("RECEIPT",false));
            add(m,"paid","已登记付款","元",true,"公司资金已核实付款；员工垫付不计，报销实际付出计一次。",cash("PAYMENT",false));
            add(m,"clientRefund","客户退款","元",true,"本月有效的已核实客户退款。", "SELECT id,title,subtitle,date,-amount amount,source_type,source_id,customer_id,project_id FROM ("+cash("REFUND",false)+") f");
            add(m,"expenseRefund","支出退回","元",true,"本月已核实退回公司账户的支出款。",cash("EXPENSE_REFUND",false));
            add(m,"net","收支净额","元",true,"已登记收款 + 支出退回 − 已登记付款 − 客户退款；不是利润或银行余额。","SELECT id,title,subtitle,date,CASE WHEN kind='PAYMENT' THEN -amount ELSE amount END amount,source_type,source_id,customer_id,project_id FROM external_cash WHERE "+month("date"));
            add(m,"receivable","待收余额","元",false,"有效施工合同分期及未迁移项目工程约定，减财务确认净实收；旧工程无到期日时只计入待收余额，不计入到期待收。","SELECT * FROM debts WHERE amount>0");
            add(m,"dueReceipt","到期待收","元",false,"约定到期日不晚于今天的施工合同待收款，包含逾期款。","SELECT * FROM debts WHERE amount>0 AND date<=(SELECT today FROM cfg)");
            add(m,"undatedReceipt","待收无到期日","元",false,"未登记财务到期日的待收期次，包含有工程节点提示的款项。","SELECT * FROM debts WHERE amount>0 AND date IS NULL");
            add(m,"payable","待付余额","元",false,"有效应付减实际核实付款；含员工待报销，扣除退款和冲抵影响。","SELECT * FROM obligations WHERE amount>0");
            add(m,"soonPayable","近期需付","元",false,"已逾期及今天至未来6天到期的待付款，未约定日期的款项不混入。","SELECT * FROM obligations WHERE amount>0 AND date<=(SELECT today+6 FROM cfg)");
            add(m,"undatedPayable","待付无到期日","元",false,"已有有效应付义务，尚未登记到期日。","SELECT * FROM obligations WHERE amount>0 AND date IS NULL");
            add(m,"reimbursements","待报销","笔",false,"员工垫付产生的正向未结报销应付；已包含在待付余额。","SELECT * FROM obligations WHERE amount>0 AND source_type='reimbursement'");
            add(m,"verify","待核实","笔",false,"业务或工程已申报、尚待财务登记的收款。","SELECT d.id::text id,c.name title,'合同到账申报 · 待核实' subtitle,d.received_date date,d.amount_cents amount,'declaration' source_type,d.id::text source_id,c.id::text customer_id,NULL::text project_id FROM fr_sale_collection_declaration d JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id WHERE d.status='PENDING'");
            add(m,"incomplete","待完善","笔",false,"已生效的收付款与退款中缺少交易号或凭据的记录。","SELECT id,title,subtitle,date,amount,source_type,source_id,customer_id,project_id FROM cash WHERE missing");
        }
        return m;
    }
    private static void add(Map<String,Metric> m,String key,String label,String unit,boolean monthly,String note,String sql) {m.put(key,new Metric(label,unit,monthly,note,sql));}
    private void authorize(PostSnapshot p,String role,String period) {
        if(!PerfMetrics.validPeriod(period)) throw exception(PERF_PERIOD_INVALID);
        if(!"store".equals(p.orgType())) throw exception(PERFORMANCE_FORBIDDEN);
        var permitted=switch(role) {
            case "business" -> Set.of("sales","sales-lead","boss","owner");
            case "engineering" -> Set.of("engineer","project-manager","boss","owner");
            case "finance" -> Set.of("finance","finance-lead","boss","owner");
            case "owner" -> Set.of("boss","owner");
            default -> Set.<String>of();
        };
        if(!permitted.contains(p.roleCode())) throw exception(PERFORMANCE_FORBIDDEN);
    }
    private Object[] args(PostSnapshot p,String period) {var begin=YearMonth.parse(period).atDay(1);return new Object[]{p.orgId(),begin,begin.plusMonths(1),LocalDate.now(ZoneId.of("Asia/Shanghai"))};}
    private String cte(PostSnapshot p) {
        String customerScope="";
        if(p.roleCode().equals("sales")) customerScope=" AND c.owner_user_id="+p.userId();
        if(p.roleCode().equals("sales-lead")&&p.teamId()!=null) {
            String teams=p.managedTeamIds().stream().map(String::valueOf).collect(java.util.stream.Collectors.joining(","));
            customerScope=" AND (c.owner_user_id="+p.userId()+(teams.isBlank()?"":" OR c.team_id IN ("+teams+")")+")";
        }
        String projectScope=Set.of("engineer","project-manager").contains(p.roleCode())?" AND (p.manager_user_id="+p.userId()+" OR p.assigned_engineer_user_id="+p.userId()+")":"";
        return "WITH cfg AS (SELECT ?::bigint org,?::date begin_date,?::date end_date,?::date today), customers AS (SELECT c.* FROM fr_customer c WHERE c.company_id=(SELECT org FROM cfg)"+customerScope+"), projects AS (SELECT p.* FROM fr_eng_project p WHERE p.company_id=(SELECT org FROM cfg)"+projectScope+"), "+COMMON;
    }
    private static final String COMMON="""
        valid_refunds AS (SELECT * FROM fr_fin_refund WHERE company_id=(SELECT org FROM cfg) AND status='已核实' AND replaced_by_id IS NULL AND NOT deleted),
        receipts AS (SELECT * FROM fr_fin_receipt WHERE company_id=(SELECT org FROM cfg)),
        """+ContractCashSql.ATTRIBUTION+"""
        , original_contract_links AS (
          SELECT DISTINCT a.company_id,p.id project_id,a.contract_id
          FROM contract_receipt_claims a JOIN fr_eng_project p ON p.company_id=a.company_id AND p.id=a.engineering_project_id
          WHERE a.contract_id IS NOT NULL AND a.contract_cents>0 AND p.sale_contract_id IS NULL
            AND (p.customer_id IS NULL OR p.customer_id=a.customer_id)
            AND NOT EXISTS (SELECT 1 FROM fr_eng_project other WHERE other.company_id=a.company_id AND other.sale_contract_id=a.contract_id)
        ), unique_contract_links AS (
          SELECT company_id,project_id,contract_id FROM (
            SELECT l.*,count(*) OVER (PARTITION BY company_id,project_id) contracts_per_project,
              count(*) OVER (PARTITION BY company_id,contract_id) projects_per_contract
            FROM original_contract_links l
          ) counted WHERE contracts_per_project=1 AND projects_per_contract=1
        ), project_contracts AS (
          SELECT p.id,p.company_id,COALESCE(p.sale_contract_id,l.contract_id) effective_contract_id
          FROM projects p LEFT JOIN unique_contract_links l ON l.company_id=p.company_id AND l.project_id=p.id
        ),
        signed_history AS (
          SELECT c.id,c.company_id,c.customer_id,
                 (v.occurred_at AT TIME ZONE 'Asia/Shanghai')::date AS void_date
          FROM fr_sale_contract c
          LEFT JOIN LATERAL (
            SELECT e.revision,e.occurred_at FROM pf_command_event e
            WHERE c.status='VOIDED' AND e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
              AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-void'
            ORDER BY e.revision LIMIT 1
          ) v ON true
          WHERE c.company_id=(SELECT org FROM cfg) AND NOT c.deleted
            AND c.signed_date<=(SELECT today FROM cfg)
            AND (c.status='SIGNED' OR (v.revision IS NOT NULL AND EXISTS (
              SELECT 1 FROM pf_command_event e
              WHERE e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
                AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-sign'
                AND e.revision<v.revision
            )))
        ),
        sale_terms AS (
          SELECT s.id,s.company_id,s.contract_id,s.customer_id,s.stage,
                 CASE WHEN h.stage_id IS NULL THEN s.amount_cents ELSE h.amount_cents END AS amount_cents,
                 CASE WHEN h.stage_id IS NULL THEN s.due_date ELSE h.due_date END AS due_date
          FROM signed_history c
          JOIN fr_sale_payment_stage s ON s.contract_id=c.id AND s.company_id=c.company_id
          LEFT JOIN LATERAL (
            SELECT h.stage_id,h.amount_cents,h.due_date,h.deleted
            FROM fr_sale_stage_before_change h
            WHERE h.company_id=s.company_id AND h.stage_id=s.id AND h.effective_on>(SELECT today FROM cfg)
            ORDER BY h.effective_on,h.contract_revision LIMIT 1
          ) h ON true
          WHERE (c.void_date IS NULL OR c.void_date>(SELECT today FROM cfg))
            AND NOT COALESCE(h.deleted,CASE WHEN c.void_date IS NOT NULL THEN false ELSE s.deleted END)
        ),
        cash AS (
          SELECT r.id::text id,r.name title,'已登记收款' subtitle,r.received_date date,r.amount_cents amount,'receipt'::text source_type,r.id::text source_id,COALESCE(a.customer_id,r.customer_id,p.customer_id)::text customer_id,r.project_id::text project_id,'RECEIPT' kind,(r.voucher_file_id IS NULL OR NULLIF(trim(r.transaction_no),'') IS NULL) missing,COALESCE(a.contract_cents,0) contract_amount
          FROM receipts r LEFT JOIN contract_receipt_claims a ON a.company_id=r.company_id AND a.receipt_id=r.id
          LEFT JOIN fr_eng_project p ON p.id=COALESCE(a.engineering_project_id,r.project_id) AND p.company_id=r.company_id
          WHERE r.status='已登记' AND NOT r.deleted
          UNION ALL SELECT m.id::text,COALESCE(q.stage,'付款'),COALESCE(q.recipient,'已核实付款'),m.pay_date,m.amount_cents,'payment',m.id::text,q.customer_id::text,m.project_id::text,'PAYMENT',(m.voucher_file_id IS NULL OR NULLIF(trim(m.transaction_no),'') IS NULL),0::bigint
          FROM fr_fin_payment m LEFT JOIN fr_fin_payable q ON q.id=m.payable_id AND q.company_id=m.company_id WHERE m.company_id=(SELECT org FROM cfg) AND m.status='已核实' AND m.funding_type='COMPANY' AND NOT m.deleted
          UNION ALL SELECT f.id::text,COALESCE(r.name,q.stage,'退款'),COALESCE(f.reason,'退款'),f.date,CASE WHEN f.refund_direction='client' THEN -f.amount_cents ELSE f.amount_cents END,'refund',f.id::text,COALESCE(a.customer_id,r.customer_id,q.customer_id,p.customer_id)::text,COALESCE(r.project_id,m.project_id)::text,CASE WHEN f.refund_direction='client' THEN 'REFUND' ELSE 'EXPENSE_REFUND' END,(f.voucher_file_id IS NULL OR NULLIF(trim(f.transaction_no),'') IS NULL),-COALESCE(fa.contract_cents,0)
          FROM valid_refunds f LEFT JOIN contract_refund_claims fa ON fa.company_id=f.company_id AND fa.refund_id=f.id
          LEFT JOIN contract_receipt_claims a ON a.company_id=f.company_id AND a.receipt_id=f.receipt_id
          LEFT JOIN receipts r ON r.id=f.receipt_id AND r.company_id=f.company_id LEFT JOIN fr_fin_payment m ON m.id=f.payment_id AND m.company_id=f.company_id LEFT JOIN fr_fin_payable q ON q.id=m.payable_id AND q.company_id=m.company_id LEFT JOIN fr_eng_project p ON p.id=r.project_id AND p.company_id=r.company_id WHERE f.refund_direction='client' OR f.funding_type='COMPANY'
        ),
        external_cash AS (
          SELECT c.* FROM cash c WHERE NOT EXISTS (
            SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=(SELECT org FROM cfg) AND t.kind='TRANSFER'
              AND ((c.kind='RECEIPT' AND t.receipt_id=c.source_id::bigint) OR (c.kind='PAYMENT' AND t.payment_id=c.source_id::bigint)))
        ),
        debts AS (
          SELECT s.stage stage_code,s.id::text id,s.id::text stage_id,c.name title,CASE s.stage WHEN 'SIGN_AFTER' THEN '签约后收款' WHEN 'BASE_DONE' THEN '基础完成款' WHEN 'CAP_DONE' THEN '封顶款' WHEN 'tail' THEN '交付尾款' ELSE s.stage END subtitle,s.due_date date,
          CASE WHEN s.due_date IS NULL THEN 'UNDATED' ELSE 'FINANCE_REGISTERED' END date_source,
          GREATEST(0,s.amount_cents-COALESCE(collected.collected,0))::bigint amount,
          'receivable'::text source_type,s.contract_id::text source_id,c.id::text customer_id,
          (SELECT min(p.id)::text FROM project_contracts p WHERE p.company_id=s.company_id AND p.effective_contract_id=s.contract_id HAVING count(*)=1) project_id
          FROM sale_terms s LEFT JOIN (
        """+UnifiedStageAccountPort.STAGE_NET+"""
          ) collected ON collected.stage_id=s.id AND collected.company_id=s.company_id JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id
          UNION ALL
          SELECT t.stage stage_code,t.id::text id,t.id::text stage_id,p.name title,
                 ('工程约定收款 · '||COALESCE(t.stage,'未分类'))::text subtitle,NULL::date date,'UNDATED',
                 GREATEST(0,t.amount_cents-COALESCE(collected.collected,0))::bigint amount,
                 'project-receivable'::text source_type,p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
          FROM projects p JOIN fr_eng_collection_term t ON t.company_id=p.company_id AND t.project_id=p.id
          CROSS JOIN LATERAL (
            SELECT COALESCE(sum(CASE WHEN x.receipt_id IS NULL THEN x.amount_cents ELSE
                r.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM valid_refunds f
                    WHERE f.company_id=r.company_id AND f.receipt_id=r.id AND f.date<=(SELECT today FROM cfg)),0)
              END),0)::bigint collected
            FROM fr_eng_collection x
            LEFT JOIN receipts r ON r.id=x.receipt_id AND r.company_id=x.company_id AND r.status='已登记' AND r.received_date<=(SELECT today FROM cfg) AND NOT r.deleted
            WHERE x.company_id=p.company_id AND x.project_id=p.id AND x.stage=t.stage AND x.occurred_at<=(SELECT today FROM cfg)
          ) collected
          WHERE (t.create_time AT TIME ZONE 'Asia/Shanghai')::date <= (SELECT today FROM cfg)
            AND NOT EXISTS (
              SELECT 1 FROM signed_history k WHERE k.company_id=p.company_id
                AND (k.id=p.sale_contract_id OR (p.sale_contract_id IS NULL AND k.customer_id=p.customer_id))
            )
            AND NOT EXISTS (
              SELECT 1 FROM fr_eng_collection x
              JOIN fr_sale_stage_receipt a ON a.receipt_id=x.receipt_id AND a.company_id=x.company_id
              JOIN sale_terms s ON s.id=a.stage_id AND s.company_id=a.company_id
              WHERE x.project_id=p.id AND x.company_id=p.company_id AND x.occurred_at<=(SELECT today FROM cfg)
            )
        ),
        obligations AS (
          SELECT q.id::text id,COALESCE(q.recipient,'待补收款方') title,COALESCE(q.stage,'待付款') subtitle,q.due_date date,
          CASE WHEN q.due_date IS NULL THEN 'UNDATED' ELSE 'FINANCE_REGISTERED' END date_source,
          (CASE WHEN q.source_type='reimbursement' THEN COALESCE((SELECT m.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM valid_refunds f WHERE f.payment_id=m.id AND f.funding_type='EMPLOYEE'),0) FROM fr_fin_payment m WHERE m.id::text=q.source_ref AND m.company_id=q.company_id AND m.status='已核实' AND NOT m.deleted),0) ELSE q.total_cents END
          -COALESCE((SELECT sum(LEAST(m.amount_cents-COALESCE(m.pending_link_cents,0),m.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM valid_refunds f WHERE f.payment_id=m.id),0))) FROM fr_fin_payment m WHERE m.payable_id=q.id AND m.company_id=q.company_id AND m.status='已核实' AND NOT m.deleted),0)
          +CASE WHEN q.source_type='reimbursement' THEN COALESCE((SELECT sum(r.amount_cents) FROM fr_fin_receipt r WHERE r.company_id=q.company_id AND r.source_ref='employee-recovery:'||q.id AND r.status='已登记' AND NOT r.deleted),0) ELSE 0 END)::bigint amount,
          CASE WHEN q.source_type='reimbursement' THEN 'reimbursement' ELSE 'payable' END source_type,q.id::text source_id,q.customer_id::text customer_id,q.project_id::text project_id
          FROM fr_fin_payable q WHERE q.company_id=(SELECT org FROM cfg) AND NOT q.deleted AND q.status<>'已作废'
        )
        """;
    private String query(PostSnapshot p,Metric m) {
        // cash 内部辅助列不向客户端暴露，所有指标共享这九个稳定字段。
        return cte(p)+", rows AS ("+m.sql()+") ";
    }
    private Map<String,Object> summary(PostSnapshot p,String key,Metric m,String period) {
        var sums=jdbc.queryForMap(query(p,m)+"SELECT count(*) total,COALESCE(sum(amount),0) cents,count(*) FILTER(WHERE date<(SELECT today FROM cfg)) overdue_count,COALESCE(sum(amount) FILTER(WHERE date<(SELECT today FROM cfg)),0) overdue_cents,min(date) first_date FROM rows",args(p,period));
        var out=new LinkedHashMap<String,Object>();out.put("key",key);out.put("label",m.label());out.put("unit",m.unit());out.put("monthly",m.monthly());out.put("note",m.note());out.putAll(sums);out.put("centsExact",sums.get("cents").toString());return out;
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> home(PostSnapshot post,String role,String period) {
        authorize(post,role,period);var out=new LinkedHashMap<String,Object>();
        for(var e:definitions(role,post).entrySet())out.put(e.getKey(),summary(post,e.getKey(),e.getValue(),period));
        return Map.of("period",period,"role",role,"asOf",LocalDate.now(ZoneId.of("Asia/Shanghai")).toString(),"metrics",out);
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> financialRecord(PostSnapshot post, String role, String period, String key, String type, long id) {
        authorize(post,role,period);
        var metric=definitions(role,post).get(key);
        if(metric==null) throw exception(PERF_INPUT_INVALID,"无效指标");
        String projection=switch(type) {
            case "contract" -> "SELECT id,company_id,status,\'已签署施工合同\' description,total_cents original_cents FROM fr_sale_contract WHERE NOT deleted";
            case "receivable" -> "SELECT id,company_id,stage status,\'合同约定收款期次\' description,amount_cents original_cents FROM fr_sale_payment_stage WHERE NOT deleted";
            case "receipt" -> "SELECT id,company_id,status,name description,amount_cents original_cents FROM fr_fin_receipt WHERE NOT deleted";
            case "payment" -> "SELECT id,company_id,status,'公司付款' description,amount_cents original_cents FROM fr_fin_payment WHERE NOT deleted";
            case "refund" -> "SELECT id,company_id,status,reason description,amount_cents original_cents FROM fr_fin_refund WHERE NOT deleted";
            case "payable","reimbursement" -> "SELECT id,company_id,status,recipient description,total_cents original_cents FROM fr_fin_payable WHERE NOT deleted";
            default -> throw exception(PERF_INPUT_INVALID,"无效原单类型");
        };
        var params=new ArrayList<>(Arrays.asList(args(post,period)));
        params.add(type);
        params.add(id);
        // Recheck membership at read time, including company, sales ownership, metric and month.
        var rows=jdbc.queryForList(query(post,metric)+"SELECT r.id,r.title,r.subtitle,r.date::text,r.amount,"+
            "r.customer_id,r.project_id,f.status,f.description,f.original_cents FROM rows r JOIN ("+projection+
            ") f ON f.id::text="+("receivable".equals(type)?"r.id":"r.source_id")+" AND f.company_id=(SELECT org FROM cfg) WHERE r.source_type=? AND f.id=?",params.toArray());
        if(rows.size()!=1) throw exception(PERF_INPUT_INVALID,"该原单不在当前指标或岗位范围内");
        return rows.get(0);
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> detail(PostSnapshot post,String role,String period,String key,int page) {
        authorize(post,role,period);var metric=definitions(role,post).get(key);
        if(metric==null||page<1||page>100000) throw exception(PERF_INPUT_INVALID,"指标或页码无效");
        var out=summary(post,key,metric,period);out.put("period",period);out.put("page",page);out.put("pageSize",30);
        var args=new ArrayList<>(Arrays.asList(args(post,period)));args.add((page-1)*30);
        String routing = switch(key) {
            case "projectDue","projectDueReview","receivable","dueReceipt","undatedReceipt" -> ",stage_code,stage_id,date_source";
            case "payable","soonPayable","undatedPayable","reimbursements" -> ",date_source";
            case "nextNodes","overdueNodes" -> ",milestone";
            default -> "";
        };
        out.put("rows",jdbc.queryForList(query(post,metric)+"SELECT id,title,subtitle,date::text,amount,amount::text amount_cents,source_type,source_id,customer_id,project_id"+routing+" FROM rows ORDER BY date DESC NULLS LAST,source_type,id LIMIT 30 OFFSET ?",args.toArray()));
        return out;
    }
}

                  AND coalesce(s.unit_price_cents,0)>0 AND coalesce(s.basis,'') !~ '^[[:space:]]*
            String ownIssue=Set.of("engineer","project-manager").contains(post.roleCode())?" AND routing.handler="+post.userId():"";
            add(m,"rectifications","待整改","项",false,"待处理材料质检与未销项施工整改。工程岗位查看本人办理的整改，待分派单由项目负责人承接。","""
                SELECT r.id::text id,p.name title,'材料质检不合格 · 待处置' subtitle,r.occurred_at date,0::bigint amount,
                       'quality' source_type,r.supply_id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM fr_eng_supply_receipt r JOIN projects p ON p.id=r.project_id AND p.company_id=r.company_id
                WHERE r.quality='REJECTED' AND r.quality_resolution->>'result' IS DISTINCT FROM '更换后合格'
                UNION ALL SELECT r.id::text,p.name,r.title||CASE r.state WHEN 'REVIEW' THEN ' · 待复验' ELSE ' · 待整改' END||
                """+STATE_LABEL+"""
                       ,r.due_date,0::bigint,'issue',r.id::text,p.customer_id::text,p.id::text
                FROM fr_eng_rectification r JOIN projects p ON p.id=r.project_id AND p.company_id=r.company_id
                """+ROUTING+" WHERE r.state<>'CLOSED'"+ownIssue);
            add(m,"projectDue","到期款未收","个",false,"有到期未收施工合同款的项目，每个项目计一次；明细显示待收余额。","""
                SELECT p.id::text id,p.name title,(array_agg(d.subtitle ORDER BY t.due,d.id))[1] subtitle,
                    (array_agg(d.stage_code ORDER BY t.due,d.id))[1] stage_code,(array_agg(d.id ORDER BY t.due,d.id))[1] stage_id,
                    (array_agg(CASE WHEN d.date IS NULL THEN 'ENGINEERING_ESTIMATE' ELSE d.date_source END
                        ORDER BY t.due,d.id))[1] date_source,
                    min(t.due) date,sum(d.amount)::bigint amount,'project-receivable' source_type,
                    p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM projects p JOIN debts d ON d.project_id=p.id::text
                CROSS JOIN LATERAL (SELECT COALESCE(d.date,(
                    SELECT CASE WHEN d.stage_code IN ('SIGN_AFTER','START','first') THEN n.start_date ELSE n.end_date END
                    FROM fr_eng_plan_node n WHERE n.company_id=p.company_id AND n.project_id=p.id AND
                       (d.stage_code IN ('SIGN_AFTER','START','first') OR
                       (d.stage_code IN ('CAP_DONE','TOPPING') AND n.milestone='TOPPING') OR
                       (d.stage_code='BASE_DONE' AND n.status='DONE' AND COALESCE(n.milestone,'') NOT IN ('START','TOPPING')))
                    ORDER BY n.node_index,n.id LIMIT 1)) due) t
                WHERE d.amount>0 AND t.due<=(SELECT today FROM cfg) GROUP BY p.id,p.name,p.customer_id
                """);
            if (role.equals("owner")) {
                add(m,"projectDueReview","待确认项目归属","元",false,
                        "有待收余额但尚无同公司合同与工程的可核对原单关系，暂不计入项目到期待收。",
                        "SELECT * FROM debts WHERE source_type='receivable' AND project_id IS NULL AND amount>0");
            }
            add(m,"attention","需关注工程","个",false,"在办项目按逾期节点、未销项整改及材料质量异常去重，明细列出实际原因。","""
                SELECT p.id::text id,p.name title,reason.subtitle,(p.create_time AT TIME ZONE 'Asia/Shanghai')::date date,
                       0::bigint amount,'project' source_type,p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM projects p CROSS JOIN LATERAL (
                    SELECT concat_ws(' · ',
                      CASE WHEN EXISTS(SELECT 1 FROM fr_eng_plan_node n WHERE n.project_id=p.id AND n.company_id=p.company_id
                        AND n.status<>'DONE' AND COALESCE(n.baseline_end_date,n.end_date)<(SELECT today FROM cfg)) THEN '节点逾期' END,
                      CASE WHEN EXISTS(SELECT 1 FROM fr_eng_rectification i WHERE i.project_id=p.id AND i.company_id=p.company_id
                        AND i.state<>'CLOSED') THEN '整改未销项' END,
                      CASE WHEN EXISTS(SELECT 1 FROM fr_eng_supply_receipt r WHERE r.project_id=p.id AND r.company_id=p.company_id
                        AND r.quality='REJECTED' AND r.quality_resolution->>'result' IS DISTINCT FROM '更换后合格') THEN '材料质量异常' END
                    ) subtitle
                ) reason WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER') AND reason.subtitle<>''
                """);
        }
        if(role.equals("finance")||role.equals("owner")) {
            add(m,"received","已登记收款","元",true,"财务已登记的公司收款，包含经营收款及员工归还等。",cash("RECEIPT",false));
            add(m,"paid","已登记付款","元",true,"公司资金已核实付款；员工垫付不计，报销实际付出计一次。",cash("PAYMENT",false));
            add(m,"clientRefund","客户退款","元",true,"本月有效的已核实客户退款。", "SELECT id,title,subtitle,date,-amount amount,source_type,source_id,customer_id,project_id FROM ("+cash("REFUND",false)+") f");
            add(m,"expenseRefund","支出退回","元",true,"本月已核实退回公司账户的支出款。",cash("EXPENSE_REFUND",false));
            add(m,"net","收支净额","元",true,"已登记收款 + 支出退回 − 已登记付款 − 客户退款；不是利润或银行余额。","SELECT id,title,subtitle,date,CASE WHEN kind='PAYMENT' THEN -amount ELSE amount END amount,source_type,source_id,customer_id,project_id FROM external_cash WHERE "+month("date"));
            add(m,"receivable","待收余额","元",false,"有效施工合同分期及未迁移项目工程约定，减财务确认净实收；旧工程无到期日时只计入待收余额，不计入到期待收。","SELECT * FROM debts WHERE amount>0");
            add(m,"dueReceipt","到期待收","元",false,"约定到期日不晚于今天的施工合同待收款，包含逾期款。","SELECT * FROM debts WHERE amount>0 AND date<=(SELECT today FROM cfg)");
            add(m,"undatedReceipt","待收无到期日","元",false,"未登记财务到期日的待收期次，包含有工程节点提示的款项。","SELECT * FROM debts WHERE amount>0 AND date IS NULL");
            add(m,"payable","待付余额","元",false,"有效应付减实际核实付款；含员工待报销，扣除退款和冲抵影响。","SELECT * FROM obligations WHERE amount>0");
            add(m,"soonPayable","近期需付","元",false,"已逾期及今天至未来6天到期的待付款，未约定日期的款项不混入。","SELECT * FROM obligations WHERE amount>0 AND date<=(SELECT today+6 FROM cfg)");
            add(m,"undatedPayable","待付无到期日","元",false,"已有有效应付义务，尚未登记到期日。","SELECT * FROM obligations WHERE amount>0 AND date IS NULL");
            add(m,"reimbursements","待报销","笔",false,"员工垫付产生的正向未结报销应付；已包含在待付余额。","SELECT * FROM obligations WHERE amount>0 AND source_type='reimbursement'");
            add(m,"verify","待核实","笔",false,"业务或工程已申报、尚待财务登记的收款。","SELECT d.id::text id,c.name title,'合同到账申报 · 待核实' subtitle,d.received_date date,d.amount_cents amount,'declaration' source_type,d.id::text source_id,c.id::text customer_id,NULL::text project_id FROM fr_sale_collection_declaration d JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id WHERE d.status='PENDING'");
            add(m,"incomplete","待完善","笔",false,"已生效的收付款与退款中缺少交易号或凭据的记录。","SELECT id,title,subtitle,date,amount,source_type,source_id,customer_id,project_id FROM cash WHERE missing");
        }
        return m;
    }
    private static void add(Map<String,Metric> m,String key,String label,String unit,boolean monthly,String note,String sql) {m.put(key,new Metric(label,unit,monthly,note,sql));}
    private void authorize(PostSnapshot p,String role,String period) {
        if(!PerfMetrics.validPeriod(period)) throw exception(PERF_PERIOD_INVALID);
        if(!"store".equals(p.orgType())) throw exception(PERFORMANCE_FORBIDDEN);
        var permitted=switch(role) {
            case "business" -> Set.of("sales","sales-lead","boss","owner");
            case "engineering" -> Set.of("engineer","project-manager","boss","owner");
            case "finance" -> Set.of("finance","finance-lead","boss","owner");
            case "owner" -> Set.of("boss","owner");
            default -> Set.<String>of();
        };
        if(!permitted.contains(p.roleCode())) throw exception(PERFORMANCE_FORBIDDEN);
    }
    private Object[] args(PostSnapshot p,String period) {var begin=YearMonth.parse(period).atDay(1);return new Object[]{p.orgId(),begin,begin.plusMonths(1),LocalDate.now(ZoneId.of("Asia/Shanghai"))};}
    private String cte(PostSnapshot p) {
        String customerScope="";
        if(p.roleCode().equals("sales")) customerScope=" AND c.owner_user_id="+p.userId();
        if(p.roleCode().equals("sales-lead")&&p.teamId()!=null) {
            String teams=p.managedTeamIds().stream().map(String::valueOf).collect(java.util.stream.Collectors.joining(","));
            customerScope=" AND (c.owner_user_id="+p.userId()+(teams.isBlank()?"":" OR c.team_id IN ("+teams+")")+")";
        }
        String projectScope=Set.of("engineer","project-manager").contains(p.roleCode())?" AND (p.manager_user_id="+p.userId()+" OR p.assigned_engineer_user_id="+p.userId()+")":"";
        return "WITH cfg AS (SELECT ?::bigint org,?::date begin_date,?::date end_date,?::date today), customers AS (SELECT c.* FROM fr_customer c WHERE c.company_id=(SELECT org FROM cfg)"+customerScope+"), projects AS (SELECT p.* FROM fr_eng_project p WHERE p.company_id=(SELECT org FROM cfg)"+projectScope+"), "+COMMON;
    }
    private static final String COMMON="""
        valid_refunds AS (SELECT * FROM fr_fin_refund WHERE company_id=(SELECT org FROM cfg) AND status='已核实' AND replaced_by_id IS NULL AND NOT deleted),
        receipts AS (SELECT * FROM fr_fin_receipt WHERE company_id=(SELECT org FROM cfg)),
        """+ContractCashSql.ATTRIBUTION+"""
        , original_contract_links AS (
          SELECT DISTINCT a.company_id,p.id project_id,a.contract_id
          FROM contract_receipt_claims a JOIN fr_eng_project p ON p.company_id=a.company_id AND p.id=a.engineering_project_id
          WHERE a.contract_id IS NOT NULL AND a.contract_cents>0 AND p.sale_contract_id IS NULL
            AND (p.customer_id IS NULL OR p.customer_id=a.customer_id)
            AND NOT EXISTS (SELECT 1 FROM fr_eng_project other WHERE other.company_id=a.company_id AND other.sale_contract_id=a.contract_id)
        ), unique_contract_links AS (
          SELECT company_id,project_id,contract_id FROM (
            SELECT l.*,count(*) OVER (PARTITION BY company_id,project_id) contracts_per_project,
              count(*) OVER (PARTITION BY company_id,contract_id) projects_per_contract
            FROM original_contract_links l
          ) counted WHERE contracts_per_project=1 AND projects_per_contract=1
        ), project_contracts AS (
          SELECT p.id,p.company_id,COALESCE(p.sale_contract_id,l.contract_id) effective_contract_id
          FROM projects p LEFT JOIN unique_contract_links l ON l.company_id=p.company_id AND l.project_id=p.id
        ),
        signed_history AS (
          SELECT c.id,c.company_id,c.customer_id,
                 (v.occurred_at AT TIME ZONE 'Asia/Shanghai')::date AS void_date
          FROM fr_sale_contract c
          LEFT JOIN LATERAL (
            SELECT e.revision,e.occurred_at FROM pf_command_event e
            WHERE c.status='VOIDED' AND e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
              AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-void'
            ORDER BY e.revision LIMIT 1
          ) v ON true
          WHERE c.company_id=(SELECT org FROM cfg) AND NOT c.deleted
            AND c.signed_date<=(SELECT today FROM cfg)
            AND (c.status='SIGNED' OR (v.revision IS NOT NULL AND EXISTS (
              SELECT 1 FROM pf_command_event e
              WHERE e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
                AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-sign'
                AND e.revision<v.revision
            )))
        ),
        sale_terms AS (
          SELECT s.id,s.company_id,s.contract_id,s.customer_id,s.stage,
                 CASE WHEN h.stage_id IS NULL THEN s.amount_cents ELSE h.amount_cents END AS amount_cents,
                 CASE WHEN h.stage_id IS NULL THEN s.due_date ELSE h.due_date END AS due_date
          FROM signed_history c
          JOIN fr_sale_payment_stage s ON s.contract_id=c.id AND s.company_id=c.company_id
          LEFT JOIN LATERAL (
            SELECT h.stage_id,h.amount_cents,h.due_date,h.deleted
            FROM fr_sale_stage_before_change h
            WHERE h.company_id=s.company_id AND h.stage_id=s.id AND h.effective_on>(SELECT today FROM cfg)
            ORDER BY h.effective_on,h.contract_revision LIMIT 1
          ) h ON true
          WHERE (c.void_date IS NULL OR c.void_date>(SELECT today FROM cfg))
            AND NOT COALESCE(h.deleted,CASE WHEN c.void_date IS NOT NULL THEN false ELSE s.deleted END)
        ),
        cash AS (
          SELECT r.id::text id,r.name title,'已登记收款' subtitle,r.received_date date,r.amount_cents amount,'receipt'::text source_type,r.id::text source_id,COALESCE(a.customer_id,r.customer_id,p.customer_id)::text customer_id,r.project_id::text project_id,'RECEIPT' kind,(r.voucher_file_id IS NULL OR NULLIF(trim(r.transaction_no),'') IS NULL) missing,COALESCE(a.contract_cents,0) contract_amount
          FROM receipts r LEFT JOIN contract_receipt_claims a ON a.company_id=r.company_id AND a.receipt_id=r.id
          LEFT JOIN fr_eng_project p ON p.id=COALESCE(a.engineering_project_id,r.project_id) AND p.company_id=r.company_id
          WHERE r.status='已登记' AND NOT r.deleted
          UNION ALL SELECT m.id::text,COALESCE(q.stage,'付款'),COALESCE(q.recipient,'已核实付款'),m.pay_date,m.amount_cents,'payment',m.id::text,q.customer_id::text,m.project_id::text,'PAYMENT',(m.voucher_file_id IS NULL OR NULLIF(trim(m.transaction_no),'') IS NULL),0::bigint
          FROM fr_fin_payment m LEFT JOIN fr_fin_payable q ON q.id=m.payable_id AND q.company_id=m.company_id WHERE m.company_id=(SELECT org FROM cfg) AND m.status='已核实' AND m.funding_type='COMPANY' AND NOT m.deleted
          UNION ALL SELECT f.id::text,COALESCE(r.name,q.stage,'退款'),COALESCE(f.reason,'退款'),f.date,CASE WHEN f.refund_direction='client' THEN -f.amount_cents ELSE f.amount_cents END,'refund',f.id::text,COALESCE(a.customer_id,r.customer_id,q.customer_id,p.customer_id)::text,COALESCE(r.project_id,m.project_id)::text,CASE WHEN f.refund_direction='client' THEN 'REFUND' ELSE 'EXPENSE_REFUND' END,(f.voucher_file_id IS NULL OR NULLIF(trim(f.transaction_no),'') IS NULL),-COALESCE(fa.contract_cents,0)
          FROM valid_refunds f LEFT JOIN contract_refund_claims fa ON fa.company_id=f.company_id AND fa.refund_id=f.id
          LEFT JOIN contract_receipt_claims a ON a.company_id=f.company_id AND a.receipt_id=f.receipt_id
          LEFT JOIN receipts r ON r.id=f.receipt_id AND r.company_id=f.company_id LEFT JOIN fr_fin_payment m ON m.id=f.payment_id AND m.company_id=f.company_id LEFT JOIN fr_fin_payable q ON q.id=m.payable_id AND q.company_id=m.company_id LEFT JOIN fr_eng_project p ON p.id=r.project_id AND p.company_id=r.company_id WHERE f.refund_direction='client' OR f.funding_type='COMPANY'
        ),
        external_cash AS (
          SELECT c.* FROM cash c WHERE NOT EXISTS (
            SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=(SELECT org FROM cfg) AND t.kind='TRANSFER'
              AND ((c.kind='RECEIPT' AND t.receipt_id=c.source_id::bigint) OR (c.kind='PAYMENT' AND t.payment_id=c.source_id::bigint)))
        ),
        debts AS (
          SELECT s.stage stage_code,s.id::text id,s.id::text stage_id,c.name title,CASE s.stage WHEN 'SIGN_AFTER' THEN '签约后收款' WHEN 'BASE_DONE' THEN '基础完成款' WHEN 'CAP_DONE' THEN '封顶款' WHEN 'tail' THEN '交付尾款' ELSE s.stage END subtitle,s.due_date date,
          CASE WHEN s.due_date IS NULL THEN 'UNDATED' ELSE 'FINANCE_REGISTERED' END date_source,
          GREATEST(0,s.amount_cents-COALESCE(collected.collected,0))::bigint amount,
          'receivable'::text source_type,s.contract_id::text source_id,c.id::text customer_id,
          (SELECT min(p.id)::text FROM project_contracts p WHERE p.company_id=s.company_id AND p.effective_contract_id=s.contract_id HAVING count(*)=1) project_id
          FROM sale_terms s LEFT JOIN (
        """+UnifiedStageAccountPort.STAGE_NET+"""
          ) collected ON collected.stage_id=s.id AND collected.company_id=s.company_id JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id
          UNION ALL
          SELECT t.stage stage_code,t.id::text id,t.id::text stage_id,p.name title,
                 ('工程约定收款 · '||COALESCE(t.stage,'未分类'))::text subtitle,NULL::date date,'UNDATED',
                 GREATEST(0,t.amount_cents-COALESCE(collected.collected,0))::bigint amount,
                 'project-receivable'::text source_type,p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
          FROM projects p JOIN fr_eng_collection_term t ON t.company_id=p.company_id AND t.project_id=p.id
          CROSS JOIN LATERAL (
            SELECT COALESCE(sum(CASE WHEN x.receipt_id IS NULL THEN x.amount_cents ELSE
                r.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM valid_refunds f
                    WHERE f.company_id=r.company_id AND f.receipt_id=r.id AND f.date<=(SELECT today FROM cfg)),0)
              END),0)::bigint collected
            FROM fr_eng_collection x
            LEFT JOIN receipts r ON r.id=x.receipt_id AND r.company_id=x.company_id AND r.status='已登记' AND r.received_date<=(SELECT today FROM cfg) AND NOT r.deleted
            WHERE x.company_id=p.company_id AND x.project_id=p.id AND x.stage=t.stage AND x.occurred_at<=(SELECT today FROM cfg)
          ) collected
          WHERE (t.create_time AT TIME ZONE 'Asia/Shanghai')::date <= (SELECT today FROM cfg)
            AND NOT EXISTS (
              SELECT 1 FROM signed_history k WHERE k.company_id=p.company_id
                AND (k.id=p.sale_contract_id OR (p.sale_contract_id IS NULL AND k.customer_id=p.customer_id))
            )
            AND NOT EXISTS (
              SELECT 1 FROM fr_eng_collection x
              JOIN fr_sale_stage_receipt a ON a.receipt_id=x.receipt_id AND a.company_id=x.company_id
              JOIN sale_terms s ON s.id=a.stage_id AND s.company_id=a.company_id
              WHERE x.project_id=p.id AND x.company_id=p.company_id AND x.occurred_at<=(SELECT today FROM cfg)
            )
        ),
        obligations AS (
          SELECT q.id::text id,COALESCE(q.recipient,'待补收款方') title,COALESCE(q.stage,'待付款') subtitle,q.due_date date,
          CASE WHEN q.due_date IS NULL THEN 'UNDATED' ELSE 'FINANCE_REGISTERED' END date_source,
          (CASE WHEN q.source_type='reimbursement' THEN COALESCE((SELECT m.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM valid_refunds f WHERE f.payment_id=m.id AND f.funding_type='EMPLOYEE'),0) FROM fr_fin_payment m WHERE m.id::text=q.source_ref AND m.company_id=q.company_id AND m.status='已核实' AND NOT m.deleted),0) ELSE q.total_cents END
          -COALESCE((SELECT sum(LEAST(m.amount_cents-COALESCE(m.pending_link_cents,0),m.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM valid_refunds f WHERE f.payment_id=m.id),0))) FROM fr_fin_payment m WHERE m.payable_id=q.id AND m.company_id=q.company_id AND m.status='已核实' AND NOT m.deleted),0)
          +CASE WHEN q.source_type='reimbursement' THEN COALESCE((SELECT sum(r.amount_cents) FROM fr_fin_receipt r WHERE r.company_id=q.company_id AND r.source_ref='employee-recovery:'||q.id AND r.status='已登记' AND NOT r.deleted),0) ELSE 0 END)::bigint amount,
          CASE WHEN q.source_type='reimbursement' THEN 'reimbursement' ELSE 'payable' END source_type,q.id::text source_id,q.customer_id::text customer_id,q.project_id::text project_id
          FROM fr_fin_payable q WHERE q.company_id=(SELECT org FROM cfg) AND NOT q.deleted AND q.status<>'已作废'
        )
        """;
    private String query(PostSnapshot p,Metric m) {
        // cash 内部辅助列不向客户端暴露，所有指标共享这九个稳定字段。
        return cte(p)+", rows AS ("+m.sql()+") ";
    }
    private Map<String,Object> summary(PostSnapshot p,String key,Metric m,String period) {
        var sums=jdbc.queryForMap(query(p,m)+"SELECT count(*) total,COALESCE(sum(amount),0) cents,count(*) FILTER(WHERE date<(SELECT today FROM cfg)) overdue_count,COALESCE(sum(amount) FILTER(WHERE date<(SELECT today FROM cfg)),0) overdue_cents,min(date) first_date FROM rows",args(p,period));
        var out=new LinkedHashMap<String,Object>();out.put("key",key);out.put("label",m.label());out.put("unit",m.unit());out.put("monthly",m.monthly());out.put("note",m.note());out.putAll(sums);out.put("centsExact",sums.get("cents").toString());return out;
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> home(PostSnapshot post,String role,String period) {
        authorize(post,role,period);var out=new LinkedHashMap<String,Object>();
        for(var e:definitions(role,post).entrySet())out.put(e.getKey(),summary(post,e.getKey(),e.getValue(),period));
        return Map.of("period",period,"role",role,"asOf",LocalDate.now(ZoneId.of("Asia/Shanghai")).toString(),"metrics",out);
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> financialRecord(PostSnapshot post, String role, String period, String key, String type, long id) {
        authorize(post,role,period);
        var metric=definitions(role,post).get(key);
        if(metric==null) throw exception(PERF_INPUT_INVALID,"无效指标");
        String projection=switch(type) {
            case "contract" -> "SELECT id,company_id,status,\'已签署施工合同\' description,total_cents original_cents FROM fr_sale_contract WHERE NOT deleted";
            case "receivable" -> "SELECT id,company_id,stage status,\'合同约定收款期次\' description,amount_cents original_cents FROM fr_sale_payment_stage WHERE NOT deleted";
            case "receipt" -> "SELECT id,company_id,status,name description,amount_cents original_cents FROM fr_fin_receipt WHERE NOT deleted";
            case "payment" -> "SELECT id,company_id,status,'公司付款' description,amount_cents original_cents FROM fr_fin_payment WHERE NOT deleted";
            case "refund" -> "SELECT id,company_id,status,reason description,amount_cents original_cents FROM fr_fin_refund WHERE NOT deleted";
            case "payable","reimbursement" -> "SELECT id,company_id,status,recipient description,total_cents original_cents FROM fr_fin_payable WHERE NOT deleted";
            default -> throw exception(PERF_INPUT_INVALID,"无效原单类型");
        };
        var params=new ArrayList<>(Arrays.asList(args(post,period)));
        params.add(type);
        params.add(id);
        // Recheck membership at read time, including company, sales ownership, metric and month.
        var rows=jdbc.queryForList(query(post,metric)+"SELECT r.id,r.title,r.subtitle,r.date::text,r.amount,"+
            "r.customer_id,r.project_id,f.status,f.description,f.original_cents FROM rows r JOIN ("+projection+
            ") f ON f.id::text="+("receivable".equals(type)?"r.id":"r.source_id")+" AND f.company_id=(SELECT org FROM cfg) WHERE r.source_type=? AND f.id=?",params.toArray());
        if(rows.size()!=1) throw exception(PERF_INPUT_INVALID,"该原单不在当前指标或岗位范围内");
        return rows.get(0);
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> detail(PostSnapshot post,String role,String period,String key,int page) {
        authorize(post,role,period);var metric=definitions(role,post).get(key);
        if(metric==null||page<1||page>100000) throw exception(PERF_INPUT_INVALID,"指标或页码无效");
        var out=summary(post,key,metric,period);out.put("period",period);out.put("page",page);out.put("pageSize",30);
        var args=new ArrayList<>(Arrays.asList(args(post,period)));args.add((page-1)*30);
        String routing = switch(key) {
            case "projectDue","projectDueReview","receivable","dueReceipt","undatedReceipt" -> ",stage_code,stage_id,date_source";
            case "payable","soonPayable","undatedPayable","reimbursements" -> ",date_source";
            case "nextNodes","overdueNodes" -> ",milestone";
            default -> "";
        };
        out.put("rows",jdbc.queryForList(query(post,metric)+"SELECT id,title,subtitle,date::text,amount,amount::text amount_cents,source_type,source_id,customer_id,project_id"+routing+" FROM rows ORDER BY date DESC NULLS LAST,source_type,id LIMIT 30 OFFSET ?",args.toArray()));
        return out;
    }
}

                  AND m.quantity>COALESCE((
                    SELECT sum(r.actual_quantity) FROM fr_eng_supply_receipt r
                    WHERE r.supply_id=s.id AND r.company_id=s.company_id AND r.project_id=s.project_id
                      AND r.kind IN ('RECEIPT','RESHIP') AND r.actual_quantity IS NOT NULL
                      AND (coalesce(r.quality,'')='OK' OR strpos(coalesce(r.quality_resolution::text,''), '"更换后合格"')>0)
                  ),0)
                """);
            String ownIssue=Set.of("engineer","project-manager").contains(post.roleCode())?" AND routing.handler="+post.userId():"";
            add(m,"rectifications","待整改","项",false,"待处理材料质检与未销项施工整改。工程岗位查看本人办理的整改，待分派单由项目负责人承接。","""
                SELECT r.id::text id,p.name title,'材料质检不合格 · 待处置' subtitle,r.occurred_at date,0::bigint amount,
                       'quality' source_type,r.supply_id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM fr_eng_supply_receipt r JOIN projects p ON p.id=r.project_id AND p.company_id=r.company_id
                WHERE r.quality='REJECTED' AND r.quality_resolution->>'result' IS DISTINCT FROM '更换后合格'
                UNION ALL SELECT r.id::text,p.name,r.title||CASE r.state WHEN 'REVIEW' THEN ' · 待复验' ELSE ' · 待整改' END||
                """+STATE_LABEL+"""
                       ,r.due_date,0::bigint,'issue',r.id::text,p.customer_id::text,p.id::text
                FROM fr_eng_rectification r JOIN projects p ON p.id=r.project_id AND p.company_id=r.company_id
                """+ROUTING+" WHERE r.state<>'CLOSED'"+ownIssue);
            add(m,"projectDue","到期款未收","个",false,"有到期未收施工合同款的项目，每个项目计一次；明细显示待收余额。","""
                SELECT p.id::text id,p.name title,(array_agg(d.subtitle ORDER BY t.due,d.id))[1] subtitle,
                    (array_agg(d.stage_code ORDER BY t.due,d.id))[1] stage_code,(array_agg(d.id ORDER BY t.due,d.id))[1] stage_id,
                    (array_agg(CASE WHEN d.date IS NULL THEN 'ENGINEERING_ESTIMATE' ELSE d.date_source END
                        ORDER BY t.due,d.id))[1] date_source,
                    min(t.due) date,sum(d.amount)::bigint amount,'project-receivable' source_type,
                    p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM projects p JOIN debts d ON d.project_id=p.id::text
                CROSS JOIN LATERAL (SELECT COALESCE(d.date,(
                    SELECT CASE WHEN d.stage_code IN ('SIGN_AFTER','START','first') THEN n.start_date ELSE n.end_date END
                    FROM fr_eng_plan_node n WHERE n.company_id=p.company_id AND n.project_id=p.id AND
                       (d.stage_code IN ('SIGN_AFTER','START','first') OR
                       (d.stage_code IN ('CAP_DONE','TOPPING') AND n.milestone='TOPPING') OR
                       (d.stage_code='BASE_DONE' AND n.status='DONE' AND COALESCE(n.milestone,'') NOT IN ('START','TOPPING')))
                    ORDER BY n.node_index,n.id LIMIT 1)) due) t
                WHERE d.amount>0 AND t.due<=(SELECT today FROM cfg) GROUP BY p.id,p.name,p.customer_id
                """);
            if (role.equals("owner")) {
                add(m,"projectDueReview","待确认项目归属","元",false,
                        "有待收余额但尚无同公司合同与工程的可核对原单关系，暂不计入项目到期待收。",
                        "SELECT * FROM debts WHERE source_type='receivable' AND project_id IS NULL AND amount>0");
            }
            add(m,"attention","需关注工程","个",false,"在办项目按逾期节点、未销项整改及材料质量异常去重，明细列出实际原因。","""
                SELECT p.id::text id,p.name title,reason.subtitle,(p.create_time AT TIME ZONE 'Asia/Shanghai')::date date,
                       0::bigint amount,'project' source_type,p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
                FROM projects p CROSS JOIN LATERAL (
                    SELECT concat_ws(' · ',
                      CASE WHEN EXISTS(SELECT 1 FROM fr_eng_plan_node n WHERE n.project_id=p.id AND n.company_id=p.company_id
                        AND n.status<>'DONE' AND COALESCE(n.baseline_end_date,n.end_date)<(SELECT today FROM cfg)) THEN '节点逾期' END,
                      CASE WHEN EXISTS(SELECT 1 FROM fr_eng_rectification i WHERE i.project_id=p.id AND i.company_id=p.company_id
                        AND i.state<>'CLOSED') THEN '整改未销项' END,
                      CASE WHEN EXISTS(SELECT 1 FROM fr_eng_supply_receipt r WHERE r.project_id=p.id AND r.company_id=p.company_id
                        AND r.quality='REJECTED' AND r.quality_resolution->>'result' IS DISTINCT FROM '更换后合格') THEN '材料质量异常' END
                    ) subtitle
                ) reason WHERE p.status IN ('PENDING_START','IN_PROGRESS','READY_DELIVER') AND reason.subtitle<>''
                """);
        }
        if(role.equals("finance")||role.equals("owner")) {
            add(m,"received","已登记收款","元",true,"财务已登记的公司收款，包含经营收款及员工归还等。",cash("RECEIPT",false));
            add(m,"paid","已登记付款","元",true,"公司资金已核实付款；员工垫付不计，报销实际付出计一次。",cash("PAYMENT",false));
            add(m,"clientRefund","客户退款","元",true,"本月有效的已核实客户退款。", "SELECT id,title,subtitle,date,-amount amount,source_type,source_id,customer_id,project_id FROM ("+cash("REFUND",false)+") f");
            add(m,"expenseRefund","支出退回","元",true,"本月已核实退回公司账户的支出款。",cash("EXPENSE_REFUND",false));
            add(m,"net","收支净额","元",true,"已登记收款 + 支出退回 − 已登记付款 − 客户退款；不是利润或银行余额。","SELECT id,title,subtitle,date,CASE WHEN kind='PAYMENT' THEN -amount ELSE amount END amount,source_type,source_id,customer_id,project_id FROM external_cash WHERE "+month("date"));
            add(m,"receivable","待收余额","元",false,"有效施工合同分期及未迁移项目工程约定，减财务确认净实收；旧工程无到期日时只计入待收余额，不计入到期待收。","SELECT * FROM debts WHERE amount>0");
            add(m,"dueReceipt","到期待收","元",false,"约定到期日不晚于今天的施工合同待收款，包含逾期款。","SELECT * FROM debts WHERE amount>0 AND date<=(SELECT today FROM cfg)");
            add(m,"undatedReceipt","待收无到期日","元",false,"未登记财务到期日的待收期次，包含有工程节点提示的款项。","SELECT * FROM debts WHERE amount>0 AND date IS NULL");
            add(m,"payable","待付余额","元",false,"有效应付减实际核实付款；含员工待报销，扣除退款和冲抵影响。","SELECT * FROM obligations WHERE amount>0");
            add(m,"soonPayable","近期需付","元",false,"已逾期及今天至未来6天到期的待付款，未约定日期的款项不混入。","SELECT * FROM obligations WHERE amount>0 AND date<=(SELECT today+6 FROM cfg)");
            add(m,"undatedPayable","待付无到期日","元",false,"已有有效应付义务，尚未登记到期日。","SELECT * FROM obligations WHERE amount>0 AND date IS NULL");
            add(m,"reimbursements","待报销","笔",false,"员工垫付产生的正向未结报销应付；已包含在待付余额。","SELECT * FROM obligations WHERE amount>0 AND source_type='reimbursement'");
            add(m,"verify","待核实","笔",false,"业务或工程已申报、尚待财务登记的收款。","SELECT d.id::text id,c.name title,'合同到账申报 · 待核实' subtitle,d.received_date date,d.amount_cents amount,'declaration' source_type,d.id::text source_id,c.id::text customer_id,NULL::text project_id FROM fr_sale_collection_declaration d JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id WHERE d.status='PENDING'");
            add(m,"incomplete","待完善","笔",false,"已生效的收付款与退款中缺少交易号或凭据的记录。","SELECT id,title,subtitle,date,amount,source_type,source_id,customer_id,project_id FROM cash WHERE missing");
        }
        return m;
    }
    private static void add(Map<String,Metric> m,String key,String label,String unit,boolean monthly,String note,String sql) {m.put(key,new Metric(label,unit,monthly,note,sql));}
    private void authorize(PostSnapshot p,String role,String period) {
        if(!PerfMetrics.validPeriod(period)) throw exception(PERF_PERIOD_INVALID);
        if(!"store".equals(p.orgType())) throw exception(PERFORMANCE_FORBIDDEN);
        var permitted=switch(role) {
            case "business" -> Set.of("sales","sales-lead","boss","owner");
            case "engineering" -> Set.of("engineer","project-manager","boss","owner");
            case "finance" -> Set.of("finance","finance-lead","boss","owner");
            case "owner" -> Set.of("boss","owner");
            default -> Set.<String>of();
        };
        if(!permitted.contains(p.roleCode())) throw exception(PERFORMANCE_FORBIDDEN);
    }
    private Object[] args(PostSnapshot p,String period) {var begin=YearMonth.parse(period).atDay(1);return new Object[]{p.orgId(),begin,begin.plusMonths(1),LocalDate.now(ZoneId.of("Asia/Shanghai"))};}
    private String cte(PostSnapshot p) {
        String customerScope="";
        if(p.roleCode().equals("sales")) customerScope=" AND c.owner_user_id="+p.userId();
        if(p.roleCode().equals("sales-lead")&&p.teamId()!=null) {
            String teams=p.managedTeamIds().stream().map(String::valueOf).collect(java.util.stream.Collectors.joining(","));
            customerScope=" AND (c.owner_user_id="+p.userId()+(teams.isBlank()?"":" OR c.team_id IN ("+teams+")")+")";
        }
        String projectScope=Set.of("engineer","project-manager").contains(p.roleCode())?" AND (p.manager_user_id="+p.userId()+" OR p.assigned_engineer_user_id="+p.userId()+")":"";
        return "WITH cfg AS (SELECT ?::bigint org,?::date begin_date,?::date end_date,?::date today), customers AS (SELECT c.* FROM fr_customer c WHERE c.company_id=(SELECT org FROM cfg)"+customerScope+"), projects AS (SELECT p.* FROM fr_eng_project p WHERE p.company_id=(SELECT org FROM cfg)"+projectScope+"), "+COMMON;
    }
    private static final String COMMON="""
        valid_refunds AS (SELECT * FROM fr_fin_refund WHERE company_id=(SELECT org FROM cfg) AND status='已核实' AND replaced_by_id IS NULL AND NOT deleted),
        receipts AS (SELECT * FROM fr_fin_receipt WHERE company_id=(SELECT org FROM cfg)),
        """+ContractCashSql.ATTRIBUTION+"""
        , original_contract_links AS (
          SELECT DISTINCT a.company_id,p.id project_id,a.contract_id
          FROM contract_receipt_claims a JOIN fr_eng_project p ON p.company_id=a.company_id AND p.id=a.engineering_project_id
          WHERE a.contract_id IS NOT NULL AND a.contract_cents>0 AND p.sale_contract_id IS NULL
            AND (p.customer_id IS NULL OR p.customer_id=a.customer_id)
            AND NOT EXISTS (SELECT 1 FROM fr_eng_project other WHERE other.company_id=a.company_id AND other.sale_contract_id=a.contract_id)
        ), unique_contract_links AS (
          SELECT company_id,project_id,contract_id FROM (
            SELECT l.*,count(*) OVER (PARTITION BY company_id,project_id) contracts_per_project,
              count(*) OVER (PARTITION BY company_id,contract_id) projects_per_contract
            FROM original_contract_links l
          ) counted WHERE contracts_per_project=1 AND projects_per_contract=1
        ), project_contracts AS (
          SELECT p.id,p.company_id,COALESCE(p.sale_contract_id,l.contract_id) effective_contract_id
          FROM projects p LEFT JOIN unique_contract_links l ON l.company_id=p.company_id AND l.project_id=p.id
        ),
        signed_history AS (
          SELECT c.id,c.company_id,c.customer_id,
                 (v.occurred_at AT TIME ZONE 'Asia/Shanghai')::date AS void_date
          FROM fr_sale_contract c
          LEFT JOIN LATERAL (
            SELECT e.revision,e.occurred_at FROM pf_command_event e
            WHERE c.status='VOIDED' AND e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
              AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-void'
            ORDER BY e.revision LIMIT 1
          ) v ON true
          WHERE c.company_id=(SELECT org FROM cfg) AND NOT c.deleted
            AND c.signed_date<=(SELECT today FROM cfg)
            AND (c.status='SIGNED' OR (v.revision IS NOT NULL AND EXISTS (
              SELECT 1 FROM pf_command_event e
              WHERE e.domain='franchise' AND e.aggregate_type='fr-sale-contract'
                AND e.aggregate_id=c.id AND e.org_id=c.company_id AND e.command='sale-contract-sign'
                AND e.revision<v.revision
            )))
        ),
        sale_terms AS (
          SELECT s.id,s.company_id,s.contract_id,s.customer_id,s.stage,
                 CASE WHEN h.stage_id IS NULL THEN s.amount_cents ELSE h.amount_cents END AS amount_cents,
                 CASE WHEN h.stage_id IS NULL THEN s.due_date ELSE h.due_date END AS due_date
          FROM signed_history c
          JOIN fr_sale_payment_stage s ON s.contract_id=c.id AND s.company_id=c.company_id
          LEFT JOIN LATERAL (
            SELECT h.stage_id,h.amount_cents,h.due_date,h.deleted
            FROM fr_sale_stage_before_change h
            WHERE h.company_id=s.company_id AND h.stage_id=s.id AND h.effective_on>(SELECT today FROM cfg)
            ORDER BY h.effective_on,h.contract_revision LIMIT 1
          ) h ON true
          WHERE (c.void_date IS NULL OR c.void_date>(SELECT today FROM cfg))
            AND NOT COALESCE(h.deleted,CASE WHEN c.void_date IS NOT NULL THEN false ELSE s.deleted END)
        ),
        cash AS (
          SELECT r.id::text id,r.name title,'已登记收款' subtitle,r.received_date date,r.amount_cents amount,'receipt'::text source_type,r.id::text source_id,COALESCE(a.customer_id,r.customer_id,p.customer_id)::text customer_id,r.project_id::text project_id,'RECEIPT' kind,(r.voucher_file_id IS NULL OR NULLIF(trim(r.transaction_no),'') IS NULL) missing,COALESCE(a.contract_cents,0) contract_amount
          FROM receipts r LEFT JOIN contract_receipt_claims a ON a.company_id=r.company_id AND a.receipt_id=r.id
          LEFT JOIN fr_eng_project p ON p.id=COALESCE(a.engineering_project_id,r.project_id) AND p.company_id=r.company_id
          WHERE r.status='已登记' AND NOT r.deleted
          UNION ALL SELECT m.id::text,COALESCE(q.stage,'付款'),COALESCE(q.recipient,'已核实付款'),m.pay_date,m.amount_cents,'payment',m.id::text,q.customer_id::text,m.project_id::text,'PAYMENT',(m.voucher_file_id IS NULL OR NULLIF(trim(m.transaction_no),'') IS NULL),0::bigint
          FROM fr_fin_payment m LEFT JOIN fr_fin_payable q ON q.id=m.payable_id AND q.company_id=m.company_id WHERE m.company_id=(SELECT org FROM cfg) AND m.status='已核实' AND m.funding_type='COMPANY' AND NOT m.deleted
          UNION ALL SELECT f.id::text,COALESCE(r.name,q.stage,'退款'),COALESCE(f.reason,'退款'),f.date,CASE WHEN f.refund_direction='client' THEN -f.amount_cents ELSE f.amount_cents END,'refund',f.id::text,COALESCE(a.customer_id,r.customer_id,q.customer_id,p.customer_id)::text,COALESCE(r.project_id,m.project_id)::text,CASE WHEN f.refund_direction='client' THEN 'REFUND' ELSE 'EXPENSE_REFUND' END,(f.voucher_file_id IS NULL OR NULLIF(trim(f.transaction_no),'') IS NULL),-COALESCE(fa.contract_cents,0)
          FROM valid_refunds f LEFT JOIN contract_refund_claims fa ON fa.company_id=f.company_id AND fa.refund_id=f.id
          LEFT JOIN contract_receipt_claims a ON a.company_id=f.company_id AND a.receipt_id=f.receipt_id
          LEFT JOIN receipts r ON r.id=f.receipt_id AND r.company_id=f.company_id LEFT JOIN fr_fin_payment m ON m.id=f.payment_id AND m.company_id=f.company_id LEFT JOIN fr_fin_payable q ON q.id=m.payable_id AND q.company_id=m.company_id LEFT JOIN fr_eng_project p ON p.id=r.project_id AND p.company_id=r.company_id WHERE f.refund_direction='client' OR f.funding_type='COMPANY'
        ),
        external_cash AS (
          SELECT c.* FROM cash c WHERE NOT EXISTS (
            SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id=(SELECT org FROM cfg) AND t.kind='TRANSFER'
              AND ((c.kind='RECEIPT' AND t.receipt_id=c.source_id::bigint) OR (c.kind='PAYMENT' AND t.payment_id=c.source_id::bigint)))
        ),
        debts AS (
          SELECT s.stage stage_code,s.id::text id,s.id::text stage_id,c.name title,CASE s.stage WHEN 'SIGN_AFTER' THEN '签约后收款' WHEN 'BASE_DONE' THEN '基础完成款' WHEN 'CAP_DONE' THEN '封顶款' WHEN 'tail' THEN '交付尾款' ELSE s.stage END subtitle,s.due_date date,
          CASE WHEN s.due_date IS NULL THEN 'UNDATED' ELSE 'FINANCE_REGISTERED' END date_source,
          GREATEST(0,s.amount_cents-COALESCE(collected.collected,0))::bigint amount,
          'receivable'::text source_type,s.contract_id::text source_id,c.id::text customer_id,
          (SELECT min(p.id)::text FROM project_contracts p WHERE p.company_id=s.company_id AND p.effective_contract_id=s.contract_id HAVING count(*)=1) project_id
          FROM sale_terms s LEFT JOIN (
        """+UnifiedStageAccountPort.STAGE_NET+"""
          ) collected ON collected.stage_id=s.id AND collected.company_id=s.company_id JOIN customers c ON c.id=s.customer_id AND c.company_id=s.company_id
          UNION ALL
          SELECT t.stage stage_code,t.id::text id,t.id::text stage_id,p.name title,
                 ('工程约定收款 · '||COALESCE(t.stage,'未分类'))::text subtitle,NULL::date date,'UNDATED',
                 GREATEST(0,t.amount_cents-COALESCE(collected.collected,0))::bigint amount,
                 'project-receivable'::text source_type,p.id::text source_id,p.customer_id::text customer_id,p.id::text project_id
          FROM projects p JOIN fr_eng_collection_term t ON t.company_id=p.company_id AND t.project_id=p.id
          CROSS JOIN LATERAL (
            SELECT COALESCE(sum(CASE WHEN x.receipt_id IS NULL THEN x.amount_cents ELSE
                r.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM valid_refunds f
                    WHERE f.company_id=r.company_id AND f.receipt_id=r.id AND f.date<=(SELECT today FROM cfg)),0)
              END),0)::bigint collected
            FROM fr_eng_collection x
            LEFT JOIN receipts r ON r.id=x.receipt_id AND r.company_id=x.company_id AND r.status='已登记' AND r.received_date<=(SELECT today FROM cfg) AND NOT r.deleted
            WHERE x.company_id=p.company_id AND x.project_id=p.id AND x.stage=t.stage AND x.occurred_at<=(SELECT today FROM cfg)
          ) collected
          WHERE (t.create_time AT TIME ZONE 'Asia/Shanghai')::date <= (SELECT today FROM cfg)
            AND NOT EXISTS (
              SELECT 1 FROM signed_history k WHERE k.company_id=p.company_id
                AND (k.id=p.sale_contract_id OR (p.sale_contract_id IS NULL AND k.customer_id=p.customer_id))
            )
            AND NOT EXISTS (
              SELECT 1 FROM fr_eng_collection x
              JOIN fr_sale_stage_receipt a ON a.receipt_id=x.receipt_id AND a.company_id=x.company_id
              JOIN sale_terms s ON s.id=a.stage_id AND s.company_id=a.company_id
              WHERE x.project_id=p.id AND x.company_id=p.company_id AND x.occurred_at<=(SELECT today FROM cfg)
            )
        ),
        obligations AS (
          SELECT q.id::text id,COALESCE(q.recipient,'待补收款方') title,COALESCE(q.stage,'待付款') subtitle,q.due_date date,
          CASE WHEN q.due_date IS NULL THEN 'UNDATED' ELSE 'FINANCE_REGISTERED' END date_source,
          (CASE WHEN q.source_type='reimbursement' THEN COALESCE((SELECT m.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM valid_refunds f WHERE f.payment_id=m.id AND f.funding_type='EMPLOYEE'),0) FROM fr_fin_payment m WHERE m.id::text=q.source_ref AND m.company_id=q.company_id AND m.status='已核实' AND NOT m.deleted),0) ELSE q.total_cents END
          -COALESCE((SELECT sum(LEAST(m.amount_cents-COALESCE(m.pending_link_cents,0),m.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM valid_refunds f WHERE f.payment_id=m.id),0))) FROM fr_fin_payment m WHERE m.payable_id=q.id AND m.company_id=q.company_id AND m.status='已核实' AND NOT m.deleted),0)
          +CASE WHEN q.source_type='reimbursement' THEN COALESCE((SELECT sum(r.amount_cents) FROM fr_fin_receipt r WHERE r.company_id=q.company_id AND r.source_ref='employee-recovery:'||q.id AND r.status='已登记' AND NOT r.deleted),0) ELSE 0 END)::bigint amount,
          CASE WHEN q.source_type='reimbursement' THEN 'reimbursement' ELSE 'payable' END source_type,q.id::text source_id,q.customer_id::text customer_id,q.project_id::text project_id
          FROM fr_fin_payable q WHERE q.company_id=(SELECT org FROM cfg) AND NOT q.deleted AND q.status<>'已作废'
        )
        """;
    private String query(PostSnapshot p,Metric m) {
        // cash 内部辅助列不向客户端暴露，所有指标共享这九个稳定字段。
        return cte(p)+", rows AS ("+m.sql()+") ";
    }
    private Map<String,Object> summary(PostSnapshot p,String key,Metric m,String period) {
        var sums=jdbc.queryForMap(query(p,m)+"SELECT count(*) total,COALESCE(sum(amount),0) cents,count(*) FILTER(WHERE date<(SELECT today FROM cfg)) overdue_count,COALESCE(sum(amount) FILTER(WHERE date<(SELECT today FROM cfg)),0) overdue_cents,min(date) first_date FROM rows",args(p,period));
        var out=new LinkedHashMap<String,Object>();out.put("key",key);out.put("label",m.label());out.put("unit",m.unit());out.put("monthly",m.monthly());out.put("note",m.note());out.putAll(sums);out.put("centsExact",sums.get("cents").toString());return out;
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> home(PostSnapshot post,String role,String period) {
        authorize(post,role,period);var out=new LinkedHashMap<String,Object>();
        for(var e:definitions(role,post).entrySet())out.put(e.getKey(),summary(post,e.getKey(),e.getValue(),period));
        return Map.of("period",period,"role",role,"asOf",LocalDate.now(ZoneId.of("Asia/Shanghai")).toString(),"metrics",out);
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> financialRecord(PostSnapshot post, String role, String period, String key, String type, long id) {
        authorize(post,role,period);
        var metric=definitions(role,post).get(key);
        if(metric==null) throw exception(PERF_INPUT_INVALID,"无效指标");
        String projection=switch(type) {
            case "contract" -> "SELECT id,company_id,status,\'已签署施工合同\' description,total_cents original_cents FROM fr_sale_contract WHERE NOT deleted";
            case "receivable" -> "SELECT id,company_id,stage status,\'合同约定收款期次\' description,amount_cents original_cents FROM fr_sale_payment_stage WHERE NOT deleted";
            case "receipt" -> "SELECT id,company_id,status,name description,amount_cents original_cents FROM fr_fin_receipt WHERE NOT deleted";
            case "payment" -> "SELECT id,company_id,status,'公司付款' description,amount_cents original_cents FROM fr_fin_payment WHERE NOT deleted";
            case "refund" -> "SELECT id,company_id,status,reason description,amount_cents original_cents FROM fr_fin_refund WHERE NOT deleted";
            case "payable","reimbursement" -> "SELECT id,company_id,status,recipient description,total_cents original_cents FROM fr_fin_payable WHERE NOT deleted";
            default -> throw exception(PERF_INPUT_INVALID,"无效原单类型");
        };
        var params=new ArrayList<>(Arrays.asList(args(post,period)));
        params.add(type);
        params.add(id);
        // Recheck membership at read time, including company, sales ownership, metric and month.
        var rows=jdbc.queryForList(query(post,metric)+"SELECT r.id,r.title,r.subtitle,r.date::text,r.amount,"+
            "r.customer_id,r.project_id,f.status,f.description,f.original_cents FROM rows r JOIN ("+projection+
            ") f ON f.id::text="+("receivable".equals(type)?"r.id":"r.source_id")+" AND f.company_id=(SELECT org FROM cfg) WHERE r.source_type=? AND f.id=?",params.toArray());
        if(rows.size()!=1) throw exception(PERF_INPUT_INVALID,"该原单不在当前指标或岗位范围内");
        return rows.get(0);
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Map<String,Object> detail(PostSnapshot post,String role,String period,String key,int page) {
        authorize(post,role,period);var metric=definitions(role,post).get(key);
        if(metric==null||page<1||page>100000) throw exception(PERF_INPUT_INVALID,"指标或页码无效");
        var out=summary(post,key,metric,period);out.put("period",period);out.put("page",page);out.put("pageSize",30);
        var args=new ArrayList<>(Arrays.asList(args(post,period)));args.add((page-1)*30);
        String routing = switch(key) {
            case "projectDue","projectDueReview","receivable","dueReceipt","undatedReceipt" -> ",stage_code,stage_id,date_source";
            case "payable","soonPayable","undatedPayable","reimbursements" -> ",date_source";
            case "nextNodes","overdueNodes" -> ",milestone";
            default -> "";
        };
        out.put("rows",jdbc.queryForList(query(post,metric)+"SELECT id,title,subtitle,date::text,amount,amount::text amount_cents,source_type,source_id,customer_id,project_id"+routing+" FROM rows ORDER BY date DESC NULLS LAST,source_type,id LIMIT 30 OFFSET ?",args.toArray()));
        return out;
    }
}
