package cn.iocoder.yudao.module.franchise.finance.todo;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.workflow.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import java.util.*;
@Component
public class WorkbenchTodoProvider implements TodoProvider {
 private final FinWorkbenchService service;private final JdbcTemplate jdbc;
 public WorkbenchTodoProvider(FinWorkbenchService service,JdbcTemplate jdbc){this.service=service;this.jdbc=jdbc;}
 public String domain(){return "fr-fin-workbench";}
 public List<TodoItem> list(PostSnapshot post){
  if(!Set.of("finance","finance-lead").contains(post.roleCode()))return List.of();
  List<TodoItem> rows=new ArrayList<>();
  Long tenantId=TenantContextHolder.getTenantId();
  if(tenantId!=null && FranchiseRoles.atStore(post))rows.addAll(firstReceipts(tenantId,post.orgId()));
  for(var r:service.reimbursements(post.orgId())){
   long remaining=((Number)r.get("eligible_cents")).longValue()-((Number)r.get("reimbursed_cents")).longValue()+((Number)r.get("recovered_cents")).longValue();
   if(remaining!=0)rows.add(new TodoItem(domain(),domain()+":reimburse:"+r.get("payable_id"),r.get("payer_name")+" · "+r.get("stage")+(remaining>0?"":"退款核对"),remaining>0?"待报销":"员工应归还",Math.abs(remaining),true,null,"/pages/admin/finance-desk/index?view=reimbursements",null));
  }
  for(var q:jdbc.queryForList("""
    SELECT q.id::text,CASE q.stage WHEN 'engineering' THEN '材料采购' WHEN 'engineering_expense' THEN '工程费用' ELSE COALESCE(q.stage,'采购/费用') END title,q.recipient,
      q.total_cents-COALESCE((SELECT sum(LEAST(p.amount_cents-COALESCE(p.pending_link_cents,0),p.amount_cents-COALESCE((SELECT sum(f.amount_cents) FROM fr_fin_refund f WHERE f.payment_id=p.id AND f.status='已核实'),0))) FROM fr_fin_payment p WHERE p.payable_id=q.id AND p.status='已核实'),0) remaining
    FROM fr_fin_payable q WHERE q.company_id=? AND q.status='进行中' AND q.source_type IS DISTINCT FROM 'reimbursement' AND q.source_type IS DISTINCT FROM 'design'
      AND (q.due_date IS NULL OR q.due_date<=CURRENT_DATE)
    """,post.orgId())){
   long amount=((Number)q.get("remaining")).longValue();if(amount<=0)continue;
   rows.add(new TodoItem(domain(),domain()+":payable:"+q.get("id"),q.get("recipient")+" · "+q.get("title"),"待付款",amount,true,null,"/pages/admin/finance-desk/index?view=flows&tab=payables",null));
  }
  return rows;
 }

 // 业务提交即提醒，接收建档后改为打开项目。先选首期再核对净收款，收齐后不递补下一期。
 private List<TodoItem> firstReceipts(long tenantId,long companyId){
  return jdbc.query("""
    SELECT s.id,customer.name,p.id AS project_id,s.amount_cents-net.collected AS remaining,handover.submitted_at
    FROM fr_sale_contract c
    JOIN system_dept org ON org.id=c.company_id AND org.tenant_id=? AND org.status=0 AND org.deleted=0
    JOIN fr_customer customer ON customer.id=c.customer_id AND customer.company_id=c.company_id
    LEFT JOIN fr_eng_project p ON p.company_id=c.company_id AND p.sale_contract_id=c.id
    CROSS JOIN LATERAL (
      SELECT h.created_at AS submitted_at FROM fr_customer_engineering_handover h
      WHERE h.tenant_id=org.tenant_id AND h.company_id=c.company_id AND h.customer_id=c.customer_id
        AND h.frozen #>> '{paymentPlan,contractId}'=c.id::text
        AND (h.status='PENDING' OR (h.status='ACCEPTED' AND h.project_id=p.id AND p.customer_id=c.customer_id))
      UNION ALL
      SELECT h.create_time FROM fr_commission m JOIN fr_commission_handover h
        ON h.company_id=m.company_id AND h.commission_id=m.id AND h.version=m.handover_version
      WHERE m.company_id=c.company_id AND m.customer_id=c.customer_id
        -- 旧委托未冻结付款计划，工程接收时也按该客户唯一的有效已签合同建档。
        AND (h.source_mode='LEGACY' OR h.payment_plan_snapshot->>'contractId'=c.id::text)
        AND ((m.status='HANDOVER_SUBMITTED' AND h.status='PENDING')
          OR (m.status='ACCEPTED' AND h.status='ACCEPTED' AND p.source_commission_id=m.id AND p.customer_id=c.customer_id))
      ORDER BY submitted_at DESC LIMIT 1
    ) handover
    CROSS JOIN LATERAL (
      SELECT stage.id,stage.amount_cents FROM fr_sale_payment_stage stage
      WHERE stage.company_id=c.company_id AND stage.customer_id=c.customer_id AND stage.contract_id=c.id
        AND NOT stage.deleted AND stage.amount_cents>0
      ORDER BY stage.sequence,stage.id LIMIT 1
    ) s
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(r.amount_cents-COALESCE((
        SELECT sum(f.amount_cents) FROM fr_fin_refund f
        WHERE f.company_id=r.company_id AND f.receipt_id=r.id AND f.status='已核实'
          AND f.replaced_by_id IS NULL AND NOT f.deleted
      ),0)),0) AS collected
      FROM fr_sale_stage_receipt x JOIN fr_fin_receipt r ON r.id=x.receipt_id AND r.company_id=x.company_id
      WHERE x.company_id=c.company_id AND x.stage_id=s.id AND r.status='已登记' AND NOT r.deleted
    ) net
    WHERE c.company_id=? AND c.status='SIGNED' AND NOT c.deleted AND s.amount_cents>net.collected
      AND NOT EXISTS (SELECT 1 FROM fr_sale_collection_declaration d
        WHERE d.company_id=c.company_id AND d.stage_id=s.id AND d.status='PENDING')
      AND (p.id IS NULL OR ((p.customer_id IS NULL OR p.customer_id=c.customer_id) AND p.status<>'ARCHIVED'
        AND NOT EXISTS (SELECT 1 FROM fr_eng_project other
          WHERE other.company_id=c.company_id AND other.sale_contract_id=c.id AND other.id<>p.id)))
    ORDER BY c.id
    """,(rs,n)->{
     String stageId=rs.getString("id"),projectId=rs.getString("project_id");
     String path="/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage="+stageId
         +(projectId==null?"":"&projectId="+projectId);
     return new TodoItem(domain(),domain()+":receivable:"+stageId,rs.getString("name")+" · 首笔收款待确认",
         "待确认收款",rs.getLong("remaining"),true,null,path,rs.getObject("submitted_at",java.time.OffsetDateTime.class));
    },tenantId,companyId);
 }
}
