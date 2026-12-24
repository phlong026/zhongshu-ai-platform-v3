package cn.iocoder.yudao.module.franchise.finance;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.finance.todo.ContractReceivableTodoProvider;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.*;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import java.time.LocalDate;
import java.util.Map;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeoutException;
import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT;
import static org.assertj.core.api.Assertions.*;
import static cn.iocoder.yudao.module.franchise.org.FranchiseRoles.FINANCE;
import static cn.iocoder.yudao.module.franchise.test.FranchiseAssertions.assertError;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.*;

@Import({FinReceiptAccountService.class,FinWorkbenchService.class,FinReceiptService.class,FinPaymentService.class,FinRefundService.class,
 FranchiseCommands.class,CommandLogImpl.class,FinRefundThreeDirectionIntegrationTest.Config.class,
 FinCostAllocationService.class,FinFundMovementService.class,MaterialReturnResolutionService.class,
 FinWorkbenchIntegrationTest.MaterialReturnPaymentTestConfig.class})
class FinWorkbenchIntegrationTest extends FranchisePgIntegrationTest {
 @org.springframework.boot.test.context.TestConfiguration(proxyBeanMethods=false)
 static class MaterialReturnPaymentTestConfig {
  @org.springframework.context.annotation.Bean
  FinProjectAccountingAccess materialReturnTestAccess(){
   return org.mockito.Mockito.mock(FinProjectAccountingAccess.class);
  }
 }
 @Resource FinWorkbenchService workbench;
 @Resource FinReceiptAccountService receiptAccounts;
 @Resource FinCostAllocationService allocations;
 @Resource FinFundMovementService funds;
 @Resource FinPaymentService payments;
 @Resource cn.iocoder.yudao.module.franchise.finance.dal.FinPaymentMapper paymentMapper;
 @Resource FinRefundService refunds;
 @Resource JdbcTemplate jdbc;
 @Resource cn.iocoder.yudao.module.platform.org.SystemDirectory systemDirectory;
 @Resource StaffPostService staffPosts;
 @Resource FranchiseCommands commands;
 @Resource PlatformTransactionManager transactions;
 PostSnapshot post;
 long bookCustomer;
 @BeforeEach void prepare(){
  var store=fixture.store();post=fixture.post(store.orgId(),FINANCE,null);
  // finance模块独立测试，仅创建跨域只读契约所用列；生产使用各域自己的迁移。
  jdbc.execute("CREATE TABLE IF NOT EXISTS fr_customer(id bigint primary key,company_id bigint,name text,phone text)");
  jdbc.execute("CREATE TABLE IF NOT EXISTS fr_commission(id bigint primary key,company_id bigint,customer_id bigint)");
  bookCustomer=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_customer(id,company_id,name,phone) VALUES(?,?,'前期账客户',?)",bookCustomer,post.orgId(),Long.toString(bookCustomer));
  jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_project(id bigint primary key,company_id bigint,name text,status text,source_commission_id bigint,sale_contract_id bigint)");
  jdbc.execute("ALTER TABLE fr_eng_project ADD COLUMN IF NOT EXISTS customer_id bigint");
  jdbc.execute("CREATE TABLE IF NOT EXISTS fr_sale_stage_receipt(id bigint,company_id bigint,contract_id bigint,receipt_id bigint,stage_id bigint)");
  jdbc.execute("ALTER TABLE fr_sale_stage_receipt ADD COLUMN IF NOT EXISTS amount_cents bigint");
  jdbc.execute("CREATE TABLE IF NOT EXISTS fr_sale_contract(id bigint primary key,company_id bigint,status text,deleted boolean default false,signed_date date)");
  jdbc.execute("ALTER TABLE fr_sale_contract ADD COLUMN IF NOT EXISTS customer_id bigint");
  jdbc.execute("CREATE TABLE IF NOT EXISTS fr_sale_payment_stage(id bigint primary key,company_id bigint,contract_id bigint,stage text,amount_cents bigint,status text,deleted boolean default false)");
  jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_collection(company_id bigint,project_id bigint,receipt_id bigint)");
  jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_supply(id bigint primary key,company_id bigint,project_id bigint,payable_id bigint,material_id bigint)");
  FinExpenseSourceFixture.install(jdbc);

  // BE-T13：fr_fin_* 注册 OrgScope 后，mapper 走的服务调用（payments/refunds）需挂当前工作身份；
  // 离职交接用例内部会按岗位切换覆盖此默认值。
  currentPost.use(post);
 }

 @Test void receiptDirectoryIsExplicitPersonalAndScopedToTheRegisteringStore(){
  var colleague=fixture.post(post.orgId(),FINANCE,null);
  var foreign=fixture.post(fixture.store().orgId(),FINANCE,null);
  var sales=new PostSnapshot(post.postId(),post.userId(),post.orgId(),"store","sales",null,false,java.util.Set.of());
  var hq=new PostSnapshot(post.postId(),post.userId(),post.orgId(),"headquarters","finance",null,false,java.util.Set.of());
  var forbidden=cn.iocoder.yudao.framework.common.exception.enums.GlobalErrorCodeConstants.FORBIDDEN;
  assertError(()->receiptAccounts.list(sales),forbidden);
  assertError(()->receiptAccounts.add(hq,"dir-hq","公司工行"),forbidden);
  assertError(()->receiptAccounts.add(post,"dir-card","工行6222001234567890"),RECEIPT_ACCOUNT_INVALID_NAME);
  assertError(()->receiptAccounts.add(post,"dir-blank","   "),RECEIPT_ACCOUNT_INVALID_NAME);
  String id=receiptAccounts.add(post,"dir-create"," 公司工行（1234） ");
  assertThat(receiptAccounts.add(post,"dir-create","公司工行（1234）")).isEqualTo(id);
  assertThat(receiptAccounts.list(post).accounts()).containsExactly(new FinReceiptAccountService.Account(id,"公司工行（1234）"));
  assertThat(receiptAccounts.list(post).defaultId()).isNull();
  assertThat(receiptAccounts.list(foreign).accounts()).isEmpty();
  assertError(()->receiptAccounts.setDefault(foreign,"foreign-pick",id),RECEIPT_ACCOUNT_UNAVAILABLE);
  assertError(()->receiptAccounts.disable(foreign,"foreign-off",id),RECEIPT_ACCOUNT_UNAVAILABLE);
  receiptAccounts.setDefault(post,"dir-default",id);
  receiptAccounts.setDefault(post,"dir-default",id);
  assertThat(receiptAccounts.list(post).defaultId()).isEqualTo(id);
  assertThat(receiptAccounts.list(colleague).defaultId()).isNull();
  receiptAccounts.setDefault(post,"dir-clear",null);
  receiptAccounts.setDefault(post,"dir-default",id); // Past success replay cannot undo the newer clear.
  assertThat(receiptAccounts.list(post).defaultId()).isNull();
  receiptAccounts.setDefault(post,"dir-default-new",id);
  receiptAccounts.disable(post,"dir-disable",id);
  receiptAccounts.disable(post,"dir-disable",id);
  assertThat(receiptAccounts.list(post).accounts()).isEmpty();
  assertThat(receiptAccounts.list(post).defaultId()).isNull();
  assertError(()->receiptAccounts.setDefault(post,"dir-stale",id),RECEIPT_ACCOUNT_UNAVAILABLE);
  assertError(()->receiptAccounts.add(post,"dir-recycle","公司工行（1234）"),RECEIPT_ACCOUNT_EXISTS);
 }

 @Test void selectedReceiptAccountChecksOnWriteButNotOnConfirmedReplayAndNeverChangesPastReceipts(){
  String name="工程部收款",id=receiptAccounts.add(post,"acct-add",name);
  var foreign=fixture.post(fixture.store().orgId(),FINANCE,null);
  String other=receiptAccounts.add(foreign,"other-add",name);
  assertError(()->workbench.register(post,"acct-cross",accountEntry("receipt","其他收款",name,other)),RECEIPT_ACCOUNT_UNAVAILABLE);
  assertError(()->workbench.register(post,"acct-mismatch",accountEntry("receipt","其他收款","不同账户",id)),RECEIPT_ACCOUNT_UNAVAILABLE);
  assertError(()->workbench.register(post,"acct-expense",accountEntry("expense","其他费用",name,id)),RECEIPT_ACCOUNT_UNAVAILABLE);
  assertError(()->workbench.register(post,"acct-contract",accountEntry("receipt","合同回款",name,id)),RECEIPT_ACCOUNT_UNAVAILABLE);
  assertError(()->workbench.register(post,"acct-overflow",accountEntry("receipt","其他收款",name,"9999999999999999999")),RECEIPT_ACCOUNT_UNAVAILABLE);
  var selected=accountEntry("receipt","其他收款",name,id);
  long receipt=workbench.register(post,"acct-post",selected);
  receiptAccounts.disable(post,"acct-disable",id);
  assertThat(workbench.register(post,"acct-post",selected)).isEqualTo(receipt);
  assertError(()->workbench.register(post,"acct-new",selected),RECEIPT_ACCOUNT_UNAVAILABLE);
  assertThat(jdbc.queryForObject("SELECT account_name FROM fr_fin_receipt WHERE id=?",String.class,receipt)).isEqualTo(name);
  assertThat(jdbc.queryForObject("SELECT receipt_account_id FROM fr_fin_receipt WHERE id=?",String.class,receipt)).isEqualTo(id);
  var legacy=accountEntry("receipt","其他收款","临时现场账户",null);
  assertThat(cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(legacy)).doesNotContain("receiptAccountId");
  long otherReceipt=workbench.register(post,"acct-legacy",legacy);
  assertThat(workbench.register(post,"acct-legacy",legacy)).isEqualTo(otherReceipt);
  assertThat(jdbc.queryForObject("SELECT receipt_account_id FROM fr_fin_receipt WHERE id=?",Long.class,otherReceipt)).isNull();
  assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM fr_fin_receipt WHERE company_id=?",Integer.class,post.orgId())).isEqualTo(2);
 }
 private static FinWorkbenchService.EntryCommand accountEntry(String type,String category,String name,String id){
  return new FinWorkbenchService.EntryCommand("company",type,"测试收款",category,12500,LocalDate.now(),"测试付款方",name,
      null,null,"COMPANY",null,null,null,null,null,null,id);
 }

 @Test void purchasingRemindsOnSubmissionAndRequoteInsteadOfUsingStalePayable(){
  runProcurementProjection(MaterialProcurementTodoProjectionFixture::firstSubmissionAndRequoteReplacePayableUntilTermsConfirmed);
 }

 @Test void cancelledMaterialRequiresItsOwnReviewBeforeAnyOrdinaryPayment(){
  runProcurementProjection(MaterialProcurementTodoProjectionFixture::cancellationIsNotOrdinaryPaymentUntilExactEventReviewed);
 }

 private void runProcurementProjection(java.util.function.Consumer<MaterialProcurementTodoProjectionFixture> scenario){
  // Temporary engineering fixtures share one JDBC connection and leave no data for other tests.
  new TransactionTemplate(transactions).executeWithoutResult(status -> {
   scenario.accept(new MaterialProcurementTodoProjectionFixture(jdbc,workbench));
   status.setRollbackOnly();
  });
 }


 @Test void dueContractReceivableProjectsLiveRemainingOncePerInstallment() {
  new TransactionTemplate(transactions).executeWithoutResult(tx -> {
   // Isolated cross-domain read fixtures; these rows cannot leak to other tests in the run.
   setupReceivableFixtures();
   long company=post.orgId(), foreign=company+1_000_000;
   jdbc.update("INSERT INTO fr_customer VALUES(1,?,'本店客户'),(1,?,'外店客户')",company,foreign);
   jdbc.update("""
     INSERT INTO fr_sale_contract VALUES
       (2,?,1,'SIGNED',false,'2026-12-01'),(2,?,1,'SIGNED',false,'2026-12-01'),
       (3,?,1,'WAIT_SIGN',false,'2026-12-01'),(4,?,1,'SIGNED',true,'2026-12-01'),
       (5,?,1,'SIGNED',false,null)
     """,company,foreign,company,company,company);
   jdbc.update("""
     INSERT INTO fr_sale_payment_stage VALUES
       (10,?,2,1,1,'签约款','ON_SIGN',null,27200000,false,false,'SETTLED'),
       (11,?,2,1,2,'第二期','DATE','2026-12-15',40800000,false,false,'PENDING'),
       (12,?,2,1,3,'增补','MANUAL','2026-12-15',70000,false,false,'OPEN'),
       (13,?,2,1,4,'未到期','DATE','2026-12-16',60000,false,false,'PENDING'),
       (14,?,2,1,5,'到期不明','MANUAL',null,50000,false,false,'PENDING'),
       (15,?,2,1,6,'未证实节点','NODE_COMPLETED','2026-12-01',40000,false,false,'PENDING'),
       (16,?,2,1,7,'交付后','DATE','2026-12-14',30000,false,true,'PENDING'),
       (17,?,2,1,8,'开工前','BEFORE_START','2026-12-14',20000,false,false,'PENDING'),
       (18,?,2,1,9,'外店','DATE','2026-12-14',10000,false,false,'PENDING'),
       (19,?,3,1,1,'未签','DATE','2026-12-14',10000,false,false,'PENDING'),
       (20,?,4,1,1,'已作废','DATE','2026-12-14',10000,false,false,'PENDING'),
       (21,?,5,1,1,'签约事实不完整','ON_SIGN',null,10000,false,false,'PENDING'),
       (22,?,2,1,10,'已作废期次','DATE','2026-12-14',10000,true,false,'PENDING'),
       (23,?,2,77,11,'客户串单','DATE','2026-12-14',10000,false,false,'PENDING')
     """,company,company,company,company,company,company,company,company,foreign,company,company,company,company,company);
   jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,10,90,27200000),(?,12,91,10000),(?,11,92,110000)",company,company,foreign);
   var before=receivableAt("2026-12-14T15:59:59Z");
   var due=receivableAt("2026-12-14T16:00:00Z");
   var next=receivableAt("2026-12-15T16:00:00Z");
   String prefix=cn.iocoder.yudao.module.franchise.finance.todo.ContractReceivableTodoProvider.KEY_PREFIX;
   assertThat(before.list(post)).isEmpty();
   var rows=due.list(post);
   assertThat(rows).extracting(cn.iocoder.yudao.module.platform.workflow.TodoItem::key).containsExactly(prefix+11,prefix+12);
   assertThat(rows.get(0).amountCents()).isEqualTo(40800000L);
   assertThat(rows.get(1).amountCents()).isEqualTo(60000L);
   assertThat(rows.get(0).appPath()).isEqualTo("/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage=11&homeStageVersion=1");
   assertThat(next.list(post).get(0).status()).isEqualTo("逾期收款待核对");

   jdbc.update("INSERT INTO fr_sale_collection_declaration VALUES (?,11,'PENDING')",foreign);
   assertThat(due.list(post)).hasSize(2);
   jdbc.update("INSERT INTO fr_sale_collection_declaration VALUES (?,11,'PENDING')",company);
   assertThat(due.list(post)).extracting(cn.iocoder.yudao.module.platform.workflow.TodoItem::key).containsExactly(prefix+12);
   jdbc.update("UPDATE fr_sale_collection_declaration SET status='RETURNED' WHERE company_id=?",company);
   assertThat(due.list(post)).hasSize(2);

   jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,11,93,40800000)",company);
   assertThat(due.list(post)).extracting(cn.iocoder.yudao.module.platform.workflow.TodoItem::key).containsExactly(prefix+12);
   jdbc.update("""
     INSERT INTO fr_fin_refund VALUES
       (90,?,'已核实',null,false,10000),(90,?,'已核实',99,false,500),
       (90,?,'已核实',null,true,500),(90,?,'PENDING',null,false,500),(90,?,'已核实',null,false,500)
     """,company,company,company,company,foreign);
   var reopened=due.list(post).get(0);
   assertThat(reopened.key()).isEqualTo(prefix+10);
   assertThat(reopened.amountCents()).isEqualTo(10000L);
   var sales=new PostSnapshot(post.postId(),post.userId(),company,"store","sales",null,false,java.util.Set.of());
   var hq=new PostSnapshot(post.postId(),post.userId(),company,"headquarters","finance",null,false,java.util.Set.of());
   assertThat(due.list(sales)).isEmpty();
   assertThat(due.list(hq)).isEmpty();
   var missingCollect=org.mockito.Mockito.mock(cn.iocoder.yudao.module.platform.org.SystemDirectory.class);
   org.mockito.Mockito.when(missingCollect.roleHasPermission("finance","franchise:fin:query")).thenReturn(true);
   org.mockito.Mockito.when(missingCollect.roleHasPermission("finance","franchise:fin:register")).thenReturn(true);
   assertThat(new cn.iocoder.yudao.module.franchise.finance.todo.ContractReceivableTodoProvider(jdbc,missingCollect).list(post)).isEmpty();
   assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt",Long.class)).isEqualTo(4L);
  });
 }

 private cn.iocoder.yudao.module.franchise.finance.todo.ContractReceivableTodoProvider receivableAt(String instant) {
  return new cn.iocoder.yudao.module.franchise.finance.todo.ContractReceivableTodoProvider(jdbc,systemDirectory,
    java.time.Clock.fixed(java.time.Instant.parse(instant),java.time.ZoneOffset.UTC));
 }

 @Test void projectReceivableWaitsForTheCorrectPreparedNodeOrDeliveryFact() {
  new TransactionTemplate(transactions).executeWithoutResult(tx -> {
   setupReceivableFixtures();
   long company=post.orgId(), otherCompany=company+1_000_000;
   jdbc.update("INSERT INTO fr_customer VALUES(1,?,'本店客户')",company);
   jdbc.update("INSERT INTO fr_sale_contract VALUES(2,?,1,'SIGNED',false,'2026-12-01')",company);
   jdbc.update("""
     INSERT INTO fr_sale_payment_stage VALUES
       (10,?,2,1,1,'开工阶段','BEFORE_START',null,11100,false,false,'PENDING',1,null),
       (20,?,2,1,2,'约定节点','NODE_COMPLETED',null,22200,false,false,'PENDING',1,2),
       (30,?,2,1,3,'完工款','ON_FINISH',null,33300,false,false,'PENDING',1,null),
       (40,?,2,1,4,'交付后尾款','ON_FINISH',null,44400,false,true,'PENDING',1,null),
       (41,?,2,1,5,'交付后限期','DATE','2026-12-16',55500,false,true,'PENDING',1,null),
       (42,?,2,1,6,'无约定日期','MANUAL',null,66600,false,true,'PENDING',1,null),
       (50,?,2,1,7,'基础节点不明','LEGACY_BASE_DONE',null,77700,false,false,'PENDING',1,null),
       (60,?,2,1,8,'核实封顶','LEGACY_TOPPING',null,88800,false,false,'PENDING',1,null),
       (70,?,2,1,9,'不存在的节点','NODE_COMPLETED',null,99900,false,false,'PENDING',1,7)
     """,company,company,company,company,company,company,company,company,company);
   jdbc.update("""
     INSERT INTO fr_eng_project VALUES
       (7,?,2,1,1,null,'HANDOVER',null,null,'PENDING_START'),
       (8,?,2,1,1,null,'HANDOVER','2026-12-10T08:00:00+08:00','2026-12-10','DELIVERED')
     """,company,otherCompany);
   jdbc.update("""
     INSERT INTO fr_eng_plan_node VALUES
       (?,7,1,'START','PENDING',null),
       (?,7,2,null,'IN_PROGRESS','2026-12-14'),
       (?,7,3,'TOPPING','IN_PROGRESS',null)
     """,company,company,company);
   var due=receivableAt("2026-12-14T16:00:00Z");
   var next=receivableAt("2026-12-15T16:00:00Z");
   assertThat(receivableIds(due)).isEmpty();
   jdbc.update("UPDATE fr_eng_project SET prepared_at='2026-12-14T08:00:00+08:00' WHERE id=7");
   assertThat(receivableIds(due)).containsExactly(10L);
   assertThat(due.list(post).get(0).status()).isEqualTo("开工款待核对");
   assertThat(due.list(post).get(0).title()).startsWith("核对开工阶段款");

   jdbc.update("UPDATE fr_eng_project SET actual_start_at='2026-12-14' WHERE id=7");
   jdbc.update("UPDATE fr_eng_plan_node SET status='DONE', completed_at='2026-12-14' WHERE node_index=1");
   assertThat(receivableIds(due)).containsExactly(10L);
   jdbc.update("UPDATE fr_eng_plan_node SET status='DONE' WHERE node_index=2");
   assertThat(receivableIds(due)).containsExactly(10L,20L);
   jdbc.update("UPDATE fr_eng_plan_node SET status='PENDING' WHERE node_index=2");
   assertThat(receivableIds(due)).containsExactly(10L);
   jdbc.update("UPDATE fr_eng_plan_node SET status='DONE' WHERE node_index=2");
   jdbc.update("UPDATE fr_eng_plan_node SET status='DONE',completed_at='2026-12-15' WHERE node_index=3");
   assertThat(receivableIds(due)).containsExactly(10L,20L,30L,60L);

   jdbc.update("INSERT INTO fr_eng_closure VALUES(?,7,'2026-12-15',null,null,null)",company);
   assertThat(receivableIds(due)).containsExactly(10L,20L,30L,60L);
   jdbc.update("UPDATE fr_eng_closure SET delivered_by=11,file_asset_id=12,recipient='验收签收人'");
   jdbc.update("UPDATE fr_eng_project SET status='ARCHIVED' WHERE id=7");
   assertThat(receivableIds(due)).containsExactly(10L,20L,30L,40L,60L);
   assertThat(receivableIds(next)).containsExactly(10L,20L,30L,40L,60L,41L);
   assertThat(due.list(post).stream().filter(t->t.key().endsWith(":40")).findFirst().orElseThrow().status()).isEqualTo("交付后收款待核对");

   jdbc.update("UPDATE fr_eng_project SET payment_plan_version=2 WHERE id=7");
   assertThat(receivableIds(due)).isEmpty();
   jdbc.update("UPDATE fr_eng_project SET payment_plan_version=1 WHERE id=7");
   jdbc.update("INSERT INTO fr_eng_project VALUES(9,?,2,1,99,null,'MANUAL','2026-12-14T08:00:00+08:00',null,'PENDING_START')",company);
   assertThat(receivableIds(next)).isEmpty();
  });
 }

 @Test void newMilestoneReceivablesUseActualStartAndUniqueCompletedRoof() {
  long tenant = FirstReceiptTodos.TENANT;
  TenantContextHolder.setTenantId(tenant);
  try {
   new TransactionTemplate(transactions).executeWithoutResult(tx -> {
    setupReceivableFixtures();
    long company=post.orgId();
    jdbc.update("INSERT INTO system_dept(id,name,tenant_id) VALUES(?,'节点测试门店',?) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id",company,tenant);
    tx.setRollbackOnly();
    jdbc.update("INSERT INTO fr_customer VALUES(1,?,'本店客户')",company);
    jdbc.update("INSERT INTO fr_sale_contract VALUES(2,?,1,'SIGNED',false,'2026-12-01')",company);
    jdbc.update("""
      INSERT INTO fr_sale_payment_stage VALUES
        (10,?,2,1,1,'工程开工','ON_START','2026-12-02',11100,false,false,'PENDING',1,null),
        (20,?,2,1,2,'主体封顶','ON_TOPPING','2026-12-03',22200,false,false,'PENDING',1,null)
      """,company,company);
    jdbc.update("INSERT INTO fr_eng_project VALUES(7,?,2,1,1,null,'HANDOVER','2026-12-10T08:00:00+08:00',null,'PENDING_START')",company);
    jdbc.update("INSERT INTO fr_eng_plan_node VALUES(?,7,8,'TOPPING','DONE','2026-12-14')",company);
    jdbc.update("""
        INSERT INTO fr_customer_engineering_handover(tenant_id,company_id,customer_id,status,frozen,created_at)
        VALUES(?,?,1,'PENDING','{"paymentPlan":{"contractId":"2"}}','2026-12-10T08:00:00+08:00')
        """,tenant,company);
    var due=receivableAt("2026-12-14T16:00:00Z");
    assertThat(receivableIds(due)).isEmpty();
    jdbc.update("UPDATE fr_eng_project SET actual_start_at='2026-12-12',status='IN_PROGRESS' WHERE id=7");
    assertThat(receivableIds(due)).containsExactly(10L,20L);
    assertThat(due.list(post)).extracting(t->t.since().toLocalDate()).containsExactly(
        java.time.LocalDate.of(2026,12,12),java.time.LocalDate.of(2026,12,14));
    jdbc.update("UPDATE fr_eng_plan_node SET completed_at='2026-12-11' WHERE node_index=8");
    assertThat(receivableIds(due)).containsExactly(10L);
    jdbc.update("UPDATE fr_eng_plan_node SET completed_at='2026-12-14' WHERE node_index=8");
    jdbc.update("INSERT INTO fr_eng_plan_node VALUES(?,7,9,'TOPPING','PENDING',null)",company);
    assertThat(receivableIds(due)).containsExactly(10L);
    jdbc.update("UPDATE fr_eng_project SET payment_plan_version=2 WHERE id=7");
    assertThat(receivableIds(due)).isEmpty();
   });
  } finally { TenantContextHolder.clear(); }
 }

 private List<Long> receivableIds(cn.iocoder.yudao.module.franchise.finance.todo.ContractReceivableTodoProvider provider) {
  return provider.list(post).stream().map(t->Long.parseLong(t.key().substring(t.key().lastIndexOf(':')+1))).toList();
 }

 private void setupReceivableFixtures() {
   jdbc.execute("""
     CREATE TEMP TABLE fr_customer(id bigint,company_id bigint,name text) ON COMMIT DROP;
     CREATE TEMP TABLE fr_sale_contract(id bigint,company_id bigint,customer_id bigint,status text,deleted boolean,signed_date date,payment_plan_version int DEFAULT 1) ON COMMIT DROP;
     CREATE TEMP TABLE fr_sale_payment_stage(id bigint,company_id bigint,contract_id bigint,customer_id bigint,sequence int,label text,
       trigger_type text,due_date date,amount_cents bigint,deleted boolean,after_delivery boolean,status text,
       plan_version int DEFAULT 1,trigger_node_index int) ON COMMIT DROP;
     CREATE TEMP TABLE fr_sale_stage_receipt(company_id bigint,stage_id bigint,receipt_id bigint,amount_cents bigint) ON COMMIT DROP;
     CREATE TEMP TABLE fr_sale_collection_declaration(company_id bigint,stage_id bigint,status text) ON COMMIT DROP;
     CREATE TEMP TABLE fr_eng_project(id bigint,company_id bigint,sale_contract_id bigint,customer_id bigint,payment_plan_version int,
       parent_project_id bigint,source_type text,prepared_at timestamptz,actual_start_at date,status text,source_commission_id bigint,name text) ON COMMIT DROP;
     CREATE TEMP TABLE fr_customer_engineering_handover(tenant_id bigint,company_id bigint,customer_id bigint,status text,
       frozen jsonb,project_id bigint,created_at timestamptz default now()) ON COMMIT DROP;
     CREATE TEMP TABLE fr_commission(id bigint,company_id bigint,customer_id bigint,handover_version int,status text) ON COMMIT DROP;
     CREATE TEMP TABLE fr_commission_handover(company_id bigint,commission_id bigint,version int,status text,
       source_mode text default 'EXTERNAL',payment_plan_snapshot jsonb,create_time timestamptz default now()) ON COMMIT DROP;
     CREATE TEMP TABLE fr_eng_plan_node(company_id bigint,project_id bigint,node_index int,milestone text,status text,completed_at date) ON COMMIT DROP;
     CREATE TEMP TABLE fr_eng_closure(company_id bigint,project_id bigint,delivered_at date,delivered_by bigint,file_asset_id bigint,recipient text) ON COMMIT DROP;
     CREATE TEMP TABLE fr_fin_refund(receipt_id bigint,company_id bigint,status text,replaced_by_id bigint,deleted boolean,amount_cents bigint) ON COMMIT DROP;
     """);
   // 池化连接上已有的查询可能仍指向同名常规表，建好临时表后重新解析。
   jdbc.execute("DISCARD PLANS");
 }

 @Nested @org.springframework.transaction.annotation.Transactional
 class FirstReceiptTodos {
  static final long TENANT=61;
  final long contract=IdWorker.getId(),first=IdWorker.getId(),second=IdWorker.getId();
  final String path="/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage="+first+"&homeStageVersion=2";

  @BeforeEach void signedPlan(){
   TenantContextHolder.setTenantId(TENANT);
   setupReceivableFixtures();
   jdbc.update("INSERT INTO system_dept(id,name,tenant_id) VALUES(?,'移交测试门店',?) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id",post.orgId(),TENANT);
   jdbc.update("INSERT INTO fr_customer VALUES(?,?,'前期账客户')",bookCustomer,post.orgId());
   jdbc.update("INSERT INTO fr_sale_contract VALUES(?,?,?,'SIGNED',false,'2026-12-01',2)",contract,post.orgId(),bookCustomer);
   jdbc.update("""
       INSERT INTO fr_sale_payment_stage(id,company_id,customer_id,contract_id,trigger_type,sequence,amount_cents,status,due_date,deleted,plan_version)
       VALUES(?,?,?,?,'DATE',2,45500000,'PENDING','2027-01-30',false,2),
             (?,?,?,?,'DATE',1,19500000,'OPEN','2027-01-15',false,2),
             (?,?,?,?,'ON_SIGN',1,50000,'OPEN',null,false,1)
       """,second,post.orgId(),bookCustomer,contract,first,post.orgId(),bookCustomer,contract,IdWorker.getId(),post.orgId(),bookCustomer,contract);
  }
  @AfterEach void clearTenant(){TenantContextHolder.clear();}
  private List<TodoItem> todos(PostSnapshot actor){
   return receivableAt("2026-12-16T03:00:00Z").list(actor);
  }
  @Test void handoverAndDueDateShareOneVersionedTaskAndRequireCollectionPermission(){
   submit();
   jdbc.update("UPDATE fr_sale_payment_stage SET trigger_type='ON_SIGN',due_date=NULL WHERE id=?",first);
   assertThat(todos(post)).extracting(TodoItem::appPath).containsExactly(path);
   assertThat(todos(post).get(0).status()).isEqualTo("逾期收款待核对");
   jdbc.update("UPDATE fr_sale_payment_stage SET trigger_type='BEFORE_START' WHERE id=?",first);
   assertThat(todos(post)).extracting(TodoItem::status).containsExactly("待确认收款");
   var denied=org.mockito.Mockito.mock(cn.iocoder.yudao.module.platform.org.SystemDirectory.class);
   org.mockito.Mockito.when(denied.roleHasPermission("finance","franchise:fin:query")).thenReturn(true);
   org.mockito.Mockito.when(denied.roleHasPermission("finance","franchise:fin:register")).thenReturn(true);
   assertThat(new ContractReceivableTodoProvider(jdbc,denied).list(post)).isEmpty();
  }
  private void submit(){
   jdbc.update("""
       INSERT INTO fr_customer_engineering_handover(tenant_id,company_id,customer_id,status,frozen)
       VALUES(?,?,?,'PENDING',jsonb_build_object('paymentPlan',jsonb_build_object('contractId',?::text)))
       """,TENANT,post.orgId(),bookCustomer,contract);
  }
  @Test void directSubmissionOpensContractThenAcceptedProjectWithoutWaitingForDueDate(){
   assertThat(todos(post)).isEmpty();
   submit();
   var submitted=jdbc.queryForObject("SELECT created_at FROM fr_customer_engineering_handover WHERE company_id=?",java.time.OffsetDateTime.class,post.orgId());
   assertThat(todos(post)).containsExactly(new TodoItem(ContractReceivableTodoProvider.DOMAIN,ContractReceivableTodoProvider.KEY_PREFIX+first,
       "前期账客户 · 首笔收款待确认","待确认收款",19500000L,true,null,path,submitted));
   jdbc.update("UPDATE fr_customer_engineering_handover SET status='RETURNED' WHERE company_id=?",post.orgId());
   assertThat(todos(post)).isEmpty();
   submit();
   long project=sourceProject(bookCustomer,null,contract);
   jdbc.update("UPDATE fr_eng_project SET status='PENDING_START' WHERE id=?",project);
   jdbc.update("UPDATE fr_customer_engineering_handover SET status='ACCEPTED',project_id=? WHERE company_id=? AND status='PENDING'",project,post.orgId());
   assertThat(todos(post)).extracting(TodoItem::appPath).containsExactly(path);
   assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,post.orgId())).isZero();
   sourceProject(bookCustomer,null,contract);
   assertThat(todos(post)).isEmpty();
  }
  @Test void onlyActiveHandoverForThisContractAndStoreFinanceIsVisible(){
   submit();
   assertThat(todos(fixture.post(post.orgId(),"finance-lead",null))).hasSize(1);
   assertThat(todos(fixture.post(post.orgId(),"boss",null))).isEmpty();
   assertThat(todos(fixture.post(fixture.store().orgId(),FINANCE,null))).isEmpty();
   TenantContextHolder.setTenantId(TENANT+1);
   assertThat(todos(post)).isEmpty();
   TenantContextHolder.setTenantId(TENANT);
   jdbc.update("UPDATE fr_customer_engineering_handover SET frozen='{}' WHERE company_id=?",post.orgId());
   assertThat(todos(post)).isEmpty();
   jdbc.update("UPDATE fr_customer_engineering_handover SET status='RETURNED' WHERE company_id=?",post.orgId());
   submit();
   jdbc.update("UPDATE fr_sale_contract SET status='VOIDED' WHERE id=?",contract);
   assertThat(todos(post)).isEmpty();
  }
  @Test void pendingHandoverCanUsePrelinkedManualProjectBeforeCustomerWasBackfilled(){
   long project=sourceProject(bookCustomer,null,contract);
   jdbc.update("UPDATE fr_eng_project SET status='PENDING_START',customer_id=NULL WHERE id=?",project);
   assertThat(todos(post)).isEmpty();
   submit();
   assertThat(todos(post)).extracting(TodoItem::appPath).containsExactly(path);
   jdbc.update("UPDATE fr_eng_project SET customer_id=? WHERE id=?",IdWorker.getId(),project);
   assertThat(todos(post)).isEmpty();
  }
  @Test void pendingDeclarationOrFullReceiptDoesNotPromoteSecondStageAndValidRefundReopensFirst(){
   submit();
   jdbc.update("INSERT INTO fr_sale_collection_declaration(company_id,stage_id,status) VALUES(?,?,'PENDING')",post.orgId(),first);
   assertThat(todos(post)).isEmpty();
   jdbc.update("UPDATE fr_sale_collection_declaration SET status='RETURNED' WHERE stage_id=?",first);
   long receipt=IdWorker.getId();
   jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,?,?,10000000)",post.orgId(),first,receipt);
   assertThat(todos(post)).extracting(TodoItem::amountCents).containsExactly(9500000L);
   jdbc.update("UPDATE fr_sale_stage_receipt SET amount_cents=19500000 WHERE receipt_id=?",receipt);
   jdbc.update("UPDATE fr_sale_payment_stage SET status='SETTLED' WHERE id=?",first);
   assertThat(todos(post)).isEmpty();
   jdbc.update("INSERT INTO fr_fin_refund VALUES(?,?,'已核实',null,false,120000)",receipt,post.orgId());
   assertThat(todos(post)).extracting(TodoItem::amountCents).containsExactly(120000L);
  }
  @Test void commissionUsesCurrentVersionAndMatchesAcceptedProject(){
   long commission=IdWorker.getId();
   jdbc.update("INSERT INTO fr_commission(id,company_id,customer_id,handover_version,status) VALUES(?,?,?,2,'HANDOVER_SUBMITTED')",commission,post.orgId(),bookCustomer);
   jdbc.update("INSERT INTO fr_commission_handover(company_id,commission_id,version,status,payment_plan_snapshot) VALUES(?,?,1,'PENDING',jsonb_build_object('contractId',?::bigint))",post.orgId(),commission,contract);
   assertThat(todos(post)).isEmpty();
   jdbc.update("UPDATE fr_commission_handover SET version=2 WHERE commission_id=?",commission);
   assertThat(todos(post)).extracting(TodoItem::appPath).containsExactly(path);
   jdbc.update("UPDATE fr_commission SET status='ACCEPTED' WHERE id=?",commission);
   jdbc.update("UPDATE fr_commission_handover SET status='ACCEPTED' WHERE commission_id=?",commission);
   assertThat(todos(post)).isEmpty();
   long project=sourceProject(bookCustomer,commission,contract);
   jdbc.update("UPDATE fr_eng_project SET status='IN_PROGRESS' WHERE id=?",project);
   assertThat(todos(post)).extracting(TodoItem::appPath).containsExactly(path);
   jdbc.update("UPDATE fr_eng_project SET status='ARCHIVED' WHERE id=?",project);
   assertThat(todos(post)).isEmpty();
  }
  @Test void onlyLegacyCommissionCanUseCustomersActiveSignedContractWithoutASnapshot(){
   long commission=IdWorker.getId();
   jdbc.update("INSERT INTO fr_commission(id,company_id,customer_id,handover_version,status) VALUES(?,?,?,1,'HANDOVER_SUBMITTED')",commission,post.orgId(),bookCustomer);
   jdbc.update("INSERT INTO fr_commission_handover(company_id,commission_id,version,status) VALUES(?,?,1,'PENDING')",post.orgId(),commission);
   assertThat(todos(post)).isEmpty();
   jdbc.update("UPDATE fr_commission_handover SET source_mode='LEGACY' WHERE commission_id=?",commission);
   assertThat(todos(post)).extracting(TodoItem::appPath).containsExactly(path);
  }
 }

 @Test void sharedCompanyExpensePreservesCashAndCountsEachProjectShareOnce(){
  long expense=workbench.register(post,"crane-cost",new FinWorkbenchService.EntryCommand(
      "company","payable","共用吊车费","机械租赁",600000,LocalDate.now(),"吊车班组",null,null,null));
  long payment=payments.register(post,"crane-payment",new FinPaymentService.PaymentCommand(
      expense,600000,LocalDate.now(),null,null,"COMPANY",null,null,"公司账户"));
  assertThat(payment).isPositive();
  long a=sourceProject(bookCustomer,null,90101L), b=sourceProject(bookCustomer,null,90102L);
  long otherCompany=fixture.store().orgId(), foreign=sourceProject(bookCustomer,null,90103L);
  jdbc.update("UPDATE fr_eng_project SET company_id=? WHERE id=?",otherCompany,foreign);
  var split=List.of(new FinCostAllocationService.Share(a,400000),new FinCostAllocationService.Share(b,200000));
  var cmd=new FinCostAllocationService.Save(0,600000,"台班 2 比 1",split);
  assertError(()->allocations.save(post,"foreign-crane",expense,new FinCostAllocationService.Save(
      0,600000,"错误门店",List.of(new FinCostAllocationService.Share(foreign,100)))),ORG_MISMATCH);
  assertError(()->allocations.save(post,"over-crane",expense,new FinCostAllocationService.Save(
      0,600000,"超额",List.of(new FinCostAllocationService.Share(a,600001)))),REFERENCE_INVALID_FIN);
  var saved=allocations.save(post,"split-crane",expense,cmd);
  assertThat(allocations.save(post,"split-crane",expense,cmd)).isEqualTo(saved);
  assertThat(ledgerAmount(a,"paid_cents")).isZero();
  assertThat(ledgerAmount(a,"committed_cents")).isEqualTo(400000);
  assertThat(ledgerAmount(b,"committed_cents")).isEqualTo(200000);
  assertThat(companyAmount("committed_cents")).isZero();
  assertThat(companyAmount("paid_cents")).isEqualTo(600000);
  assertThat(workbench.ledger(post.orgId(),"project:"+a).get("entries").toString()).contains("ALLOCATED_COST","共用吊车费");
  assertError(()->workbench.adjustPayable(post,expense,"shrink-crane",
      new FinWorkbenchService.PayableAdjustment(500000,"调减",null)),FIN_SOURCE_FORBIDDEN);
  allocations.save(post,"clear-crane",expense,new FinCostAllocationService.Save(1,600000,"改回公司承担",List.of()));
  assertThat(ledgerAmount(a,"committed_cents")).isZero();
  assertThat(companyAmount("committed_cents")).isEqualTo(600000);
 }

 @Test void archivedSharesAreImmutableWhileActiveSharesCanChange() {
  long project=sourceProject(bookCustomer,null,90201L), other=sourceProject(bookCustomer,null,90202L);
  long source=workbench.register(post,"shared",new FinWorkbenchService.EntryCommand(
      "company","payable","共用吊车","机械租赁",600000,LocalDate.now(),"车队",null,null,null));
  var fixed=new FinCostAllocationService.Share(project,400000,"两天");
  var active=new FinCostAllocationService.Share(other,100000);
  var first=new FinCostAllocationService.Save(0,600000,"首次",List.of(fixed));
  var saved=allocations.save(post,"first-share",source,first);
  jdbc.update("UPDATE fr_eng_project SET status='ARCHIVED' WHERE id=?",project);
  assertThat(allocations.save(post,"first-share",source,first)).isEqualTo(saved);
  allocations.save(post,"add-active",source,new FinCostAllocationService.Save(1,600000,"增加工地",List.of(new FinCostAllocationService.Share(project,400000),active)));
  for (var change:List.of(List.<FinCostAllocationService.Share>of(),List.of(active),
          List.of(new FinCostAllocationService.Share(project,300000,"两天")),
          List.of(new FinCostAllocationService.Share(project,400000,"修改依据")),
          List.of(new FinCostAllocationService.Share(project,400000,"")))) {
   assertError(()->allocations.save(post,"change-archive",source,new FinCostAllocationService.Save(
       2,600000,"调整",change)),FIN_SOURCE_FORBIDDEN);
  }
  assertThat(ledgerAmount(project,"committed_cents")).isEqualTo(400000);
  assertThat(allocations.read(post.orgId(),source).get("shares").toString()).contains("basis=两天","ARCHIVED");
 }

 @Test void allocationSourcesPageIndependentlyOfMixedCashLedger() {
  var date=LocalDate.now();
  String month=java.time.YearMonth.from(date).toString();
  long first=workbench.register(post,"early-crane",new FinWorkbenchService.EntryCommand(
      "company","payable","月初吊车","机械租赁",600000,date.withDayOfMonth(1),"车队",null,null,null));
  workbench.register(post,"later-crane",new FinWorkbenchService.EntryCommand(
      "company","payable","后续费用","其他费用",10000,date,"另一车队",null,null,null));
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,registrar_user_id,received_date,category)
      SELECT ?::bigint+n,?,'manual','后续收款',100,?,?,'其他收款' FROM generate_series(1,501) n
      """,com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),post.userId(),date);
  assertThat(workbench.ledger(post.orgId(),"company",month)).containsEntry("truncated",true);
  var page1=allocations.candidates(post.orgId(),month,1,1);
  assertThat(page1).containsEntry("hasMore",true);
  var last=allocations.candidates(post.orgId(),month,2,1);
  assertThat(last).containsEntry("hasMore",false).containsEntry("revision",page1.get("revision"));
  assertThat(last.get("list").toString()).contains("id="+first);
  assertThat(allocations.candidates(fixture.store().orgId(),month,1,30).get("list")).isEqualTo(List.of());
  workbench.register(post,"new-crane",new FinWorkbenchService.EntryCommand(
      "company","payable","新费用","其他费用",20000,date,"新车队",null,null,null));
  var added=allocations.candidates(post.orgId(),month,1,1);
  assertThat(added.get("revision")).isNotEqualTo(page1.get("revision"));
  var addedLast=allocations.candidates(post.orgId(),month,3,1);
  jdbc.update("UPDATE fr_fin_payable SET stage=? WHERE company_id=? AND id=?", "月初吊车名称更正",post.orgId(),first);
  var edited=allocations.candidates(post.orgId(),month,1,1);
  assertThat(edited.get("list")).isEqualTo(added.get("list"));
  assertThat(edited.get("revision")).isNotEqualTo(added.get("revision"));
  assertThat(allocations.candidates(post.orgId(),month,3,1).get("list")).isNotEqualTo(addedLast.get("list"));
 }

 @Test void depositAdvanceShareholderLoanAndTransferTrackBalancesWithoutExpenses(){
  long deposit=fund("deposit-out",new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_OUT,
      null,100000,LocalDate.now(),"房东","公司A",null,"deposit-ref",null,null,null));
  var back=new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_BACK,
      deposit,30000,LocalDate.now(),null,null,"公司A",null,"deposit-back-ref",null,null);
  assertThat(fund("deposit-back",back)).isEqualTo(fund("deposit-back",back));
  assertThat(funds.registrationResult(post,"deposit-back")).containsKey("id");
  assertError(()->fund("deposit-over",new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_BACK,
      deposit,70001,LocalDate.now(),null,null,"公司A",null,null,null,null)),REFERENCE_INVALID_FIN);
  long advance=fund("staff-out",new FinFundMovementService.Entry(FinFundMovementService.Kind.EMPLOYEE_OUT,
      null,20000,LocalDate.now(),"员工甲","公司A",null,null,null,null,null));
  fund("staff-back",new FinFundMovementService.Entry(FinFundMovementService.Kind.EMPLOYEE_BACK,
      advance,20000,LocalDate.now(),null,null,"公司A",null,null,null,null));
  long loan=fund("loan-in",new FinFundMovementService.Entry(FinFundMovementService.Kind.LOAN_IN,
      null,50000,LocalDate.now(),"股东甲",null,"公司A",null,null,null,null));
  fund("loan-back",new FinFundMovementService.Entry(FinFundMovementService.Kind.LOAN_BACK,
      loan,10000,LocalDate.now(),null,"公司A",null,null,null,null,null));
  long transfer=fund("transfer",new FinFundMovementService.Entry(FinFundMovementService.Kind.TRANSFER,
      null,25000,LocalDate.now(),null,"公司A","公司B","transfer-out","transfer-in",null,null));
  var transferDetail=funds.detail(post.orgId(),transfer);
  assertThat(transferDetail).containsEntry("kind","TRANSFER").containsEntry("toAccount","公司B");
  assertThat(transferDetail.get("receiptId")).isNotNull();
  assertThat(transferDetail.get("paymentId")).isNotNull();
  jdbc.update("UPDATE fr_fin_fund_movement SET business_date=? WHERE id=?",LocalDate.now().minusMonths(1),advance);
  assertThat(funds.detail(post.orgId(),advance)).containsEntry("kind","EMPLOYEE_OUT").containsEntry("id",Long.toString(advance));
  assertError(()->funds.detail(fixture.store().orgId(),transfer),FIN_SOURCE_FORBIDDEN);
  assertError(()->fund("duplicate-wire",new FinFundMovementService.Entry(FinFundMovementService.Kind.TRANSFER,
      null,25000,LocalDate.now(),null,"公司A","公司B","another-out","transfer-in",null,null)),TXN_NO_OCCUPIED);
  assertThat(companyAmount("received_cents")).isEqualTo(100000);
  assertThat(companyAmount("paid_cents")).isEqualTo(130000);
  assertThat(companyAmount("committed_cents")).isZero();
  assertThat(companyAmount("outstanding_cents")).isZero();
  String month=java.time.YearMonth.from(LocalDate.now()).toString();
  var monthLedger=workbench.ledger(post.orgId(),"company",month);
  assertThat(monthLedger.get("monthSummary").toString()).contains("incomingCents=100000","outgoingCents=130000","costCents=0");
  var listed=funds.list(post.orgId(),month);
  assertThat(listed.get("openItems").toString()).contains("remainingCents=70000","remainingCents=40000");
  assertThat(listed.get("openItems").toString()).doesNotContain("员工甲");
  assertThat(funds.list(fixture.store().orgId(),month)).containsEntry("entries",List.of());
 }

 @Test void leadReversesBothTransferLegsOnceAndKeepsTheOriginal() {
  var lead=fixture.post(post.orgId(),"finance-lead",null);
  var day=LocalDate.now();
  long id=fund("wire",new FinFundMovementService.Entry(FinFundMovementService.Kind.TRANSFER,null,1000000,day,null,
      "甲账户","乙账户","wire-a","wire-b",null,null));
  var original=funds.detail(post.orgId(),id);
  var reason=new FinFundMovementService.Reversal("实际从另一账户转出");
  assertError(()->funds.reverse(post,"unauthorized",id,reason),FIN_SOURCE_FORBIDDEN);
  var other=fixture.post(fixture.store().orgId(),"finance-lead",null);
  assertError(()->funds.reverse(other,"other-company",id,reason),FIN_SOURCE_FORBIDDEN);
  currentPost.use(lead);
  long payment=Long.parseLong((String)original.get("paymentId")),receipt=Long.parseLong((String)original.get("receiptId"));
  assertThat(companyAmount("received_cents")).isZero();
  assertThat(companyAmount("paid_cents")).isZero();
  var raw=(List<Map<String,Object>>)workbench.ledger(post.orgId(),"company").get("entries");
  assertThat(raw).anyMatch(r->String.valueOf(r.get("id")).equals(""+payment)).anyMatch(r->String.valueOf(r.get("id")).equals(""+receipt));
  // A conflict on the second leg must also roll back the first update.
  jdbc.update("UPDATE fr_fin_receipt SET source_ref='another-reference' WHERE id=?",receipt);
  assertThatThrownBy(()->funds.reverse(lead,"reverse-wire",id,reason)).hasMessageContaining("收款已有变更");
  assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payment WHERE id=?",String.class,payment)).isEqualTo("已核实");
  jdbc.update("UPDATE fr_fin_receipt SET source_ref=? WHERE id=?",FinFundMovementService.PREFIX+id,receipt);
  var result=funds.reverse(lead,"reverse-wire",id,reason);
  assertThat(result).containsEntry("receiptId",""+receipt).containsEntry("paymentId",""+payment)
      .containsEntry("amountCents",1000000L).containsEntry("outgoingReference","wire-a").containsEntry("incomingReference","wire-b")
      .containsEntry("voidReason",reason.reason()).containsEntry("voidUserId",""+lead.userId());
  assertThat(result.get("voidedAt")).isNotNull();
  assertThat(funds.reverse(lead,"reverse-wire",id,reason)).isEqualTo(result);
  assertThatThrownBy(()->funds.reverse(lead,"different-key",id,reason)).hasMessageContaining("已撤销");
  assertThatThrownBy(()->funds.reverse(lead,"reverse-wire",id,new FinFundMovementService.Reversal("另一原因"))).isInstanceOf(RuntimeException.class);
  assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payment WHERE id=?",String.class,payment)).isEqualTo("已作废");
  assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_receipt WHERE id=?",String.class,receipt)).isEqualTo("已撤销");
  assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE aggregate_id=? AND command='fin-fund-movement-reverse'",Long.class,id)).isEqualTo(1L);
 }

 @Test void reversingAReturnRestoresTheBalanceBeforeItsOriginalCanBeReversed() {
  var day=LocalDate.now();var lead=fixture.post(post.orgId(),"finance-lead",null);
  long original=fund("deposit",new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_OUT,null,12000,day,"房东","账户甲",null,null,null,null,null));
  var returned=new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_BACK,original,3200,day,null,null,"账户甲",null,null,null,null);
  long child=fund("returned",returned);
  String month=java.time.YearMonth.from(day).toString();
  assertThat(funds.list(post.orgId(),month).get("openItems").toString()).contains("remainingCents=8800");
  var reason=new FinFundMovementService.Reversal("原单误录");currentPost.use(lead);
  assertThatThrownBy(()->funds.reverse(lead,"reverse-deposit",original,reason)).hasMessageContaining("已有归还");
  funds.reverse(lead,"reverse-return",child,reason);
  assertThat(funds.list(post.orgId(),month).get("openItems").toString()).contains("remainingCents=12000");
  assertThat(companyAmount("received_cents")).isZero();
  funds.reverse(lead,"reverse-deposit",original,reason);
  assertThat(funds.list(post.orgId(),month)).containsEntry("openItems",List.of());
  assertThat(companyAmount("paid_cents")).isZero();
  assertThat(companyAmount("outstanding_cents")).isZero();
  currentPost.use(post);
  assertError(()->fund("late-return",returned),REFERENCE_INVALID_FIN);
 }

 @Test void legacyExtraPaymentIsTraceableAndMustBeHandledBeforeReversingItsMovement() {
  var day=LocalDate.now();var lead=fixture.post(post.orgId(),"finance-lead",null);
  long id=fund("historical-transfer",new FinFundMovementService.Entry(FinFundMovementService.Kind.TRANSFER,
      null,100000,day,null,"甲账户","乙账户",null,null,null,null));
  long primary=Long.parseLong((String)funds.detail(post.orgId(),id).get("paymentId"));
  long payable=jdbc.queryForObject("SELECT payable_id FROM fr_fin_payment WHERE id=?",Long.class,primary);
  assertError(()->payments.register(post,"additional",new FinPaymentService.PaymentCommand(payable,3300,day,null,null)),FIN_SOURCE_FORBIDDEN);
  long other=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,pending_link_cents,link_status,pay_date,operator_user_id)
      VALUES(?,?,?,3300,3300,'PENDING_LINK',?,?)
      """,other,post.orgId(),payable,day,post.userId());
  var list=paymentMapper.selectByCompany(post.orgId(),"已核实");
  assertThat(list).anyMatch(p->p.getId()==primary && Boolean.TRUE.equals(p.getFundMovementLeg()))
      .anyMatch(p->p.getId()==other && Boolean.FALSE.equals(p.getFundMovementLeg()));
  assertThat(companyAmount("paid_cents")).isEqualTo(3300);
  var reason=new FinFundMovementService.Reversal("误录");currentPost.use(lead);
  assertThatThrownBy(()->funds.reverse(lead,"reverse-historical",id,reason)).hasMessageContaining(""+other);
  assertThat(funds.detail(post.orgId(),id).get("voidedAt")).isNull();
  assertError(()->payments.void_(lead,primary,"单边撤销"),FIN_SOURCE_FORBIDDEN);
  payments.void_(lead,other,"核对后确认这笔追加付款误录");
  assertThat(funds.reverse(lead,"reverse-historical",id,reason).get("voidedAt")).isNotNull();
  assertThat(companyAmount("paid_cents")).isZero();
 }

 @Test void returnAndOriginalReversalCannotBothCommit() throws Exception {
  var day=LocalDate.now();var lead=fixture.post(post.orgId(),"finance-lead",null);
  long original=fund("race-deposit",new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_OUT,
      null,12000,day,"房东","公司甲",null,null,null,null,null));
  var returned=new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_BACK,original,3200,day,null,null,"公司甲",null,null,null,null);
  var accepted=new java.util.concurrent.atomic.AtomicInteger();
  concurrently(()->{
   currentPost.use(lead);
   try {funds.reverse(lead,"race-void",original,new FinFundMovementService.Reversal("误录"));accepted.incrementAndGet();}
   catch(cn.iocoder.yudao.framework.common.exception.ServiceException error){assertThat(error.getMessage()).contains("已有归还");}
  },()->{
   currentPost.use(post);
   try {fund("race-return",returned);accepted.incrementAndGet();}
   catch(cn.iocoder.yudao.framework.common.exception.ServiceException error){assertThat(error.getCode()).isEqualTo(REFERENCE_INVALID_FIN.getCode());}
  });
  assertThat(accepted.get()).isEqualTo(1);
  boolean reversed=funds.detail(post.orgId(),original).get("voidedAt")!=null;
  assertThat(companyAmount("received_cents")).isEqualTo(reversed?0:3200);
  assertThat(companyAmount("paid_cents")).isEqualTo(reversed?0:12000);
 }

 @Test void oneManualEntryCreatesPartialPaymentAndRollsBackBothRecordsOnFailure(){
  var date=LocalDate.now();
  long p=workbench.register(post,"material-split-payment",new FinWorkbenchService.EntryCommand(
      "company","expense","无原单钢材","材料",1200000,date,"兴业钢材","公司A","one-wire",null,"COMPANY",null,null,null,500000L));
  assertThat(companyAmount("paid_cents")).isEqualTo(500000);
  assertThat(companyAmount("committed_cents")).isEqualTo(1200000);
  assertThat(companyAmount("outstanding_cents")).isEqualTo(700000);
  assertThat(p).isPositive();
  assertError(()->workbench.register(post,"material-split-failed",new FinWorkbenchService.EntryCommand(
      "company","expense","另一批材料","材料",800000,date,"另一供应商","公司A","one-wire",null,"COMPANY",null,null,null,400000L)),TXN_NO_OCCUPIED);
  assertThat(companyAmount("committed_cents")).isEqualTo(1200000);
  assertThat(companyAmount("outstanding_cents")).isEqualTo(700000);
 }


 @Test void twoConcurrentDepositReturnsCannotExceedOriginalBalance() throws Exception {
  var date=LocalDate.now();
  long id=fund("concurrent-deposit",new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_OUT,
      null,10000,date,"房东","现金",null,null,null,null,null));
  var command=new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_BACK,
      id,6000,date,null,null,"现金",null,null,null,null);
  var accepted=new java.util.concurrent.atomic.AtomicInteger();
  var rejected=new java.util.concurrent.atomic.AtomicInteger();
  Runnable restore=()->{
   currentPost.use(post);
   try { fund("deposit-return-"+Thread.currentThread().getId(),command); accepted.incrementAndGet(); }
   catch (cn.iocoder.yudao.framework.common.exception.ServiceException error) {
    assertThat(error.getCode()).isEqualTo(REFERENCE_INVALID_FIN.getCode());
    rejected.incrementAndGet();
   }
  };
  concurrently(restore,restore);
  assertThat(accepted.get()).isEqualTo(1);
  assertThat(rejected.get()).isEqualTo(1);
  assertThat(companyAmount("received_cents")).isEqualTo(6000);
 }

 @Test void deskOnlyShowsCurrentStoreOpenBalancesAndLeadCorrections() throws Exception {
  var controller=new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController(workbench,currentPost);
  var mvc=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(controller).build();
  var day=LocalDate.now();
  long payment=workbench.register(post,"desk-part",new FinWorkbenchService.EntryCommand(
      "company","expense","运费","运输",10000,day,"供应商","公司账户",null,null,"COMPANY",null,null,null,3000L));
  long receipt=workbench.register(post,"desk-receipt",new FinWorkbenchService.EntryCommand(
      "company","receipt","原收款","其他收款",5000,day,"业主","公司账户",null,null,null,null,null));
  long correction=IdWorker.getId();
  jdbc.update("""
      INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,reason,operator_user_id,date,
        void_reason,void_by_user_id,voided_at)
      VALUES(?,?,?,1000,'已作废','退回',?,?,'更正重登',?,now())
      """,correction,post.orgId(),receipt,post.userId(),day,post.userId());
  assertThatThrownBy(()->workbench.desk(fixture.post(post.orgId(),"sales",null))).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
  var result=(com.fasterxml.jackson.databind.JsonNode)pairedGet(mvc,"/desk",Map.of());
  assertThat(result.path("payables")).hasSize(1);
  assertThat(result.at("/payables/0/paidCents").asLong()).isEqualTo(3000);
  assertThat(result.at("/payables/0/remainingCents").asLong()).isEqualTo(7000);
  assertThat(result.path("corrections")).isEmpty();
  var options=(com.fasterxml.jackson.databind.JsonNode)pairedGet(mvc,"/payment-options",Map.of());
  assertThat(options.path("payables")).isEqualTo(result.path("payables"));
  assertThat(options.path("accounts")).hasSize(1);
  assertThat(options.at("/accounts/0").asText()).isEqualTo("公司账户");
  assertThat(options.has("corrections")).isFalse();
  currentPost.use(fixture.post(post.orgId(),"finance-lead",null));
  var lead=(com.fasterxml.jackson.databind.JsonNode)pairedGet(mvc,"/desk",Map.of());
  assertThat(lead.at("/corrections/0/id").asText()).isEqualTo(Long.toString(correction));
  currentPost.use(fixture.post(fixture.store().orgId(),"finance-lead",null));
  var other=(com.fasterxml.jackson.databind.JsonNode)pairedGet(mvc,"/desk",Map.of("orgId",Long.toString(post.orgId())));
  assertThat(other.path("payables")).isEmpty();
  assertThat(other.path("corrections")).isEmpty();
  var foreign=(com.fasterxml.jackson.databind.JsonNode)pairedGet(mvc,"/payment-options",Map.of("orgId",Long.toString(post.orgId())));
  assertThat(foreign.path("payables")).isEmpty();
  assertThat(foreign.path("accounts")).isEmpty();
  currentPost.use(post);
  jdbc.update("UPDATE fr_fin_payment SET pending_link_cents=500,link_status='PENDING_LINK' WHERE id=?",payment);
  jdbc.update("""
      INSERT INTO fr_fin_refund(id,company_id,payment_id,amount_cents,refund_direction,reason,operator_user_id,date)
      VALUES(?,?,?,800,'expense','退回',?,?)
      """,IdWorker.getId(),post.orgId(),payment,post.userId(),day);
  var returned=(com.fasterxml.jackson.databind.JsonNode)pairedGet(mvc,"/desk",Map.of());
  assertThat(returned.at("/payables/0/remainingCents").asLong()).isEqualTo(7800);
  var refreshed=(com.fasterxml.jackson.databind.JsonNode)pairedGet(mvc,"/payment-options",Map.of());
  assertThat(refreshed.path("payables")).isEqualTo(returned.path("payables"));
  // 设计应付的来源不可变，每种来源使用独立原单。
  for (String type : java.util.List.of("design","performance")) {
   long payableId=IdWorker.getId();
   String sourceRef=type.equals("design")?"321:1:FULL":"perf-commission:contract:123";
   jdbc.update("""
       INSERT INTO fr_fin_payable(id,company_id,stage,total_cents,recipient,status,source_type,source_ref)
       VALUES(?,?,?,10000,'收款方','进行中',?,?)
       """,payableId,post.orgId(),type.equals("design")?"FULL":"performance",
       type,sourceRef);
   jdbc.update("""
       INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,operator_user_id,pay_date)
       VALUES(?,?,?,2200,?,?)
       """,IdWorker.getId(),post.orgId(),payableId,post.userId(),day);
   assertThat(workbench.desk(post).payables()).filteredOn(row->Long.toString(payableId).equals(row.get("id")))
       .singleElement().satisfies(row->assertThat(row).containsEntry("sourceType",type)
           .containsEntry("sourceRef",sourceRef).containsEntry("paidCents",2200L)
           .containsEntry("remainingCents",7800L).containsEntry("canPay",true));
  }
 }

 @Test void paymentChoicesStayConsistentWhenOperatorsRetryTheSamePayment() throws Exception {
  var day=LocalDate.now();
  long bill=workbench.register(post,"race-bill",new FinWorkbenchService.EntryCommand(
      "company","payable","运费","运输",10000,day,"车队",null,null,null));
  Runnable pay=()->payments.register(post,"race-retry",new FinPaymentService.PaymentCommand(
      bill,3000,day,null,null,"COMPANY",null,null,"公司账户"));
  Runnable read=()->{
   var options=workbench.paymentOptions(post);
   assertThat(options.payables()).hasSize(1);
   var item=options.payables().get(0);
   long paid=((Number)item.get("paidCents")).longValue();
   assertThat(paid).isIn(0L,3000L);
   assertThat(item.get("remainingCents")).isEqualTo(10000L-paid);
   if(paid==0) assertThat(options.accounts()).isEmpty();
   else assertThat(options.accounts()).containsExactly("公司账户");
  };
  concurrently(pay,read,pay,read,pay,read,pay,read);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,bill)).isEqualTo(1);
  assertThat(workbench.paymentOptions(post).payables().get(0)).containsEntry("remainingCents",7000L);
  payments.register(post,"race-settle",new FinPaymentService.PaymentCommand(
      bill,7000,day,null,null,"COMPANY",null,null,"公司账户"));
  assertThat(workbench.paymentOptions(post).payables()).isEmpty();
 }

 @Test void financeDeskPageReads() throws Exception {
  String client=System.getProperty("finance.desk.client");
  if(client!=null) FinanceDeskBenchmark.run(client,post,currentPost,jdbc,workbench,context);
 }
 @Resource org.springframework.context.ApplicationContext context;

 @Test void pairedLedgerBusinessResponses() throws Exception {
  LocalDate date=LocalDate.now();
  String month=java.time.YearMonth.from(date).toString();
  long a=sourceProject(bookCustomer,null,91101L), b=sourceProject(bookCustomer,null,91102L);
  long q=workbench.register(post,"paired-crane",new FinWorkbenchService.EntryCommand(
      "company","payable","共用吊车费","机械租赁",600000,date,"吊车班组",null,null,null));
  payments.register(post,"paired-crane-paid",new FinPaymentService.PaymentCommand(q,600000,date,null,null,"COMPANY",null,null,"公司A"));
  allocations.save(post,"paired-crane-split",q,new FinCostAllocationService.Save(0,600000,"台班 2 比 1",
      List.of(new FinCostAllocationService.Share(a,400000,"甲工地两天"),new FinCostAllocationService.Share(b,200000))));
  workbench.register(post,"paired-steel",new FinWorkbenchService.EntryCommand(
      "project:"+a,"expense","钢材货款","材料",1200000,date,"兴业钢材","公司A",null,null,"COMPANY",null,null,null,500000L));
  long deposit=fund("paired-deposit",new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_OUT,
      null,100000,date,"房东","公司A",null,null,null,null,null));
  fund("paired-deposit-back",new FinFundMovementService.Entry(FinFundMovementService.Kind.DEPOSIT_BACK,
      deposit,30000,date,null,null,"公司A",null,null,null,null));
  long transfer=fund("paired-transfer",new FinFundMovementService.Entry(FinFundMovementService.Kind.TRANSFER,
      null,25000,date,null,"公司A","公司B",null,null,null,null));

  var current = org.mockito.Mockito.mock(cn.iocoder.yudao.module.platform.authz.CurrentPost.class);
  org.mockito.Mockito.when(current.require()).thenReturn(post);
  var mvc=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(
      new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController(workbench,current),
      new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinLedgerBusinessController(allocations,funds,current)).build();
  var responses=new java.util.LinkedHashMap<String,Object>();
  responses.put("backendSha",System.getProperty("ledger.pair.backend",""));
  responses.put("month",month);
  responses.put("company",pairedGet(mvc,"/ledger",Map.of("scope","company","month",month)));
  responses.put("project",pairedGet(mvc,"/ledger",Map.of("scope","project:"+a)));
  responses.put("otherProject",pairedGet(mvc,"/ledger",Map.of("scope","project:"+b)));
  responses.put("allocation",pairedGet(mvc,"/payables/"+q+"/allocations",Map.of()));
  responses.put("sources",pairedGet(mvc,"/allocation-sources",Map.of("month",month,"pageNo","1","pageSize","30")));
  responses.put("movement",pairedGet(mvc,"/fund-movements/"+transfer,Map.of()));
  responses.put("funds",pairedGet(mvc,"/fund-movements",Map.of("month",month)));
  jdbc.update("UPDATE fr_eng_project SET status='ARCHIVED' WHERE id=?",b);
  responses.put("archivedBooks",pairedGet(mvc,"/books",Map.of()));
  var repair=Map.of("scope","project:"+b,"type","expense","name","屋面返修","category","售后返修","amountCents",12000,
      "date",date.toString(),"counterparty","防水班组","accountName","公司A","afterSaleReference","WX-17 屋面渗水");
  responses.put("repair",pairedPost(mvc,"/entries","paired-after-sale",repair));
  responses.put("archivedProject",pairedGet(mvc,"/ledger",Map.of("scope","project:"+b)));
  var lead=fixture.post(post.orgId(),"finance-lead",null);
  currentPost.use(lead);org.mockito.Mockito.when(current.require()).thenReturn(lead);
  var reverse=Map.of("reason","付款账户录错");
  responses.put("reversedMovement",pairedPost(mvc,"/fund-movements/"+transfer+"/reverse","paired-reverse",reverse));
  assertThat(pairedPost(mvc,"/fund-movements/"+transfer+"/reverse","paired-reverse",reverse)).isEqualTo(responses.get("reversedMovement"));
  String output=System.getProperty("ledger.pair.file","");
  if(!output.isBlank())java.nio.file.Files.writeString(java.nio.file.Path.of(output),
      cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(responses));
 }

 private static Object pairedGet(org.springframework.test.web.servlet.MockMvc mvc,String path,Map<String,String> params) throws Exception {
  var request=org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/franchise/finance/workbench"+path);
  params.forEach((key,value)->request.param(key,value));
  return pairedData(mvc,request);
 }
 private static Object pairedPost(org.springframework.test.web.servlet.MockMvc mvc,String path,String key,Map<String,?> body) throws Exception {
  var request=org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post("/franchise/finance/workbench"+path)
      .header("Idempotency-Key",key).contentType("application/json")
      .content(cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(body));
  return pairedData(mvc,request);
 }
 private static Object pairedData(org.springframework.test.web.servlet.MockMvc mvc,org.springframework.test.web.servlet.RequestBuilder request) throws Exception {
  var response=mvc.perform(request)
      .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isOk())
      .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.code").value(0))
      .andReturn().getResponse();
  return new com.fasterxml.jackson.databind.ObjectMapper().readTree(response.getContentAsByteArray()).get("data");
 }
 private long fund(String key,FinFundMovementService.Entry entry){
  return Long.parseLong(funds.register(post,key,entry).get("id"));
 }

 private long ledgerAmount(long project,String key){
  return scopedAmount("project:"+project,key);
 }

 private long companyAmount(String key){
  return scopedAmount("company",key);
 }

 private long scopedAmount(String scope,String key){
  return ((Number)((Map<?,?>)workbench.ledger(post.orgId(),scope).get("summary")).get(key)).longValue();
 }
 private FinWorkbenchService.BookCommand bookCommand(String name){return new FinWorkbenchService.BookCommand(name,bookCustomer,null);}
 private void linkBook(long book,long project,String key){
  jdbc.update("UPDATE fr_eng_project SET customer_id=? WHERE id=? AND company_id=?",bookCustomer,project,post.orgId());
  workbench.linkProject(post,book,project,key);
 }
 @Test void newProjectBooksRequireRealCustomerAndOptionalCommissionButOldSuccessfulCreatesReplay(){
  assertThatThrownBy(()->workbench.createBook(post,"missing-source",new FinWorkbenchService.BookCommand("无来源"))).hasMessageContaining("来源客户");
  long foreignCustomer=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),foreignOrg=fixture.store().orgId();
  jdbc.update("INSERT INTO fr_customer(id,company_id,name,phone) VALUES(?,?,'其他客户','123')",foreignCustomer,foreignOrg);
  assertError(()->workbench.createBook(post,"foreign-source",new FinWorkbenchService.BookCommand("错误客户",foreignCustomer,null)),ORG_MISMATCH);
  long commission=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_commission(id,company_id,customer_id) VALUES(?,?,?)",commission,post.orgId(),foreignCustomer);
  assertError(()->workbench.createBook(post,"foreign-commission",new FinWorkbenchService.BookCommand("错误委托",bookCustomer,commission)),ORG_MISMATCH);
  long legacy=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_fin_book(id,company_id,name) VALUES(?,?,'历史账本')",legacy,post.orgId());
  commands.record(post,"fin-book",legacy,1,"fin-book-create",Map.of("name","历史账本"),"legacy-create");
  assertThat(workbench.createBook(post,"legacy-create",new FinWorkbenchService.BookCommand("历史账本"))).isEqualTo(legacy);
  assertThat(jdbc.queryForObject("SELECT customer_id FROM fr_fin_book WHERE id=?",Long.class,legacy)).isNull();
 }
 @Test void sourceIdentifiedBookContinuesOnceWhenItsProjectAppearsAndKeepsOriginalCash(){
  long book=workbench.createBook(post,"before-project",bookCommand("建档前发生的费用"));
  long payment=workbench.register(post,"pre-cost",new FinWorkbenchService.EntryCommand("book:"+book,"expense","前期测量","交通",8600,LocalDate.now(),"测量方","银行",null,null));
  long receipt=workbench.register(post,"pre-receipt",new FinWorkbenchService.EntryCommand("book:"+book,"receipt","客户预付款","预付款",12000,LocalDate.now(),"客户","银行",null,null));
  long project=sourceProject(bookCustomer,null,80001L);
  workbench.linkPendingBooks(post,project);workbench.linkPendingBooks(post,project);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,book)).isEqualTo(project);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payment WHERE id=?",Long.class,payment)).isEqualTo(project);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_receipt WHERE id=?",Long.class,receipt)).isEqualTo(project);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE company_id=?",Long.class,post.orgId())).isEqualTo(1);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,post.orgId())).isEqualTo(1);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE aggregate_id=? AND command='fin-book-auto-link'",Long.class,book)).isEqualTo(1);
  assertThat(summaryAmount("project:"+project,"received_cents")).isEqualTo(12000);
  assertThat(summaryAmount("project:"+project,"paid_cents")).isEqualTo(8600);
  long another=sourceProject(bookCustomer,null,80002L);
  workbench.linkPendingBooks(post,another);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,book)).isEqualTo(project);
 }
 @Test void aBookCreatedAfterTheOnlyProjectUsesTheSameContinuation(){
  long project=sourceProject(bookCustomer,null,81001L);
  long book=workbench.createBook(post,"after-project",bookCommand("工程前期账"));
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,book)).isEqualTo(project);
  assertThat(workbench.createBook(post,"after-project",bookCommand("工程前期账"))).isEqualTo(book);
 }
 @Test void twoPossiblePreliminaryBooksStayForExplicitOriginalBookSelection(){
  long first=workbench.createBook(post,"first-book",bookCommand("第一事项"));
  long second=workbench.createBook(post,"second-book",bookCommand("第二事项"));
  long project=sourceProject(bookCustomer,null,81101L);
  workbench.linkPendingBooks(post,project);
  assertThat(jdbc.queryForList("SELECT project_id FROM fr_fin_book WHERE id IN(?,?)",Long.class,first,second)).containsOnlyNulls();
  workbench.linkProject(post,second,project,"choose-original-book");
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,first)).isNull();
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,second)).isEqualTo(project);
 }
 @Test void filingWaitsForConcurrentOriginalBookEntryAndIncludesTheSameCashRow() throws Exception {
  long book=workbench.createBook(post,"concurrent-book",bookCommand("并发前期账"));
  long project=sourceProject(bookCustomer,null,81201L);
  var entered=new CountDownLatch(1);var release=new CountDownLatch(1);var linking=new CountDownLatch(1);
  var executor=Executors.newFixedThreadPool(2);
  try {
   var cash=executor.submit(()->new TransactionTemplate(transactions).execute(status->{
    long receipt=workbench.register(post,"concurrent-cash",new FinWorkbenchService.EntryCommand("book:"+book,"receipt","前期定金","预付款",5000,LocalDate.now(),"客户","银行",null,null));
    entered.countDown();
    try {if(!release.await(10,TimeUnit.SECONDS))throw new IllegalStateException("entry commit timed out");}
    catch(InterruptedException e){Thread.currentThread().interrupt();throw new IllegalStateException(e);}
    return receipt;
   }));
   assertThat(entered.await(10,TimeUnit.SECONDS)).isTrue();
   var link=executor.submit(()->{linking.countDown();workbench.linkPendingBooks(post,project);});
   assertThat(linking.await(10,TimeUnit.SECONDS)).isTrue();
   assertThatThrownBy(()->link.get(300,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
   release.countDown();long receipt=cash.get(10,TimeUnit.SECONDS);link.get(10,TimeUnit.SECONDS);
   assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_receipt WHERE id=?",Long.class,receipt)).isEqualTo(project);
   assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,post.orgId())).isEqualTo(1);
  } finally {release.countDown();executor.shutdownNow();}
 }
 @Test void ambiguousCustomerProjectsRequireExplicitSelectionWhileCommissionIdentifiesTheOriginal(){
  long commission=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_commission(id,company_id,customer_id) VALUES(?,?,?)",commission,post.orgId(),bookCustomer);
  long first=sourceProject(bookCustomer,commission,82001L),second=sourceProject(bookCustomer,null,82002L);
  long specific=workbench.createBook(post,"commission-book",new FinWorkbenchService.BookCommand("委托前期账",bookCustomer,commission));
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,specific)).isEqualTo(first);
  long general=workbench.createBook(post,"customer-book",bookCommand("另一建房事项"));
  workbench.linkPendingBooks(post,second);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,general)).isNull();
  workbench.linkProject(post,general,second,"explicit-original");
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,general)).isEqualTo(second);
  assertError(()->workbench.linkProject(post,specific,second,"move-commission"),ORG_MISMATCH);
 }
 @Test void oldUnassignedBookRequiresExplicitSourceAndCannotChangeItsCustomer(){
  long book=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_fin_book(id,company_id,name) VALUES(?,?,'旧待核对账')",book,post.orgId());
  long project=sourceProject(bookCustomer,null,83001L);
  workbench.linkPendingBooks(post,project);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,book)).isNull();
  assertThatThrownBy(()->workbench.linkProject(post,book,project,"missing-legacy-source")).hasMessageContaining("来源客户");
  var source=new FinWorkbenchService.BookSource(bookCustomer,null);
  workbench.linkProject(post,book,project,"verify-legacy-source",source);
  workbench.linkProject(post,book,project,"verify-legacy-source",source);
  assertThat(jdbc.queryForObject("SELECT customer_id FROM fr_fin_book WHERE id=?",Long.class,book)).isEqualTo(bookCustomer);
  assertError(()->workbench.linkProject(post,book,project,"change-customer",new FinWorkbenchService.BookSource(bookCustomer+1,null)),ORG_MISMATCH);
 }
 @Test void alreadyAllocatedReceiptPreventsAWholeBookFromMovingToAnotherContract(){
  long first=sourceProject(bookCustomer,null,84001L),second=sourceProject(bookCustomer,null,84002L);
  for(boolean stamped:List.of(false,true)){
   long book=workbench.createBook(post,"allocation-book-"+stamped,bookCommand("原收款关联"));
   long receipt=workbench.register(post,"allocation-cash-"+stamped,new FinWorkbenchService.EntryCommand("book:"+book,"receipt","前期定金","预付款",10000,LocalDate.now(),"客户","银行",null,null));
   jdbc.update("UPDATE fr_fin_receipt SET customer_id=?,source_type='business',project_id=? WHERE id=?",bookCustomer,stamped?first:null,receipt);
   jdbc.update("INSERT INTO fr_sale_stage_receipt(id,company_id,contract_id,receipt_id,stage_id) VALUES(?,?,?,?,?)",com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),84001L,receipt,84011L);
   assertThatThrownBy(()->workbench.linkProject(post,book,second,"wrong-contract-"+stamped)).hasMessageContaining("不能搬移");
   assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,book)).isNull();
   assertThat(jdbc.queryForObject("SELECT contract_id FROM fr_sale_stage_receipt WHERE receipt_id=?",Long.class,receipt)).isEqualTo(84001L);
  }
 }
 @Test void allocatedCompanyReceiptIsNotProjectedAgainAsCompanyDailyCash(){
  long project=sourceProject(bookCustomer,null,85001L);
  long receipt=workbench.register(post,"unassigned-cash",new FinWorkbenchService.EntryCommand("company","receipt","前期客户定金","预付款",10000,LocalDate.now(),"客户","银行",null,null));
  jdbc.update("UPDATE fr_fin_receipt SET source_type='business',customer_id=? WHERE id=?",bookCustomer,receipt);
  jdbc.update("INSERT INTO fr_sale_stage_receipt(id,company_id,contract_id,receipt_id,stage_id) VALUES(?,?,?,?,?)",com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),85001L,receipt,85011L);
  assertThat(summaryAmount("company","received_cents")).isZero();
  assertThat(summaryAmount("project:"+project,"received_cents")).isEqualTo(10000);
 }
 @SuppressWarnings("unchecked")
 private long summaryAmount(String scope,String field){return ((Number)((Map<String,Object>)workbench.ledger(post.orgId(),scope).get("summary")).get(field)).longValue();}
 private long sourceProject(long customer,Long commission,Long contract){
  long id=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status,customer_id,source_commission_id,sale_contract_id) VALUES(?,?,?,'ACTIVE',?,?,?)",id,post.orgId(),"来源工程"+id,customer,commission,contract);
  return id;
 }
 @Test void originalEngineeringPayablesAndTheirPaymentsCannotMoveToAnotherProject(){
  long original=assignmentProject("原工程"),target=assignmentProject("另一工程");
  for(String stage:List.of("engineering","engineering_expense")){
   long q=payments.registerPayable(post,"original-"+stage,new FinPaymentService.PayableCommand(post.orgId(),original,stage,10000,"原收款方","原依据"));
   String table=stage.equals("engineering")?"fr_eng_supply":"fr_eng_expense";
   if(table.equals("fr_eng_expense"))jdbc.update("INSERT INTO fr_eng_expense(id,company_id,project_id,payable_id,name,purpose,amount_cents,author_user_id) VALUES(?,?,?,?,'原工程费用','OTHER',10000,?)",com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),original,q,post.userId());
   else jdbc.update("INSERT INTO fr_eng_supply(id,company_id,project_id,payable_id) VALUES(?,?,?,?)",com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),original,q);
   long paid=payments.register(post,"paid-"+stage,new FinPaymentService.PaymentCommand(q,2000,LocalDate.now(),null,null));
   assertThat(jdbc.queryForObject("SELECT source_type FROM fr_fin_payable WHERE id=?",String.class,q)).isNull();
   assertError(()->workbench.assignPayable(post,q,"move-"+stage,new FinWorkbenchService.Assignment("project:"+target,"仅财务改归属")),FIN_SOURCE_FORBIDDEN);
   assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payable WHERE id=?",Long.class,q)).isEqualTo(original);
   assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payment WHERE id=?",Long.class,paid)).isEqualTo(original);
  }
 }
 @Test void actualEngineeringLinkRejectsEvenAnIncorrectManualUnassignedLabel(){
  long original=assignmentProject("原费用工程"),target=assignmentProject("错误目标");
  for(String table:List.of("fr_eng_expense","fr_eng_supply")){
   long q=workbench.register(post,"old-manual-"+table,new FinWorkbenchService.EntryCommand("company","payable","原工程费用 "+table,"其他",10000,LocalDate.now(),"原方",null,null,null));
   if(table.equals("fr_eng_expense"))jdbc.update("INSERT INTO fr_eng_expense(id,company_id,project_id,payable_id,name,purpose,amount_cents,author_user_id) VALUES(?,?,?,?,'原工程费用','OTHER',10000,?)",com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),original,q,post.userId());
   else jdbc.update("INSERT INTO fr_eng_supply(id,company_id,project_id,payable_id) VALUES(?,?,?,?)",com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),original,q);
   assertError(()->workbench.assignPayable(post,q,"wrong-source-"+table,new FinWorkbenchService.Assignment("project:"+target,"标签不足以证明手工来源")),FIN_SOURCE_FORBIDDEN);
   assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payable WHERE id=?",Long.class,q)).isNull();
  }
 }
 @Test void onlyUnassignedManualExpenseCanBeAssignedOnceWithItsOriginalEmployeeBalance(){
  long target=assignmentProject("补归属工程"),other=assignmentProject("不可再移动");
  long payment=workbench.register(post,"unassigned-advance",new FinWorkbenchService.EntryCommand("company","expense","原垫付费用","差旅",10000,LocalDate.now(),"交通方","员工账户",null,null,"EMPLOYEE",post.userId(),"经办人"));
  long payable=jdbc.queryForObject("SELECT payable_id FROM fr_fin_payment WHERE id=?",Long.class,payment);
  var command=new FinWorkbenchService.Assignment("project:"+target,"补齐原费用的项目");
  workbench.assignPayable(post,payable,"assign-original",command);
  workbench.assignPayable(post,payable,"assign-original",command);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payable WHERE id=?",Long.class,payable)).isEqualTo(target);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payment WHERE id=?",Long.class,payment)).isEqualTo(target);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payable WHERE company_id=? AND source_type='reimbursement' AND source_ref=?",Long.class,post.orgId(),Long.toString(payment))).isEqualTo(target);
  workbench.assignPayable(post,payable,"correct-assigned",new FinWorkbenchService.Assignment("project:"+other,"凭证复核后更正原归属",target+":"));
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payable WHERE id=?",Long.class,payable)).isEqualTo(other);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payment WHERE id=?",Long.class,payment)).isEqualTo(other);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payable WHERE company_id=? AND source_type='reimbursement' AND source_ref=?",Long.class,post.orgId(),Long.toString(payment))).isEqualTo(other);
 }
 @Test void anAlreadyAssignedManualPayableCanBeCorrectedWithItsOriginalPayment(){
  long original=assignmentProject("错误归属工程"),target=assignmentProject("正确归属工程");
  long payment=workbench.register(post,"manual-wrong-project",new FinWorkbenchService.EntryCommand(
      "company","expense","现场运输","运输",8600,LocalDate.now(),"运输商","公司银行",null,null,"COMPANY",null,null));
  long payable=jdbc.queryForObject("SELECT payable_id FROM fr_fin_payment WHERE id=?",Long.class,payment);
  workbench.assignPayable(post,payable,"manual-assign-wrong",new FinWorkbenchService.Assignment("project:"+original,"首次归属，后发现项目选错"));
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payable WHERE id=?",Long.class,payable)).isEqualTo(original);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payment WHERE id=?",Long.class,payment)).isEqualTo(original);

  workbench.assignPayable(post,payable,"manual-correct-scope",new FinWorkbenchService.Assignment("project:"+target,"原登记误选工程，依据合同及凭证更正",original+":"));
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payable WHERE id=?",Long.class,payable)).isEqualTo(target);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payment WHERE id=?",Long.class,payment)).isEqualTo(target);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fin-payable' AND aggregate_id=? AND command='fin-payable-assign'",Long.class,payable)).isEqualTo(2L);
  assertThat(((Number)((Map<String,Object>)workbench.ledger(post.orgId(),"project:"+original).get("summary")).get("paid_cents")).longValue()).isZero();
  assertThat(((Number)((Map<String,Object>)workbench.ledger(post.orgId(),"project:"+target).get("summary")).get("paid_cents")).longValue()).isEqualTo(8600L);
 }
 @Test void assigningAnExpenseAfterEmployeeRecoveryCarriesOnlyTheOriginalReceipt(){
  long project=assignmentProject("后补工程"),other=assignmentProject("无关工程"),staleTarget=assignmentProject("旧表单的工程");
  LocalDate day=LocalDate.now();
  long advance=workbench.register(post,"recover-before-assign-advance",new FinWorkbenchService.EntryCommand(
      "company","expense","代垫交通","差旅",10000,day,"车队","员工账户",null,null,"EMPLOYEE",post.userId(),"经办人"));
  long payable=jdbc.queryForObject("SELECT payable_id FROM fr_fin_payment WHERE id=?",Long.class,advance);
  long debt=Long.parseLong(reimbursementId(advance));
  payments.register(post,"recover-before-assign-reimburse",new FinPaymentService.PaymentCommand(debt,4000,day,null,null));
  refunds.registerExpense(post,"recover-before-assign-supplier-refund",new FinRefundService.ExpenseRefundCommand(
      advance,8000,"供应商退给员工",day,null,null,null,"EMPLOYEE"));
  long receipt=workbench.recoverEmployee(post,debt,"recover-before-assign",new FinWorkbenchService.Recovery(2000,day,"公司账户","return-original",null));
  String fields="SELECT id,amount_cents,received_date,transaction_no,voucher_file_id,account_name FROM fr_fin_receipt WHERE id=?";
  var original=jdbc.queryForMap(fields,receipt);
  assertThat((List<Map<String,Object>>)workbench.ledger(post.orgId(),"company").get("entries"))
      .filteredOn(row->Long.toString(receipt).equals(row.get("id"))).hasSize(1);

  var assignment=new FinWorkbenchService.Assignment("project:"+project,"补齐原费用项目");
  workbench.assignPayable(post,payable,"recover-before-assign-move",assignment);
  workbench.assignPayable(post,payable,"recover-before-assign-move",assignment);
  assertThat(jdbc.queryForMap(fields,receipt)).isEqualTo(original);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_receipt WHERE id=?",Long.class,receipt)).isEqualTo(project);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=? AND source_ref=?",Long.class,post.orgId(),"employee-recovery:"+debt)).isEqualTo(1L);
  var ledger=workbench.ledger(post.orgId(),"project:"+project);
  assertThat((List<Map<String,Object>>)ledger.get("entries")).filteredOn(row->Long.toString(receipt).equals(row.get("id")))
      .singleElement().satisfies(row->assertThat(row).containsEntry("type","RECEIPT").containsEntry("amount_cents",2000L));
  assertThat(((Number)((Map<String,Object>)ledger.get("summary")).get("received_cents")).longValue()).isEqualTo(2000);
  assertThat(workbench.reimbursements(post.orgId())).filteredOn(row->Long.toString(debt).equals(row.get("payable_id")))
      .singleElement().satisfies(row->assertThat(remaining(row)).isZero());
  for(String scope:List.of("company","project:"+other)){
   assertThat((List<Map<String,Object>>)workbench.ledger(post.orgId(),scope).get("entries"))
       .noneMatch(row->Long.toString(receipt).equals(row.get("id")));
  }
  // A later explicit correction moves the same receipt out of the previous project, not just the payments.
  var correction=new FinWorkbenchService.Assignment("project:"+other,"核对凭证后改到正确项目",project+":");
  var stale=new FinWorkbenchService.Assignment("project:"+staleTarget,"另一张仍显示原工程的表单",project+":");
  var secondFinance=fixture.post(post.orgId(),FINANCE,null);
  workbench.assignPayable(post,payable,"recover-before-assign-correct",correction);
  assertError(()->workbench.assignPayable(secondFinance,payable,"stale-attribution",stale),
      cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT);
  assertError(()->workbench.assignPayable(secondFinance,payable,"stale-legacy-attribution",
      new FinWorkbenchService.Assignment("project:"+staleTarget,"旧版未传当前归属")),
      cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT);
  // Replaying a successful old/new key still succeeds even though the current scope has now changed.
  workbench.assignPayable(post,payable,"recover-before-assign-move",assignment);
  workbench.assignPayable(post,payable,"recover-before-assign-correct",correction);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payable WHERE id=?",Long.class,payable)).isEqualTo(other);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payment WHERE id=?",Long.class,advance)).isEqualTo(other);
  assertThat(jdbc.queryForMap(fields,receipt)).isEqualTo(original);
  assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_receipt WHERE id=?",Long.class,receipt)).isEqualTo(other);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=? AND source_ref=?",Long.class,post.orgId(),"employee-recovery:"+debt)).isEqualTo(1L);
  assertThat((List<Map<String,Object>>)workbench.ledger(post.orgId(),"project:"+staleTarget).get("entries")).isEmpty();
  var correctedLedger=workbench.ledger(post.orgId(),"project:"+other);
  assertThat((List<Map<String,Object>>)correctedLedger.get("entries")).filteredOn(row->Long.toString(receipt).equals(row.get("id"))).hasSize(1);
  assertThat(((Number)((Map<String,Object>)correctedLedger.get("summary")).get("received_cents")).longValue()).isEqualTo(2000);
  assertThat(((Number)((Map<String,Object>)workbench.ledger(post.orgId(),"project:"+project).get("summary")).get("received_cents")).longValue()).isZero();

 }
 private long assignmentProject(String name){
  long id=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES(?,?,?,'ACTIVE')",id,post.orgId(),name);return id;
 }
 @Test void confirmedEngineeringCostsKeepTheirProjectAndDoNotInventPayablesOrCash(){
  long project=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),otherProject=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES(?,?,'费用工程','ACTIVE'),(?,?,'另一工程','ACTIVE')",project,post.orgId(),otherProject,post.orgId());
  long payable=payments.registerPayable(post,"original-labor",new FinPaymentService.PayableCommand(post.orgId(),project,"劳务",16000,"劳务方","原付款凭据"));
  long originalA=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),originalB=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  for(Object[] row:List.of(
      new Object[]{originalA,post.orgId(),project,12000L,null,"REGISTERED"},
      new Object[]{originalB,post.orgId(),project,12000L,null,"REGISTERED"},
      new Object[]{com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),project,15000L,payable,"REGISTERED"},
      new Object[]{com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),project,90000L,null,"CANCELLED"},
      new Object[]{com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),otherProject,8000L,null,"REGISTERED"},
      new Object[]{com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId()+10000,project,99999L,null,"REGISTERED"})) {
   jdbc.update("INSERT INTO fr_eng_expense(id,company_id,project_id,amount_cents,payable_id,status,name,purpose,author_user_id) VALUES(?,?,?,?,?,?,'原工程费用','LABOR',1)",row);
  }
  long manual=workbench.register(post,"manual-cost",new FinWorkbenchService.EntryCommand("project:"+project,"payable","财务直接费用","其他",3000,LocalDate.now(),"供应方",null,null,null));
  workbench.register(post,"company-cost",new FinWorkbenchService.EntryCommand("company","payable","公司费用","其他",7000,LocalDate.now(),"供应方",null,null,null));
  long book=workbench.createBook(post,"cost-book",bookCommand("前期账本"));
  assertThat(((Number)((Map<?,?>)workbench.ledger(post.orgId(),"book:"+book).get("summary")).get("committed_cents")).longValue()).isZero();
  linkBook(book,project,"cost-book-link");
  for(String scope:List.of("project:"+project,"book:"+book)) {
   var ledger=workbench.ledger(post.orgId(),scope);var summary=(Map<?,?>)ledger.get("summary");
   assertThat(((Number)summary.get("committed_cents")).longValue()).isEqualTo(43000);
   assertThat(((Number)summary.get("paid_cents")).longValue()).isZero();
   assertThat(((Number)summary.get("outstanding_cents")).longValue()).isEqualTo(19000);
   assertThat((List<?>)ledger.get("entries")).hasSize(4);
  }
  var originalLedger=new FinProjectLedgerService(jdbc);
  var projectLedger=originalLedger.page(post.orgId(),project,1,20);
  assertThat(projectLedger.summary().payableCents()).isEqualTo(43000);
  assertThat(projectLedger.summary().paidCents()).isZero();
  assertThat(projectLedger.entries().getTotal()).isEqualTo(4);
  var originalRows=projectLedger.entries().getList().stream()
      .filter(r->"CONFIRMED_ENGINEERING_COST".equals(r.type())).toList();
  assertThat(originalRows).extracting(FinProjectLedgerService.Row::originalExpenseId)
      .containsExactlyInAnyOrder(Long.toString(originalA),Long.toString(originalB));
  assertThat(originalRows).allSatisfy(r->{
       assertThat(r.amountCents()).isEqualTo(12000);
       assertThat(r.sourceRef()).isNull();
       assertThat(r.status()).isEqualTo("已确认");
      });
  assertThat(projectLedger.entries().getList()).filteredOn(r->r.recordId().equals(Long.toString(payable)))
      .singleElement().satisfies(r->{
       assertThat(r.originalExpenseId()).isNotNull();
       assertThat(r.details().engineeringAmountCents()).isEqualTo("15000");
       assertThat(r.details().effectivePayableAmountCents()).isEqualTo("16000");
       assertThat(r.details().revisionDifferenceCents()).isEqualTo("-1000");
      });
  assertThatThrownBy(()->originalLedger.page(post.orgId()+10000,project,1,20)).isInstanceOf(RuntimeException.class);
  assertThat(originalLedger.costAmounts(post.orgId(),project)).containsOnly(Map.entry(payable,16000L),Map.entry(manual,3000L));
  assertThat(((Number)((Map<?,?>)workbench.ledger(post.orgId(),"company").get("summary")).get("committed_cents")).longValue()).isEqualTo(7000);
  assertThat(((Number)((Map<?,?>)workbench.ledger(post.orgId(),"project:"+otherProject).get("summary")).get("committed_cents")).longValue()).isEqualTo(8000);
  assertThatThrownBy(()->workbench.ledger(post.orgId()+10000,"project:"+project)).isInstanceOf(RuntimeException.class);
 }
 @Test void differentExpenseKeysCheckOneOriginalAndAllowAnAuditedIndependentExpense() throws Exception {
  var command=new FinWorkbenchService.EntryCommand("company","expense","现场办公样品","办公用品",1200,
      LocalDate.now(),"匿名商家","现金",null,null);
  var start=new CyclicBarrier(2);
  var pool=Executors.newFixedThreadPool(2);
  try {
   var results=new ArrayList<Future<Object>>();
   for(String key:List.of("same-expense-first","same-expense-second")) {
    results.add(pool.submit(()->{
     currentPost.use(post);
     start.await(10,TimeUnit.SECONDS);
     try { return workbench.register(post,key,command); }
     catch(FinWorkbenchService.DuplicateExpenseReview review) { return review.candidates(); }
     finally { currentPost.clear(); }
    }));
   }
   var first=results.get(0).get(15,TimeUnit.SECONDS);
   var second=results.get(1).get(15,TimeUnit.SECONDS);
   assertThat(List.of(first,second).stream().filter(Long.class::isInstance)).hasSize(1);
   assertThat(List.of(first,second).stream().filter(List.class::isInstance)).hasSize(1);
   var candidates=workbench.expenseCandidates(post,command);
   assertThat(candidates).singleElement().satisfies(row->assertThat(row).containsEntry("type","PAYABLE"));
   String retry=first instanceof Long?"same-expense-second":"same-expense-first";
   currentPost.use(post);
   var http=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(
       new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController(workbench,currentPost)).build();
   String path="/franchise/finance/workbench/entries";
   String data="""
       {"scope":"company","type":"expense","name":"现场办公样品","category":"办公用品","amountCents":1200,
        "date":"%s","counterparty":"匿名商家","accountName":"现金","fundingType":"COMPANY"}
       """.formatted(command.date());
   var body=http.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(path)
       .header("Idempotency-Key",retry).contentType("application/json").content(data)).andReturn().getResponse();
   var mapper=new com.fasterxml.jackson.databind.ObjectMapper();
   var result=mapper.readTree(body.getContentAsByteArray());
   assertThat(body.getStatus()).isEqualTo(200);
   assertThat(result.path("code").asInt()).isEqualTo(DUPLICATE_EXPENSE_REVIEW.getCode());
   assertThat(result.path("data").path("state").asText()).isEqualTo("DUPLICATE_EXPENSE_REVIEW");
   assertThat(result.path("data").path("candidates").get(0).path("type").asText()).isEqualTo("PAYABLE");
   String fixturePath=System.getProperty("ledger.fixture.duplicatePath");
   if(fixturePath!=null) {
    java.nio.file.Files.writeString(java.nio.file.Path.of(fixturePath),mapper.writerWithDefaultPrettyPrinter().writeValueAsString(
        Map.of("backendSha",System.getProperty("ledger.fixture.backendSha","working-tree"),"method","POST","path",path,
            "role","finance","status",body.getStatus(),"request",mapper.readTree(data),"body",result)));
   }
   var independent=new FinWorkbenchService.EntryCommand(command.scope(),command.type(),command.name(),command.category(),
       command.amountCents(),command.date(),command.counterparty(),command.accountName(),null,null,"COMPANY",null,null,"两趟独立购买");
   long id=workbench.register(post,retry,independent);
   assertThat(workbench.register(post,retry,independent)).isEqualTo(id);
   assertThat(workbench.registrationResult(post,retry)).containsEntry("id",Long.toString(id));
   assertThat(workbench.expenseCandidates(post,command)).hasSize(2);
  } finally {
   pool.shutdownNow();
  }
 }
 @Test void expenseReviewFindsTheScopedPurchaseAndAnUnlinkedConfirmedEngineeringExpense() {
  long project=assignmentProject("疑似重复原工程");
  long material=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),supply=material+1,expense=material+2;
  jdbc.update("INSERT INTO fr_eng_material(id,company_id,name) VALUES(?,?,'砂石')",material,post.orgId());
  jdbc.update("""
      INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,supplier,quantity,unit_price_cents,freight_cents,status)
      VALUES(?,?,?,?,'匿名供应商',2,4000,1000,'READY_FINANCE')
      """,supply,post.orgId(),project,material);
  jdbc.update("""
      INSERT INTO fr_eng_expense(id,company_id,project_id,name,purpose,amount_cents,author_user_id)
      VALUES(?,?,?,'施工人工','LABOR',5000,?)
      """,expense,post.orgId(),project,post.userId());
  var materialDraft=new FinWorkbenchService.EntryCommand("project:"+project,"expense","砂石","材料",9000,LocalDate.now(),"匿名供应商","银行",null,null);
  var expenseDraft=new FinWorkbenchService.EntryCommand("project:"+project,"payable","施工人工","人工",5000,LocalDate.now(),"匿名工班",null,null,null);
  assertThat(workbench.expenseCandidates(post,materialDraft)).singleElement().satisfies(row->
      assertThat(row).containsEntry("type","SUPPLY").containsEntry("id",Long.toString(supply)).containsEntry("payableId",null));
  assertThat(workbench.expenseCandidates(post,expenseDraft)).singleElement().satisfies(row->
      assertThat(row).containsEntry("type","ENGINEERING_EXPENSE").containsEntry("id",Long.toString(expense)).containsEntry("payableId",null));
  assertThatThrownBy(()->workbench.register(post,"blocked-original-supply",materialDraft)).isInstanceOf(FinWorkbenchService.DuplicateExpenseReview.class);
  assertThatThrownBy(()->workbench.register(post,"blocked-original-expense",expenseDraft)).isInstanceOf(FinWorkbenchService.DuplicateExpenseReview.class);
 }
 @Test void manualEntryResultWaitsForCommitAndStaysWithItsOriginalPost() throws Exception {
  var anotherPost=new PostSnapshot(post.postId()+1,post.userId(),post.orgId(),post.orgType(),post.roleCode(),post.teamId(),post.lead(),post.managedTeamIds());
  for(String type:List.of("receipt","expense","payable")){
   String key="result-"+type;
   assertThat(workbench.registrationResult(post,key)).containsEntry("state","NOT_REGISTERED");
   var cmd=new FinWorkbenchService.EntryCommand("company",type,"原手工收付 "+type,"其他",10000,LocalDate.now(),"往来方","公司银行",null,null);
   long id=workbench.register(post,key,cmd);
   assertThat(workbench.registrationResult(post,key)).containsEntry("id",Long.toString(id));
   assertThat(workbench.registrationResult(anotherPost,key)).containsEntry("state","NOT_REGISTERED");
   assertThat(workbench.register(post,key,cmd)).isEqualTo(id);
  }
  workbench.createBook(post,"book-only-result",bookCommand("前期账本"));
  assertThat(workbench.registrationResult(post,"book-only-result")).containsEntry("state","NOT_REGISTERED");
  var written=new java.util.concurrent.CountDownLatch(1);var commit=new java.util.concurrent.CountDownLatch(1);
  var pool=Executors.newFixedThreadPool(2);
  try {
   var registration=pool.submit(()->new org.springframework.transaction.support.TransactionTemplate(transactions).execute(tx->{
    long id=workbench.register(post,"in-flight-result",new FinWorkbenchService.EntryCommand("company","expense","处理中原付款","其他",25000,LocalDate.now(),"原收款方","银行",null,null));
    written.countDown();
    try{if(!commit.await(8,TimeUnit.SECONDS))throw new AssertionError("commit was not released");}
    catch(InterruptedException interrupted){Thread.currentThread().interrupt();throw new RuntimeException(interrupted);}
    return id;
   }));
   assertThat(written.await(8,TimeUnit.SECONDS)).isTrue();
   var lookup=pool.submit(()->workbench.registrationResult(post,"in-flight-result"));
   org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(5)).until(()->Boolean.TRUE.equals(jdbc.queryForObject(
       "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted)",Boolean.class)));
   assertThat(lookup.isDone()).isFalse();commit.countDown();
   long id=registration.get(10,TimeUnit.SECONDS);
   assertThat(lookup.get(10,TimeUnit.SECONDS)).containsEntry("id",Long.toString(id));
  } finally {commit.countDown();pool.shutdownNow();}
 }
 @Test void manualEntryIsAtomicIdempotentAndScoped(){
  long book=workbench.createBook(post,"book-a",bookCommand("张先生建房"));
  var cmd=new FinWorkbenchService.EntryCommand("book:"+book,"expense","现场运输","运输",86000,LocalDate.now(),"运输商","公司银行","运输-"+book,null);
  long id=workbench.register(post,"expense-a",cmd);
  assertThat(workbench.register(post,"expense-a",cmd)).isEqualTo(id);
  var ledger=workbench.ledger(post.orgId(),"book:"+book);
  assertThat(((Number)((Map<?,?>)ledger.get("summary")).get("paid_cents")).longValue()).isEqualTo(86000);
  var other=fixture.post(fixture.store().orgId(),FINANCE,null);
  assertThatThrownBy(()->workbench.ledger(other.orgId(),"book:"+book)).isInstanceOf(RuntimeException.class);
  assertThatThrownBy(()->workbench.register(post,"expense-a",new FinWorkbenchService.EntryCommand("company","expense","其他","其他",86000,LocalDate.now(),"运输商","现金",null,null))).isInstanceOf(RuntimeException.class);
 }
 @Test void linkingPreconstructionBookPreservesCashAcrossBothLedgerApis(){
  long book=workbench.createBook(post,"prebook",bookCommand("前期账本"));
  workbench.register(post,"pre-expense",new FinWorkbenchService.EntryCommand("book:"+book,"expense","前期运输","运输",86000,LocalDate.now(),"运输方","银行",null,null));
  long project=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES(?,?,?,'ACTIVE')",project,post.orgId(),"工程项目");
  linkBook(book,project,"link-project");
  var newSummary=(Map<?,?>)workbench.ledger(post.orgId(),"project:"+project).get("summary");
  assertThat(((Number)newSummary.get("paid_cents")).longValue()).isEqualTo(86000);
  assertThat(new FinProjectLedgerService(jdbc).page(post.orgId(),project,1,20).summary().paidCents()).isEqualTo(86000);
 }
 @Test void exactFiveHundredBookRowsAreNotMarkedTruncatedButFiveHundredOneAre(){
  for(int count:List.of(500,501)) {
   long book=workbench.createBook(post,"ledger-boundary-"+count,bookCommand("账本边界"+count));
   var rows=new ArrayList<Object[]>();
   for(int i=0;i<count;i++) rows.add(new Object[]{com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),book,post.userId(),LocalDate.now()});
   jdbc.batchUpdate("""
       INSERT INTO fr_fin_receipt(id,company_id,book_id,registrar_user_id,received_date,source_type,name,category,amount_cents,status)
       VALUES(?,?,?,?,?,'manual','边界收款','其他收款',1,'已登记')
       """,rows);
   var ledger=workbench.ledger(post.orgId(),"book:"+book);
   assertThat((List<?>)ledger.get("entries")).hasSize(Math.min(count,500));
   assertThat(ledger.get("truncated")).isEqualTo(count>500);
  }
 }
 @Test void employeeBalancesRemainInTheirBookAfter501And1001CashEntries(){
  for(int count:List.of(501,1001)) {
   long book=workbench.createBook(post,"large-book-"+count,bookCommand("完整员工往来"+count));
   String scope="book:"+book;
   long advance=workbench.register(post,"old-advance-"+count,new FinWorkbenchService.EntryCommand(
       scope,"expense","最早垫付","差旅",10000,LocalDate.now().minusDays(1),"车队","员工账户",null,null,"EMPLOYEE",post.userId(),"垫付员工"));
   String debt=reimbursementId(advance);
   var later=new ArrayList<Object[]>();
   for(int i=1;i<count;i++) later.add(new Object[]{com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),book,post.userId(),LocalDate.now()});
   jdbc.batchUpdate("""
       INSERT INTO fr_fin_receipt(id,company_id,book_id,registrar_user_id,received_date,source_type,name,category,amount_cents,status)
       VALUES(?,?,?,?,?,'manual','后续已登记流水','其他收款',1,'已登记')
       """,later);
   var ledger=workbench.ledger(post.orgId(),scope);
   assertThat((List<?>)ledger.get("entries")).hasSize(500);
   assertThat(ledger.get("truncated")).isEqualTo(true);
   assertThat((List<Map<String,Object>>)ledger.get("entries")).noneMatch(r->String.valueOf(advance).equals(r.get("id")));
   assertThat((List<String>)ledger.get("reimbursementIds")).containsExactly(debt);
   assertThat(((Number)((Map<?,?>)ledger.get("summary")).get("outstanding_cents")).longValue()).isEqualTo(10000);
   assertThat(workbench.reimbursements(post.orgId())).filteredOn(r->debt.equals(r.get("payable_id"))).singleElement()
       .satisfies(r->assertThat(remaining(r)).isEqualTo(10000));
   payments.register(post,"old-advance-reimburse-"+count,new FinPaymentService.PaymentCommand(Long.parseLong(debt),4000,LocalDate.now(),null,null));
   assertThat(workbench.reimbursements(post.orgId())).filteredOn(r->debt.equals(r.get("payable_id"))).singleElement()
       .satisfies(r->assertThat(remaining(r)).isEqualTo(6000));
   assertThat((List<String>)workbench.ledger(post.orgId(),scope).get("reimbursementIds")).containsExactly(debt);
   jdbc.update("UPDATE fr_fin_payment SET deleted=true WHERE id=?",advance);
   assertThat((List<String>)workbench.ledger(post.orgId(),scope).get("reimbursementIds")).isEmpty();
   jdbc.update("UPDATE fr_fin_payment SET deleted=false WHERE id=?",advance);
   jdbc.update("UPDATE fr_fin_payable SET deleted=true WHERE id=?",Long.parseLong(debt));
   assertThat((List<String>)workbench.ledger(post.orgId(),scope).get("reimbursementIds")).isEmpty();
  }
 }
 @Test void employeeBalancesKeepOriginalScopeThroughPartialReimbursementRefundRecoveryAndProjectLink(){
  long book=workbench.createBook(post,"employee-book",bookCommand("前期员工往来"));
  long project=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),otherProject=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES(?,?,'工程A','ACTIVE'),(?,?,'工程B','ACTIVE')",project,post.orgId(),otherProject,post.orgId());
  long advance=workbench.register(post,"book-advance",new FinWorkbenchService.EntryCommand(
      "book:"+book,"expense","测量交通","差旅",10000,LocalDate.now(),"车队","员工账户",null,null,"EMPLOYEE",post.userId(),"员工甲"));
  String debt=reimbursementId(advance);
  long companyAdvance=workbench.register(post,"company-advance",new FinWorkbenchService.EntryCommand(
      "company","expense","公司交通","差旅",3000,LocalDate.now(),"车队","员工账户",null,null,"EMPLOYEE",post.userId(),"员工甲"));
  long otherAdvance=workbench.register(post,"other-project-advance",new FinWorkbenchService.EntryCommand(
      "project:"+otherProject,"expense","工程B交通","差旅",5000,LocalDate.now(),"车队","员工账户",null,null,"EMPLOYEE",post.userId(),"员工甲"));
  assertThat((List<String>)workbench.ledger(post.orgId(),"book:"+book).get("reimbursementIds")).containsExactly(debt);
  assertThat((List<String>)workbench.ledger(post.orgId(),"project:"+project).get("reimbursementIds")).isEmpty();
  payments.register(post,"partial-reimburse",new FinPaymentService.PaymentCommand(Long.parseLong(debt),4000,LocalDate.now(),null,null));
  assertThat(workbench.reimbursements(post.orgId())).filteredOn(r->debt.equals(r.get("payable_id"))).singleElement()
      .satisfies(r->assertThat(remaining(r)).isEqualTo(6000));
  refunds.registerExpense(post,"return-to-employee",new FinRefundService.ExpenseRefundCommand(advance,8000,"交通款退回员工",LocalDate.now(),null,null,null,"EMPLOYEE"));
  assertThat(workbench.reimbursements(post.orgId())).filteredOn(r->debt.equals(r.get("payable_id"))).singleElement()
      .satisfies(r->assertThat(remaining(r)).isEqualTo(-2000));
  linkBook(book,project,"link-employee-book");
  linkBook(book,project,"link-employee-book");
  for(String scope:List.of("book:"+book,"project:"+project)) {
   assertThat((List<String>)workbench.ledger(post.orgId(),scope).get("reimbursementIds")).containsExactly(debt);
  }
  workbench.recoverEmployee(post,Long.parseLong(debt),"recover-extra",new FinWorkbenchService.Recovery(2000,LocalDate.now(),"公司银行",null,null));
  assertThat(workbench.reimbursements(post.orgId())).filteredOn(r->debt.equals(r.get("payable_id"))).singleElement()
      .satisfies(r->{assertThat(remaining(r)).isZero();assertThat(r.get("project_id")).isEqualTo(String.valueOf(project));assertThat(r.get("book_id")).isEqualTo(String.valueOf(book));});
  assertThat((List<String>)workbench.ledger(post.orgId(),"project:"+project).get("reimbursementIds")).containsExactly(debt);
  assertThat((List<String>)workbench.ledger(post.orgId(),"company").get("reimbursementIds")).containsExactly(reimbursementId(companyAdvance));
  assertThat((List<String>)workbench.ledger(post.orgId(),"project:"+otherProject).get("reimbursementIds")).containsExactly(reimbursementId(otherAdvance));
  var other=fixture.post(fixture.store().orgId(),FINANCE,null);
  assertThat(workbench.reimbursements(other.orgId())).isEmpty();
  assertThatThrownBy(()->workbench.ledger(other.orgId(),"project:"+project)).isInstanceOf(RuntimeException.class);
  assertThatThrownBy(()->workbench.ledger(other.orgId(),"book:"+book)).isInstanceOf(RuntimeException.class);
 }
 @Test void originalDesignAdvanceFollowsTheCommissionProjectWithoutInventingBookOwnership(){
  long commission=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),project=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  long payable=payments.registerPayable(post,"old-design-payable",new FinPaymentService.PayableCommand(post.orgId(),null,"FULL",12000,"设计方","原设计费用"));
  jdbc.update("UPDATE fr_fin_payable SET source_type='design',source_ref=? WHERE id=?",commission+":1:FULL",payable);
  long advance=payments.register(post,"old-design-advance",new FinPaymentService.PaymentCommand(payable,12000,LocalDate.now(),null,null,"EMPLOYEE",post.userId(),"原经办人",null));
  String debt=reimbursementId(advance);
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status,source_commission_id) VALUES(?,?,'原委托工程','ACTIVE',?)",project,post.orgId(),commission);
  assertThat((List<String>)workbench.ledger(post.orgId(),"project:"+project).get("reimbursementIds")).containsExactly(debt);
  assertThat((List<String>)workbench.ledger(post.orgId(),"company").get("reimbursementIds")).isEmpty();
  assertThat(workbench.reimbursements(post.orgId())).singleElement().satisfies(r->assertThat(r.get("project_id")).isNull());
 }
 private String reimbursementId(long advance) {
  return workbench.reimbursements(post.orgId()).stream().filter(r->String.valueOf(advance).equals(r.get("origin_payment_id")))
      .map(r->(String)r.get("payable_id")).findFirst().orElseThrow();
 }
 private long remaining(Map<String,Object> row) {
  return ((Number)row.get("eligible_cents")).longValue()-((Number)row.get("reimbursed_cents")).longValue()+((Number)row.get("recovered_cents")).longValue();
 }
 @Test void refundOfUnallocatedOverpaymentDoesNotCreateSupplierDebt(){
  long q=payments.registerPayable(post,"overpay-q",new FinPaymentService.PayableCommand(post.orgId(),null,"材料",800000,"供应商","采购"));
  long paid=payments.register(post,"overpay-p",new FinPaymentService.PaymentCommand(q,1000000,LocalDate.now(),"over-"+q,null));
  refunds.registerExpense(post,"return-extra",new FinRefundService.ExpenseRefundCommand(paid,200000,"退回多付款",LocalDate.now(),"extra-"+q,null,null));
  long later=payments.register(post,"extra-payment",new FinPaymentService.PaymentCommand(q,1,LocalDate.now(),"later-"+q,null));
  assertThat(jdbc.queryForObject("SELECT pending_link_cents FROM fr_fin_payment WHERE id=?",Long.class,later)).isEqualTo(1);
 }
 @Test void financeCanRecordActualSmallExpenseAdvanceWithoutCompanyCash(){
  workbench.register(post,"travel-advance",new FinWorkbenchService.EntryCommand("company","expense","现场差旅","差旅",86000,LocalDate.now(),"交通服务方","员工个人账户","staff-travel-"+post.orgId(),null,"EMPLOYEE",post.userId(),"经办员工"));
  var summary=(Map<?,?>)workbench.ledger(post.orgId(),"company").get("summary");
  assertThat(((Number)summary.get("paid_cents")).longValue()).isZero();
  assertThat(((Number)summary.get("committed_cents")).longValue()).isEqualTo(86000);
  assertThat(((Number)summary.get("outstanding_cents")).longValue()).isEqualTo(86000);
  var debt=workbench.reimbursements(post.orgId()).get(0);
  payments.register(post,"travel-reimburse",new FinPaymentService.PaymentCommand(Long.parseLong((String)debt.get("payable_id")),86000,LocalDate.now(),"travel-repaid-"+post.orgId(),null));
  var settled=(Map<?,?>)workbench.ledger(post.orgId(),"company").get("summary");
  assertThat(((Number)settled.get("paid_cents")).longValue()).isEqualTo(86000);
  assertThat(((Number)settled.get("committed_cents")).longValue()).isEqualTo(86000);
 }
 @Test void voidingAnUnreimbursedAdvanceClosesTheDebtAndRestoresOnlySupplierBalance(){
  long q=payments.registerPayable(post,"supplier",new FinPaymentService.PayableCommand(post.orgId(),null,"材料",100000,"供应商","采购"));
  long book=workbench.createBook(post,"advance-book",bookCommand("垫付项目"));
  long project=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES(?,?,?,'ACTIVE')",project,post.orgId(),"工程项目");
  linkBook(book,project,"advance-project");
  jdbc.update("UPDATE fr_fin_payable SET source_type='manual', book_id=?,project_id=? WHERE id=?",book,project,q);
  long advance=payments.register(post,"supplier-advance",new FinPaymentService.PaymentCommand(q,30000,LocalDate.now(),null,null,"EMPLOYEE",post.userId(),"经办员工",null));
  var reimbursement=workbench.reimbursements(post.orgId()).get(0);
  long reimbursementId=Long.parseLong((String)reimbursement.get("payable_id"));
  payments.void_(post,advance,"原垫付登记有误");
  payments.void_(post,advance,"原垫付登记有误");
  assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,reimbursementId)).isEqualTo("已作废");
  assertThat(workbench.reimbursements(post.orgId())).isEmpty();
  assertThatThrownBy(() -> workbench.recoverEmployee(post,reimbursementId,"void-recovery",
      new FinWorkbenchService.Recovery(1,LocalDate.now(),"银行",null,null))).hasMessageContaining("应付已作废");
  assertThatThrownBy(()->payments.register(post,"void-reimbursement",new FinPaymentService.PaymentCommand(reimbursementId,1,LocalDate.now(),null,null))).isInstanceOf(RuntimeException.class);
  for(String scope:java.util.List.of("project:"+project,"book:"+book)){
   var summary=(Map<?,?>)workbench.ledger(post.orgId(),scope).get("summary");
   assertThat(((Number)summary.get("outstanding_cents")).longValue()).isEqualTo(100000);
  }
 }
 @Test void cancelledMaterialRejectsAnOrdinaryPaymentButAcceptsExplicitAuditedOfflineSupplement(){
  long project=assignmentProject("退采前确认");
  long q=payments.registerPayable(post,"cancel-supplement-payable",new FinPaymentService.PayableCommand(
      post.orgId(),project,"engineering",8000,"材料供应商","原材料单"));
  assertThat(workbench.paymentOptions(post).payables()).singleElement().satisfies(row->
      assertThat(row).containsEntry("id",Long.toString(q)).containsEntry("materialReturnHold",false));
  long material=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),supply=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_eng_material(id,company_id,name) VALUES(?,?,'水泥')",material,post.orgId());
  jdbc.update("""
      INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,payable_id,quantity,status)
      VALUES (?,?,?,?,?,0,'CANCELLED')
      """,supply,post.orgId(),project,material,q);
  commands.record(post,"fr-eng-project",project,1,"eng-material-adjust",
      Map.of("materialId",Long.toString(material),"quantity","0.000"),"cancel-source");
  assertThat(workbench.paymentOptions(post).payables()).isEmpty();
  var original=workbench.payableTerms(post,q);
  String review=(String)original.get("materialReviewId");
  assertThat(review).isNotBlank();
  LocalDate today=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
  var ordinary=new FinPaymentService.PaymentCommand(q,4000,today,"offline-"+q,null,"COMPANY",null,null,"公司银行");
  assertError(()->payments.register(post,"cancel-ordinary",ordinary),FIN_SOURCE_FORBIDDEN);
  assertError(()->payments.register(post,"cancel-stale",new FinPaymentService.PaymentCommand(
      q,4000,today,"offline-"+q,null,"COMPANY",null,null,"公司银行","1")),STATE_VERSION_CONFLICT);
  assertError(()->payments.register(post,"cancel-no-proof",new FinPaymentService.PaymentCommand(
      q,4000,today,null,null,"COMPANY",null,null,"公司银行",review)),FIN_SOURCE_FORBIDDEN);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,q)).isZero();

  var supplement=new FinPaymentService.PaymentCommand(q,4000,today,"offline-"+q,null,"COMPANY",null,null,"公司银行",review);
  var controller=new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinanceController();
  org.springframework.test.util.ReflectionTestUtils.setField(controller,"currentPost",currentPost);
  org.springframework.test.util.ReflectionTestUtils.setField(controller,"paymentService",payments);
  var typedRequest=new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinanceController.PaymentCommand(
      q,4000L,today,"offline-"+q,null,"COMPANY",null,null,"公司银行",review);
  assertError(()->controller.registerPayment("cancel-misdirected",typedRequest),FIN_SOURCE_FORBIDDEN);
  long registered=((Number)controller.registerCancelledMaterialSupplement("cancel-offline",typedRequest).getData().get("paymentId")).longValue();
  assertThat(payments.registrationResult(post,"cancel-offline")).containsEntry("paymentId",Long.toString(registered));
  assertThat(workbench.payableTerms(post,q)).containsEntry("materialReviewId",review);
  assertThat(jdbc.queryForObject("""
      SELECT payload::jsonb->>'materialReviewId' FROM pf_command_event
      WHERE domain='franchise' AND aggregate_type='fin-payment' AND aggregate_id=? AND revision=1
      """,String.class,registered)).isEqualTo(review);

  workbench.adjustPayable(post,q,"cancel-reviewed",new FinWorkbenchService.PayableAdjustment(
      6000L,"原欠款核实仍有余额",null,FinWorkbenchService.PayableChange.ADJUST,today,null,
      ((Number)original.get("version")).longValue(),review));
  assertThat(workbench.payableTerms(post,q).get("materialReviewId")).isNull();
  assertThat(payments.register(post,"cancel-offline",supplement)).isEqualTo(registered);
  assertError(()->payments.register(post,"cancel-new-after-review",supplement),STATE_VERSION_CONFLICT);
  assertThat(payments.register(post,"cancel-real-balance",new FinPaymentService.PaymentCommand(
      q,2000,today,"real-balance-"+q,null))).isPositive();
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,q)).isEqualTo(2L);
 }

 @Test void optionalMaterialIntentPreservesPreviouslyStoredOrdinaryPaymentFingerprint(){
  record PreviousPaymentCommand(long payableId,long amountCents,LocalDate payDate,String transactionNo,Long voucherFileId,
                                String fundingType,Long payerUserId,String payerName,String accountName){}
  long id=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  LocalDate date=LocalDate.of(2026,12,10);
  var old=new PreviousPaymentCommand(19,1200,date,"old-proof",null,"COMPANY",null,null,"公司银行");
  commands.record(post,"fin-payment",id,1,"fin-payment-register",old,"historic-ordinary-payment");
  assertThat(payments.register(post,"historic-ordinary-payment",new FinPaymentService.PaymentCommand(
      19,1200,date,"old-proof",null,"COMPANY",null,null,"公司银行"))).isEqualTo(id);
 }

 @Test void materialReturnPartiallyPaidOffsetsOnlyTheRemainder(){
  new TransactionTemplate(transactions).executeWithoutResult(tx->{
   new MaterialReturnResolutionPgFixture(jdbc,post,commands,payments).partiallyPaidReturnOffsetsOnlyTheRemainder();
   tx.setRollbackOnly();
  });
 }

 @Test void materialReturnPartiallyPaidNeedsUnambiguousEvidence(){
  new TransactionTemplate(transactions).executeWithoutResult(tx->{
   new MaterialReturnResolutionPgFixture(jdbc,post,commands,payments).partiallyPaidReturnNeedsUnambiguousEvidence();
   tx.setRollbackOnly();
  });
 }

 @Test void materialReturnProductUsesEvidenceWithoutCreatingCash(){
  new TransactionTemplate(transactions).executeWithoutResult(tx->{
   new MaterialReturnResolutionPgFixture(jdbc,post,commands,payments).paidReturnClosesReopensAndNeverReusesEvidence();
   tx.setRollbackOnly();
  });
 }

 @Test void materialReturnProductCannotCloseAgainstAnUnresolvedOrChangedBasis(){
  new TransactionTemplate(transactions).executeWithoutResult(tx->{
   new MaterialReturnResolutionPgFixture(jdbc,post,commands,payments).noEffectNeedsTheCurrentExactBalanceAndAnExplicitReason();
   tx.setRollbackOnly();
  });
 }

 @Test void materialReturnProductUndoKeepsAnyExistingAuditAndClaims() throws Exception {
  String sql=new org.springframework.core.io.ClassPathResource(
      "db/migration-undo/franchise/V20261215.1810__undo_fr_fin_material_return_resolution.sql")
      .getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
  new TransactionTemplate(transactions).executeWithoutResult(tx->{
   Runnable setup=()->{
    jdbc.execute("CREATE TEMP TABLE fr_fin_material_return_claim(id bigint)");
    jdbc.execute("CREATE TEMP TABLE fr_fin_material_return_resolution(id bigint)");
   };
   setup.run();
   jdbc.execute(sql);
   for(String t:List.of("claim","resolution")) assertThat(jdbc.queryForObject(
       "SELECT to_regclass(?)::text",String.class,"pg_temp.fr_fin_material_return_"+t)).isNull();
   setup.run();
   for(String populated:List.of("claim","resolution")){
    jdbc.update("INSERT INTO pg_temp.fr_fin_material_return_"+populated+" VALUES (1)");
    Object savepoint=tx.createSavepoint();
    assertThatThrownBy(()->jdbc.execute(sql)).hasMessageContaining("已有退料确认或凭据认领记录");
    tx.rollbackToSavepoint(savepoint);
    for(String t:List.of("claim","resolution")){
     assertThat(jdbc.queryForObject("SELECT count(*) FROM pg_temp.fr_fin_material_return_"+t,Long.class))
         .isEqualTo(t.equals(populated)?1L:0L);
    }
    jdbc.update("DELETE FROM pg_temp.fr_fin_material_return_"+populated);
   }
   tx.setRollbackOnly();
  });
 }

 @Test void materialReturnProductPausesOnlyTheExactOrdinaryPayableBeforeAndAfterResolution(){
  new TransactionTemplate(transactions).executeWithoutResult(tx->{
   new MaterialReturnResolutionPgFixture(jdbc,post,commands,payments).ordinaryPaymentIsPausedOnlyForTheUnresolvedOriginal();
   tx.setRollbackOnly();
  });
 }

 @Test void materialReturnProductIndependentlyKeepsTheProcurementAndReturnHolds(){
  new TransactionTemplate(transactions).executeWithoutResult(tx->{
   new MaterialReturnResolutionPgFixture(jdbc,post,commands,payments).pendingTermsAndReturnEachPreserveTheOtherHold();
   tx.setRollbackOnly();
  });
 }

 @Test void materialReturnProductRequiresExactSubstantiatedOfflinePaymentAndNeverClosesTheReturn(){
  new TransactionTemplate(transactions).executeWithoutResult(tx->{
   new MaterialReturnResolutionPgFixture(jdbc,post,commands,payments).actualPaymentSupplementIsExactAndIdempotent(workbench);
   tx.setRollbackOnly();
  });
 }

 @Test void supplierReturnAdjustsObligationWithoutNewCash(){
  long q=payments.registerPayable(post,"purchase",new FinPaymentService.PayableCommand(post.orgId(),null,"材料",1000000,"供应商","采购依据"));
  long paid=payments.register(post,"purchase-paid",new FinPaymentService.PaymentCommand(q,1000000,LocalDate.now(),"buy-"+q,null));
  workbench.adjustPayable(post,q,"returned-material",new FinWorkbenchService.PayableAdjustment(800000,"确认退料2000元",null));
  refunds.registerExpense(post,"supplier-return",new FinRefundService.ExpenseRefundCommand(paid,200000,"退料到账",LocalDate.now(),"refund-"+q,null,null));
  assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable WHERE id=?",Long.class,q)).isEqualTo(800000);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,q)).isEqualTo(1);
 }
 @Test void ledgerDetailCarriesCounterpartyAccountAndFundingWithoutCreatingAnotherCashFact(){
  workbench.register(post,"detail-entry",new FinWorkbenchService.EntryCommand("company","expense","现场运费","运输",86000,LocalDate.now(),"运输商","公司账户","detail-"+post.orgId(),null));
  long payment=jdbc.queryForObject("SELECT id FROM fr_fin_payment WHERE company_id=?",Long.class,post.orgId());
  workbench.supplement(post,payment,"detail-note",new FinWorkbenchService.Supplement("payment","运输收据已核对",null));
  var result=workbench.ledger(post.orgId(),"company");
  @SuppressWarnings("unchecked") var rows=(java.util.List<Map<String,Object>>)result.get("entries");
  var cash=rows.stream().filter(row->"PAYMENT".equals(row.get("type"))).findFirst().orElseThrow();
  assertThat(cash).containsEntry("counterparty","运输商").containsEntry("account_name","公司账户").containsEntry("source_type","manual").containsEntry("funding_type","COMPANY").containsEntry("note","运输收据已核对");
  assertThat(rows.stream().filter(row->"PAYMENT".equals(row.get("type"))).count()).isEqualTo(1);
 }
 @Test void bossProjectLedgerKeepsTypedOriginalsExactIdsAndTheirOwnEvidence(){
  long project=assignmentProject("只读追溯工程"),other=assignmentProject("另一工程");
  long shared=9007199254740993L,receiptVoucher=9007199254740995L,paymentVoucher=9007199254740997L,refundVoucher=9007199254740999L;
  long payment=workbench.register(post,"readonly-payment",new FinWorkbenchService.EntryCommand("project:"+project,"expense","原运输费","运输",86000,LocalDate.now(),"运输商","公司账户","付款流水",null));
  jdbc.update("UPDATE fr_fin_payment SET id=?,voucher_file_id=? WHERE id=?",shared,paymentVoucher,payment);
  long receipt=workbench.register(post,"readonly-receipt",new FinWorkbenchService.EntryCommand("project:"+project,"receipt","客户回款","工程款",100000,LocalDate.now(),"客户甲","收款账户","收款流水",null));
  jdbc.update("UPDATE fr_fin_receipt SET id=?,voucher_file_id=? WHERE id=?",shared,receiptVoucher,receipt);
  long refund=refunds.registerExpense(post,"readonly-refund",new FinRefundService.ExpenseRefundCommand(shared,1000,"运费退回",LocalDate.now(),"退回流水",null,null,"COMPANY"));
  jdbc.update("UPDATE fr_fin_refund SET id=?,voucher_file_id=? WHERE id=?",shared,refundVoucher,refund);
  workbench.supplement(post,shared,"readonly-payment-note",new FinWorkbenchService.Supplement("payment","付款补充说明",null));
  workbench.supplement(post,shared,"readonly-receipt-note",new FinWorkbenchService.Supplement("receipt","收款补充说明",null));
  workbench.supplement(post,shared,"readonly-refund-note",new FinWorkbenchService.Supplement("refund","退回补充说明",null));
  long advance=workbench.register(post,"readonly-advance",new FinWorkbenchService.EntryCommand("project:"+project,"expense","员工交通费","差旅",2000,LocalDate.now(),"车队","员工账户",null,null,"EMPLOYEE",post.userId(),"员工甲"));
  long employeeReturn=refunds.registerExpense(post,"readonly-employee-refund",new FinRefundService.ExpenseRefundCommand(advance,500,"交通退回员工",LocalDate.now(),null,null,null,"EMPLOYEE"));
  jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,project_id,name,source_type,amount_cents,status,registrar_user_id) VALUES(?,?,?,'未核实原收款','manual',3000,'待登记',?)",shared+100,post.orgId(),project,post.userId());
  workbench.register(post,"readonly-other",new FinWorkbenchService.EntryCommand("project:"+other,"receipt","另一工程回款","工程款",999999,LocalDate.now(),"其他客户","其他账户",null,null));
  var result=new FinProjectLedgerService(jdbc).page(post.orgId(),project,1,20);
  assertThat(result.summary().receivedCents()).isEqualTo(100000);
  assertThat(result.summary().paidCents()).isEqualTo(86000);
  assertThat(result.summary().expenseRefundedCents()).isEqualTo(1000);
  var originals=result.entries().getList().stream().filter(row->row.id()==shared).collect(java.util.stream.Collectors.toMap(FinProjectLedgerService.Row::type,row->row));
  assertThat(originals).containsOnlyKeys("PAYMENT","RECEIPT","EXPENSE_REFUND");
  assertThat(originals.values()).allSatisfy(row->assertThat(row.recordId()).isEqualTo(Long.toString(shared)));
  assertThat(originals.get("PAYMENT").details()).isEqualTo(new FinProjectLedgerService.Details("原运输费","运输","运输商","公司账户","付款流水",Long.toString(paymentVoucher),"付款补充说明"));
  assertThat(originals.get("RECEIPT").details()).isEqualTo(new FinProjectLedgerService.Details("客户回款","工程款","客户甲","收款账户","收款流水",Long.toString(receiptVoucher),"收款补充说明"));
  var returnDetails=originals.get("EXPENSE_REFUND").details();
  assertThat(returnDetails.voucherFileId()).isEqualTo(Long.toString(refundVoucher));
  assertThat(returnDetails.transactionNo()).isEqualTo("退回流水");
  assertThat(returnDetails.counterparty()).isEqualTo("运输商");
  assertThat(returnDetails.accountName()).isNull();
  assertThat(returnDetails.note()).isEqualTo("退回补充说明");
  assertThat(result.entries().getList()).anySatisfy(row->{assertThat(row.id()).isEqualTo(employeeReturn);assertThat(row.type()).isEqualTo("EMPLOYEE_REFUND");});
  assertThat(result.entries().getList()).anySatisfy(row->{assertThat(row.id()).isEqualTo(shared+100);assertThat(row.type()).isEqualTo("PENDING_RECEIPT");});
  assertThat(result.entries().getList()).noneMatch(row->"另一工程回款".equals(row.details().name()));
  assertThatThrownBy(()->new FinProjectLedgerService(jdbc).page(post.orgId()+10000,project,1,20)).isInstanceOf(RuntimeException.class);
 }
 @Test void historicalEngineeringExpenseKeepsItsNameWithoutChangingCashOrCrossingOrganizations(){
  jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_material(id bigint,company_id bigint,name text)");
  long project=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES(?,?,?,'ACTIVE')",project,post.orgId(),"周建军乡墅");
  long q=payments.registerPayable(post,"historical-labor",new FinPaymentService.PayableCommand(post.orgId(),project,"engineering",350000,"兴业劳务班组","施工费用"));
  jdbc.update("INSERT INTO fr_eng_expense(id,company_id,project_id,payable_id,name,purpose,amount_cents,author_user_id) VALUES(?,?,?,?,?,'LABOR',350000,?)",com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId(),project,q,"场地排水与围挡人工",post.userId());
  jdbc.update("INSERT INTO fr_eng_expense(id,company_id,project_id,payable_id,name,purpose,amount_cents,author_user_id) VALUES(?,?,?,?,?,'LABOR',350000,?)",com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),post.orgId()+10000,project,q,"其他组织费用",post.userId());
  payments.register(post,"historical-labor-paid",new FinPaymentService.PaymentCommand(q,350000,LocalDate.now(),"labor-"+q,null));
  var ledger=workbench.ledger(post.orgId(),"project:"+project);
  @SuppressWarnings("unchecked") var entries=(java.util.List<Map<String,Object>>)ledger.get("entries");
  assertThat(entries.stream().filter(e->"PAYMENT".equals(e.get("type"))).toList()).hasSize(1).allSatisfy(e->assertThat(e).containsEntry("name","场地排水与围挡人工"));
  assertThat(((Number)((Map<?,?>)ledger.get("summary")).get("paid_cents")).longValue()).isEqualTo(350000);
  assertThat(jdbc.queryForObject("SELECT stage FROM fr_fin_payable WHERE id=?",String.class,q)).isEqualTo("engineering");
 }
 @Test void failedPaymentRollsBackItsNewPayable(){
  var cmd=new FinWorkbenchService.EntryCommand("company","expense","租车","租赁",10000,LocalDate.now(),"租赁商","现金",null,999999999L);
  assertThatThrownBy(()->workbench.register(post,"bad-voucher",cmd)).isInstanceOf(RuntimeException.class);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable WHERE company_id=?",Long.class,post.orgId())).isZero();
 }
 @Test void sameAdvanceSerializesRefundRecoveryReimbursementAndVoid() throws Exception {
  LocalDate today = LocalDate.now();
  long advance = workbench.register(post,"adv",new FinWorkbenchService.EntryCommand("company","expense","材料采购","其他费用",10000,today,"供应商","员工个人账户",null,null,"EMPLOYEE",post.userId(),"经办人"));
  // 此并发场景保护已存在的历史材料垫付；新登记已不允许员工承担这类原单。
  jdbc.update("UPDATE fr_fin_payable SET category='材料' WHERE company_id=? AND id=(SELECT payable_id FROM fr_fin_payment WHERE company_id=? AND id=?)",
      post.orgId(),post.orgId(),advance);
  long debt = Long.parseLong((String)workbench.reimbursements(post.orgId()).get(0).get("payable_id"));
  var initialPay = new FinPaymentService.PaymentCommand(debt,8000,today,null,null);
  payments.register(post,"first-pay",initialPay);
  refunds.registerExpense(post,"first-refund",new FinRefundService.ExpenseRefundCommand(advance,3000,"退材料款",today,null,null,null,"EMPLOYEE"));
  var extraRefund = new FinRefundService.ExpenseRefundCommand(advance,1000,"退运费",today,null,null,null,"EMPLOYEE");
  var recovery = new FinWorkbenchService.Recovery(1000,today,"工程结算户",null,null);
  var tx = new org.springframework.transaction.support.TransactionTemplate(transactions);
  var pool = java.util.concurrent.Executors.newSingleThreadExecutor();
  try {
   // 归还事务持有报销应付行时，让另一连接按正常退款路径进入锁等待。
   long refundId = overlapAtDebt(debt, tx, pool,
           () -> refunds.registerExpense(post,"extra-refund",extraRefund),
           () -> workbench.recoverEmployee(post,debt,"cash-back",recovery));
   assertThat(refunds.registerExpense(post,"extra-refund",extraRefund)).isEqualTo(refundId);
   long recoveryId=workbench.recoverEmployee(post,debt,"cash-back",recovery);
   assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=? AND source_ref=?",
     Integer.class,post.orgId(),"employee-recovery:"+debt)).isOne();
   assertThat(recoveryId).isPositive();
   // 先撤销新增退回，再让原退回的作废与报销同时办理。
   refunds.void_(post,refundId,"退回登记更正");
   refunds.void_(post,refundId,"退回登记更正");
   long previous=jdbc.queryForObject("SELECT id FROM fr_fin_refund WHERE payment_id=? AND status='已核实'",Long.class,advance);
   // 一部分报销退还公司，形成 500 分的可报销余额。
   long paidId=payments.register(post,"first-pay",initialPay);
   refunds.registerExpense(post,"reimb-refund",new FinRefundService.ExpenseRefundCommand(paidId,500,"报销退还",today,null,null,null,"COMPANY"));
   var partial = new FinPaymentService.PaymentCommand(debt,500,today,null,null);
   overlapAtDebt(debt, tx, pool,
           () -> { refunds.void_(post,previous,"供应商重新结算"); return null; },
           () -> payments.register(post,"reimburse-in-parallel",partial));
   assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,debt)).isEqualTo("进行中");
   var balance = new FinPaymentService.PaymentCommand(debt,3000,today,null,null);
   long tail=payments.register(post,"final-reimbursement",balance);
   assertThat(payments.register(post,"final-reimbursement",balance)).isEqualTo(tail);
   assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,debt)).isEqualTo("已结清");
   var book=workbench.reimbursements(post.orgId()).get(0);
   assertThat(((Number)book.get("eligible_cents")).longValue()).isEqualTo(10000);
   assertThat(((Number)book.get("reimbursed_cents")).longValue()-((Number)book.get("recovered_cents")).longValue()).isEqualTo(10000);
   // 撤销最后一笔报销时，原垫付又收到部分退款。两笔有效操作均须提交。
   var rebate = new FinRefundService.ExpenseRefundCommand(advance,1000,"最终折让",today,null,null,null,"EMPLOYEE");
   long rebateId=overlapAtDebt(debt, tx, pool,
           () -> refunds.registerExpense(post,"final-rebate",rebate),
           () -> payments.void_(post,tail,"报销更正"));
   assertThat(refunds.registerExpense(post,"final-rebate",rebate)).isEqualTo(rebateId);
   var reopened=workbench.reimbursements(post.orgId()).get(0);
   assertThat(((Number)reopened.get("eligible_cents")).longValue()).isEqualTo(9000);
   assertThat(((Number)reopened.get("reimbursed_cents")).longValue()-((Number)reopened.get("recovered_cents")).longValue()).isEqualTo(7000);
   assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,debt)).isEqualTo("进行中");
   assertThatThrownBy(() -> payments.void_(post,advance,"已报销")).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
  } finally {pool.shutdownNow();}
 }

 private <T> T overlapAtDebt(long debt, org.springframework.transaction.support.TransactionTemplate tx,
                             java.util.concurrent.ExecutorService pool, java.util.concurrent.Callable<T> concurrent,
                             Runnable holderAction) throws Exception {
  var pending=tx.execute(status -> {
   int pid=jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class);
   jdbc.queryForObject("SELECT id FROM fr_fin_payable WHERE id=? FOR UPDATE",Long.class,debt);
   var future=pool.submit(concurrent);
   waitForDatabaseWaiter(pid, future);
   holderAction.run();
   return future;
  });
  return pending.get(10,java.util.concurrent.TimeUnit.SECONDS);
 }

 private void waitForDatabaseWaiter(int pid, java.util.concurrent.Future<?> future) {
  long deadline = System.nanoTime()+java.util.concurrent.TimeUnit.SECONDS.toNanos(8);
  while(System.nanoTime()<deadline) {
   if (future.isDone()) {
    try { future.get(); } catch (Exception error) { throw new AssertionError("并发业务已失败", error); }
    throw new AssertionError("并发写入没有等待同一张应付单");
   }
   if(Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE NOT granted AND ?=ANY(pg_blocking_pids(pid)))",Boolean.class,pid))) return;
   java.util.concurrent.locks.LockSupport.parkNanos(java.util.concurrent.TimeUnit.MILLISECONDS.toNanos(10));
  }
  throw new AssertionError("并发业务未进入数据库锁等待");
 }

 @Resource FinReceiptService receiptService;
 private record RecoveredAdvance(long bill,long supplierRefund,long receipt) {}
 private RecoveredAdvance recoveredAdvance() {
  var day=LocalDate.now();
  long advance=workbench.register(post,"net-advance",new FinWorkbenchService.EntryCommand(
      "company","expense","代垫交通","差旅",240000,day,"车队","员工账户",null,null,"EMPLOYEE",post.userId(),"经办人"));
  long bill=Long.parseLong(reimbursementId(advance));
  payments.register(post,"net-reimburse",new FinPaymentService.PaymentCommand(bill,240000,day,null,null));
  long supplierRefund=refunds.registerExpense(post,"net-rebate",new FinRefundService.ExpenseRefundCommand(
      advance,50000,"供应商退给员工",day,null,null,null,"EMPLOYEE"));
  var cmd=new FinWorkbenchService.Recovery(50000,day,"公司账户","net-original-"+bill,null);
  long receipt=workbench.recoverEmployee(post,bill,"net-recovery",cmd);
  assertThat(workbench.recoverEmployee(post,bill,"net-recovery",cmd)).isEqualTo(receipt);
  return new RecoveredAdvance(bill,supplierRefund,receipt);
 }
 @Test void employeeRecoveryLookupProvesOnlyTheExactActorPostAndOriginal() throws Exception {
  var recovery=recoveredAdvance();
  var old=workbench.registrationResult(post,"net-recovery");
  assertThat(old).containsExactlyEntriesOf(Map.of("state","NOT_REGISTERED"));
  var found=workbench.employeeRecoveryRegistrationResult(post,recovery.bill(),"net-recovery");
  assertThat(found).containsExactlyInAnyOrderEntriesOf(Map.of("kind","EMPLOYEE_RECOVERY","state","REGISTERED",
      "payableId",Long.toString(recovery.bill()),"receiptId",Long.toString(recovery.receipt())));
  assertThat(workbench.employeeRecoveryRegistrationResult(post,recovery.bill(),"unknown-recovery"))
      .containsEntry("state","NOT_REGISTERED").doesNotContainKey("receiptId");
  assertThat(workbench.employeeRecoveryRegistrationResult(post,recovery.bill()+1,"net-recovery"))
      .containsEntry("state","REVIEW_REQUIRED").doesNotContainKey("receiptId");

  var teammate=fixture.post(post.orgId(),FINANCE,null);
  var foreign=fixture.post(fixture.store().orgId(),FINANCE,null);
  assertThat(workbench.employeeRecoveryRegistrationResult(teammate,recovery.bill(),"net-recovery"))
      .containsEntry("state","NOT_REGISTERED").doesNotContainKey("receiptId");
  assertThat(workbench.employeeRecoveryRegistrationResult(foreign,recovery.bill(),"net-recovery"))
      .containsEntry("state","NOT_REGISTERED").doesNotContainKey("receiptId");
  var otherPostOfSameUser=new PostSnapshot(post.postId()+1,post.userId(),post.orgId(),post.orgType(),
      post.roleCode(),post.teamId(),post.lead(),post.managedTeamIds());
  assertThat(workbench.employeeRecoveryRegistrationResult(otherPostOfSameUser,recovery.bill(),"net-recovery"))
      .containsEntry("state","NOT_REGISTERED").doesNotContainKey("receiptId");

  currentPost.use(post);
  var controller=new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController(workbench,currentPost);
  var mvc=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(controller).build();
  var get=org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/franchise/finance/workbench/entries/registration-result")
      .param("key","net-recovery").param("reimbursementId",Long.toString(recovery.bill()));
  var response=mvc.perform(get).andReturn().getResponse();
  assertThat(response.getStatus()).isEqualTo(200);
  var data=cn.iocoder.yudao.framework.common.util.json.JsonUtils.parseObject(response.getContentAsString(),Map.class);
  assertThat(data.get("data")).isEqualTo(found);

  // Losing or voiding the original receipt does not let an old committed event masquerade as "unsubmitted".
  jdbc.update("UPDATE fr_fin_receipt SET deleted=true WHERE company_id=? AND id=?",post.orgId(),recovery.receipt());
  assertThat(workbench.employeeRecoveryRegistrationResult(post,recovery.bill(),"net-recovery"))
      .containsEntry("state","REVIEW_REQUIRED").doesNotContainKey("receiptId");
 }

 @Test void knownBankReferenceIsUniquePerCompanyButEqualInstallmentsAndCashRemainSeparate() {
  var day=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
  long advance=workbench.register(post,"distinct-finance-facts",
      new FinWorkbenchService.EntryCommand("company","expense","归还验收原垫付","差旅",100000,day,
          "测试收款商户","员工个人账户",null,null,"EMPLOYEE",post.userId(),"付款员工"));
  long bill=Long.parseLong(reimbursementId(advance));
  var teammate=fixture.post(post.orgId(),FINANCE,null);
  String bank="REIMBANK-"+advance;
  currentPost.use(post);
  var firstCmd=new FinPaymentService.PaymentCommand(bill,10000,day," "+bank+" ",null);
  long first=payments.register(post,"one-reimbursement",firstCmd);
  assertThat(payments.register(post,"one-reimbursement",firstCmd)).isEqualTo(first);
  currentPost.use(teammate);
  assertError(() -> payments.register(teammate,"separate-operator-same-bank",
      new FinPaymentService.PaymentCommand(bill,10000,day,bank,null)),TXN_NO_OCCUPIED);
  var second=payments.register(teammate,"equal-valid-second-transfer",
      new FinPaymentService.PaymentCommand(bill,10000,day,bank+"-2",null));
  var cash=new FinPaymentService.PaymentCommand(bill,10000,day,null,null,"COMPANY",null,null,"现金");
  var cash1=payments.register(teammate,"equal-cash-first-actual-fact",cash);
  var cash2=payments.register(teammate,"equal-cash-second-actual-fact",cash);
  assertThat(List.of(first,second,cash1,cash2)).doesNotHaveDuplicates();
  assertThat(workbench.reimbursements(post.orgId())).singleElement().satisfies(row->{
   assertThat(((Number)row.get("reimbursed_cents")).longValue()).isEqualTo(40000);
   assertThat(remaining(row)).isEqualTo(60000);
  });

  var foreign=fixture.post(fixture.store().orgId(),FINANCE,null);
  currentPost.use(foreign);
  long foreignBill=payments.registerPayable(foreign,"other-store-original",
      new FinPaymentService.PayableCommand(foreign.orgId(),null,"日常开支",20000,"测试购方","另一公司凭据"));
  assertThat(payments.register(foreign,"other-store-same-reference",
      new FinPaymentService.PaymentCommand(foreignBill,10000,day,bank,null))).isPositive();
  currentPost.use(post);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE company_id=? AND payable_id=?",
      Long.class,post.orgId(),bill)).isEqualTo(4);
 }

 private long legacyRecoveryRefund(long receipt) {
  // Before the guard, a recovery could be refunded via the ordinary customer route.
  long id=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("""
      INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,reason,operator_user_id,date,refund_direction)
      VALUES(?,?,?,10000,'已核实','历史退回',?,?,'client')
      """,id,post.orgId(),receipt,post.userId(),LocalDate.now());
  return id;
 }
 @Test void upgradingExistingRecoveryRefundRefreshesOnlyDerivedStateWithoutWaitingForAnotherEntry() throws Exception {
  String oldSql=new org.springframework.core.io.ClassPathResource(
      "db/migration/franchise/V20261118.992__payable_settlement_status.sql").getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
  String upgrade=new org.springframework.core.io.ClassPathResource(
      "db/migration/franchise/V20261215.1713__employee_recovery_net.sql").getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
  // PostgreSQL transactional DDL isolates the legacy trigger fixture even if an assertion fails.
  new TransactionTemplate(transactions).executeWithoutResult(tx -> {
   jdbc.execute(oldSql);
   var fixture=recoveredAdvance();
   refunds.void_(post,fixture.supplierRefund(),"原供应商退款登记有误");
   long refund=legacyRecoveryRefund(fixture.receipt());
   jdbc.update("UPDATE fr_fin_refund SET amount_cents=50000 WHERE company_id=? AND id=?",post.orgId(),refund);
   String status="SELECT status FROM fr_fin_payable WHERE company_id=? AND id=?";
   String facts="""
       SELECT to_jsonb(r)::text AS receipt,to_jsonb(f)::text AS refund,q.total_cents
       FROM fr_fin_receipt r JOIN fr_fin_refund f ON f.company_id=r.company_id AND f.receipt_id=r.id
       JOIN fr_fin_payable q ON q.company_id=r.company_id AND r.source_ref='employee-recovery:'||q.id
       WHERE r.company_id=? AND f.id=?
       """;
   var before=jdbc.queryForMap(facts,post.orgId(),refund);
   assertThat(jdbc.queryForObject(status,String.class,post.orgId(),fixture.bill())).isEqualTo("进行中");
   jdbc.execute(upgrade);
   assertThat(jdbc.queryForObject(status,String.class,post.orgId(),fixture.bill())).isEqualTo("已结清");
   assertThat(remaining(workbench.reimbursements(post.orgId()).get(0))).isZero();
   assertThat(jdbc.queryForMap(facts,post.orgId(),refund)).isEqualTo(before);
   refunds.void_(post,refund,"全额误退撤销");
   assertThat(jdbc.queryForObject(status,String.class,post.orgId(),fixture.bill())).isEqualTo("进行中");
   tx.setRollbackOnly();
  });
 }
 @Test void recoveryRejectsCustomerMutationsButHistoricalRefundAndItsVoidChangeTheSameNetBalance() {
  var fixture=recoveredAdvance();
  var day=LocalDate.now();
  assertError(()->receiptService.register(post,"manual-recovery",new FinReceiptService.RegisterCommand(
       "manual","employee-recovery:"+fixture.bill(),"手工收款",10000,day,"other",null,null,null,null,null,null)),FIN_SOURCE_FORBIDDEN);
  assertError(()->receiptService.revision(post,fixture.receipt(),1,40000,"普通修订"),FIN_SOURCE_FORBIDDEN);
  assertError(()->refunds.register(post,"client-recovery",new FinRefundService.RegisterCommand(
       fixture.receipt(),10000,"普通退款",day,null,null,null)),FIN_SOURCE_FORBIDDEN);
  long refund=legacyRecoveryRefund(fixture.receipt());
  var row=workbench.reimbursements(post.orgId()).get(0);
  assertThat(((Number)row.get("recovered_cents")).longValue()).isEqualTo(40000);
  assertThat(remaining(row)).isEqualTo(-10000);
  var cash=(Map<?,?>)workbench.ledger(post.orgId(),"company").get("summary");
  assertThat(((Number)cash.get("received_cents")).longValue()-((Number)cash.get("refunded_cents")).longValue()).isEqualTo(40000);
  assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_fin_receipt WHERE id=?",Long.class,fixture.receipt())).isEqualTo(50000);
  refunds.void_(post,refund,"撤销历史误退");
  refunds.void_(post,refund,"撤销历史误退");
  assertThat(remaining(workbench.reimbursements(post.orgId()).get(0))).isZero();
  assertError(()->workbench.recoverEmployee(post,fixture.bill(),"net-over",
       new FinWorkbenchService.Recovery(1,day,"公司账户",null,null)),PAYMENT_EXCEED_PAYABLE);
 }
 @Test void netRecoveryEnablesOnlyTheActualShortfallAndReplayDoesNotCollectTwice() {
  var fixture=recoveredAdvance();
  long correction=legacyRecoveryRefund(fixture.receipt());
  jdbc.update("UPDATE fr_fin_refund SET deleted=true WHERE id=?",correction);
  assertThat(remaining(workbench.reimbursements(post.orgId()).get(0))).isZero();
  long replaced=legacyRecoveryRefund(fixture.receipt());
  long live=legacyRecoveryRefund(fixture.receipt());
  jdbc.update("UPDATE fr_fin_refund SET replaced_by_id=? WHERE id=?",live,replaced);
  assertThat(remaining(workbench.reimbursements(post.orgId()).get(0))).isEqualTo(-10000);
  var day=LocalDate.now();
  assertError(()->workbench.recoverEmployee(post,fixture.bill(),"net-too-much",
      new FinWorkbenchService.Recovery(10001,day,"公司账户",null,null)),PAYMENT_EXCEED_PAYABLE);
  var cmd=new FinWorkbenchService.Recovery(10000,day,"公司账户","net-top-up-"+fixture.bill(),null);
  long extra=workbench.recoverEmployee(post,fixture.bill(),"net-collect",cmd);
  assertThat(workbench.recoverEmployee(post,fixture.bill(),"net-collect",cmd)).isEqualTo(extra);
  assertThat(remaining(workbench.reimbursements(post.orgId()).get(0))).isZero();
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=? AND source_ref=?",
       Long.class,post.orgId(),"employee-recovery:"+fixture.bill())).isEqualTo(2L);
 }
 @Test void reversingSupplierRebateReopensOnlyNetEmployeeDebtAndReceiptRefundVoidRefreshesStatus() {
  var fixture=recoveredAdvance();
  long refund=legacyRecoveryRefund(fixture.receipt());
  refunds.void_(post,fixture.supplierRefund(),"供应商退款登记有误");
  assertThat(remaining(workbench.reimbursements(post.orgId()).get(0))).isEqualTo(40000);
  var summary=(Map<?,?>)workbench.ledger(post.orgId(),"company").get("summary");
  assertThat(((Number)summary.get("outstanding_cents")).longValue()).isEqualTo(40000);
  assertError(()->payments.register(post,"net-too-high",new FinPaymentService.PaymentCommand(
      fixture.bill(),40001,LocalDate.now(),null,null)),PAYMENT_EXCEED_PAYABLE);
  payments.register(post,"net-exact",new FinPaymentService.PaymentCommand(fixture.bill(),40000,LocalDate.now(),null,null));
  String sql="SELECT status FROM fr_fin_payable WHERE company_id=? AND id=?";
  assertThat(jdbc.queryForObject(sql,String.class,post.orgId(),fixture.bill())).isEqualTo("已结清");
  refunds.void_(post,refund,"归还退款登记有误");
  assertThat(jdbc.queryForObject(sql,String.class,post.orgId(),fixture.bill())).isEqualTo("进行中");
  assertThat(remaining(workbench.reimbursements(post.orgId()).get(0))).isEqualTo(10000);
 }

 @Test void personalAdvanceCannotCreateAMaterialOrCrewExpenseThroughEitherEntry() {
  var day=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
  for (String category : List.of("材料","人工","人工班组"," 人工班组 ")) {
   String name="既有分类 "+category;
   var direct=new FinWorkbenchService.EntryCommand("company","expense",name,category,2000,day,
       "测试收款方","实际付款账户",null,null,"EMPLOYEE",post.userId(),"同店垫付人");
   assertError(() -> workbench.register(post,"direct-employee-"+category,direct),FIN_SOURCE_FORBIDDEN);
   assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable WHERE company_id=? AND stage=?",
       Long.class,post.orgId(),name)).isZero();
   long original=workbench.register(post,"create-ordinary-"+category,
       new FinWorkbenchService.EntryCommand("company","payable",name,category,2000,day,
           "测试收款方",null,null,null));
   var staffPayment=new FinPaymentService.PaymentCommand(original,2000,day,null,null,
       "EMPLOYEE",post.userId(),"同店垫付人","员工账户");
   assertError(() -> payments.register(post,"pay-employee-"+category,staffPayment),FIN_SOURCE_FORBIDDEN);
   assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE company_id=? AND payable_id=?",
       Long.class,post.orgId(),original)).isZero();
   // This gate only protects employee funding. Company payment of the same original still works.
   assertThat(payments.register(post,"pay-company-"+category,
       new FinPaymentService.PaymentCommand(original,2000,day,null,null))).isPositive();
  }
  assertThat(workbench.reimbursements(post.orgId())).isEmpty();
 }

 @Test void aPreviouslyRegisteredAdvanceCanStillBeReplayedAndSettledWithoutChangingItsOriginal() {
  var day=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
  long original=workbench.register(post,"legacy-advance-original",
      new FinWorkbenchService.EntryCommand("company","payable","原垫付","差旅",3000,day,
          "测试收款方",null,null,null));
  var cmd=new FinPaymentService.PaymentCommand(original,3000,day,null,null,
      "EMPLOYEE",post.userId(),"同店垫付人","员工账户");
  long advance=payments.register(post,"legacy-advance-registered",cmd);
  long reimbursement=Long.parseLong(reimbursementId(advance));
  // Model an already-established legacy fact without writing such a new advance.
  jdbc.update("UPDATE fr_fin_payable SET category='人工班组' WHERE id=? AND company_id=?",
      original,post.orgId());
  assertThat(payments.register(post,"legacy-advance-registered",cmd)).isEqualTo(advance);
  assertThat(payments.register(post,"legacy-advance-reimburse",
      new FinPaymentService.PaymentCommand(reimbursement,3000,day,null,null))).isPositive();
  assertThat(workbench.reimbursements(post.orgId())).singleElement().satisfies(row -> {
   assertThat(row.get("origin_payment_id")).isEqualTo(Long.toString(advance));
   assertThat(remaining(row)).isZero();
  });
  assertThat(jdbc.queryForObject("SELECT category FROM fr_fin_payable WHERE id=? AND company_id=?",
      String.class,original,post.orgId())).isEqualTo("人工班组");
 }

 @Test void employeeAdvanceReimbursementAndRefundDoNotDoubleCash(){
  long q=payments.registerPayable(post,"design-q",new FinPaymentService.PayableCommand(post.orgId(),null,"FULL",240000,"平台","设计依据"));
  jdbc.update("UPDATE fr_fin_payable SET source_type='design',source_ref=?,category='设计' WHERE id=?","123:1:FULL",q);
  long origin=payments.register(post,"employee-paid",new FinPaymentService.PaymentCommand(q,240000,LocalDate.now(),"employee-"+q,null,"EMPLOYEE",post.userId(),"业务人员",null));
  var debt=workbench.reimbursements(post.orgId()).get(0);
  long reimbursement=Long.parseLong((String)debt.get("payable_id"));
  payments.register(post,"reimburse-1",new FinPaymentService.PaymentCommand(reimbursement,100000,LocalDate.now(),"reimburse-a-"+q,null));
  payments.register(post,"reimburse-2",new FinPaymentService.PaymentCommand(reimbursement,140000,LocalDate.now(),"reimburse-b-"+q,null));
  assertThat(((Number)workbench.reimbursements(post.orgId()).get(0).get("reimbursed_cents")).longValue()).isEqualTo(240000);
  assertThatThrownBy(()->payments.register(post,"reimburse-over",new FinPaymentService.PaymentCommand(reimbursement,1,LocalDate.now(),null,null))).isInstanceOf(RuntimeException.class);
  refunds.registerExpense(post,"employee-refund",new FinRefundService.ExpenseRefundCommand(origin,50000,"平台减费",LocalDate.now(),"return-"+q,null,null));
  var after=workbench.reimbursements(post.orgId()).get(0);
  assertThat(((Number)after.get("eligible_cents")).longValue()-((Number)after.get("reimbursed_cents")).longValue()).isEqualTo(-50000);
  assertThat(jdbc.queryForObject("SELECT sum(amount_cents) FROM fr_fin_payment WHERE company_id=? AND funding_type='COMPANY'",Long.class,post.orgId())).isEqualTo(240000);
  assertThat(jdbc.queryForObject("SELECT funding_type FROM fr_fin_refund WHERE payment_id=?",String.class,origin)).isEqualTo("EMPLOYEE");
  long recovered=workbench.recoverEmployee(post,reimbursement,"employee-returned",new FinWorkbenchService.Recovery(50000,LocalDate.now(),"公司账户","recovery-"+q,null));
  assertThat(recovered).isPositive();
  assertThat(new cn.iocoder.yudao.module.franchise.finance.todo.WorkbenchTodoProvider(workbench,jdbc).list(post))
    .noneMatch(item->item.key().contains(":reimburse:"));
  assertThat(((Number)workbench.reimbursements(post.orgId()).get(0).get("recovered_cents")).longValue()).isEqualTo(50000);
  assertThatThrownBy(()->workbench.recoverEmployee(post,reimbursement,"extra-recovery",new FinWorkbenchService.Recovery(1,LocalDate.now(),"现金",null,null))).isInstanceOf(RuntimeException.class);
 }

 @Test void departedEmployeeHistoryRemainsWhileAnotherFinanceSettlesTheOriginalAdvance(){
  var day=LocalDate.now();
  var replacement=fixture.post(post.orgId(),FINANCE,null);
  var manager=fixture.post(post.orgId(),"boss",null);
  var other=fixture.post(fixture.store().orgId(),FINANCE,null);
  currentPost.use(post);
  long receipt=workbench.register(post,"departure-old-receipt",new FinWorkbenchService.EntryCommand(
      "company","receipt","历史往来收款","往来",1000,day,"往来方","公司银行",null,null));
  long advance=workbench.register(post,"departure-advance",new FinWorkbenchService.EntryCommand(
      "company","expense","现场差旅","差旅",10000,day,"交通服务方","员工个人账户",null,null,"EMPLOYEE",post.userId(),"原垫付员工"));
  long sourcePayable=jdbc.queryForObject("SELECT payable_id FROM fr_fin_payment WHERE id=?",Long.class,advance);
  long debt=Long.parseLong((String)workbench.reimbursements(post.orgId()).get(0).get("payable_id"));

  // Use the real post revocation service; the four-domain departure orchestration is tested separately.
  currentPost.use(manager);
  staffPosts.revokeAllInOrg(post.userId(),post.orgId(),manager.userId());
  assertThat(staffPosts.findActivePost(post.userId(),post.postId())).isEmpty();
  assertThat(staffPosts.findActivePost(replacement.userId(),replacement.postId())).isPresent();
  currentPost.use(replacement);
  var todos=new cn.iocoder.yudao.module.franchise.finance.todo.WorkbenchTodoProvider(workbench,jdbc);
  assertThat(workbench.reimbursements(replacement.orgId())).singleElement().satisfies(row->{
   assertThat(row.get("payable_id")).isEqualTo(String.valueOf(debt));
   assertThat(row.get("payer_name")).isEqualTo("原垫付员工");
  });
  assertThat(todos.list(replacement)).anyMatch(item->item.key().equals("fr-fin-workbench:reimburse:"+debt));

  currentPost.use(other);
  assertThat(workbench.reimbursements(other.orgId())).isEmpty();
  assertThat(todos.list(other)).isEmpty();
  assertError(()->payments.register(other,"departure-cross-payment",
      new FinPaymentService.PaymentCommand(debt,10000,day,null,null)),PAYABLE_NOT_FOUND);
  assertError(()->workbench.recoverEmployee(other,debt,"departure-cross-recovery",
      new FinWorkbenchService.Recovery(3000,day,"公司银行",null,null)),ORG_MISMATCH);

  currentPost.use(replacement);
  long paid=payments.register(replacement,"departure-reimburse",new FinPaymentService.PaymentCommand(debt,10000,day,null,null));
  assertThat(todos.list(replacement)).noneMatch(item->item.key().equals("fr-fin-workbench:reimburse:"+debt));
  refunds.registerExpense(replacement,"departure-refund",new FinRefundService.ExpenseRefundCommand(
      advance,3000,"供应商退回垫付款",day,null,null,null,"EMPLOYEE"));
  assertThat(todos.list(replacement)).anyMatch(item->item.key().equals("fr-fin-workbench:reimburse:"+debt));
  long recovered=workbench.recoverEmployee(replacement,debt,"departure-returned",
      new FinWorkbenchService.Recovery(3000,day,"公司银行",null,null));
  assertThat(todos.list(replacement)).noneMatch(item->item.key().equals("fr-fin-workbench:reimburse:"+debt));
  assertThat(workbench.reimbursements(replacement.orgId())).singleElement().satisfies(row->{
   assertThat(((Number)row.get("eligible_cents")).longValue()).isEqualTo(7000);
   assertThat(((Number)row.get("reimbursed_cents")).longValue()).isEqualTo(10000);
   assertThat(((Number)row.get("recovered_cents")).longValue()).isEqualTo(3000);
  });
  assertThat(jdbc.queryForMap("SELECT payer_user_id,operator_user_id,payer_name FROM fr_fin_payment WHERE id=?",advance))
      .containsAllEntriesOf(Map.of("payer_user_id",post.userId(),"operator_user_id",post.userId(),"payer_name","原垫付员工"));
  assertThat(jdbc.queryForObject("SELECT registrar_user_id FROM fr_fin_receipt WHERE id=?",Long.class,receipt)).isEqualTo(post.userId());
  assertThat(jdbc.queryForObject("SELECT operator_user_id FROM fr_fin_payment WHERE id=?",Long.class,paid)).isEqualTo(replacement.userId());
  assertThat(jdbc.queryForObject("SELECT registrar_user_id FROM fr_fin_receipt WHERE id=?",Long.class,recovered)).isEqualTo(replacement.userId());
  assertError(()->payments.register(replacement,"departure-new-advance",new FinPaymentService.PaymentCommand(
      sourcePayable,100,day,null,null,"EMPLOYEE",post.userId(),"原垫付员工",null)),FIN_SOURCE_FORBIDDEN);
 }

 @RepeatedTest(3)
 void concurrentAdvanceRefundRecoveryVoidAndSettlementAgreeWithNetCash() throws Exception {
  var day = LocalDate.now();
  long advance = workbench.register(post,"advance",new FinWorkbenchService.EntryCommand("company","expense",
      "差旅","差旅",10000,day,"车队","个人账户",null,null,"EMPLOYEE",post.userId(),"经办员工"));
  long bill = Long.parseLong((String)workbench.reimbursements(post.orgId()).get(0).get("payable_id"));
  long supplier = jdbc.queryForObject("SELECT payable_id FROM fr_fin_payment WHERE id=?",Long.class,advance);
  payments.register(post,"initial-reimbursement",new FinPaymentService.PaymentCommand(bill,10000,day,null,null));
  long employeeRefund = refunds.registerExpense(post,"first-refund",new FinRefundService.ExpenseRefundCommand(
      advance,3000,"退给员工",day,null,null,null,"EMPLOYEE"));
  long companyRefund = refunds.registerExpense(post,"company-refund",new FinRefundService.ExpenseRefundCommand(
      advance,200,"退给公司",day,null,null,null,"COMPANY"));

  Runnable recover = () -> workbench.recoverEmployee(post,bill,"recover",
      new FinWorkbenchService.Recovery(1000,day,"银行","recovery-"+advance,null));
  Runnable refund = () -> refunds.registerExpense(post,"second-refund",new FinRefundService.ExpenseRefundCommand(
      advance,500,"退给员工",day,"refund-"+advance,null,null,"EMPLOYEE"));
  Runnable refresh = () -> jdbc.queryForList("SELECT fr_fin_refresh_payment_bills(?,?,?)",post.orgId(),advance,supplier);
  Runnable voidAdvance = () -> assertThatThrownBy(() -> payments.void_(post,advance,"作废原垫付"))
      .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class)
      .hasMessageContaining("请先作废退回记录");
  Runnable reimburse = () -> payments.register(post,"reimburse-rest",
      new FinPaymentService.PaymentCommand(bill,500,day,"reimburse-"+advance,null));
  concurrently(refund,recover,refund,recover,voidAdvance,refresh,
      () -> assertThatThrownBy(reimburse::run).hasMessageContaining("累计付款超出应付金额"),
      () -> refunds.void_(post,companyRefund,"更正退回"));
  var debt = workbench.reimbursements(post.orgId()).get(0);
  assertThat(((Number)debt.get("eligible_cents")).longValue()).isEqualTo(6500);
  assertThat(((Number)debt.get("recovered_cents")).longValue()).isEqualTo(1000);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_refund WHERE payment_id=? AND status='已核实'",Long.class,advance)).isEqualTo(2);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE source_ref=?",Long.class,"employee-recovery:"+bill)).isEqualTo(1);
  assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,bill)).isEqualTo("已结清");

  refunds.void_(post,employeeRefund,"更正退回");
  assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,bill)).isEqualTo("进行中");
  concurrently(reimburse,reimburse,voidAdvance,refresh,() -> refunds.registerExpense(post,"company-return",
      new FinRefundService.ExpenseRefundCommand(advance,100,"退给公司",day,null,null,null,"COMPANY")));
  debt = workbench.reimbursements(post.orgId()).get(0);
  long net = ((Number)debt.get("reimbursed_cents")).longValue()-((Number)debt.get("recovered_cents")).longValue();
  assertThat(net).isEqualTo(9500).isEqualTo(((Number)debt.get("eligible_cents")).longValue());
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,bill)).isEqualTo(2);
  assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,bill)).isEqualTo("已结清");
  assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,supplier)).isEqualTo("进行中");
 }

 private void concurrently(Runnable... operations) throws Exception {
  var pool = Executors.newFixedThreadPool(operations.length);
  var start = new CyclicBarrier(operations.length);
  var results = new ArrayList<Future<?>>();
  try {
   for (var operation : operations) results.add(pool.submit(() -> {
    start.await(10,TimeUnit.SECONDS);
    operation.run();
    return null;
   }));
   for (var result : results) result.get(30,TimeUnit.SECONDS);
  } finally {
   pool.shutdownNow();
  }
 }
}
