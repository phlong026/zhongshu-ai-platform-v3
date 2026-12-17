package cn.iocoder.yudao.module.franchise.sales;

import cn.iocoder.yudao.module.franchise.api.EngineeringDeclarationSource;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Set;

@Component
public class CollectionDeclarationTodoProvider implements TodoProvider {
 private static final String DOMAIN="fr-sale-finance";
 public static final String SALES_RETURNED=DOMAIN+":returned:";
 private static final Set<String> SALES=Set.of("sales","sales-lead","boss");
 private static final Set<String> ENGINEERING=Set.of("engineer","project-manager");
 private static final Set<String> FINANCE=Set.of("finance","finance-lead");
 private static final String RETURNED_SALES = """
   SELECT d.id::text AS id,d.amount_cents,d.create_time,s.id::text AS stage_id,
          c.id::text AS contract_id,c.customer_id::text,customer.name,
          COALESCE(NULLIF(BTRIM(s.label),''),'合同第'||s.sequence||'期','合同款') AS stage_name
   FROM fr_sale_collection_declaration d
   JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id AND NOT s.deleted
   JOIN fr_sale_contract c ON c.id=s.contract_id AND c.company_id=s.company_id AND c.customer_id=s.customer_id
     AND c.status='SIGNED' AND NOT c.deleted AND c.payment_plan_version=s.plan_version
   JOIN fr_customer customer ON customer.id=c.customer_id AND customer.company_id=c.company_id
   LEFT JOIN (
   """+UnifiedStageAccountPort.STAGE_NET+"""
   ) net ON net.company_id=s.company_id AND net.stage_id=s.id
   WHERE d.company_id=? AND d.applicant_user_id=? AND d.status='RETURNED' AND d.receipt_id IS NULL
     AND s.amount_cents>COALESCE(net.collected,0)
     AND EXISTS (SELECT 1 FROM pf_command_event e WHERE e.domain='franchise'
       AND e.aggregate_type='sale-collection-declaration' AND e.command='sale-collection-declare'
       AND e.org_id=d.company_id AND e.aggregate_id=d.id AND e.actor_user_id=d.applicant_user_id
       AND e.actor_role_code IN ('sales','sales-lead','boss'))
     AND NOT EXISTS (SELECT 1 FROM pf_command_event e WHERE e.domain='franchise'
       AND e.org_id=d.company_id AND e.aggregate_type='fr-eng-project' AND e.command='eng-collection-declare' AND e.aggregate_id=d.id)
   ORDER BY d.create_time,d.id
   """;
 private final JdbcTemplate jdbc;
 private final SystemDirectory directory;

 public CollectionDeclarationTodoProvider(JdbcTemplate jdbc,SystemDirectory directory){
  this.jdbc=jdbc;this.directory=directory;
 }
 public String domain(){return DOMAIN;}
 public static boolean canResubmitSales(PostSnapshot post,SystemDirectory directory){
  return "store".equals(post.orgType())&&SALES.contains(post.roleCode())
    &&directory.roleHasPermission(post.roleCode(),"franchise:sale:query")
    &&directory.roleHasPermission(post.roleCode(),"franchise:sale:collect");
 }
 public static String salesPath(long customer,long contract,long stage,long declaration){
  return "/pages/workflow/index?view=collection-resubmit&id="+customer+"&contractId="+contract
      +"&todoStageId="+stage+"&returnDeclarationId="+declaration;
 }
 public List<TodoItem> list(PostSnapshot post){
  if(ENGINEERING.contains(post.roleCode())){
   if(!"store".equals(post.orgType())||!directory.roleHasPermission(post.roleCode(),"franchise:engineering:query")
       ||!directory.roleHasPermission(post.roleCode(),"franchise:engineering:write"))return List.of();
   return jdbc.query(EngineeringDeclarationSource.RETURNED+" ORDER BY d.id DESC",
     (rs,n)->new TodoItem(domain(),"fr-eng-declaration:returned:"+rs.getString("id"),
       "补充到账申报","待补充",null,true,null,EngineeringDeclarationSource.path(
         rs.getString("projectId"),rs.getString("stageId"),rs.getString("stage"),rs.getString("planVersion"),rs.getString("id")),
       rs.getObject("createdAt",OffsetDateTime.class)),post.orgId(),post.userId());
  }
  if(canResubmitSales(post,directory))return jdbc.query(RETURNED_SALES,
    (rs,n)->new TodoItem(domain(),SALES_RETURNED+rs.getLong("id"),
      "补充到账申报 · "+rs.getString("name")+" · "+rs.getString("stage_name"),"待补充",rs.getLong("amount_cents"),true,null,
      salesPath(rs.getLong("customer_id"),rs.getLong("contract_id"),rs.getLong("stage_id"),rs.getLong("id")),
      rs.getObject("create_time",OffsetDateTime.class)),post.orgId(),post.userId());
  if(!FINANCE.contains(post.roleCode())||!directory.roleHasPermission(post.roleCode(),"franchise:fin:query")
      ||!directory.roleHasPermission(post.roleCode(),"franchise:fin:register"))return List.of();
  return jdbc.query("""
    SELECT d.id,d.amount_cents,d.create_time,customer.name,c.status='VOIDED' AS contract_voided,
           COALESCE(NULLIF(BTRIM(s.label),''),'合同第'||s.sequence||'期','合同款') AS stage_name
    FROM fr_sale_collection_declaration d
    JOIN fr_sale_payment_stage s ON s.id=d.stage_id AND s.company_id=d.company_id
    LEFT JOIN fr_sale_contract c ON c.company_id=s.company_id AND c.id=s.contract_id
    LEFT JOIN fr_customer customer ON customer.id=s.customer_id AND customer.company_id=s.company_id
    WHERE d.company_id=? AND d.status='PENDING' ORDER BY d.create_time,d.id
    """,
    (rs,n)->new TodoItem(domain(),domain()+":"+rs.getLong("id"),
      (rs.getBoolean("contract_voided")?"原合同已作废，待核对 · ":"核实到账 · ")+(rs.getString("name")==null?"原申报 "+rs.getLong("id"):rs.getString("name"))+" · "+rs.getString("stage_name"),
      "待核实",rs.getLong("amount_cents"),true,null,
      "/pages/admin/finance-desk/index?view=flows&tab=ledger&messageType=sale_collection_declaration&messageObject="+rs.getLong("id"),
      rs.getObject("create_time",OffsetDateTime.class)),post.orgId());
 }
}
