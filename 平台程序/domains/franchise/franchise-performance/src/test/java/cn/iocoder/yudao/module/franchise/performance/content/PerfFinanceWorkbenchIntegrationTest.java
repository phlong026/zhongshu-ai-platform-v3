package cn.iocoder.yudao.module.franchise.performance.content;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import jakarta.annotation.Resource;
import org.springframework.test.util.ReflectionTestUtils;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import java.util.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.groups.Tuple.tuple;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import org.springframework.context.annotation.Import;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
@Import({PerfOperatingService.class, FranchiseCommands.class, CommandLogImpl.class})
class PerfFinanceWorkbenchIntegrationTest extends FranchisePgIntegrationTest {
 @Test @org.springframework.transaction.annotation.Transactional
 @SuppressWarnings("unchecked")
 void pendingDeclarationsRetainOnlyTheVerifiedEngineeringProject() {
  createHomeTables();
  var store=fixture.store();
  var finance=fixture.post(store.orgId(),"finance",null);
  var boss=fixture.post(store.orgId(),"boss",null);
  long org=store.orgId();
  jdbc.execute("CREATE TEMP TABLE fr_sale_collection_declaration(id bigint,company_id bigint,stage_id bigint,received_date date,amount_cents bigint,status text,applicant_user_id bigint)");
  jdbc.update("INSERT INTO fr_customer(id,company_id,name) VALUES(5,?,'同一客户')",org);
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES (6,?,5,'SIGNED','2026-11-01')",org);
  jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,customer_id,stage,plan_version,amount_cents) VALUES (7,?,6,5,'tail',1,20000)",org);
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,sale_contract_id,customer_id,name) VALUES (8,?,6,5,'旧工程'),(9223372036854775806,?,NULL,5,'原工程')",org,org);
  jdbc.update("INSERT INTO fr_sale_collection_declaration VALUES (91,?,7,'2026-11-25',7500,'PENDING',11),(92,?,7,'2026-11-25',3000,'PENDING',11)",org,org);
  jdbc.update("""
      INSERT INTO pf_command_event(domain,aggregate_type,aggregate_id,org_id,command,actor_user_id,actor_role_code,payload)
      VALUES ('franchise','fr-eng-project',91,?,'eng-collection-declare',11,'engineer',
              '{"projectId":"9223372036854775806","stageId":7,"stage":"tail","planVersion":1,"amountCents":7500}'),
             ('franchise','fr-eng-project',92,?,'eng-collection-declare',11,'engineer',
              '{"projectId":"8","stageId":7,"stage":"tail","planVersion":1,"amountCents":3000}')
      """,org,org+1);
  var home=new HomeMetricsService(jdbc);
  for(var actor:List.of(finance,boss)) {
   var detail=home.detail(actor,actor==boss?"owner":"finance","2026-11","verify",1);
   var rows=(List<Map<String,Object>>)detail.get("rows");
   assertThat(rows).hasSize(2);
   assertThat(rows).filteredOn(r->r.get("id").equals("91")).singleElement().satisfies(row->
       assertThat(row).containsEntry("project_id","9223372036854775806"));
   assertThat(rows).filteredOn(r->r.get("id").equals("92")).singleElement().satisfies(row->
       assertThat(row).containsEntry("project_id",null));
  }
 }

 @Test void ownerDepartmentProjectionOnlyQueriesVisibleCardsAndNeverExpandsRoleScope() {
  var store=fixture.store();
  var post=fixture.post(store.orgId(),"boss",null);
  var calls=new ArrayList<String>();
  var companyArgs=new ArrayList<Object>();
  var home=new HomeMetricsService(new JdbcTemplate() {
   @Override public Map<String,Object> queryForMap(String sql,Object... args) {
    calls.add(sql);companyArgs.add(args[0]);
    if (sql.contains(" unclassified")) return Map.of("cents",0L,"overdue_cents",0L,"total",2L,"unclassified",1L);
    return Map.of("cents",0L,"overdue_cents",0L,"total",0L);
   }
  });
  String lastMonth=java.time.YearMonth.from(cn.iocoder.yudao.module.franchise.api.HomeCalendarRange.today()).minusMonths(1).toString();
  var business=home.home(post,"owner",lastMonth,true,"business");
  assertThat(((Map<?,?>)business.get("metrics")).keySet().stream().map(Object::toString).toList())
      .containsExactlyInAnyOrder("signed","customerNet","newCustomers","visits","videoPublications","budgets","handover");
  var video=(Map<?,?>)((Map<?,?>)business.get("metrics")).get("videoPublications");
  assertThat(video.get("total")).isEqualTo(2L);
  assertThat(video.get("unclassifiedCount")).isEqualTo(1L);
  assertThat(video.get("note").toString()).contains("未计入");
  assertThat(calls.stream().filter(sql->sql.contains("classified_publications AS")).count()).isEqualTo(1);
  assertThat(calls.stream().filter(sql->sql.contains("b.kind='BUDGET'")).count()).isEqualTo(1);
  assertThat(calls).hasSize(7);assertThat(companyArgs).containsOnly(store.orgId());calls.clear();companyArgs.clear();
  var engineering=home.home(post,"owner","2026-11",true,"engineering");
  assertThat(((Map<?,?>)engineering.get("metrics")).keySet().stream().map(Object::toString).toList())
      .containsExactlyInAnyOrder("building","delivered","overdueNodes","rectifications","materials","attention");
  assertThat(calls).hasSize(6);calls.clear();
  var sales=fixture.post(store.orgId(),"sales",store.salesTeamA());
  assertThatThrownBy(()->home.home(sales,"owner","2026-11",true,"business")).isInstanceOf(RuntimeException.class);
  assertThatThrownBy(()->home.home(post,"owner","2026-11",true,"finance")).isInstanceOf(RuntimeException.class);
  assertThatThrownBy(()->home.home(sales,"business","2026-11",true,"engineering")).isInstanceOf(RuntimeException.class);
  assertThatThrownBy(()->home.home(post,"owner","2026-11",true,"")).isInstanceOf(ServiceException.class);
  assertThat(calls).isEmpty();
  var all=home.home(post,"owner","2026-11",true);
  assertThat(all).doesNotContainKey("department");
  assertThat(calls).hasSizeGreaterThan(6);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 @SuppressWarnings("unchecked")
 void financePeriodCardsAndOriginalsCrossYearWithoutChangingCurrentUnsettled() throws Exception {
  createHomeCommissionTables();
  createHomeMaterialQueueTables();
  jdbc.execute("CREATE TEMP TABLE fr_sale_collection_declaration(id bigint,company_id bigint,stage_id bigint,received_date date,amount_cents bigint,status text,applicant_user_id bigint)");
  var store=fixture.store();
  var finance=fixture.post(store.orgId(),"finance",null);
  long org=store.orgId(),other=fixture.store().orgId();
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,name) VALUES
       (11,?,1000,'已登记','2025-12-29','前月原单'),(12,?,2000,'已登记','2026-01-01','当日原单'),
       (13,?,8000,'已登记','2026-01-02','未来日期'),(14,?,9000,'已登记','2025-12-28','周一以前'),
       (15,?,7000,'已登记','2026-01-01','账户转入'),(16,?,7000,'已登记','2026-01-01','外店同额')
      """,org,org,org,org,org,other);
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,amount_cents,status,pay_date,funding_type) VALUES
       (21,?,500,'已核实','2025-12-31','COMPANY'),(22,?,600,'已核实','2026-01-01','EMPLOYEE'),
       (23,?,7000,'已核实','2026-01-01','COMPANY')
      """,org,org,org);
  jdbc.update("INSERT INTO fr_fin_fund_movement VALUES (?,'TRANSFER',15,23)",org);
  jdbc.update("""
      INSERT INTO fr_fin_refund(id,company_id,receipt_id,payment_id,amount_cents,status,date,refund_direction,funding_type)
      VALUES (31,?,12,NULL,200,'已核实','2026-01-01','client','COMPANY'),
             (32,?,NULL,21,100,'已核实','2026-01-01','expense','COMPANY'),
             (33,?,NULL,22,500,'已核实','2026-01-01','expense','EMPLOYEE')
      """,org,org,org);
  var home=new HomeMetricsService(jdbc);
  var today=cn.iocoder.yudao.module.franchise.api.HomeCalendarRange.today();
  jdbc.update("INSERT INTO fr_customer(id,company_id,name) VALUES (51,?,'当前未结客户')",org);
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES (52,?,51,'SIGNED',?)",org,today);
  jdbc.update("""
      INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,customer_id,stage,amount_cents,due_date)
      VALUES (53,?,52,51,'SIGN_AFTER',12000,?)
      """,org,today);
  var week=cn.iocoder.yudao.module.franchise.api.HomeCalendarRange.at("week","2026-01-01",today);
  var year=cn.iocoder.yudao.module.franchise.api.HomeCalendarRange.at("year","2026-01-01",today);
  var w=home.financePeriodHome(finance,week,true,true);
  var y=home.financePeriodHome(finance,year,true,true);
  assertThat(w).containsEntry("role","finance").containsEntry("startDate","2025-12-29")
       .containsEntry("endDateExclusive","2026-01-02").containsEntry("receivableView","verified-v1");
  var metrics=(Map<String,Map<String,Object>>)w.get("metrics");
  assertThat(metrics.get("receivable")).containsEntry("centsExact","12000");
  assertThat(metrics.get("received")).containsEntry("centsExact","3000");
  assertThat(metrics.get("paid")).containsEntry("centsExact","500");
  assertThat(metrics.get("clientRefund")).containsEntry("centsExact","200");
  assertThat(metrics.get("expenseRefund")).containsEntry("centsExact","100");
  assertThat(metrics.get("net")).containsEntry("centsExact","2400");
  var yearMetrics=(Map<String,Map<String,Object>>)y.get("metrics");
  assertThat(yearMetrics.get("net")).containsEntry("centsExact","1900");
  for(String key:List.of("receivable","payable","verify","reimbursements","incomplete"))
   assertThat(metrics.get(key)).isEqualTo(yearMetrics.get(key));
  assertThat(((Map<?,?>)home.financePeriodHome(finance,week,false,true).get("metrics")).size()).isEqualTo(5);
  var detail=home.financePeriodDetail(finance,week,"net",1);
  assertThat(detail).containsEntry("startDate","2025-12-29").containsEntry("centsExact","2400");
  assertThat((List<Map<String,Object>>)detail.get("rows")).extracting(r->r.get("id"))
       .containsExactlyInAnyOrder("11","12","21","31","32");
  assertThat(home.financePeriodRecord(finance,week,"clientRefund","refund",31))
       .containsEntry("amount_cents","200").containsEntry("original_cents","200");
  assertThat(home.financePeriodRecord(finance,week,"net","refund",31))
       .containsEntry("amount_cents","-200").containsEntry("original_cents","200");
  assertThat(home.financePeriodRecord(finance,week,"expenseRefund","refund",32))
       .containsEntry("amount_cents","100").containsEntry("original_cents","100");
  assertThat(home.financePeriodRecord(finance,week,"received","receipt",11))
       .containsEntry("date","2025-12-29").containsEntry("original_cents","1000");
  assertThatThrownBy(()->home.financePeriodRecord(finance,year,"received","receipt",11)).isInstanceOf(ServiceException.class);
  assertThatThrownBy(()->home.financePeriodRecord(finance,week,"received","receipt",16)).isInstanceOf(ServiceException.class);
  assertThatThrownBy(()->home.financePeriodHome(fixture.post(org,"boss",null),week,false,false)).isInstanceOf(ServiceException.class);
  assertThatThrownBy(()->home.financePeriodDetail(finance,week,"receivable",1)).isInstanceOf(ServiceException.class);
  var currentPost=mock(cn.iocoder.yudao.module.platform.authz.CurrentPost.class);
  when(currentPost.require()).thenReturn(finance);
  var http=MockMvcBuilders.standaloneSetup(new cn.iocoder.yudao.module.franchise.performance.controller.admin.HomeMetricsController(currentPost,home)).build();
  String base="/franchise/home/finance-period";
  http.perform(get(base).param("range","week").param("asOf","2026-01-01").param("receivableView","verified-v1")
       .param("includeCurrent","true")).andExpect(status().isOk()).andExpect(jsonPath("$.code").value(0))
       .andExpect(jsonPath("$.data.receivableView").value("verified-v1"))
       .andExpect(jsonPath("$.data.metrics.net.centsExact").value("2400"))
       .andExpect(jsonPath("$.data.metrics.receivable.centsExact").value("12000"));
  http.perform(get(base+"/metrics/net").param("range","week").param("asOf","2026-01-01"))
       .andExpect(status().isOk()).andExpect(jsonPath("$.data.centsExact").value("2400"));
  http.perform(get(base+"/metrics/net/record").param("range","week").param("asOf","2026-01-01").param("type","receipt").param("id","11"))
       .andExpect(status().isOk()).andExpect(jsonPath("$.data.original_cents").value("1000"));
 }

 @Resource JdbcTemplate jdbc;
 @Resource PerfOperatingService operating;
 @Resource FranchiseCommands commands;

 @Test @org.springframework.transaction.annotation.Transactional
 void monthConfirmationSeparatesCompanyPaymentsFromAdvancesAndKeepsSavedFactsAfterChanges(){
  createCashTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);long org=actor.orgId();
  jdbc.update("INSERT INTO fr_fin_receipt VALUES(1,?,100000,'已登记','2026-11-01')",org);
  jdbc.update("INSERT INTO fr_fin_payment VALUES(2,?,20000,'已核实','2026-11-02','COMPANY'),(3,?,30000,'已核实','2026-11-03','EMPLOYEE'),(4,?,99999,'已核实','2026-11-02','COMPANY'),(5,?,88888,'已作废','2026-11-02','COMPANY'),(6,?,77777,'已核实','2026-12-01','COMPANY')",org,org,org+1,org,org);
  var preview=operating.monthReconciliation(actor,"2026-11");
  var current=(Map<String,Object>)preview.get("current");
  assertThat(preview.get("confirmed")).isNull();
  assertThat(current.get("companyPaidCents")).isEqualTo(20000L);
  assertThat(current.get("companyPaidCount")).isEqualTo(1);
  assertThat(current.get("paymentCount")).isEqualTo(1);
  assertThat(current.get("employeeAdvanceCents")).isEqualTo(30000L);
  assertThat(current.get("employeeAdvanceCount")).isEqualTo(1);
  String signature=(String)current.get("sourceSignature");
  var saved=operating.reconcile(actor,"2026-11",signature,"month-first");
  assertThat(saved.get("paidCents")).isEqualTo(20000L);
  assertThat(saved.get("netCents")).isEqualTo(80000L);
  assertThat(saved.get("byUserId")).isEqualTo(String.valueOf(actor.userId()));
  assertThat(saved.get("byName")).isNotNull();assertThat(saved.get("updateTime")).isInstanceOf(String.class);
  assertThat(java.time.OffsetDateTime.parse((String)saved.get("updateTime"))).isNotNull();
  assertThat(operating.monthReconciliation(actor,"2026-11").get("needsReview")).isEqualTo(false);
  // A later reimbursement is COMPANY cash out, while the original employee advance stays separate.
  jdbc.update("INSERT INTO fr_fin_payment VALUES(7,?,10000,'已核实','2026-11-05','COMPANY')",org);
  jdbc.update("INSERT INTO fr_fin_refund VALUES(8,?,1000,'已核实','2026-11-05',NULL,'client','COMPANY'),(9,?,4000,'已核实','2026-11-05',NULL,'expense','COMPANY'),(10,?,2000,'已核实','2026-11-05',NULL,'expense','EMPLOYEE'),(11,?,7000,'已核实','2026-11-05',12,'expense','COMPANY')",org,org,org,org);
  var after=operating.monthReconciliation(actor,"2026-11");
  var latest=(Map<String,Object>)after.get("current");
  var confirmed=(Map<String,Object>)after.get("confirmed");
  assertThat(after.get("needsReview")).isEqualTo(true);
  assertThat(latest.get("companyPaidCents")).isEqualTo(30000L);
  assertThat(latest.get("companyPaidCount")).isEqualTo(2);
  assertThat(latest.get("netCompanyPaidCents")).isEqualTo(26000L);
  assertThat(latest.get("netReceivedCents")).isEqualTo(99000L);
  assertThat(latest.get("netCents")).isEqualTo(73000L);
  assertThat(latest.get("employeeNetAdvanceCents")).isEqualTo(28000L);
  assertThat(confirmed.get("netCents")).isEqualTo(saved.get("netCents"));
  assertThat(confirmed.get("updateTime")).isEqualTo(saved.get("updateTime"));
  // Lost acknowledgement retries the exact confirmation; it cannot silently confirm newly entered cash.
  assertThat(JsonUtils.toJsonString(operating.reconcile(actor,"2026-11",signature,"month-first"))).isEqualTo(JsonUtils.toJsonString(saved));
  assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE org_id=? AND command='perf-month-reconcile'",Long.class,org)).isEqualTo(1);
  // Explicitly confirming the newer ledger does not erase the first command's immutable acknowledgement.
  operating.reconcile(actor,"2026-11",(String)latest.get("sourceSignature"),"month-second");
  assertThat(JsonUtils.toJsonString(operating.reconcile(actor,"2026-11",signature,"month-first"))).isEqualTo(JsonUtils.toJsonString(saved));
  var latestConfirmed=(Map<String,Object>)operating.monthReconciliation(actor,"2026-11").get("confirmed");
  assertThat(latestConfirmed.get("netCents")).isEqualTo(73000L);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE org_id=? AND command='perf-month-reconcile'",Long.class,org)).isEqualTo(2);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void homeFinancialCardsUseExternalCashAndLeaveMissingTransferVouchersInTheirWorkQueue() {
  createHomeCommissionTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);long org=actor.orgId();
  jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date) VALUES (11,?,1000000,'已登记','2026-11-01'),(12,?,3200,'已登记','2026-11-02')",org,org);
  jdbc.update("INSERT INTO fr_fin_payment(id,company_id,amount_cents,status,pay_date,funding_type) VALUES (13,?,1000000,'已核实','2026-11-01','COMPANY')",org);
  jdbc.update("INSERT INTO fr_fin_fund_movement VALUES (?,'TRANSFER',11,13)",org);
  var home=new HomeMetricsService(jdbc);
  assertThat(((Number)home.detail(actor,"finance","2026-11","received",1).get("cents")).longValue()).isEqualTo(3200L);
  assertThat(((Number)home.detail(actor,"finance","2026-11","paid",1).get("cents")).longValue()).isZero();
  assertThat(((List<?>)home.detail(actor,"finance","2026-11","net",1).get("rows"))).hasSize(1);
  assertThat(((List<?>)home.detail(actor,"finance","2026-11","incomplete",1).get("rows"))).hasSize(3);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void homeEvidenceQueueDoesNotDemandABankNumberForCashReceipts(){
  createHomeCommissionTables();
  var store=fixture.store();
  var finance=fixture.post(store.orgId(),"finance",null);
  var boss=fixture.post(store.orgId(),"boss",null);
  long org=store.orgId();
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,method,transaction_no,voucher_file_id,name) VALUES
      (81,?,10000,'已登记','2026-11-10','cash',NULL,11,'现金收款'),
      (82,?,20000,'已登记','2026-11-10','cash',NULL,NULL,'现金缺凭据'),
      (83,?,30000,'已登记','2026-11-10','bank',' ',12,'转账缺流水'),
      (84,?,40000,'已登记','2026-11-10','bank','txn84',13,'转账齐全'),
      (85,?,50000,'已作废','2026-11-10','cash',NULL,NULL,'作废原单'),
      (86,?,60000,'已登记','2026-11-10','cash',NULL,NULL,'跨门店收款')
      """,org,org,org,org,org,org+1);
  var home=new HomeMetricsService(jdbc);
  for(var actor:List.of(finance,boss)){
   String role=actor==boss?"owner":"finance";
   assertHomeIds(home,actor,role,"2026-11","incomplete","82","83");
   assertThat(home.detail(actor,role,"2026-11","received",1)).containsEntry("centsExact","100000");
   assertThat(home.financialRecord(actor,role,"2026-11","incomplete","receipt",82)).containsEntry("original_cents",20000L);
   assertThatThrownBy(()->home.financialRecord(actor,role,"2026-11","incomplete","receipt",81)).isInstanceOf(ServiceException.class);
   assertThatThrownBy(()->home.financialRecord(actor,role,"2026-11","incomplete","receipt",86)).isInstanceOf(ServiceException.class);
  }
  jdbc.update("UPDATE fr_fin_receipt SET voucher_file_id=14 WHERE id=82");
  jdbc.update("UPDATE fr_fin_receipt SET transaction_no='txn83' WHERE id=83");
  assertHomeIds(home,boss,"owner","2026-11","incomplete");
  assertThat(home.detail(boss,"owner","2026-11","received",1)).containsEntry("centsExact","100000");
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void homePurchaseBatchSharesTransferEvidenceWithoutDuplicatingCash(){
  createHomeCommissionTables();
  var store=fixture.store();
  var finance=fixture.post(store.orgId(),"finance",null);
  var boss=fixture.post(store.orgId(),"boss",null);
  long org=store.orgId();
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,amount_cents,status,pay_date,funding_type,transaction_no,voucher_file_id) VALUES
      (91,?,10000,'已核实','2026-11-12','COMPANY','batch-nov',11),
      (92,?,20000,'已核实','2026-11-12','COMPANY',NULL,11),
      (93,?,5000,'已核实','2026-11-12','COMPANY',NULL,NULL),
      (94,?,3000,'已核实','2026-11-12','COMPANY',NULL,12)
      """,org,org,org,org);
  jdbc.update("INSERT INTO fr_fin_purchase_allocation VALUES (? , 91, 'batch-nov'), (? , 92, 'batch-nov'), (? , 93, 'batch-nov'), (? , 94, 'other-company')",org,org,org,org+1);
  var home=new HomeMetricsService(jdbc);
  for(var actor:List.of(finance,boss)){
   String role=actor==boss?"owner":"finance";
   assertHomeIds(home,actor,role,"2026-11","paid","91","92","93","94");
   assertHomeIds(home,actor,role,"2026-11","incomplete","93","94");
   assertThat(home.detail(actor,role,"2026-11","paid",1)).containsEntry("centsExact","38000");
  }
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void externalCashOmitsOnlyTheTransferAndPreservesThePreviouslyConfirmedMonth() {
  createCashTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);long org=actor.orgId();
  jdbc.update("INSERT INTO fr_fin_receipt VALUES (1,?,1000000,'已登记','2026-11-01'),(2,?,3200,'已登记','2026-11-02')",org,org);
  jdbc.update("INSERT INTO fr_fin_payment VALUES (3,?,1000000,'已核实','2026-11-01','COMPANY'),(4,?,12000,'已核实','2026-11-02','COMPANY')",org,org);
  var before=(Map<String,Object>)operating.monthReconciliation(actor,"2026-11").get("current");
  operating.reconcile(actor,"2026-11",(String)before.get("sourceSignature"),"previously-confirmed");
  jdbc.update("INSERT INTO fr_fin_fund_movement VALUES (?,'TRANSFER',1,3),(?,'DEPOSIT_BACK',2,NULL),(?,'DEPOSIT_OUT',NULL,4)",org,org,org);
  var after=operating.monthReconciliation(actor,"2026-11");
  assertThat(after).containsEntry("needsReview",true);
  assertThat((Map<String,Object>)after.get("confirmed")).containsEntry("incomeCents",1003200L).containsEntry("paidCents",1012000L);
  assertThat((Map<String,Object>)after.get("current")).containsEntry("grossReceiptsCents",3200L).containsEntry("grossReceiptsCount",1)
      .containsEntry("companyPaidCents",12000L).containsEntry("companyPaidCount",1).containsEntry("netCents",-8800L);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void employeeRecoveryIsASubsetOfCashReceiptsAndKeepsLegacyConfirmation() {
  createCashTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);
  var other=fixture.post(fixture.store().orgId(),"finance",null);
  long org=actor.orgId();
  jdbc.update("""
      INSERT INTO fr_fin_receipt VALUES
      (1,?,1000000,'已登记','2026-11-01'), (2,?,20000,'已登记','2026-11-02'),
      (3,?,99000,'已作废','2026-11-03'), (4,?,88000,'已登记','2026-12-01'),
      (5,?,77000,'已登记','2026-11-05')
      """,org,org,org,org,other.orgId());
  jdbc.update("INSERT INTO fr_fin_refund VALUES(6,?,3000,'已核实','2026-11-06',NULL,'expense','EMPLOYEE')",org);
  for (long id : List.of(2L,3L,4L,5L)) {
   commands.record(id==5L?other:actor,"fin-employee-recovery",id,1,"fin-employee-recovery",Map.of("fixture",id),"recover-fixture-"+id);
  }
  var oldFacts=jdbc.queryForList("""
      SELECT 'receipt' AS kind,id::text AS id,amount_cents,'COMPANY' AS funding,received_date::text AS business_date
      FROM fr_fin_receipt WHERE company_id=? AND status='已登记'
          AND received_date>='2026-11-01'::date AND received_date<'2026-12-01'::date
      UNION ALL
      SELECT refund_direction,id::text,amount_cents,funding_type,date::text FROM fr_fin_refund WHERE company_id=?
      ORDER BY kind,id
      """,org,org);
  String oldSignature=PerfSupport.signature(oldFacts.stream().map(JsonUtils::toJsonString).toList());
  assertThat(oldSignature).isEqualTo("49735ab3be1a13368a62b23ed01a3a1682673e6b548950461cfb3fa2c52923c8");
  jdbc.update("""
      INSERT INTO fr_perf_reconciliation(id,company_id,period,income_cents,paid_cents,net_cents,receipt_count,payment_count,by_user_id,source_snapshot)
      VALUES(?,?, '2026-11',1020000,0,1020000,2,0,?,?)
      """,com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),org,actor.userId(),
      JsonUtils.toJsonString(Map.of("sourceSignature",oldSignature,"grossReceiptsCents",1020000,"grossReceiptsCount",2)));
  var preview=operating.monthReconciliation(actor,"2026-11");
  var current=(Map<String,Object>)preview.get("current");
  var oldConfirmed=(Map<String,Object>)preview.get("confirmed");
  assertThat(preview.get("needsReview")).isEqualTo(false);
  assertThat(operating.list(actor)).isEmpty(); // An unchanged pre-upgrade confirmation must not raise a task.
  assertThat(oldConfirmed).containsEntry("incomeCents",1020000L).doesNotContainKeys("employeeRecoveryCents","employeeRecoveryCount");
  assertThat(current).containsEntry("employeeRecoveryCents",20000L).containsEntry("employeeRecoveryCount",1)
      .containsEntry("employeeReturnedCents",3000L).containsEntry("grossReceiptsCents",1020000L)
      .containsEntry("grossReceiptsCount",2).containsEntry("incomeCents",1020000L)
      .containsEntry("netCents",1020000L).containsEntry("sourceSignature",oldSignature);
  var confirmed=operating.reconcile(actor,"2026-11",oldSignature,"employee-recovery-breakdown");
  assertThat(((Number)confirmed.get("employeeRecoveryCents")).longValue()).isEqualTo(20000L);
  assertThat(((Number)confirmed.get("employeeRecoveryCount")).intValue()).isEqualTo(1);
  assertThat(JsonUtils.toJsonString(operating.reconcile(actor,"2026-11",oldSignature,"employee-recovery-breakdown")))
      .isEqualTo(JsonUtils.toJsonString(confirmed));
  jdbc.update("""
      INSERT INTO fr_fin_refund(id,company_id,amount_cents,status,date,refund_direction,funding_type,receipt_id)
      VALUES (7,?,10000,'已核实','2026-11-07','client','COMPANY',2)
      """,org);
  var changed=operating.monthReconciliation(actor,"2026-11");
  assertThat((Map<String,Object>)changed.get("current")).containsEntry("employeeRecoveryCents",20000L)
      .containsEntry("employeeRecoveryRefundCents",10000L).containsEntry("employeeNetRecoveryCents",10000L)
      .containsEntry("netReceivedCents",1010000L).containsEntry("netCents",1010000L);
  assertThat((Map<String,Object>)changed.get("confirmed")).containsEntry("netCents",1020000L);
  assertThat(changed.get("needsReview")).isEqualTo(true);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void stalePreviewCannotConfirmAndEqualTotalsStillDetectChangedSourceRows(){
  createCashTables();var actor=fixture.post(fixture.store().orgId(),"finance",null);long org=actor.orgId();
  jdbc.update("INSERT INTO fr_fin_payment VALUES(1,?,20000,'已核实','2026-11-03','COMPANY')",org);
  var current=(Map<String,Object>)operating.monthReconciliation(actor,"2026-11").get("current");
  String old=(String)current.get("sourceSignature");
  operating.reconcile(actor,"2026-11",old,"before-change");
  jdbc.update("UPDATE fr_fin_payment SET id=2 WHERE id=1");
  assertThat(operating.monthReconciliation(actor,"2026-11").get("needsReview")).isEqualTo(true);
  assertThatThrownBy(()->operating.reconcile(actor,"2026-11",old,"stale-preview"))
      .isInstanceOf(ServiceException.class).hasMessageContaining("账有变化");
  assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE org_id=? AND command='perf-month-reconcile'",Long.class,org)).isEqualTo(1);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void legacyConfirmationKeepsItsOriginalAmountsAndReplaysOldFingerprint(){
  var actor=fixture.post(fixture.store().orgId(),"finance",null);long org=actor.orgId(),id=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_perf_reconciliation(id,company_id,period,income_cents,paid_cents,net_cents,receipt_count,payment_count,by_user_id) VALUES(?,?,'2026-11',100000,20000,80000,1,2,?)",id,org,actor.userId());
  commands.record(actor,PerfOperatingService.AGGREGATE,id,1,"perf-month-reconcile",Map.of("period","2026-11"),"old-version");
  var saved=operating.reconcile(actor,"2026-11","old-version");
  assertThat(saved.get("legacy")).isEqualTo(true);
  assertThat(saved.get("netCents")).isEqualTo(80000L);
  assertThat(saved.get("paymentCount")).isEqualTo(2);
  assertThat(saved).doesNotContainKey("sourceSignature");
  assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE org_id=? AND command='perf-month-reconcile'",Long.class,org)).isEqualTo(1);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void onlyChangedConfirmedMonthsCreateAnOriginalFinanceTodoAndReplayCannotClearIt() {
  createCashTables();
  var store=fixture.store();var fin=fixture.post(store.orgId(),"finance",null);long org=fin.orgId();
  var other=fixture.post(fixture.store().orgId(),"finance",null);
  var sales=fixture.post(org,"sales",null);
  var scope=new cn.iocoder.yudao.module.platform.workflow.TodoServiceImpl(providers);
  String period="2025-11",url="/pages/admin/finance-desk/index?view=flows&tab=reconcile&month="+period;
  java.util.function.Supplier<java.util.List<cn.iocoder.yudao.module.platform.workflow.TodoItem>> reminders=()->
    scope.list(fin).items().stream().filter(t->t.domain().equals("fr-fin-month-review")).toList();
  jdbc.update("INSERT INTO fr_fin_payment VALUES(3101,?,20000,'已核实','2025-11-03','COMPANY')",org);
  String old=(String)((Map<?,?>)operating.monthReconciliation(fin,period).get("current")).get("sourceSignature");
  operating.reconcile(fin,period,old,"monthly-original-confirm");
  assertThat(reminders.get()).isEmpty();
  jdbc.update("INSERT INTO fr_fin_payment VALUES(3102,?,17500,'已核实','2026-01-03','COMPANY')",org); // Never confirmed.
  jdbc.update("UPDATE fr_fin_payment SET id=3103 WHERE company_id=? AND id=3101",org); // Same total, different original.
  assertThat(reminders.get()).singleElement().satisfies(t->{
   assertThat(t.key()).isEqualTo("fr-fin-month-review:"+period);
   assertThat(t.actionable()).isTrue();assertThat(t.appPath()).isEqualTo(url);assertThat(t.amountCents()).isNull();
  });
  assertThat(scope.list(other).items()).noneMatch(t->t.domain().equals("fr-fin-month-review"));
  assertThat(scope.list(sales).items()).noneMatch(t->t.domain().equals("fr-fin-month-review"));
  operating.reconcile(fin,period,old,"monthly-original-confirm"); // Recover only the old receipt.
  assertThat(reminders.get()).hasSize(1);
  jdbc.update("DELETE FROM fr_fin_payment WHERE id=3103 AND company_id=?",org); // Last source gone, still needs review.
  assertThat(reminders.get()).hasSize(1);
  var changed=operating.monthReconciliation(fin,period);
  assertThat(changed.get("needsReview")).isEqualTo(true);
  String latest=(String)((Map<?,?>)changed.get("current")).get("sourceSignature");
  operating.reconcile(fin,period,latest,"monthly-second-confirm");
  assertThat(reminders.get()).isEmpty();
 }
 @org.springframework.beans.factory.annotation.Autowired private org.springframework.beans.factory.ObjectProvider<cn.iocoder.yudao.module.platform.workflow.TodoProvider> providers;

 @Test @org.springframework.transaction.annotation.Transactional
 void manyConfirmedMonthsUseOneScopedReadAndLegacyAmountsAloneCannotProveAChange() {
  createCashTables();
  var fin=fixture.post(fixture.store().orgId(),"finance-lead",null);long org=fin.orgId();
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,amount_cents,status,pay_date,funding_type)
      SELECT n,?::bigint,100,'已核实',(date '2023-01-01'+((n-1)/100)*interval '1 month')::date,'COMPANY'
      FROM generate_series(1,2500) n
      """,org);
  for(int month=0;month<24;month++){
   String period=java.time.YearMonth.of(2023,1).plusMonths(month).toString();
   var preview=(Map<?,?>)operating.monthReconciliation(fin,period).get("current");
   operating.reconcile(fin,period,String.valueOf(preview.get("sourceSignature")),"monthly-fixture-"+period);
  }
  jdbc.update("UPDATE fr_fin_payment SET amount_cents=110 WHERE company_id=? AND id IN (1,2400,2500)",org);
  jdbc.update("""
      INSERT INTO fr_perf_reconciliation(id,company_id,period,income_cents,paid_cents,net_cents,receipt_count,payment_count,by_user_id)
      VALUES (?,?,'2022-12',100,200,-100,1,2,?)
      """,com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),org,fin.userId());
  jdbc.execute("ANALYZE fr_fin_payment");
  var projectedSql=new java.util.concurrent.atomic.AtomicReference<String>();
  var calls=new java.util.concurrent.atomic.AtomicInteger();
  var counted=new JdbcTemplate(jdbc.getDataSource()){
   @Override public <T> T query(String sql,org.springframework.jdbc.core.PreparedStatementSetter setter,
                                 org.springframework.jdbc.core.ResultSetExtractor<T> handler){
    calls.incrementAndGet();projectedSql.set(sql);return super.query(sql,setter,handler);
   }
  };
  var service=new PerfOperatingService(null,null,null,counted);
  var permissions=mock(cn.iocoder.yudao.module.platform.org.SystemDirectory.class);
  ReflectionTestUtils.setField(service,"directory",permissions);
  assertThat(service.list(fin)).isEmpty();assertThat(calls).hasValue(0);
  when(permissions.roleHasPermission("finance-lead",cn.iocoder.yudao.module.franchise.performance.PerformancePermissions.OPERATE)).thenReturn(true);
  long start=System.nanoTime();
  assertThat(service.list(fin)).extracting(cn.iocoder.yudao.module.platform.workflow.TodoItem::key)
      .containsExactly("fr-fin-month-review:2023-01","fr-fin-month-review:2024-12");
  assertThat(calls).hasValue(1);
  System.out.printf("MONTH_TODO confirmed=24 cashRows=2500 sqlCalls=%d elapsedMs=%d%n",calls.get(),(System.nanoTime()-start)/1_000_000);
  // Guard against a single network request hiding one full ledger scan per historical month.
  var plan=jdbc.queryForList("EXPLAIN (ANALYZE,COSTS OFF,TIMING OFF) "+projectedSql.get(),String.class,org);
  var cashScans=plan.stream().filter(line->line.contains("Seq Scan on fr_fin_payment ")).toList();
  System.out.printf("MONTH_TODO payment scans=%s%n",cashScans);
  assertThat(cashScans).allMatch(line->line.contains("loops=1)"));
 }

 private void createCashTables(){
  // Only cross-domain cash facts are temporary; confirmation and idempotency use migrated production tables.
  jdbc.execute("CREATE TEMP TABLE fr_fin_fund_movement(company_id bigint, kind text, receipt_id bigint, payment_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_fin_receipt(id bigint,company_id bigint,amount_cents bigint,status text,received_date date,deleted boolean DEFAULT false)");
  jdbc.execute("CREATE TEMP TABLE fr_fin_payment(id bigint,company_id bigint,amount_cents bigint,status text,pay_date date,funding_type text,deleted boolean DEFAULT false)");
  jdbc.execute("CREATE TEMP TABLE fr_fin_refund(id bigint,company_id bigint,amount_cents bigint,status text,date date,replaced_by_id bigint,refund_direction text,funding_type text,receipt_id bigint,deleted boolean DEFAULT false)");
 }


 @Test @org.springframework.transaction.annotation.Transactional
 void allocatedDepositAndRefundUseOneCurrentOwnerAndTheirOriginalOccurrenceMonths(){
  createTables();
  jdbc.execute("ALTER TABLE fr_sale_contract ADD total_cents bigint, ADD author_user_id bigint");
  jdbc.execute("ALTER TABLE fr_eng_project ADD manager_user_id bigint");
  // 本域测试无销售/内容/工程生产依赖，临时表只提供跨域只读查询所需列。
  jdbc.execute("CREATE TEMP TABLE fr_customer(id bigint,company_id bigint,owner_user_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_follow(customer_id bigint,company_id bigint,create_time timestamptz)");
  // 当月有跟进客户同时读取八步流程事实（步骤事件与补充记录）。
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow(id bigint,company_id bigint,customer_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow_event(workflow_id bigint,company_id bigint,action text,created_at timestamptz)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_step_supplement(customer_id bigint,company_id bigint,created_at timestamptz)");
  jdbc.execute("CREATE TEMP TABLE fr_eng_plan_node(id bigint,company_id bigint,status text,completed_at date,end_date date,responsible_user_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_content_publication(id bigint,company_id bigint,status text,published_at timestamptz,author_user_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_lead(id bigint,company_id bigint,status text,update_time timestamptz,registrar_user_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_eng_supply_receipt(id bigint,company_id bigint,kind text,actual_quantity numeric,quality text,quality_resolution jsonb,occurred_at date,author_user_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_commission(id bigint,company_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_commission_submission(commission_id bigint,version int,total_cents bigint,submitted_by_user_id bigint,create_time timestamptz)");
  jdbc.execute("CREATE TEMP TABLE fr_commission_progress(id bigint,commission_id bigint,company_id bigint,kind text,actor_user_id bigint,create_time timestamptz)");
  var actor=fixture.post(fixture.store().orgId(),"finance",null);long org=actor.orgId();
  jdbc.update("INSERT INTO fr_customer VALUES(20,?,101)",org);
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES(10,?,20,'SIGNED','2026-11-01')",org);
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date,total_cents,author_user_id,deleted) "
      + "VALUES(11,?,20,'SIGNED','2026-11-01',10000,101,true)",org);
  jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type,source_ref) VALUES(1,?,1000000,'已登记','2026-10-10','business','sale-allocation:10:30:1')",org);
  jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,10,30,1),(?,10,31,1)",org,org);
  jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(2,?,1,200000,'已核实','2026-11-05','client')",org);
  var metrics=new PerfMetrics(jdbc);
  var october=metrics.sources(actor,"2026-10",List.of());
  var november=metrics.sources(actor,"2026-11",List.of());
  assertThat(november).noneMatch(row -> row.key().equals("sale-contract:11"));
  assertThat(PerfMetrics.taskValue(october,"auto:collectionsAmount",null)).isEqualTo(1000000);
  assertThat(PerfMetrics.taskValue(october,"auto:collectionsAmount",101L)).isEqualTo(1000000);
  assertThat(PerfMetrics.taskValue(november,"auto:collectionsAmount",null)).isEqualTo(-200000);
  assertThat(PerfMetrics.taskValue(november,"auto:collectionsAmount",101L)).isEqualTo(-200000);
  assertThat(october.stream().filter(r->r.type().equals("auto:collectionsAmount"))).hasSize(1);
  // 沿用现有实时“当前负责人”归属；换人后不复用服务实例上一次查询的永久缓存。
  jdbc.update("UPDATE fr_customer SET owner_user_id=102 WHERE id=20");
  assertThat(PerfMetrics.taskValue(metrics.sources(actor,"2026-10",List.of()),"auto:collectionsAmount",101L)).isZero();
  assertThat(PerfMetrics.taskValue(metrics.sources(actor,"2026-10",List.of()),"auto:collectionsAmount",102L)).isEqualTo(1000000);
  assertThat(PerfMetrics.taskValue(metrics.sources(actor,"2026-11",List.of()),"auto:collectionsAmount",102L)).isEqualTo(-200000);
  // 归属裁决仍能覆盖原收款以及关联退款，不改变现有申诉规则。
  var adjusted=metrics.sources(actor,"2026-11",List.of(new PerfMetrics.Adjustment("fin-receipt:1",101L,false)));
  assertThat(PerfMetrics.taskValue(adjusted,"auto:collectionsAmount",101L)).isEqualTo(-200000);
  assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt",Long.class)).isEqualTo(1);
  jdbc.update("UPDATE fr_customer SET company_id=? WHERE id=20",org+999);
  assertThat(PerfMetrics.taskValue(metrics.sources(actor,"2026-10",List.of()),"auto:collectionsAmount",102L)).isZero();
 }
 @Test @org.springframework.transaction.annotation.Transactional
 void operatingReimbursementsUseExactlyOneEligibleOriginalAndKeepUnknownTermsSeparate() {
  createTables();
  // The production payment id is a globally unique bigint. Match the real constraint in the fixture.
  jdbc.execute("ALTER TABLE fr_fin_payment ADD PRIMARY KEY (id)");
  jdbc.execute("SET LOCAL TIME ZONE 'UTC'");
  var boss=fixture.post(fixture.store().orgId(),"boss",null);
  long org=boss.orgId();
  jdbc.update("""
      INSERT INTO fr_fin_payable(id,company_id,total_cents,source_type,source_ref,business_date,due_date)
      SELECT id,?::bigint,amount,kind,reference,DATE '2026-10-01',due::date FROM (VALUES
        (1,777777,'reimbursement','101','2026-10-10'),
        (2,777777,'reimbursement','0101',NULL),(3,777777,'reimbursement','+101',NULL),
        (4,777777,'reimbursement','9223372036854775808',NULL),(5,777777,'reimbursement','102',NULL),
        (6,777777,'reimbursement','103',NULL),(7,10000,'manual',NULL,NULL),
        (8,8000,'manual',NULL,NULL),(9,777777,'reimbursement','104','2026-12-10'),
        (10,777777,'reimbursement','105',NULL),(11,777777,'reimbursement','106',NULL)
      ) x(id,amount,kind,reference,due)
      """,org);
  jdbc.update("INSERT INTO fr_fin_payable_terms VALUES(?,8,0,'2026-12-01',8000,NULL,'LEGACY')",org);
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,pending_link_cents,status,pay_date,funding_type,voided_at,deleted)
      SELECT id,?::bigint + other,payable,amount,pending,status,day::date,funding,void_at::timestamptz,removed FROM (VALUES
        (101,0,91,11000,NULL,'已核实','2026-10-02','EMPLOYEE',NULL,false),
        (102,1,92,11000,NULL,'已核实','2026-10-02','EMPLOYEE',NULL,false),
        (103,0,93,11000,NULL,'已作废','2026-10-02','EMPLOYEE','2026-10-31 16:00:00+00',false),
        (104,0,94,13000,NULL,'已核实','2026-11-01','EMPLOYEE',NULL,false),
        (105,0,95,11000,NULL,'已核实','2026-10-02','COMPANY',NULL,false),
        (106,0,96,11000,NULL,'已核实','2026-10-02','EMPLOYEE',NULL,true),
        (107,0,1,2100,NULL,'已核实','2026-10-06','COMPANY',NULL,false),
        (108,0,7,7000,1000,'已核实','2026-10-03','COMPANY',NULL,false),
        (109,0,7,5000,3000,'已核实','2026-10-07','COMPANY',NULL,false)
      ) x(id,other,payable,amount,pending,status,day,funding,void_at,removed)
      """,org);
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type,source_ref)
      VALUES(201,?,1000,'已登记','2026-10-05','manual','employee-recovery:1'),
            (202,?,550,'已登记','2026-10-05','manual','employee-recovery:3')
      """,org,org);
  jdbc.update("""
      INSERT INTO fr_fin_refund(id,company_id,receipt_id,payment_id,amount_cents,status,date,refund_direction,funding_type)
      VALUES (301,?,NULL,101,2000,'已核实','2026-10-03','expense','EMPLOYEE'),
             (302,?,201,NULL,120,'已核实','2026-10-05','client',NULL),
             (303,?,NULL,108,5000,'已核实','2026-10-07','expense','COMPANY'),
             (304,?,NULL,104,1600,'已核实','2026-11-01','expense','EMPLOYEE')
      """,org,org,org,org);
  // 11000-2000+(1000-120)-2100 for the only supported October reimbursement.
  // Ordinary payments cap each line before adding: min(6000,2000)+min(2000,5000).
  var october=operating.analytics(boss,"2026-10");
  var totals=(Map<?,?>)october.get("totals");
  var aging=(Map<?,?>)october.get("payableAging");
  assertThat(totals.get("payableOutstandingCents")).isEqualTo(13780L);
  assertThat(totals.get("payableHistoryUnverifiedCount")).isEqualTo(1L);
  assertThat(totals.get("coverage")).isNull();
  assertThat(aging.get("d1_30")).isEqualTo(7780L);
  assertThat(aging.get("undated")).isEqualTo(6000L);
  var november=operating.analytics(boss,"2026-11");
  assertThat(((Map<?,?>)november.get("totals")).get("payableOutstandingCents")).isEqualTo(25180L);
  assertThat(((Map<?,?>)november.get("payableAging")).get("notDue")).isEqualTo(11400L);
  var december=operating.analytics(boss,"2026-12");
  assertThat(((Map<?,?>)december.get("totals")).get("payableOutstandingCents")).isEqualTo(33180L);
  assertThat(((Map<?,?>)december.get("totals")).get("payableHistoryUnverifiedCount")).isNull();
  assertThat(JsonUtils.toJsonString(operating.analytics(boss,"2026-10"))).isEqualTo(JsonUtils.toJsonString(october));
 }


 @Test @org.springframework.transaction.annotation.Transactional
 void ownerAndDatedPayablesDeductOnlyEffectiveRecoveryRefundsByTheirOwnDate() throws Exception {
  createHomeCommissionTables();
  var actor=fixture.post(fixture.store().orgId(),"boss",null);long org=actor.orgId();
  jdbc.update("""
      INSERT INTO fr_fin_payable(id,company_id,total_cents,source_type,source_ref,business_date,recipient)
      VALUES(2,?,240000,'reimbursement','11','2026-11-01','原经办人')
      """,org);
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,status,pay_date,funding_type,operator_user_id)
      VALUES(11,?,1,240000,'已核实','2026-11-01','EMPLOYEE',?),(12,?,2,240000,'已核实','2026-11-02','COMPANY',?)
      """,org,actor.userId(),org,actor.userId());
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type,source_ref)
      VALUES(21,?,50000,'已登记','2026-11-04','manual','employee-recovery:2')
      """,org);
  jdbc.update("""
      INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction)
      VALUES(31,?,21,10000,'已核实','2026-12-01','client'),(32,?,21,9999,'已作废','2026-11-05','client')
      """,org,org);
  var home=new HomeMetricsService(jdbc);
  assertThat(home.detail(actor,"owner","2026-12","payable",1)).containsEntry("centsExact","40000");
  var analytics=new PerfOperatingService(null,null,null,jdbc);
  assertThat(((Map<?,?>)analytics.analytics(actor,"2026-11").get("totals")).get("payableOutstandingCents")).isEqualTo(50000L);
  assertThat(((Map<?,?>)analytics.analytics(actor,"2026-12").get("totals")).get("payableOutstandingCents")).isEqualTo(40000L);
  jdbc.update("UPDATE fr_fin_refund SET status='已作废' WHERE id=31");
  assertThat(home.detail(actor,"owner","2026-12","payable",1)).containsEntry("centsExact","50000");
  // 历史异常：垫付及报销已作废，但派生报销单未同步作废。保留归还凭证，不产生孤立待付。
  jdbc.update("UPDATE fr_fin_payment SET status='已作废' WHERE company_id=? AND id IN (11,12)",org);
  assertThat(home.detail(actor,"owner","2026-12","payable",1)).containsEntry("centsExact","0");
  assertThat(((Map<?,?>)analytics.analytics(actor,"2026-12").get("totals")).get("payableOutstandingCents")).isEqualTo(0L);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void bossCashDebtAndAgingUseTheSameEffectiveFacts(){
  // 事务回滚时清理临时表，避免不同测试的跨域表结构相互影响。
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);long org=actor.orgId(),id=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
  jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type,name,registrar_user_id) VALUES(?,?,1000000,'已登记','2026-11-10','business','业主款',?)",id,org,actor.userId());
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,status,signed_date) VALUES(?,?,'SIGNED','2026-11-01')",id,org);
  jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,amount_cents) VALUES(?,?,?,900000),(?,?,?,100000)",id,org,id,id+1,org,id);
  jdbc.update("INSERT INTO fr_sale_stage_receipt(company_id,contract_id,stage_id,receipt_id,amount_cents) VALUES(?,?,?,?,1000000)",org,id,id,id);
  jdbc.update("INSERT INTO fr_fin_payable(id,company_id,total_cents,source_type,source_ref,business_date,recipient) VALUES(?,?,240000,'design','123:1:FULL','2026-11-10','平台'),(?,?,240000,'reimbursement',?,'2026-11-10','业务员')",id,org,id+1,org,String.valueOf(id));
  jdbc.update("INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,status,pay_date,funding_type,operator_user_id) VALUES(?,?,?,240000,'已核实','2026-11-10','EMPLOYEE',?),(?,?,?,100000,'已核实','2026-11-11','COMPANY',?)",id,org,id,actor.userId(),id+1,org,id+1,actor.userId());
  var report=new PerfOperatingService(null,null,null,jdbc).analytics(actor,"2026-11");
  var totals=(Map<?,?>)report.get("totals");
  assertThat(((Number)totals.get("receivableCents")).longValue()).isEqualTo(100000);
  assertThat(((Number)totals.get("payableOutstandingCents")).longValue()).isEqualTo(140000);
  var trend=(List<Map<String,Object>>)report.get("trend");
  assertThat(((Number)trend.get(trend.size()-1).get("paidCents")).longValue()).isEqualTo(100000);
  assertThat(((Number)((Map<?,?>)report.get("receivableAging")).get("undated")).longValue()).isEqualTo(100000);
  assertThat(((Number)((Map<?,?>)report.get("payableAging")).get("undated")).longValue()).isEqualTo(140000);
 }
 @Test @org.springframework.transaction.annotation.Transactional
 void payableTermsUseTheReportCutoffAndFlagUnrecoverableHistory() {
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);
  long company=actor.orgId();
  jdbc.update("""
      INSERT INTO fr_fin_payable(id,company_id,total_cents,source_type,business_date,due_date)
      VALUES(1,?,150000,'manual','2026-11-24','2026-12-15'),(2,?,20000,'manual','2026-11-24',NULL)
      """,company,company);
  jdbc.update("""
      INSERT INTO fr_fin_payable_terms VALUES
      (?,1,0,'2026-11-24',100000,'2026-11-25','ORIGINAL'),
      (?,1,1,'2026-12-05',150000,'2026-12-15','ADJUST'),
      (?,2,0,'2026-12-05',20000,NULL,'LEGACY')
      """,company,company,company);
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,status,pay_date,funding_type,operator_user_id)
      VALUES(1,?,1,30000,'已核实','2026-11-26','COMPANY',?)
      """,company,actor.userId());
  var service=new PerfOperatingService(null,null,null,jdbc);
  var november=service.analytics(actor,"2026-11");
  var nov=(Map<?,?>)november.get("totals");
  assertThat(nov.get("payableOutstandingCents")).isEqualTo(70000L);
  assertThat(nov.get("payableHistoryUnverifiedCount")).isEqualTo(1L);
  assertThat(nov.get("coverage")).isNull();
  assertThat(((Map<?,?>)november.get("payableAging")).get("d1_30")).isEqualTo(70000L);
  var dec=(Map<?,?>)service.analytics(actor,"2026-12").get("totals");
  assertThat(dec.get("payableOutstandingCents")).isEqualTo(140000L);
  assertThat(dec.get("payableHistoryUnverifiedCount")).isNull();
  jdbc.update("INSERT INTO fr_fin_payable_terms VALUES (?,1,2,'2026-11-24',110000,'2026-12-15','CORRECT')",company);
  var revised=service.analytics(actor,"2026-11");
  assertThat(((Map<?,?>)revised.get("totals")).get("payableOutstandingCents")).isEqualTo(80000L);
  assertThat(((Map<?,?>)revised.get("payableAging")).get("notDue")).isEqualTo(80000L);
  assertThat(service.analytics(actor,"2026-12").get("totals")).isEqualTo(dec);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void fullyVoidedMovementNeverReopensThePayableInTheOperatingReport(){
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);long org=actor.orgId();
  jdbc.update("INSERT INTO fr_fin_payable(id,company_id,total_cents,source_type,source_ref,business_date,status,update_time) "
      +"VALUES(1,?,980000,'manual','fund-movement:11','2026-10-20','已作废','2026-11-02T00:30:00+08')",org);
  jdbc.update("INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,status,pay_date,funding_type,voided_at) "
      +"VALUES(11,?,1,980000,'已作废','2026-10-20','COMPANY','2026-11-02T00:30:00+08')",org);
  var service=new PerfOperatingService(null,null,null,jdbc);
  for(String month:List.of("2026-10","2026-11")){
   var totals=(Map<?,?>)service.analytics(actor,month).get("totals");
   assertThat(((Number)totals.get("payableOutstandingCents")).longValue()).isZero();
  }
 }
 @Test @org.springframework.transaction.annotation.Transactional
 void legacyProjectsAndVersionedSaleTermsReconcileWithoutDoubleCounting(){
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);
  long org=actor.orgId(),contract=100,stage=101,tail=102,legacy=103,converted=104;
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,status,signed_date) VALUES(?,?,'SIGNED','2026-10-01')",contract,org);
  jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,amount_cents,due_date) VALUES(?,?,?,120000,'2026-12-20'),(?,?,?,20000,'2026-12-01')",stage,org,contract,tail,org,contract);
  jdbc.update("INSERT INTO fr_sale_stage_before_change VALUES(?,?,2,'2026-11-04',100000,'2026-10-10',false),(?,?,2,'2026-11-04',0,NULL,true)",org,stage,org,tail);
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,sale_contract_id) VALUES(?,?,NULL),(?,?,?)",legacy,org,converted,org,contract);
  jdbc.update("INSERT INTO fr_eng_collection_term VALUES(?,?,'START',50000,'2026-10-02 00:00:00+08'),(?,?,'START',100000,'2026-10-02 00:00:00+08')",org,legacy,org,converted);
  jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type) VALUES(1,?,25000,'已登记','2026-10-12','business'),(2,?,10000,'已登记','2026-10-14','engineering'),(3,?,20000,'已登记','2026-11-12','business')",org,org,org);
  jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,?,?,1,25000),(?,?,?,3,20000)",org,contract,stage,org,contract,stage);
  jdbc.update("INSERT INTO fr_eng_collection VALUES(?,?,'START',25000,1,'2026-10-12'),(?,?,'START',10000,2,'2026-10-14'),(?,?,'START',5000,NULL,'2026-10-16')",org,converted,org,legacy,org,legacy);
  jdbc.update("INSERT INTO fr_fin_refund(company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(?,2,2000,'已核实','2026-10-20','client')",org);

  var service=new PerfOperatingService(null,null,null,jdbc);
  var october=service.analytics(actor,"2026-10");
  var oldTotals=(Map<?,?>)october.get("totals");
  assertThat(oldTotals.get("receivableCents")).isEqualTo(112000L);
  assertThat(oldTotals.get("collectedCents")).isEqualTo(38000L);
  assertThat(oldTotals.get("collectionRate")).isEqualTo(38000d/150000);
  assertThat(((Map<?,?>)october.get("receivableAging")).get("d1_30")).isEqualTo(75000L);
  assertThat(((Map<?,?>)october.get("receivableAging")).get("undated")).isEqualTo(37000L);

  var november=service.analytics(actor,"2026-11");
  var newTotals=(Map<?,?>)november.get("totals");
  assertThat(newTotals.get("receivableCents")).isEqualTo(132000L);
  assertThat(newTotals.get("collectedCents")).isEqualTo(58000L);
  assertThat(newTotals.get("collectionRate")).isEqualTo(58000d/190000);
  assertThat(((Map<?,?>)november.get("receivableAging")).get("notDue")).isEqualTo(95000L);
  assertThat(service.analytics(actor,"2026-10").get("totals")).isEqualTo(oldTotals);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void signedCustomerContractReplacesUnboundProjectTermsOnlyFromItsSigningDate(){
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);
  long org=actor.orgId();
  jdbc.update("INSERT INTO fr_eng_project VALUES(101,?,NULL,1001),(102,?,NULL,1002)",org,org);
  jdbc.update("""
      INSERT INTO fr_eng_collection_term VALUES
      (?,101,'START',100000,'2026-10-02 00:00:00+08'),
      (?,102,'START',50000,'2026-10-02 00:00:00+08')
      """,org,org);
  jdbc.update("""
      INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date)
      VALUES(201,?,1001,'SIGNED','2026-11-03'),(202,?,1002,'SIGNED','2026-10-01')
      """,org,org+1);
  jdbc.update("""
      INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,amount_cents,due_date)
      VALUES(301,?,201,120000,'2026-12-20'),(302,?,202,440000,'2026-12-20')
      """,org,org+1);

  var service=new PerfOperatingService(null,null,null,jdbc);
  var october=service.analytics(actor,"2026-10");
  assertThat(((Map<?,?>)october.get("totals")).get("receivableCents")).isEqualTo(150000L);
  var november=service.analytics(actor,"2026-11");
  var totals=(Map<?,?>)november.get("totals");
  assertThat(totals.get("receivableCents")).isEqualTo(170000L);
  assertThat(totals.get("collectedCents")).isEqualTo(0L);
  assertThat(((Map<?,?>)november.get("receivableAging")).get("notDue")).isEqualTo(120000L);
  assertThat(((Map<?,?>)november.get("receivableAging")).get("undated")).isEqualTo(50000L);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void laterVoidKeepsPriorMonthTermsAndDoesNotReviveTheEngineeringCopy(){
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);
  long org=actor.orgId();
  jdbc.update("""
      INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date)
      VALUES(201,?,1001,'VOIDED','2026-10-01'),(202,?,1002,'VOIDED','2026-10-02')
      """,org,org);
  jdbc.update("""
      INSERT INTO pf_command_event(domain,aggregate_type,aggregate_id,org_id,revision,command,occurred_at)
      VALUES ('franchise','fr-sale-contract',201,?,2,'sale-contract-sign','2026-10-01 10:00:00+08'),
      ('franchise','fr-sale-contract',201,?,4,'sale-contract-void','2026-11-01 00:01:00+08'),
      ('franchise','fr-sale-contract',202,?,2,'sale-contract-void','2026-11-01 00:01:00+08')
      """,org,org,org);
  jdbc.update("""
      INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,amount_cents,deleted)
      VALUES(301,?,201,120000,true),(302,?,202,440000,true),(303,?,201,90000,true)
      """,org,org,org);
  jdbc.update("""
      INSERT INTO fr_sale_stage_before_change VALUES
      (?,301,3,'2026-11-01',100000,NULL,false),(?,303,3,'2026-11-01',0,NULL,true)
      """,org,org);
  jdbc.update("INSERT INTO fr_eng_project VALUES(101,?,201,1001)",org);
  jdbc.update("INSERT INTO fr_eng_collection_term VALUES(?,101,'START',50000,'2026-10-02 00:00:00+08')",org);
  var service=new PerfOperatingService(null,null,null,jdbc);
  assertThat(((Map<?,?>)service.analytics(actor,"2026-10").get("totals")).get("receivableCents")).isEqualTo(100000L);
  assertThat(((Map<?,?>)service.analytics(actor,"2026-11").get("totals")).get("receivableCents")).isEqualTo(0L);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void homeMoneySummaryPreservesExactOverdueCentsSeparatelyFromTotal(){
  createHomeCommissionTables();
  var boss=fixture.post(fixture.store().orgId(),"boss",null);
  long org=boss.orgId();
  jdbc.update("""
      INSERT INTO fr_customer(id,company_id,name) VALUES(1,?,'账龄验收客户'),(2,?,'其他门店')
      """,org,org+1);
  jdbc.update("""
      INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES
      (11,?,1,'SIGNED','2026-01-01'),(12,?,2,'SIGNED','2026-01-01')
      """,org,org+1);
  jdbc.update("""
      INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,customer_id,stage,amount_cents,due_date) VALUES
      (21,?,11,1,'SIGN_AFTER',9007199254740993,'2026-01-02'),
      (22,?,11,1,'BASE_DONE',101,(now() AT TIME ZONE 'Asia/Shanghai')::date),
      (23,?,12,2,'SIGN_AFTER',999,'2026-01-02')
      """,org,org,org+1);
  var home=new HomeMetricsService(jdbc);
  var due=home.detail(boss,"owner","2026-11","dueReceipt",1);
  assertThat(due).containsEntry("centsExact","9007199254741094").containsEntry("overdueCentsExact","9007199254740993");
  assertThat(((Number)due.get("overdue_count")).longValue()).isEqualTo(1L);
  assertThat(((Number)due.get("total")).longValue()).isEqualTo(2L);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void homeUsesTheOriginalReceiptEffectiveProjectContractAndShanghaiDate() throws Exception {
  createHomeCommissionTables();
  jdbc.execute("SET LOCAL TIME ZONE 'UTC'");
  var store=fixture.store();
  var boss=fixture.post(store.orgId(),"boss",null);
  long org=boss.orgId(); var home=new HomeMetricsService(jdbc);
  jdbc.update("INSERT INTO fr_customer VALUES(1,?,'客户','', '2026-10-31 16:00:01+00')",org);
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES(10,?,1,'SIGNED','2026-10-30'),(20,?,1,'SIGNED','2026-10-31')",org,org);
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,sale_contract_id,customer_id,name) VALUES(11,?,NULL,1,'旧项目'),(12,?,10,1,'已绑定')",org,org);
  jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,customer_id,contract_id,amount_cents,due_date,stage) VALUES(31,?,1,10,850,'2020-01-01','CAP_DONE'),(32,?,1,20,500,'2020-01-01','tail')",org,org);
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,customer_id,project_id,amount_cents,status,received_date,source_type,source_ref)
      VALUES(41,?,1,11,300,'已登记','2026-11-01','business','sale:20'),(42,?,NULL,11,200,'已登记','2026-11-01','manual','employee-recovery:7'),
       (43,?,NULL,11,150,'已登记','2026-11-01','manual',NULL)
      """,org,org,org);
  jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(51,?,41,40,'已核实','2026-11-02','client'),(52,?,42,50,'已核实','2026-11-02','client'),(53,?,43,30,'已核实','2026-11-02','client')",org,org,org);
  jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,20,32,41,200)",org);
  for(String role:List.of("owner","business")){
   var net=home.detail(boss,role,"2026-11","customerNet",1);
   assertThat(((Number)net.get("cents")).longValue()).isEqualTo(160L);
   assertThat((List<Map<String,Object>>)net.get("rows")).extracting(row -> row.get("id")).containsExactlyInAnyOrder("41","51");
  }
  var dues=(List<Map<String,Object>>)home.detail(boss,"owner","2026-11","projectDue",1).get("rows");
  assertThat(dues).extracting(r->r.get("stage_code"),r->r.get("amount")).containsExactly(tuple("CAP_DONE",850L));
  var unlinked=(List<Map<String,Object>>)home.detail(boss,"owner","2026-11","projectDueReview",1).get("rows");
  assertThat(unlinked).singleElement().satisfies(row->assertThat(row).containsEntry("source_id","20")
      .containsEntry("amount",340L).containsEntry("project_id",null));
  var owner=fixture.post(store.orgId(),"owner",null);
  assertThat(home.detail(owner,"owner","2026-11","projectDueReview",1)).containsEntry("centsExact","340");
  for (var reader:List.of(boss,owner)) {
   assertThat(home.financialRecord(reader,"owner","2026-11","projectDueReview","receivable",32))
       .containsEntry("amount",340L).containsEntry("original_cents",500L);
  }
  assertEngineeringHomeOmitsCompanyContractReview(home,store.orgId(),store.engineeringTeam());
  var customers=(List<Map<String,Object>>)home.detail(boss,"owner","2026-11","newCustomers",1).get("rows");
  assertThat(customers).extracting(r->r.get("date")).containsExactly("2026-11-01");
  var cashNet=home.detail(boss,"owner","2026-11","net",1);
  assertThat(((Number)cashNet.get("cents")).longValue()).isEqualTo(530L);
  var operating=new PerfOperatingService(null,null,null,jdbc).analytics(boss,"2026-11");
  var trend=(List<Map<String,Object>>)operating.get("trend");
  assertThat(trend).filteredOn(row -> "2026-11".equals(row.get("period")))
      .extracting(row -> row.get("netCents")).containsExactly(530L);
 }

 private void assertEngineeringHomeOmitsCompanyContractReview(HomeMetricsService home,long companyId,long teamId) throws Exception {
  jdbc.execute("ALTER TABLE fr_eng_project ADD customer_name text, ADD create_time timestamptz DEFAULT now(), ADD status text, ADD manager_user_id bigint, ADD assigned_engineer_user_id bigint");
  jdbc.execute("ALTER TABLE fr_eng_plan_node ADD name text");
  jdbc.execute("CREATE TEMP TABLE fr_eng_closure(project_id bigint,company_id bigint,delivered_at date)");
  createHomeMaterialQueueTables();
  jdbc.execute("CREATE TEMP TABLE fr_eng_rectification_event(id bigint,issue_id bigint,actor_id bigint,action text,create_time timestamptz DEFAULT now())");
  jdbc.execute("CREATE TEMP TABLE fr_eng_rectification(id bigint,company_id bigint,project_id bigint,title text,state text,owner_user_id bigint,due_date date)");
  currentPost.use(fixture.post(companyId,"engineer",teamId));
  var controller=new cn.iocoder.yudao.module.franchise.performance.controller.admin.HomeMetricsController(currentPost,home);
  var http=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(controller).build();
  String params="?role=engineering&period=2026-11";
  var root=http.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/franchise/home"+params))
      .andReturn().getResponse();
  assertThat(root.getStatus()).isEqualTo(200);
  var metrics=new com.fasterxml.jackson.databind.ObjectMapper().readTree(root.getContentAsByteArray()).path("data").path("metrics");
  assertThat(metrics.has("projectDue")).isTrue();
  assertThat(metrics.has("projectDueReview")).isFalse();
  String key="/franchise/home/metrics/projectDueReview";
  assertThatThrownBy(()->http.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(key+params)))
      .hasRootCauseInstanceOf(ServiceException.class);
  assertThatThrownBy(()->http.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
      key+"/record"+params+"&type=receivable&id=32"))).hasRootCauseInstanceOf(ServiceException.class);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void channelJourneyUsesOneOriginLeadAndTheDatesOfItsRealBusinessEvents() throws Exception {
  createHomeTables();
  var boss=fixture.post(fixture.store().orgId(),"boss",null);
  long companyId=boss.orgId();
  jdbc.execute("ALTER TABLE fr_customer ADD origin_lead_id bigint");
  jdbc.execute("CREATE TEMP TABLE fr_lead(id bigint,company_id bigint,name text,source text,status text,customer_id bigint,create_time timestamptz,conversion text,note text)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow(id bigint,company_id bigint,tenant_id bigint,customer_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow_step(workflow_id bigint,company_id bigint,tenant_id bigint,step_code text,occurred_on date,status text DEFAULT 'COMPLETED',note text DEFAULT '店面接待')");
  jdbc.execute("CREATE TEMP TABLE fr_customer_follow(id bigint,company_id bigint,customer_id bigint,contact_kind text,occurred_on date,note text DEFAULT '历史接待')");
  jdbc.update("INSERT INTO fr_customer VALUES (1,?,'匿名客户','','2026-10-26 10:00+08',101)",companyId);
  jdbc.update("""
      INSERT INTO fr_lead VALUES
      (101,?,'首条来源','朋友介绍','CONVERTED',1,'2026-10-26 10:00+08'),
      (102,?,'重复链接','内容平台','CONVERTED',1,'2026-11-03 10:00+08'),
      (103,?,'未关联','门店','LINK_REQUIRED',NULL,'2026-11-02 10:00+08'),
      (104,?,'隔离线索','异公司','CONVERTED',1,'2026-11-02 10:00+08')
      """,companyId,companyId,companyId,companyId+10000);
  jdbc.update("INSERT INTO fr_customer_workflow VALUES(10,?,1,1)",companyId);
  jdbc.update("INSERT INTO fr_customer_workflow_step VALUES(10,?,1,'INTRODUCTION','2026-11-04')",companyId);
  jdbc.update("INSERT INTO fr_customer_follow VALUES(11,?,1,'VISIT','2026-11-04'),(12,?,1,'VISIT','2026-11-07')",companyId,companyId);
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES(20,?,1,'SIGNED','2026-11-05')",companyId);
  jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,customer_id,amount_cents) VALUES(21,?,20,1,100000)",companyId);
  jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,20,21,41,40000)",companyId);
  jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,name) VALUES(41,?,40000,'已登记','2026-11-06','合同实收')",companyId);
  jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(51,?,41,5000,'已核实','2026-12-02','client')",companyId);
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,sale_contract_id,customer_id,name) VALUES(80,?,NULL,1,'旧工程')",companyId);
  jdbc.update("INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents) VALUES(? ,80,'START',25000)",companyId);
  jdbc.update("INSERT INTO fr_eng_collection(company_id,project_id,stage,amount_cents,receipt_id,occurred_at) VALUES(?,80,'START',12000,42,'2026-11-12')",companyId);
  jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,name,source_type) VALUES(42,?,12000,'已登记','2026-11-12','旧工程实收','engineering')",companyId);
  jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(52,?,42,1000,'已核实','2026-12-03','client')",companyId);
  var service=new PerfChannelJourneyService(jdbc);
  var november=service.journey(boss,"2026-11",1,30);
  assertThat(november).containsEntry("total",7L);
  assertThat((List<Map<String,Object>>)november.get("list")).filteredOn(row->!row.get("type").equals("LEAD"))
      .hasSize(5).allSatisfy(row->assertThat(row).containsEntry("leadId","101").containsEntry("channel","朋友介绍")
          .containsEntry("crossMonth",true));
  assertThat((List<Map<String,Object>>)november.get("list")).filteredOn(row->row.get("type").equals("LEAD"))
      .extracting(row->row.get("linkState")).containsExactly("DUPLICATE","UNLINKED");
  assertThat((List<Map<String,Object>>)service.journey(boss,"2026-12",1,30).get("list"))
      .hasSize(2).allSatisfy(row->assertThat(row).containsEntry("type","REFUND").containsEntry("leadId","101"))
      .extracting(row->row.get("receiptId"),row->row.get("netReceiptCents")).containsExactly(tuple("42","-1000"),tuple("41","-5000"));
  currentPost.use(boss);
  var controller=new cn.iocoder.yudao.module.franchise.performance.controller.admin.PerfDashboardController();
  org.springframework.test.util.ReflectionTestUtils.setField(controller,"currentPost",currentPost);
  org.springframework.test.util.ReflectionTestUtils.setField(controller,"channels",service);
  var http=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(controller).build();
  var mapper=new com.fasterxml.jackson.databind.ObjectMapper();
  var exchanges=new java.util.ArrayList<Map<String,Object>>();
  for(String period:List.of("2026-11","2026-12")) {
   String path="/franchise/performance/dashboard/channel-journey?period="+period+"&pageNo=1&pageSize=30";
   var response=http.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(path)).andReturn().getResponse();
   var body=mapper.readTree(response.getContentAsByteArray());
   assertThat(response.getStatus()).isEqualTo(200);
   assertThat(body.path("data").path("total").asInt()).isEqualTo("2026-11".equals(period)?7:2);
   exchanges.add(Map.of("method","GET","path",path,"status",response.getStatus(),"body",body));
  }
  for(var reader:List.of(boss,fixture.post(companyId,"owner",null))) {
   currentPost.use(reader);
   for(String original:List.of("introduction:10","visit:12","lead:102")) {
    var key=original.split(":");
    String uri="/franchise/performance/dashboard/channel-journey/record?period=2026-11&sourceType="+key[0]+"&sourceId="+key[1];
    var response=http.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(uri)).andReturn().getResponse();
    var body=mapper.readTree(response.getContentAsByteArray());
    assertThat(response.getStatus()).isEqualTo(200);
    assertThat(body.path("data").path("row").path("sourceId").asText()).isEqualTo(key[1]);
    assertThat(body.path("data").path("fact").isObject()).isTrue();
    exchanges.add(Map.of("method","GET","path",uri,"role",reader.roleCode(),"status",response.getStatus(),"body",body));
   }
  }
  assertThatThrownBy(()->service.record(boss,"2026-11","visit",11)).isInstanceOf(RuntimeException.class);
  String path=System.getProperty("ledger.fixture.channelPath");
  if(path!=null) java.nio.file.Files.writeString(java.nio.file.Path.of(path),mapper.writerWithDefaultPrettyPrinter()
      .writeValueAsString(Map.of("backendSha",System.getProperty("ledger.fixture.backendSha","working-tree"),"role","boss","http",exchanges)));
 }


 @Test @org.springframework.transaction.annotation.Transactional
 void originalAgreementBalancesUseVerifiedSubtotalsAndDistinctScopedReviewTerms() throws Exception {
  createHomeTables(true);
  var store=fixture.store();
  long org=store.orgId();
  var boss=fixture.post(org,"boss",null);
  var accountant=fixture.post(org,"finance",null);
  var engineer=fixture.post(org,"engineer",store.engineeringTeam());
  var home=new HomeMetricsService(jdbc);
  jdbc.execute("ALTER TABLE fr_eng_project ADD manager_user_id bigint, ADD assigned_engineer_user_id bigint");
  jdbc.update("""
      INSERT INTO fr_eng_project(id,company_id,customer_id,name,manager_user_id) VALUES
      (101,?,1001,'甲',?),(102,?,1002,'乙',?),(103,?,1003,'他司',?)
      """,org,engineer.userId(),org,engineer.userId()+1,org+1,engineer.userId());
  jdbc.update("""
      INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents,create_time)
      VALUES (31,?,101,'START',100000,'2026-11-01'),(32,?,102,'START',20000,'2026-11-01'),
             (33,?,102,'TOPPING',25000,'2026-11-01'),(34,?,103,'START',45000,'2026-11-01')
      """,org,org,org,org+1);
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,customer_id,project_id,amount_cents,status,received_date)
      VALUES (41,?,1001,101,70000,'已登记','2026-11-10'),(42,?,1002,102,8000,'已登记','2026-11-10')
      """,org,org);
  jdbc.update("""
      INSERT INTO fr_eng_collection(company_id,project_id,stage,amount_cents,receipt_id,occurred_at)
      VALUES(?,101,'START',50000,41,'2026-11-10'),(?,102,'START',8000,42,'2026-11-10'),
            (?,102,'TOPPING',8000,42,'2026-11-11'),(?,102,'TOPPING',1000,999,'2026-11-12')
      """,org,org,org,org);
  jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(51,?,41,10000,'已核实','2026-11-12','client')",org);
  jdbc.update("""
      INSERT INTO fr_eng_plan_node(id,company_id,project_id,milestone,node_index,start_date)
      VALUES (1,?,101,'START',1,'2026-11-01'),(2,?,102,'START',1,'2026-11-01')
      """,org,org);
  var compatible=home.detail(boss,"owner","2026-11","receivable",1);
  assertThat(compatible).containsEntry("centsExact","69000").containsEntry("total",3L)
      .doesNotContainKeys("receivableView","verifiedCentsExact","agreementReviewCount");
  for(String role:List.of("owner","finance")) {
   var actor="owner".equals(role)?boss:accountant;
   for(String key:List.of("receivable","undatedReceipt")) {
    var result=home.detail(actor,role,"2026-11",key,1,true);
    assertThat(result).containsEntry("total",1L).containsEntry("verifiedCentsExact","60000")
        .containsEntry("hasVerifiedTerms",true).containsEntry("agreementReviewCount",2L)
        .containsEntry("receivableView","verified-v1").doesNotContainKeys("cents","centsExact");
    assertThat((List<Map<String,Object>>)result.get("rows")).singleElement().satisfies(row->assertThat(row)
        .containsEntry("project_id","101").containsEntry("stage_id",null)
        .containsEntry("agreement_term_id","31").containsEntry("amount",60000L));
   }
   assertThat(home.detail(actor,role,"2026-11","dueReceipt",1,true)).containsEntry("centsExact","0")
       .containsEntry("overdueCentsExact","0").doesNotContainKey("agreementReviewCount");
  }
  var report=operating.analytics(boss,"2026-11");
  var totals=(Map<String,Object>)report.get("totals");
  assertThat(totals).containsEntry("verifiedReceivableCents",60000L).containsEntry("verifiedCollectedCents",40000L)
      .containsEntry("agreementReviewCount",2L).containsEntry("hasVerifiedTerms",true)
      .doesNotContainKeys("receivableCents","collectedCents");
  assertThat(totals.get("collectionRate")).isNull();
  assertThat(report).doesNotContainKey("receivableAging");
  assertThat((Map<String,Object>)report.get("verifiedReceivableAging")).containsEntry("undated",60000L);
  // Gross company cash is still the two actual original receipts, not the sum of verified allocations.
  assertThat(((List<Map<String,Object>>)report.get("trend")).get(5)).containsEntry("incomeCents",78000L);
  var snapshots=operating.snapshot(boss,"2026-11","原单分摊","agreement-original");
  String original=(String)((List<Map<String,Object>>)snapshots.get("snapshots")).get(0).get("report");
  var archived=JsonUtils.parseObject(original,Map.class);
  assertThat(((Number)((Map<?,?>)archived.get("totals")).get("verifiedReceivableCents")).longValue()).isEqualTo(60000);
  assertThat(archived.get("sourceSignature")).isEqualTo(report.get("sourceSignature"));
  jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(52,?,41,50000,'已核实','2026-12-01','client')",org);
  assertThat((Map<String,Object>)operating.analytics(boss,"2026-12").get("totals"))
      .containsEntry("verifiedReceivableCents",100000L).containsEntry("verifiedCollectedCents",0L);
  assertThat(operating.analytics(boss,"2026-11")).isEqualTo(report);
  jdbc.update("DELETE FROM fr_fin_refund WHERE id=52 AND company_id=?",org);
  var fixturePath=System.getProperty("ledger.fixture.a03Path");
  if(fixturePath!=null)java.nio.file.Files.writeString(java.nio.file.Path.of(fixturePath),
      JsonUtils.toJsonString(Map.of("analytics",report,"snapshot",archived)));
  var due=home.detail(boss,"owner","2026-11","projectDue",1,true);
  assertThat(due).containsEntry("total",1L)
      .containsEntry("verifiedCentsExact","60000").containsEntry("agreementReviewCount",1L);
  assertThat((List<Map<String,Object>>)due.get("rows")).singleElement().satisfies(row->assertThat(row)
      .containsEntry("stage_id",null).containsEntry("stage_code","START").containsEntry("agreement_term_id","31"));
  assertThat(home.detail(engineer,"engineering","2026-11","projectDue",1,true))
      .containsEntry("centsExact","60000").doesNotContainKey("agreementReviewCount");
  jdbc.update("UPDATE fr_eng_collection_term SET amount_cents=40000 WHERE id=31");
  assertThat(home.detail(boss,"owner","2026-11","receivable",1,true)).containsEntry("verifiedCentsExact","0")
      .containsEntry("total",0L).containsEntry("hasVerifiedTerms",true).containsEntry("agreementReviewCount",2L);
  assertThat((Map<String,Object>)operating.analytics(boss,"2026-11").get("totals")).containsEntry("verifiedReceivableCents",0L);
  jdbc.update("UPDATE fr_fin_receipt SET project_id=102 WHERE id=41");
  var unknown=operating.analytics(boss,"2026-11");
  assertThat((Map<String,Object>)unknown.get("totals")).containsEntry("hasVerifiedTerms",false)
      .containsEntry("agreementReviewCount",3L).doesNotContainKeys("verifiedReceivableCents","receivableCents","verifiedCollectedCents");
  assertThat(unknown).doesNotContainKeys("receivableAging","verifiedReceivableAging");
  var revised=operating.snapshot(boss,"2026-11","核实原单","agreement-revised");
  assertThat((List<Map<String,Object>>)revised.get("snapshots")).hasSize(2)
      .anySatisfy(row->assertThat(row).containsEntry("report",original));

  assertThat(home.detail(boss,"owner","2026-11","receivable",1,true)).containsEntry("hasVerifiedTerms",false)
      .containsEntry("agreementReviewCount",3L).doesNotContainKeys("cents","centsExact","verifiedCentsExact");
  assertThat(home.detail(engineer,"engineering","2026-11","projectDue",1,true))
      .containsEntry("agreementReviewCount",1L).doesNotContainKeys("cents","centsExact","verifiedCentsExact");
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void ownerReceivableIncludesLegacyEngineeringTermsAndSwitchesToSignedContractWithoutDoubleCounting() {
  createHomeTables();
  var boss=fixture.post(fixture.store().orgId(),"boss",null);
  long org=boss.orgId();
  jdbc.update("INSERT INTO fr_customer VALUES(1001,?,'旧客户','', '2026-10-01 00:00:00+08'),(1002,?,'转签客户','', '2026-10-01 00:00:00+08'),(1003,?,'已签后作废客户','', '2026-10-01 00:00:00+08')",org,org,org);
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,sale_contract_id,customer_id,name) VALUES(101,?,NULL,1001,'旧项目'),(102,?,NULL,1002,'转签项目'),(103,?,NULL,1003,'已签后作废项目')",org,org,org);
  jdbc.update("""
      INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents,create_time)
      VALUES(31,?,101,'START',100000,'2026-10-02 00:00:00+08'),
            (32,?,102,'START',100000,'2026-10-02 00:00:00+08'),
            (33,?,103,'START',200000,'2026-10-02 00:00:00+08')
      """,org,org,org);
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,customer_id,project_id,amount_cents,status,received_date,source_type,source_ref)
      VALUES(41,?,1001,101,25000,'已登记','2026-11-10','engineering','legacy:101'),
            (42,?,1002,102,30000,'已登记','2026-11-21','business','sale:201:SIGN_AFTER'),
            (43,?,1001,101,30000,'已登记','2099-12-31','engineering','legacy:101')
      """,org,org,org);
  jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(51,?,41,2000,'已核实','2026-11-12','client')",org);
  jdbc.update("""
      INSERT INTO fr_eng_collection(company_id,project_id,stage,amount_cents,receipt_id,occurred_at)
      VALUES(?,101,'START',25000,41,'2026-11-10'),(?,101,'START',5000,NULL,'2026-11-11'),
            (?,101,'START',30000,43,'2026-11-12')
      """,org,org,org);
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES(201,?,1002,'SIGNED','2026-11-03'),(203,?,1003,'VOIDED','2026-11-03')",org,org);
  jdbc.update("""
      INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,amount_cents,due_date,customer_id,stage,deleted)
      VALUES(301,?,201,120000,'2026-12-20',1002,'SIGN_AFTER',false),
            (303,?,203,200000,'2026-12-20',1003,'SIGN_AFTER',true)
      """,org,org);
  jdbc.update("INSERT INTO fr_sale_stage_receipt(company_id,contract_id,stage_id,receipt_id,amount_cents) VALUES(?,201,301,42,30000)",org);
  jdbc.update("INSERT INTO fr_eng_collection(company_id,project_id,stage,amount_cents,receipt_id,occurred_at) VALUES(?,102,'START',30000,42,'2026-11-21')",org);
  jdbc.update("""
      INSERT INTO pf_command_event(domain,aggregate_type,aggregate_id,org_id,revision,command,occurred_at)
      VALUES('franchise','fr-sale-contract',203,?,1,'sale-contract-sign','2026-11-03 10:00:00+08'),
            ('franchise','fr-sale-contract',203,?,2,'sale-contract-void','2026-11-15 10:00:00+08')
      """,org,org);

  var home=new HomeMetricsService(jdbc);
  var legacy=home.detail(boss,"owner","2026-11","receivable",1,true);
  assertThat(((Number)legacy.get("cents")).longValue()).isEqualTo(162000L);
  var rows=(List<Map<String,Object>>)legacy.get("rows");
  assertThat(rows).hasSize(2);
  assertThat(rows).anySatisfy(row -> assertThat(row)
      .containsEntry("source_type","project-receivable").containsEntry("stage_code","START")
      .containsEntry("stage_id",null).containsEntry("agreement_term_id","31").containsEntry("project_id","101"));
  assertThat(rows).anySatisfy(row -> assertThat(row)
      .containsEntry("source_type","receivable").containsEntry("stage_id","301")
      .containsEntry("project_id","102"));
  jdbc.update("UPDATE fr_sale_payment_stage SET due_date='2026-12-01' WHERE id=301");
  assertThat((List<Map<String,Object>>)home.detail(boss,"owner","2026-11","projectDue",1,true).get("rows"))
      .anySatisfy(row->assertThat(row).containsEntry("project_id","102").containsEntry("date_source","FINANCE_REGISTERED")
          .containsEntry("amount",90000L));
  var operating=new PerfOperatingService(null,null,null,jdbc).analytics(boss,"2026-11");
  assertThat(((Number)((Map<?,?>)operating.get("totals")).get("receivableCents")).longValue()).isEqualTo(162000L);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void rectificationMetricsAndTeamPendingUseTheOriginalAssignmentAndDeadline() {
  createHomeTables();
  var store=fixture.store();
  var boss=fixture.post(store.orgId(),"boss",null);
  var manager=fixture.post(store.orgId(),"project-manager",store.engineeringTeam());
  var assigned=fixture.post(store.orgId(),"engineer",store.engineeringTeam());
  long org=boss.orgId();
  jdbc.execute("ALTER TABLE fr_eng_project ADD manager_user_id bigint, ADD assigned_engineer_user_id bigint, ADD status text");
  jdbc.execute("ALTER TABLE fr_eng_plan_node ADD name text, ADD delay_owner_user_id bigint, ADD responsible_user_id bigint");
  jdbc.execute("CREATE TEMP TABLE fr_eng_rectification_event(id bigint,issue_id bigint,actor_id bigint,action text,create_time timestamptz DEFAULT now())");
  jdbc.execute("CREATE TEMP TABLE fr_eng_rectification(id bigint,company_id bigint,project_id bigint,title text,state text,owner_user_id bigint,due_date date,create_time timestamptz DEFAULT now())");
  jdbc.execute("CREATE TEMP TABLE fr_eng_supply_receipt(id bigint,company_id bigint,project_id bigint,supply_id bigint,quality text,quality_resolution jsonb,occurred_at date)");
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,manager_user_id,assigned_engineer_user_id,status) VALUES(11,?,'庭院',?,?,'IN_PROGRESS')",org,manager.userId(),assigned.userId());
  jdbc.update("""
      INSERT INTO fr_eng_rectification(id,company_id,project_id,title,state,owner_user_id,due_date) VALUES
      (51,?,11,'指派整改','REVIEW',?,'2026-12-01'), (52,?,11,'历史整改单','OPEN',NULL,NULL),
      (53,?,11,'已销项','CLOSED',?,NULL), (54,?,11,'跨公司','OPEN',?,NULL), (55,?,11,'人员已调走','OPEN',77,NULL)
      """,org,assigned.userId(),org,org,assigned.userId(),org+1,assigned.userId(),org);
  var home=new HomeMetricsService(jdbc);
  jdbc.update("INSERT INTO fr_eng_rectification_event(id,issue_id,actor_id,action) VALUES(1,51,?,'submit')",assigned.userId());
  var mine=(List<Map<String,Object>>)home.detail(assigned,"engineering","2026-11","rectifications",1).get("rows");
  assertThat(mine).isEmpty();
  assertThat((List<Map<String,Object>>)home.detail(manager,"engineering","2026-11","rectifications",1).get("rows")).filteredOn(r->"51".equals(r.get("id"))).singleElement().satisfies(r->assertThat(r).containsEntry("id","51").containsEntry("date","2026-12-01"));
  var unassigned=(List<Map<String,Object>>)home.detail(manager,"engineering","2026-11","rectifications",1).get("rows");
  assertThat(unassigned).extracting(r->r.get("id")).containsExactlyInAnyOrder("51","52","55");
  assertThat(unassigned).filteredOn(r->!"51".equals(r.get("id"))).allMatch(r->r.get("date")==null && r.get("subtitle").toString().contains("分派"));
  for(String view:List.of("owner","engineering")) {
   var orgRows=(List<Map<String,Object>>)home.detail(boss,view,"2026-11","rectifications",1).get("rows");
   assertThat(orgRows).extracting(r->r.get("id")).containsExactlyInAnyOrder("51","52","55");
  }
  var teams=new HomeTeamService(jdbc);
  var pending=(List<Map<String,Object>>)teams.records(boss,"engineering","2026-11",assigned.userId(),"pending",1).get("rows");
  assertThat(pending).isEmpty();
  var managerRows=(List<Map<String,Object>>)teams.records(boss,"engineering","2026-11",manager.userId(),"pending",1).get("rows");
  assertThat(managerRows).extracting(r->r.get("id")).containsExactlyInAnyOrder("51","52","55");
  assertThat(unassigned).anyMatch(r->"51".equals(r.get("id"))&&!r.get("subtitle").toString().contains("重新分派"));
  jdbc.update("UPDATE fr_eng_rectification SET owner_user_id=? WHERE id=51",manager.userId());
  var invalid=(List<Map<String,Object>>)home.detail(manager,"engineering","2026-11","rectifications",1).get("rows");
  assertThat(invalid).anyMatch(r->"51".equals(r.get("id"))&&r.get("subtitle").toString().contains("重新分派"));
  assertThat((List<?>)teams.records(boss,"engineering","2026-11",assigned.userId(),"pending",1).get("rows")).isEmpty();
  jdbc.update("UPDATE fr_eng_rectification SET owner_user_id=? WHERE id=51",assigned.userId());
  jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now(),revoked_by=? WHERE id=?",boss.userId(),assigned.postId());
  var reassigned=(List<Map<String,Object>>)home.detail(manager,"engineering","2026-11","rectifications",1).get("rows");
  assertThat(reassigned).anyMatch(r->"51".equals(r.get("id"))&&r.get("subtitle").toString().contains("重新分派"));
  jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now(),revoked_by=? WHERE id=?",boss.userId(),manager.postId());
  var unresolved=(List<Map<String,Object>>)home.detail(boss,"engineering","2026-11","rectifications",1).get("rows");
  assertThat(unresolved).hasSize(3).allMatch(r->r.get("subtitle").toString().contains("待组织分派"));
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void replanningKeepsOriginalOverdueNodesOnTheEngineeringAndOwnerWorkbenches() {
  createHomeTables();
  var store=fixture.store();
  var manager=fixture.post(store.orgId(),"engineer",store.engineeringTeam());
  var boss=fixture.post(store.orgId(),"boss",null);
  long org=manager.orgId();
  java.time.LocalDate today=java.time.LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
  String period=today.toString().substring(0,7);
  jdbc.execute("ALTER TABLE fr_eng_project ADD manager_user_id bigint, ADD assigned_engineer_user_id bigint, ADD customer_name text, ADD status text, ADD create_time timestamptz, ADD area numeric, ADD actual_start_at date");
  jdbc.execute("ALTER TABLE fr_eng_plan_node ADD name text, ADD delay_owner_user_id bigint, ADD responsible_user_id bigint");
  jdbc.execute("CREATE TEMP TABLE fr_eng_rectification_event(id bigint,issue_id bigint,actor_id bigint,action text,create_time timestamptz DEFAULT now())");
  jdbc.execute("CREATE TEMP TABLE fr_eng_rectification(id bigint,company_id bigint,project_id bigint,title text,state text,owner_user_id bigint,due_date date)");
  jdbc.execute("CREATE TEMP TABLE fr_eng_supply_receipt(id bigint,company_id bigint,project_id bigint,supply_id bigint,quality text,quality_resolution jsonb)");
  jdbc.execute("CREATE TEMP TABLE system_users(id bigint,nickname text)");
  jdbc.update("""
      INSERT INTO fr_eng_project(id,company_id,name,manager_user_id,status,create_time,actual_start_at) VALUES
      (11,?,'改排工程',?,'IN_PROGRESS',now()-interval '5 days',?),
      (12,?,'待开工工程',?,'PENDING_START',now(),NULL)
      """,org,manager.userId(),today.minusDays(4),org,manager.userId());
  jdbc.update("""
      INSERT INTO fr_eng_plan_node(id,company_id,project_id,name,status,baseline_end_date,end_date) VALUES
      (51,?,11,'现场节点','IN_PROGRESS',?,?),(52,?,11,'旧节点','PENDING',NULL,?),
      (53,?,11,'已完节点','DONE',?,?),(54,?,11,'其他门店','PENDING',?,?),(55,?,12,'未来节点','PENDING',?,?)
      """,org,today.minusDays(3),today.plusDays(2),org,today.minusDays(1),org,today.minusDays(2),today.minusDays(1),
      org+1,today.minusDays(2),today.minusDays(2),org,today.plusDays(4),today.plusDays(4));
  var home=new HomeMetricsService(jdbc);
  var overdue=(List<Map<String,Object>>)home.detail(manager,"engineering",period,"overdueNodes",1).get("rows");
  assertThat(overdue).extracting(r->r.get("id"),r->r.get("date")).containsExactlyInAnyOrder(
          tuple("51",today.minusDays(3).toString()),tuple("52",today.minusDays(1).toString()));
  var next=(List<Map<String,Object>>)home.detail(manager,"engineering",period,"nextNodes",1).get("rows");
  assertThat(next).extracting(r->r.get("id"),r->r.get("date")).contains(tuple("51",today.plusDays(2).toString()));
  jdbc.update("UPDATE fr_eng_plan_node SET status='DONE' WHERE id=52");
  var attention=(List<Map<String,Object>>)home.detail(boss,"owner",period,"attention",1).get("rows");
  assertThat(attention).extracting(r->r.get("id")).containsExactly("11");
  var team=new HomeTeamService(jdbc);
  var pending=(List<Map<String,Object>>)team.records(boss,"engineering",period,manager.userId(),"overdue",1).get("rows");
  assertThat(pending).extracting(r->r.get("id")).containsExactly("51");
  var focus=(List<Map<String,Object>>)team.focus(boss,"engineering",period,1).get("rows");
  assertThat(focus).extracting(r->r.get("id")).containsExactly("11","12");
  assertThat(focus.get(0)).containsEntry("actual_start_at",today.minusDays(4).toString());
  assertThat(focus.get(1)).containsEntry("actual_start_at",null);
  assertThat(focus.get(0).get("attention_reason")).isEqualTo(attention.get(0).get("subtitle"));
  assertThat(focus.get(1)).containsEntry("attention_reason","");
  var assigned=fixture.post(store.orgId(),"engineer",store.engineeringTeam());
  jdbc.update("UPDATE fr_eng_project SET assigned_engineer_user_id=? WHERE id=11",assigned.userId());
  jdbc.update("UPDATE fr_eng_plan_node SET delay_owner_user_id=? WHERE id=51",assigned.userId());
  assertThat((List<?>)team.records(boss,"engineering",period,assigned.userId(),"overdue",1).get("rows")).hasSize(1);
  jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now(),revoked_by=? WHERE id=?",boss.userId(),assigned.postId());
  assertThat((List<?>)team.records(boss,"engineering",period,assigned.userId(),"overdue",1).get("rows")).isEmpty();
  assertThat((List<?>)team.records(boss,"engineering",period,manager.userId(),"overdue",1).get("rows")).hasSize(1);
  jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now(),revoked_by=? WHERE id=?",boss.userId(),manager.postId());
  assertThat((List<?>)team.records(boss,"engineering",period,manager.userId(),"overdue",1).get("rows")).isEmpty();
  assertThat((List<?>)home.detail(boss,"owner",period,"overdueNodes",1).get("rows")).hasSize(1);
  jdbc.update("UPDATE fr_eng_plan_node SET status='DONE' WHERE id=51");
  assertThat((List<?>)home.detail(manager,"engineering",period,"overdueNodes",1).get("rows")).isEmpty();
 }


 @Test @org.springframework.transaction.annotation.Transactional
 void pausedCustomersDoNotInflateOwnerOrSalesFollowupAndResumeRestoresOriginalDueDate() {
  createHomeCommissionTables();
  var store=fixture.store();
  var boss=fixture.post(store.orgId(),"boss",null);
  var sales=fixture.post(store.orgId(),"sales",store.salesTeamA());
  long org=store.orgId(), member=sales.userId();
  var today=java.time.LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
  String period=java.time.YearMonth.from(today).toString();
  jdbc.execute("ALTER TABLE fr_customer ADD last_follow_at timestamptz, ADD next_visit_date date");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow(id bigint,company_id bigint,customer_id bigint,status text)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow_event(workflow_id bigint,company_id bigint,actor_user_id bigint,step_code text,action text,occurred_on date,revision bigserial)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow_step(workflow_id bigint,company_id bigint,step_code text,status text,occurred_on date)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_follow(customer_id bigint,company_id bigint,author_user_id bigint,contact_kind text,occurred_on date)");
  jdbc.execute("CREATE TEMP TABLE system_users(id bigint,nickname text)");
  jdbc.update("""
      INSERT INTO fr_customer(id,company_id,owner_user_id,name,create_time,last_follow_at,next_visit_date) VALUES
      (101,?,?,'正常待首次跟进',now(),NULL,NULL),
      (102,?,?,'正常到期',now(),now(),?),
      (103,?,?,'暂缓已到期',now(),now(),?),
      (104,?,?,'暂缓未首次跟进',now(),NULL,NULL),
      (105,?,?,'已流失',now(),now(),?),
      (106,?,?,'未来预约',now(),now(),?),
      (107,?,?,'其他门店',now(),NULL,NULL)
      """,org,member,org,member,today,org,member,today.minusDays(1),org,member,
      org,member,today.minusDays(1),org,member,today.plusDays(1),org+1,member);
  jdbc.update("""
      INSERT INTO fr_customer_workflow VALUES
      (201,?,102,'ACTIVE'),(202,?,103,'PAUSED'),(203,?,104,'PAUSED'),(204,?,105,'LOST'),
      (205,?,106,'ACTIVE'),(206,?,102,'PAUSED')
      """,org,org,org,org,org,org+1);
  var home=new HomeMetricsService(jdbc);
  var teams=new HomeTeamService(jdbc);
  for(var actor:List.of(boss,sales)){
   String role=actor==boss?"owner":"business";
   var result=home.detail(actor,role,period,"followups",1);
   assertThat(((Number)result.get("total")).longValue()).isEqualTo(2L);
   var rows=(List<Map<String,Object>>)result.get("rows");
   assertThat(rows).extracting(r->r.get("id")).containsExactlyInAnyOrder("101","102");
   var opportunities=(List<Map<String,Object>>)home.detail(actor,role,period,"opportunities",1).get("rows");
   assertThat(opportunities).extracting(r->r.get("id")).containsExactlyInAnyOrder("102","106");
  }
  var teamRow=teams.members(boss,"business",period).stream()
      .filter(m->Long.toString(member).equals(m.get("id"))).findFirst().orElseThrow();
  assertThat(teamRow).containsEntry("assigned",6L).containsEntry("pending",2L);
  var pending=(List<Map<String,Object>>)teams.records(boss,"business",period,member,"followups",1).get("rows");
  assertThat(pending).extracting(r->r.get("id")).containsExactlyInAnyOrder("101","102");
  // 恢复跟进沿用原日期，不删除客户或改写历史事实；跨门店同 ID 暂缓仍不影响本店。
  jdbc.update("UPDATE fr_customer_workflow SET status='ACTIVE' WHERE company_id=? AND customer_id=103",org);
  for(var actor:List.of(boss,sales)){
   var restored=home.detail(actor,actor==boss?"owner":"business",period,"followups",1);
   assertThat(((Number)restored.get("total")).longValue()).isEqualTo(3L);
   assertThat((List<Map<String,Object>>)restored.get("rows")).anySatisfy(row->assertThat(row)
       .containsEntry("id","103").containsEntry("date",today.minusDays(1).toString()));
  }
  var restoredTeam=teams.records(boss,"business",period,member,"followups",1);
  assertThat((List<Map<String,Object>>)restoredTeam.get("rows")).extracting(r->r.get("id"))
      .containsExactlyInAnyOrder("101","102","103");
  assertThat(jdbc.queryForObject("SELECT next_visit_date FROM fr_customer WHERE company_id=? AND id=103",java.time.LocalDate.class,org))
      .isEqualTo(today.minusDays(1));
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void ownerBusinessTeamReadsMonthlyVisitsFromBothSourcesWithoutDuplicates() {
  var store=fixture.store();
  var boss=fixture.post(store.orgId(),"boss",null);
  long org=boss.orgId(), member=boss.userId();
  jdbc.execute("CREATE TEMP TABLE fr_customer(id bigint,company_id bigint,owner_user_id bigint,name text,summary text,last_follow_at timestamptz,next_visit_date date)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow(id bigint,company_id bigint,customer_id bigint,status text)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow_event(workflow_id bigint,company_id bigint,actor_user_id bigint,step_code text,action text,occurred_on date,revision bigserial)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow_step(workflow_id bigint,company_id bigint,step_code text,status text,occurred_on date)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_follow(customer_id bigint,company_id bigint,author_user_id bigint,contact_kind text,occurred_on date)");
  jdbc.execute("CREATE TEMP TABLE system_users(id bigint,nickname text)");
  jdbc.update("INSERT INTO fr_customer VALUES(11,?,?,'两处都有','',NULL,NULL),(12,?,?,'只有旧记录','',NULL,NULL),(13,?,?,'只有八步记录','',NULL,NULL),(14,?,?,'非本月','',NULL,NULL),(21,?,?,'其他门店','',NULL,NULL)",org,member,org,member,org,member,org,member,org+1,member);
  jdbc.update("INSERT INTO fr_customer_workflow VALUES(51,?,11,'ACTIVE'),(53,?,13,'ACTIVE'),(54,?,14,'ACTIVE'),(61,?,21,'ACTIVE')",org,org,org,org+1);
  jdbc.update("""
    INSERT INTO fr_customer_workflow_step VALUES
    (51,?,'INTRODUCTION','COMPLETED','2026-11-05'),(53,?,'INTRODUCTION','COMPLETED','2026-11-30'),
    (54,?,'INTRODUCTION','DRAFT','2026-11-12'),(61,?,'INTRODUCTION','COMPLETED','2026-11-06')
    """,org,org,org,org+1);
  jdbc.update("""
    INSERT INTO fr_customer_workflow_event VALUES
    (51,?,?,'INTRODUCTION','SAVE','2026-11-03'),(51,?,?,'INTRODUCTION','COMPLETE','2026-11-05'),
    (53,?,?,'INTRODUCTION','COMPLETE','2026-11-30'),(54,?,?,'INTRODUCTION','COMPLETE','2026-12-01'),
    (61,?,?,'INTRODUCTION','COMPLETE','2026-11-06')
    """,org,member,org,member,org,member,org,member,org+1,member);
  jdbc.update("""
    INSERT INTO fr_customer_follow VALUES
    (11,?,?,'VISIT','2026-11-04'),(12,?,?,'VISIT','2026-11-01'),(14,?,?,'VISIT','2026-10-31'),
    (21,?,?,'VISIT','2026-11-06')
    """,org,member,org,member,org,member,org+1,member);
  var team=new HomeTeamService(jdbc);
  var row=team.members(boss,"business","2026-11").stream()
          .filter(m->Long.toString(member).equals(m.get("id"))).findFirst().orElseThrow();
  assertThat(row).containsEntry("visits",3L);
  var records=(List<Map<String,Object>>)team.records(boss,"business","2026-11",member,"visitCustomers",1).get("rows");
  assertThat(records).extracting(m->m.get("id")).containsExactly("11","12","13");
  jdbc.update("UPDATE fr_customer_workflow_step SET occurred_on='2026-10-31' WHERE workflow_id=53");
  jdbc.update("INSERT INTO fr_customer_workflow_event VALUES (53,?,?,'INTRODUCTION','COMPLETE','2026-10-31')",org,member+1);
  var previous=(List<Map<String,Object>>)team.records(boss,"business","2026-10",member,"visitCustomers",1).get("rows");
  assertThat(previous).extracting(m->m.get("id")).containsExactly("13","14");
  var current=(List<Map<String,Object>>)team.records(boss,"business","2026-11",member,"visitCustomers",1).get("rows");
  assertThat(current).extracting(m->m.get("id")).containsExactly("11","12");
  assertThat(team.members(boss,"business","2026-10")).noneMatch(item->Long.toString(member+1).equals(item.get("id"))&&((Number)item.get("visits")).longValue()>0);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void homeMaterialQueueUsesQualifiedArrivalAndExcludesCancelledAndUnconfirmedTerms() {
  createHomeTables();
  var store=fixture.store();
  var engineer=fixture.post(store.orgId(),"engineer",store.engineeringTeam());
  var boss=fixture.post(store.orgId(),"boss",null);
  long org=boss.orgId();
  jdbc.execute("ALTER TABLE fr_eng_project ADD manager_user_id bigint, ADD assigned_engineer_user_id bigint, ADD status text");
  createHomeMaterialQueueTables();
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,manager_user_id,status) VALUES(11,?,'原项目',?,'IN_PROGRESS')",org,engineer.userId());
  jdbc.update("""
      INSERT INTO fr_eng_material(id,company_id,project_id,quantity,status) VALUES
      (121,?,11,10,'SUBMITTED'),(122,?,11,10,'CANCELLED'),
      (123,?,11,10,'SUBMITTED'),(124,?,11,10,'SUBMITTED'),(125,?,11,10,'SUBMITTED')
      """,org,org,org,org,org);
  jdbc.update("""
      INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,supplier,promise_date,quantity,status,payable_id,unit_price_cents,basis) VALUES
      (21,?,11,121,'合成供应商',NULL,10,'READY_FINANCE',201,100,'已确认'),
      (22,?,11,122,'材料已取消',NULL,10,'READY_FINANCE',202,100,'已确认'),
      (23,?,11,123,'供应已取消',NULL,10,'CANCELLED',203,100,'已确认'),
      (24,?,11,124,'待财务重核',NULL,10,'PENDING_TERMS',204,100,'已确认'),
      (25,?,11,125,'缺采购依据',NULL,10,'PENDING_TERMS',NULL,100,'  ')
      """,org,org,org,org,org);
  jdbc.update("""
      INSERT INTO fr_eng_supply_receipt(id,company_id,project_id,supply_id,kind,actual_quantity,quality) VALUES
      (31,?,11,21,'RECEIPT',5,'OK'),(32,?,11,21,'RESHIP',NULL,NULL),
      (33,?,11,21,'RESHIP',50,'OK')
      """,org,org,org+1);
  var home=new HomeMetricsService(jdbc);
  assertMaterialPending(home,engineer,boss,"21");
  // 未到货补发行不计数量；实际合格补发后仅减少缺口。
  jdbc.update("UPDATE fr_eng_supply_receipt SET actual_quantity=2,quality='OK' WHERE company_id=? AND id=32",org);
  jdbc.update("INSERT INTO fr_eng_supply_receipt(id,company_id,project_id,supply_id,kind) VALUES(34,?,11,21,'RESHIP')",org);
  assertMaterialPending(home,engineer,boss,"21");
  // 实到但不合格不能冲减待到货缺口。
  jdbc.update("UPDATE fr_eng_supply_receipt SET actual_quantity=3,quality='REJECTED' WHERE company_id=? AND id=34",org);
  assertMaterialPending(home,engineer,boss,"21");
  jdbc.update("UPDATE fr_eng_supply_receipt SET quality_resolution=CAST(? AS jsonb) WHERE company_id=? AND id=34",
      "{\"result\":\"更换后合格\"}",org);
  assertMaterialPending(home,engineer,boss);
  // 完成财务重核及缺项补录后，才重新进入待到货；原取消事项仍排除。
  jdbc.update("UPDATE fr_eng_supply SET status='READY_FINANCE' WHERE company_id=? AND id=24",org);
  assertMaterialPending(home,engineer,boss,"24");
  jdbc.update("UPDATE fr_eng_supply SET basis='已确认',status='READY_FINANCE' WHERE company_id=? AND id=25",org);
  assertMaterialPending(home,engineer,boss,"24","25");
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void commissionMetricsCountFirstExternalRegistrationAndKeepLegacyConversionInItsOriginalShanghaiMonth() {
  createHomeCommissionTables();
  jdbc.execute("SET LOCAL TIME ZONE 'UTC'");
  var boss=fixture.post(fixture.store().orgId(),"boss",null); long org=boss.orgId();
  var home=new HomeMetricsService(jdbc);
  jdbc.update("INSERT INTO fr_customer(id,company_id,name,create_time) SELECT n,?,'客户'||n,'2026-10-01'::timestamptz FROM generate_series(1,6) n",org);
  jdbc.update("""
      INSERT INTO fr_commission(id,company_id,customer_id,status,workflow_mode,create_time)
      SELECT 100+n,?,n,'EXTERNAL_PENDING','EXTERNAL','2026-11-10'::timestamptz FROM generate_series(1,6) n
      """,org);
  jdbc.update("UPDATE fr_commission SET workflow_mode='LEGACY',status='DESIGNING' WHERE id IN (102,103,106)");
  jdbc.update("""
      INSERT INTO fr_commission_submission VALUES
      (102,?,1,'2026-10-31 15:59:59+00'),(103,?,1,'2026-11-30 15:59:59+00'),(106,?,1,'2026-11-15 12:00:00+08')
      """,org,org,org);
  jdbc.update("""
      INSERT INTO fr_commission_external_version VALUES
      (101,?,1,1,'REGISTER','2026-10-31 16:00:00+00'),(104,?,4,1,'REGISTER','2026-11-30 16:00:00+00'),
      (105,?,5,1,'REGISTER','2026-10-01 00:00:00+08')
      """,org,org,org);
  for(String role:List.of("owner","business")) {
   assertHomeIds(home,boss,role,"2026-11","commissions","101","103","106");
   assertHomeIds(home,boss,role,"2026-10","commissions","102","105");
   assertHomeIds(home,boss,role,"2026-12","commissions","104");
  }
  // The existing command replay keeps one first version; updates and conversion only append evidence.
  jdbc.update("INSERT INTO fr_commission_external_version VALUES(101,?,1,1,'REGISTER','2026-12-01') ON CONFLICT DO NOTHING",org);
  jdbc.update("""
      INSERT INTO fr_commission_external_version VALUES
      (101,?,1,2,'UPDATE','2026-11-20'),(101,?,1,3,'UPDATE','2026-12-02'),
      (102,?,2,1,'CONVERT','2026-11-12'),(103,?,3,1,'CONVERT','2026-12-03'),(105,?,5,2,'UPDATE','2026-11-14')
      """,org,org,org,org,org);
  jdbc.update("UPDATE fr_commission SET workflow_mode='EXTERNAL',status='EXTERNAL_PENDING' WHERE id IN (102,103)");
  jdbc.update("INSERT INTO fr_commission_submission VALUES(106,?,2,'2026-12-03')",org);
  for(String role:List.of("owner","business")) {
   assertHomeIds(home,boss,role,"2026-11","commissions","101","103","106");
   assertHomeIds(home,boss,role,"2026-10","commissions","102","105");
   assertHomeIds(home,boss,role,"2026-12","commissions","104");
  }
  var rows=(List<Map<String,Object>>)home.detail(boss,"owner","2026-11","commissions",1).get("rows");
  assertThat(rows).extracting(r->r.get("id"),r->r.get("date")).containsExactlyInAnyOrder(
      tuple("101","2026-11-01"),tuple("103","2026-11-30"),tuple("106","2026-11-15"));
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void handoverMetricsFollowCurrentExternalAndLegacyActionStatesRegardlessOfRegistrationMonth() {
  createHomeCommissionTables();
  jdbc.execute("ALTER TABLE fr_customer ADD last_follow_at timestamptz, ADD next_visit_date date");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow(id bigint,company_id bigint,customer_id bigint,status text)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow_event(workflow_id bigint,company_id bigint,actor_user_id bigint,step_code text,action text,occurred_on date,note text,created_at timestamptz,revision bigserial)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow_step(workflow_id bigint,company_id bigint,step_code text,status text,occurred_on date)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_follow(customer_id bigint,company_id bigint,author_user_id bigint,contact_kind text,occurred_on date,note text,create_time timestamptz)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_step_supplement(customer_id bigint,note text,created_at timestamptz)");
  jdbc.execute("CREATE TEMP TABLE system_users(id bigint,nickname text)");
  var boss=fixture.post(fixture.store().orgId(),"boss",null); long org=boss.orgId();
  var home=new HomeMetricsService(jdbc);
  jdbc.update("INSERT INTO fr_customer(id,company_id,name) VALUES(1,?,'外部委托'),(2,?,'旧委托')",org,org);
  jdbc.update("""
      INSERT INTO fr_commission VALUES
      (101,?,1,'EXTERNAL_PENDING','EXTERNAL','2026-01-01'),(102,?,2,'ACCEPTED','LEGACY','2026-01-01')
      """,org,org);
  for(String state:List.of("EXTERNAL_PENDING","EXTERNAL_READY","HANDOVER_SUBMITTED","HANDOVER_RETURNED","HANDOVER_SUBMITTED","ACCEPTED")) {
   jdbc.update("UPDATE fr_commission SET status=? WHERE id=101",state);
   String[] pending=Set.of("EXTERNAL_READY","HANDOVER_RETURNED").contains(state)?new String[]{"101"}:new String[0];
   for(String role:List.of("business","owner")) assertHomeIds(home,boss,role,"2026-11","handover",pending);
   var focus=(List<Map<String,Object>>)new HomeTeamService(jdbc).focus(boss,"business","2026-11",1).get("rows");
   assertThat(focus).filteredOn(row->Boolean.TRUE.equals(row.get("awaiting_handover"))).hasSize(pending.length);
  }
  for(String state:List.of("DESIGNING","DISPATCHED","HANDOVER_SUBMITTED","HANDOVER_RETURNED","HANDOVER_SUBMITTED","ACCEPTED")) {
   jdbc.update("UPDATE fr_commission SET status=? WHERE id=102",state);
   String[] pending=Set.of("DISPATCHED","HANDOVER_RETURNED").contains(state)?new String[]{"102"}:new String[0];
   for(String role:List.of("business","owner")) assertHomeIds(home,boss,role,"2026-11","handover",pending);
  }
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void commissionAndHandoverMetricsPreserveCompanyOwnerAndManagedTeamScope() {
  createHomeCommissionTables();
  var store=fixture.store(); var second=fixture.store();
  var boss=fixture.post(store.orgId(),"boss",null);
  var sales=fixture.post(store.orgId(),"sales",store.salesTeamA());
  var colleague=fixture.post(store.orgId(),"sales",store.salesTeamA());
  var lead=fixture.post(store.orgId(),"sales-lead",store.salesTeamA());
  var foreignLead=fixture.post(store.orgId(),"sales-lead",store.salesTeamB());
  var other=fixture.post(second.orgId(),"sales",second.salesTeamA());
  jdbc.update("""
      INSERT INTO fr_customer(id,company_id,owner_user_id,team_id,name) VALUES
      (1,?,?,?,'本人'),(2,?,?,?,'同组同事'),(3,?,?,?,'其他团队'),(4,?,?,?,'负责人本人'),(5,?,?,?,'其他公司')
      """,store.orgId(),sales.userId(),store.salesTeamA(),store.orgId(),colleague.userId(),store.salesTeamA(),
      store.orgId(),foreignLead.userId(),store.salesTeamB(),store.orgId(),lead.userId(),store.salesTeamB(),
      second.orgId(),other.userId(),second.salesTeamA());
  jdbc.update("INSERT INTO fr_commission SELECT 100+id,company_id,id,'EXTERNAL_READY','EXTERNAL','2026-11-10'::timestamptz FROM fr_customer");
  jdbc.update("INSERT INTO fr_commission_external_version SELECT id,company_id,customer_id,1,'REGISTER','2026-11-10'::timestamptz FROM fr_commission");
  var home=new HomeMetricsService(jdbc);
  for(String metric:List.of("commissions","handover")) {
   for(String role:List.of("owner","business")) assertHomeIds(home,boss,role,"2026-11",metric,"101","102","103","104");
   assertHomeIds(home,sales,"business","2026-11",metric,"101");
   assertHomeIds(home,colleague,"business","2026-11",metric,"102");
   assertHomeIds(home,lead,"business","2026-11",metric,"101","102","104");
   assertHomeIds(home,foreignLead,"business","2026-11",metric,"103","104");
   assertHomeIds(home,other,"business","2026-11",metric,"105");
  }
  // A signed customer now goes directly to the engineering handover; an old design draft is not counted twice.
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES(12,?,2,'SIGNED','2026-11-12')",store.orgId());
  assertHomeIds(home,colleague,"business","2026-11","handover","2");
  assertHomeIds(home,sales,"business","2026-11","handover","101");
  jdbc.update("INSERT INTO system_dept(id,name,status,deleted,tenant_id) VALUES(?,'移交门店',0,0,1) ON CONFLICT(id) DO NOTHING",store.orgId());
  jdbc.update("""
      INSERT INTO fr_customer_engineering_handover(id,tenant_id,company_id,customer_id,version,status,manager_user_id,created_at)
      SELECT 201,tenant_id,id,2,1,'RETURNED',901,now() FROM system_dept WHERE id=?
      """,store.orgId());
  assertHomeIds(home,lead,"business","2026-11","handover","101","201","104");
  assertHomeIds(home,foreignLead,"business","2026-11","handover","103","104");
  jdbc.update("""
      INSERT INTO fr_customer_engineering_handover(id,tenant_id,company_id,customer_id,version,status,manager_user_id,created_at)
      SELECT 202,tenant_id,id,2,2,'PENDING',902,now() FROM system_dept WHERE id=?
      """,store.orgId());
  assertHomeIds(home,colleague,"business","2026-11","handover");
  assertHomeIds(home,boss,"owner","2026-11","receiving","202");
  var hq=new cn.iocoder.yudao.module.platform.org.PostSnapshot(1,1,store.orgId(),"headquarters","boss",null,true,Set.of());
  assertThatThrownBy(()->home.detail(hq,"owner","2026-11","commissions",1)).isInstanceOf(ServiceException.class);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void actualVisitsUseDatedCurrentStepsAndHistoricalVisitsInTheirOwnMonthWithoutDuplicates() {
  createHomeTables();
  var boss=fixture.post(fixture.store().orgId(),"boss",null);long org=boss.orgId();
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow(id bigint,company_id bigint,customer_id bigint,status text)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_workflow_step(workflow_id bigint,company_id bigint,step_code text,status text,occurred_on date)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_follow(customer_id bigint,company_id bigint,contact_kind text,occurred_on date)");
  jdbc.update("INSERT INTO fr_customer(id,company_id,name) SELECT n,?,'接待客户'||n FROM generate_series(1,10) n",org);
  jdbc.update("UPDATE fr_customer SET company_id=company_id+1 WHERE id=10");
  jdbc.update("INSERT INTO fr_customer_workflow SELECT id+100,company_id,id,'ACTIVE' FROM fr_customer");
  jdbc.update("""
      INSERT INTO fr_customer_workflow_step VALUES
      (101,?,'INTRODUCTION','DRAFT',NULL),(102,?,'INTRODUCTION','DRAFT','2026-11-01'),
      (103,?,'INTRODUCTION','COMPLETED','2026-11-30'),(104,?,'INTRODUCTION','COMPLETED','2026-11-15'),
      (105,?,'INTRODUCTION','DRAFT',NULL),(106,?,'INTRODUCTION','DRAFT','2026-11-10'),
      (107,?,'INTRODUCTION','COMPLETED','2026-10-31'),(110,?,'INTRODUCTION','DRAFT','2026-11-15')
      """,org,org,org,org,org,org,org,org+1);
  jdbc.update("""
      INSERT INTO fr_customer_follow VALUES
      (5,?,'VISIT','2026-11-16'),(6,?,'VISIT','2026-11-20'),(6,?,'VISIT','2026-11-25'),
      (8,?,'FOLLOW','2026-11-06'),(9,?,'VISIT',NULL),(10,?,'VISIT','2026-11-18')
      """,org,org,org,org,org,org+1);
  var home=new HomeMetricsService(jdbc);
  for(String role:List.of("owner","business")) {
   assertHomeIds(home,boss,role,"2026-11","visits","3","4","5","6");
   assertHomeIds(home,boss,role,"2026-10","visits","7");
   assertHomeIds(home,boss,role,"2026-12","visits");
  }
  jdbc.update("UPDATE fr_customer_workflow_step SET status='DRAFT' WHERE workflow_id=104");
  assertHomeIds(home,boss,"owner","2026-11","visits","3","5","6");
  jdbc.update("UPDATE fr_customer_workflow_step SET status='COMPLETED', occurred_on='2026-10-15' WHERE workflow_id=104");
  for(String role:List.of("owner","business")) {
   assertHomeIds(home,boss,role,"2026-11","visits","3","5","6");
   assertHomeIds(home,boss,role,"2026-10","visits","4","7");
  }
  jdbc.update("UPDATE fr_customer_workflow_step SET occurred_on=NULL WHERE workflow_id=104");
  assertHomeIds(home,boss,"owner","2026-10","visits","7");
  var rows=(List<Map<String,Object>>)home.detail(boss,"owner","2026-11","visits",1).get("rows");
  assertThat(rows).filteredOn(r->r.get("id").equals("6")).singleElement()
      .satisfies(row->assertThat(row.get("date")).isEqualTo("2026-11-25"));
 }

 private void assertHomeIds(HomeMetricsService home,cn.iocoder.yudao.module.platform.org.PostSnapshot post,
                            String role,String period,String metric,String... expected) {
  var detail=home.detail(post,role,period,metric,1);
  assertThat(((Number)detail.get("total")).longValue()).isEqualTo(expected.length);
  assertThat((List<Map<String,Object>>)detail.get("rows")).extracting(r->r.get("id")).containsExactlyInAnyOrder((Object[])expected);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void cancelledProcurementReviewIsSeparateFromPaymentRemindersAndKeepsDebt() {
  createHomeTables();
  createHomeMaterialQueueTables();
  var store=fixture.store();
  var boss=fixture.post(store.orgId(),"boss",null);
  var finance=fixture.post(store.orgId(),"finance",null);
  long org=store.orgId();
  jdbc.update("""
      INSERT INTO fr_fin_payable(id,company_id,project_id,total_cents,stage,recipient,due_date) VALUES
      (1,?,101,100000,'engineering','材料甲',current_date),
      (2,?,102,40000,'engineering','材料乙',NULL),
      (3,?,103,50000,'engineering','正常材料',NULL),
      (4,?,104,20000,'engineering','正常到期',current_date),
      (5,?,105,90000,'engineering','其他门店',current_date)
      """,org,org,org,org,org+1);
  jdbc.update("""
      INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,payable_id,quantity,status) VALUES
      (11,?,101,21,1,0,'CANCELLED'),(12,?,102,22,2,0,'CANCELLED'),
      (13,?,103,23,3,1,'READY'),(14,?,104,24,4,1,'READY'),
      (15,?,105,25,5,0,'CANCELLED')
      """,org,org,org,org,org+1);
  jdbc.update("""
      INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,org_id,revision,command,payload) VALUES
      (1011,'franchise','fr-eng-project',101,?,1,'eng-material-adjust','{"materialId":"21","quantity":0}'),
      (1012,'franchise','fr-eng-project',102,?,1,'eng-material-adjust','{"materialId":"22","quantity":0}'),
      (1015,'franchise','fr-eng-project',105,?,1,'eng-material-adjust','{"materialId":"25","quantity":0}')
      """,org,org,org+1);
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,status,pay_date,funding_type) VALUES
      (31,?,1,30000,'已核实',current_date,'COMPANY'),(32,?,2,40000,'已核实',current_date,'COMPANY')
      """,org,org);
  // The temporary tables do not have the production settlement trigger.
  // Model its actual state after the second payable is fully paid.
  jdbc.update("UPDATE fr_fin_payable SET status='已结清' WHERE id=2 AND company_id=?",org);
  var home=new HomeMetricsService(jdbc);
  for(var actor:List.of(boss,finance)) {
   String role=actor==boss?"owner":"finance";
   assertHomeIds(home,actor,role,"2026-11","materialPayableReview","1","2");
   assertThat(home.detail(actor,role,"2026-11","materialPayableReview",1)).containsEntry("centsExact","70000");
   assertHomeIds(home,actor,role,"2026-11","soonPayable","4");
   assertHomeIds(home,actor,role,"2026-11","undatedPayable","3");
   assertThat(home.detail(actor,role,"2026-11","payable",1)).containsEntry("centsExact","140000");
   assertThat(home.financialRecord(actor,role,"2026-11","materialPayableReview","payable",1))
       .containsEntry("status","待核实").containsEntry("amount",70000L).containsEntry("original_cents",100000L);
   assertThatThrownBy(()->home.financialRecord(actor,role,"2026-11","materialPayableReview","payable",5)).isInstanceOf(ServiceException.class);
  }
  jdbc.update("INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,org_id,revision,command) VALUES(2011,'franchise','fin-material-review',1011,?,1,'fin-payable-material-review')",org);
  assertHomeIds(home,boss,"owner","2026-11","materialPayableReview","2");
  assertHomeIds(home,boss,"owner","2026-11","soonPayable","1","4");
  jdbc.update("UPDATE fr_eng_supply SET quantity=1,status='READY' WHERE id=11");
  jdbc.update("UPDATE fr_eng_supply SET quantity=0,status='CANCELLED' WHERE id=11");
  jdbc.update("INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,org_id,revision,command,payload) VALUES(3011,'franchise','fr-eng-project',101,?,2,'eng-material-adjust','{\"materialId\":\"21\",\"quantity\":0}')",org);
  assertHomeIds(home,boss,"owner","2026-11","materialPayableReview","1","2");
  assertHomeIds(home,boss,"owner","2026-11","soonPayable","4");
  jdbc.update("UPDATE fr_eng_supply SET quantity=1,status='READY' WHERE id=11");
  assertHomeIds(home,boss,"owner","2026-11","materialPayableReview","2");
  assertHomeIds(home,boss,"owner","2026-11","soonPayable","1","4");
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void ownerUnpostedEngineeringExpensesMoveToPayablesOnceWithoutChangingCost(){
  createHomeTables();
  var boss=fixture.post(fixture.store().orgId(),"boss",null);
  long org=boss.orgId();
  var finance=fixture.post(org,"finance",null);
  var home=new HomeMetricsService(jdbc);
  jdbc.execute("CREATE TEMP TABLE fr_eng_expense(id bigint,company_id bigint,project_id bigint,name text,amount_cents bigint,payable_id bigint,status text)");
  jdbc.update("INSERT INTO fr_eng_project(id,company_id,name) VALUES(101,?,'本店项目'),(102,?,'其他门店项目')",org,org+1);
  jdbc.update("""
      INSERT INTO fr_eng_expense(id,company_id,project_id,name,amount_cents,status) VALUES
      (11,?,101,'人工',100000,'REGISTERED'),(12,?,101,'撤销费用',90000,'CANCELLED'),
      (13,?,102,'其他门店',90000,'REGISTERED'),(14,?,102,'未匹配本店项目',90000,'REGISTERED')
      """,org,org,org+1,org);
  String period="2026-11";
  assertHomeIds(home,boss,"owner",period,"unpostedExpense","11");
  assertThat(home.detail(boss,"owner",period,"unpostedExpense",1)).containsEntry("centsExact","100000")
      .containsEntry("monthly",false).containsEntry("overdueCentsExact","0");
  assertThat(home.detail(boss,"owner",period,"payable",1)).containsEntry("centsExact","0");
  assertThat(home.financialRecord(boss,"owner",period,"unpostedExpense","expense",11))
      .containsEntry("title","本店项目").containsEntry("original_cents",100000L).containsEntry("status","待挂账");
  assertThatThrownBy(()->home.financialRecord(boss,"owner",period,"unpostedExpense","expense",13)).isInstanceOf(ServiceException.class);
  assertThatThrownBy(()->home.detail(finance,"finance",period,"unpostedExpense",1)).isInstanceOf(ServiceException.class);
  jdbc.update("INSERT INTO fr_fin_payable(id,company_id,project_id,total_cents) VALUES(21,?,101,100000)",org);
  jdbc.update("UPDATE fr_eng_expense SET payable_id=21 WHERE id=11");
  assertThat(home.detail(boss,"owner",period,"unpostedExpense",1)).containsEntry("centsExact","0");
  assertThatThrownBy(()->home.financialRecord(boss,"owner",period,"unpostedExpense","expense",11)).isInstanceOf(ServiceException.class);
  assertThat(home.detail(boss,"owner",period,"payable",1)).containsEntry("centsExact","100000");
  jdbc.update("INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,status,pay_date,funding_type) VALUES(31,?,21,40000,'已核实',current_date,'COMPANY')",org);
  assertThat(home.detail(boss,"owner",period,"payable",1)).containsEntry("centsExact","60000");
  assertHomeIds(home,boss,"owner",period,"unpostedExpense");
  assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_eng_expense WHERE id=11",Long.class)).isEqualTo(100000L);
  // 迟到对账、作废付款不曾解除费用与应付的挂接；撤销整单也不能重新出现待挂。
  jdbc.update("UPDATE fr_fin_payment SET status='已作废' WHERE id=31");
  assertThat(home.detail(boss,"owner",period,"payable",1)).containsEntry("centsExact","100000");
  assertHomeIds(home,boss,"owner",period,"unpostedExpense");
  jdbc.update("UPDATE fr_fin_payable SET status='已作废' WHERE id=21");
  jdbc.update("UPDATE fr_eng_expense SET status='CANCELLED' WHERE id=11");
  assertHomeIds(home,boss,"owner",period,"payable");
  assertHomeIds(home,boss,"owner",period,"unpostedExpense");
 }

 private void createHomeMaterialQueueTables() {
  jdbc.execute("CREATE TEMP TABLE fr_eng_material(id bigint,company_id bigint,project_id bigint,quantity numeric,status text)");
  jdbc.execute("CREATE TEMP TABLE fr_eng_supply(id bigint,company_id bigint,project_id bigint,material_id bigint,supplier text,promise_date date,quantity numeric,status text,payable_id bigint,unit_price_cents bigint,basis text)");
  jdbc.execute("CREATE TEMP TABLE fr_eng_supply_receipt(id bigint,company_id bigint,project_id bigint,supply_id bigint,kind text,actual_quantity numeric,quality text,quality_resolution jsonb,occurred_at date)");
 }

 private void assertMaterialPending(HomeMetricsService home,
     cn.iocoder.yudao.module.platform.org.PostSnapshot engineer,cn.iocoder.yudao.module.platform.org.PostSnapshot boss,String... expected) {
  for (var actor:List.of(engineer,boss)) {
   var result=home.detail(actor,actor==boss?"owner":"engineering","2026-11","materials",1);
   assertThat(((Number)result.get("total")).longValue()).isEqualTo(expected.length);
   assertThat((List<Map<String,Object>>)result.get("rows")).extracting(r->r.get("id")).containsExactlyInAnyOrder((Object[])expected);
  }
 }

 private void createHomeCommissionTables() {
  createHomeTables();
  jdbc.execute("ALTER TABLE fr_customer ADD owner_user_id bigint, ADD team_id bigint");
  jdbc.execute("CREATE TEMP TABLE fr_commission(id bigint PRIMARY KEY,company_id bigint,customer_id bigint,status text,workflow_mode text,create_time timestamptz,handover_version int,customer_name text)");
  jdbc.execute("CREATE TEMP TABLE fr_commission_handover(id bigint,company_id bigint,commission_id bigint,version int,status text,manager_user_id bigint,create_time timestamptz)");
  jdbc.execute("CREATE TEMP TABLE fr_customer_engineering_handover(id bigint,tenant_id bigint,company_id bigint,customer_id bigint,version int,status text,manager_user_id bigint,created_at timestamptz)");
  jdbc.execute("CREATE TEMP TABLE fr_commission_submission(commission_id bigint,company_id bigint,version int,create_time timestamptz,PRIMARY KEY(commission_id,version))");
  jdbc.execute("CREATE TEMP TABLE fr_commission_external_version(commission_id bigint,company_id bigint,customer_id bigint,version int,action text,created_at timestamptz,PRIMARY KEY(commission_id,version))");
 }

 private void createHomeTables(){createHomeTables(false);}
 private void createHomeTables(boolean migratedCommands){
  if(migratedCommands)createTablesWithMigratedCommands(); else createTables();
  jdbc.execute("CREATE TEMP TABLE fr_customer(id bigint,company_id bigint,name text,summary text,create_time timestamptz)");
  jdbc.execute("ALTER TABLE fr_eng_project ADD name text");
  jdbc.execute("CREATE TEMP TABLE fr_eng_plan_node(id bigint,company_id bigint,project_id bigint,milestone text,status text,node_index int,start_date date,end_date date,baseline_end_date date)");
  jdbc.execute("ALTER TABLE fr_sale_payment_stage ADD customer_id bigint, ADD stage text, ADD plan_version bigint");
  jdbc.execute("ALTER TABLE fr_fin_receipt ADD transaction_no text, ADD voucher_file_id bigint, ADD method text DEFAULT 'bank'");
  jdbc.execute("ALTER TABLE fr_fin_payable ADD project_id bigint, ADD customer_id bigint, ADD stage text");
  jdbc.execute("ALTER TABLE fr_fin_payment ADD project_id bigint, ADD transaction_no text, ADD voucher_file_id bigint");
  jdbc.execute("CREATE TEMP TABLE fr_fin_purchase_allocation(company_id bigint NOT NULL,payment_id bigint NOT NULL UNIQUE,transaction_no text NOT NULL)");
  jdbc.execute("ALTER TABLE fr_fin_refund ADD transaction_no text, ADD voucher_file_id bigint, ADD reason text");
 }

 @Test @org.springframework.transaction.annotation.Transactional
 @SuppressWarnings("unchecked")
 void sixMonthOperatingTrendPreservesCashFactsAndSnapshotOrder(){
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"boss",null);
  long org=actor.orgId();
  // Business DATE, not the session time zone: cross a year and a leap day; keep a zero month.
  jdbc.execute("SET LOCAL TIME ZONE 'America/Los_Angeles'");
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type,deleted)
      SELECT id,?::bigint + other,amount,status,day::date,'manual',removed FROM (VALUES
        (1,0,5000000007,'已登记','2023-11-01',false), (2,0,1234,'已登记','2024-02-29',false),
        (3,0,1234,'已登记','2024-02-29',false), (4,0,500,'已登记','2024-02-29',false),
        (5,0,700,'已登记','2023-10-31',false), (6,0,800,'已登记','2024-05-01',false),
        (7,0,21,'已登记',NULL,false), (8,0,22,'已作废','2024-03-01',false),
        (9,0,23,'已登记','2024-03-01',true), (10,1,24,'已登记','2024-03-01',false)
      ) x(id,other,amount,status,day,removed)
      """,org);
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,amount_cents,status,pay_date,funding_type,deleted)
      SELECT id,?::bigint + other,amount,status,day::date,funding,removed FROM (VALUES
        (11,0,20200,'已核实','2023-12-31','COMPANY',false), (12,0,500,'已核实','2024-02-29','COMPANY',false),
        (13,0,31,'已核实','2024-03-01','EMPLOYEE',false), (14,0,32,'已作废','2024-03-01','COMPANY',false),
        (15,0,33,'已核实','2024-03-01','COMPANY',true), (16,1,34,'已核实','2024-03-01','COMPANY',false),
        (17,0,35,'已核实',NULL,'COMPANY',false), (18,0,36,'已核实','2024-05-01','COMPANY',false)
      ) x(id,other,amount,status,day,funding,removed)
      """,org);
  jdbc.update("""
      INSERT INTO fr_fin_fund_movement VALUES
        (?,'TRANSFER',4,12),(?,'TRANSFER',2,11),(?,'LOAN_IN',3,NULL)
      """,org,org+1,org);
  jdbc.update("""
      INSERT INTO fr_fin_refund(id,company_id,amount_cents,status,date,refund_direction,funding_type,replaced_by_id,deleted)
      SELECT id,?::bigint + other,amount,status,day::date,kind,funding,replaced,removed FROM (VALUES
        (21,0,5200,'已核实','2024-01-01','expense','COMPANY',NULL,false),
        (22,0,100,'已核实','2024-04-30','client',NULL,NULL,false),
        (23,0,20,'已核实','2024-04-30','expense','COMPANY',NULL,false),
        (24,0,41,'已核实','2024-03-01','expense','EMPLOYEE',NULL,false),
        (25,0,42,'已作废','2024-03-01','client',NULL,NULL,false),
        (26,0,43,'已核实','2024-03-01','client',NULL,22,false),
        (27,0,44,'已核实','2024-03-01','expense','COMPANY',NULL,true),
        (28,1,45,'已核实','2024-03-01','client',NULL,NULL,false),
        (29,0,46,'已核实',NULL,'client',NULL,NULL,false),
        (30,0,47,'已核实','2024-05-01','client',NULL,NULL,false)
      ) x(id,other,amount,status,day,kind,funding,replaced,removed)
      """,org);
  var report=operating.analytics(actor,"2024-04");
  var trend=(List<Map<String,Object>>)report.get("trend");
  assertThat(trend).allSatisfy(row -> assertThat(row.keySet()).containsExactly("period","incomeCents","paidCents","netCents"));
  assertThat(trend).extracting(row->row.get("period"),row->row.get("incomeCents"),row->row.get("paidCents"),row->row.get("netCents"))
      .containsExactly(tuple("2023-11",5000000007L,0L,5000000007L),tuple("2023-12",0L,20200L,-20200L),
          tuple("2024-01",0L,-5200L,5200L),tuple("2024-02",2468L,0L,2468L),
          tuple("2024-03",0L,0L,0L),tuple("2024-04",0L,80L,-80L));
  assertThat(((Map<?,?>)report.get("totals")).get("net6MonthsCents")).isEqualTo(4999987395L);
  // Byte-for-byte signature of the same synthetic report produced by the original 24 queries.
  assertThat(report.get("sourceSignature")).isEqualTo("0d66ffc5ae0b51adcde2fcfa2fd3eaca3207f013f6cd27a62d0b9792a7588765");
  jdbc.update("UPDATE fr_fin_refund SET status='已作废' WHERE id=22");
  assertThat(operating.analytics(actor,"2024-04").get("sourceSignature")).isNotEqualTo(report.get("sourceSignature"));
 }

 @Test @org.springframework.transaction.annotation.Transactional
 @SuppressWarnings("unchecked")
 void emptySixMonthOperatingReportUsesOneTrendQueryAndFourOtherReads(){
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"boss",null);
  var counted=new JdbcTemplate(jdbc.getDataSource()){
   int statements;
   @Override protected void applyStatementSettings(java.sql.Statement statement) throws java.sql.SQLException {
    super.applyStatementSettings(statement);
    statements++;
   }
  };
  var report=new PerfOperatingService(null,null,null,counted).analytics(actor,"2024-04");
  var trend=(List<Map<String,Object>>)report.get("trend");
  assertThat(trend).hasSize(6).allSatisfy(row->assertThat(row).containsEntry("incomeCents",0L)
      .containsEntry("paidCents",0L).containsEntry("netCents",0L));
  assertThat(counted.statements).as("trend + two compositions + two balance reads").isEqualTo(5);
 }


 @Test @org.springframework.transaction.annotation.Transactional
 void historicalOperatingSnapshotDoesNotVersionUntilFinancialFactsChange(){
  createTablesWithMigratedCommands();
  var actor=fixture.post(fixture.store().orgId(),"boss",null);
  long org=actor.orgId();
  jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type) VALUES(1,?,100000,'已登记','2024-03-31','manual')",org);
  operating.snapshot(actor,"2024-04","original","trend-v1");
  String reports="SELECT report::text FROM fr_perf_operating_snapshot WHERE company_id=? AND period='2024-04' ORDER BY version";
  String first=jdbc.queryForObject(reports,String.class,org);
  assertThat(first).contains("a92f03112d10f08e498b7dcefc8155c12f43662d8e223fb26ff100e02ab2d38f");
  assertThatThrownBy(()->operating.snapshot(actor,"2024-04","same inputs","trend-nochange"))
      .isInstanceOfSatisfying(ServiceException.class,e->assertThat(e.getCode()).isEqualTo(1_116_000_002));
  assertThat(jdbc.queryForList(reports,String.class,org)).containsExactly(first);
  jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(2,?,1,20000,'已核实','2024-04-01','client')",org);
  operating.snapshot(actor,"2024-04","verified refund","trend-v2");
  var versions=jdbc.queryForList(reports,String.class,org);
  assertThat(versions).hasSize(2);
  assertThat(versions.get(0)).isEqualTo(first);
  assertThat(jdbc.queryForObject("""
      SELECT (v2.report#>>'{totals,net6MonthsCents}')::bigint FROM fr_perf_operating_snapshot v2
       JOIN fr_perf_operating_snapshot v1 ON v2.supersedes=v1.id AND v1.company_id=v2.company_id
       WHERE v2.company_id=? AND v2.period='2024-04' AND v1.version=1 AND v2.version=2
      """,Long.class,org)).isEqualTo(80000L);
 }


 @Test @org.springframework.transaction.annotation.Transactional
 void datedAgreementsAvoidPerReceiptRescansAndKeepUnverifiableLinksOutOfVerifiedTotals() {
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);
  long org=actor.orgId();
  // No indexes on purpose. An extra receipt used only next month must not contaminate September.
  jdbc.update("INSERT INTO fr_eng_project SELECT i,?,NULL,i,NULL FROM generate_series(1,121) i",org);
  jdbc.update("INSERT INTO fr_eng_collection_term SELECT ?,i,'START',10000,'2026-08-01',i FROM generate_series(1,121) i",org);
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type,project_id)
      SELECT i,?,7000,'已登记','2026-09-01','engineering',i FROM generate_series(1,120) i
      """,org);
  jdbc.update("""
      INSERT INTO fr_eng_collection(company_id,project_id,stage,amount_cents,receipt_id,occurred_at)
      SELECT ?,i,'START',6000,i,'2026-09-01' FROM generate_series(1,120) i
      """,org);
  jdbc.update("""
      INSERT INTO fr_eng_collection(company_id,project_id,stage,amount_cents,receipt_id,occurred_at) VALUES
        (?,2,'START',100,NULL,'2026-09-12'), (?,2,'TOPPING',300,3,'2026-10-01'), (?,2,'START',9000,3,'2026-09-03')
      """,org,org,org+1);
  jdbc.update("""
      INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES
        (1,?,1,4000,'已核实','2026-09-02','client'), (2,?,1,2900,'已核实','2026-09-02','client'),
        (3,?,2,1200,'已核实','2026-09-15','client'), (4,?,2,5000,'已核实','2026-11-01','client'),
        (5,?,2,1000,'已核实','2026-09-15','client')
      """,org,org,org,org,org+1);
  jdbc.execute("ANALYZE pg_temp.fr_eng_collection");
  String reads="SELECT seq_tup_read FROM pg_stat_xact_user_tables WHERE relid='pg_temp.fr_eng_collection'::regclass";
  long before=jdbc.queryForObject(reads,Long.class);
  var sep=operating.analytics(actor,"2026-09");
  long scanned=jdbc.queryForObject(reads,Long.class)-before;
  // 120 × 6,000 less two capped refunds (6,000 + 1,200), plus the 100 unlinked legacy collection.
  assertThat((Map<String,Object>)sep.get("totals")).containsEntry("collectedCents",712900L)
      .containsEntry("receivableCents",497100L);
  var oct=operating.analytics(actor,"2026-10");
  assertThat((Map<String,Object>)oct.get("totals")).containsEntry("agreementReviewCount",1L)
      .containsEntry("verifiedCollectedCents",706900L).containsEntry("verifiedReceivableCents",493100L)
      .doesNotContainKeys("collectedCents","receivableCents");
  assertThat(JsonUtils.toJsonString(operating.analytics(actor,"2026-09"))).isEqualTo(JsonUtils.toJsonString(sep));
  // PG's transaction-local rows read, not wall-clock time or a particular planner node name.
  assertThat(scanned).as("engineering rows must not be scanned once per receipt").isLessThan(16L*123);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void datedPaymentGroupsKeepPendingLinksAdvanceRefundsAndMovementReversalSeparate() {
  createTables();
  var actor=fixture.post(fixture.store().orgId(),"finance",null);
  long org=actor.orgId();
  jdbc.update("""
      INSERT INTO fr_fin_payable(id,company_id,total_cents,source_type,source_ref,business_date) VALUES
        (201,?,12000,'manual','supplier','2026-09-01'), (202,?,8500,'reimbursement','501','2026-09-01'),
        (203,?,4300,'manual','fund-movement:203','2026-09-03'), (204,?,8500,'reimbursement','0501','2026-09-01')
      """,org,org,org,org);
  jdbc.update("""
      INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,pending_link_cents,status,pay_date,funding_type,voided_at) VALUES
        (501,?,201,8500,500,'已核实','2026-09-08','EMPLOYEE',NULL),
        (502,?,201,2000,900,'已核实','2026-09-09','COMPANY',NULL),
        (503,?,201,5000,0,'已核实','2026-11-30','COMPANY',NULL),
        (504,?,201,1000,0,'已作废','2026-09-10','COMPANY','2026-10-02'),
        (505,?,202,7500,0,'已核实','2026-09-10','COMPANY',NULL),
        (506,?,203,2300,0,'已作废','2026-09-10','COMPANY','2026-10-02')
      """,org,org,org,org,org,org);
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type,source_ref)
      VALUES (701,?,1200,'已登记','2026-09-10','manual','employee-recovery:202')
      """,org);
  jdbc.update("""
      INSERT INTO fr_fin_refund(company_id,payment_id,receipt_id,amount_cents,status,date,refund_direction,funding_type) VALUES
        (?,501,NULL,1500,'已核实','2026-09-17','expense','EMPLOYEE'),
        (?,501,NULL,1400,'已核实','2026-11-17','expense','EMPLOYEE'),
        (?,501,NULL,1300,'已核实','2026-09-17','expense','EMPLOYEE'),
        (?,NULL,701,200,'已核实','2026-09-18','client','COMPANY')
      """,org,org,org+1,org);
  // Supplier 3,900 + advance (8,500 - 1,500 + 1,000 - 7,500) + movement 2,000; "0501" is not "501".
  assertThat((Map<String,Object>)operating.analytics(actor,"2026-09").get("totals"))
      .containsEntry("payableOutstandingCents",6400L);
  assertThat((Map<String,Object>)operating.analytics(actor,"2026-10").get("totals"))
      .containsEntry("payableOutstandingCents",8700L);
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void operatingReceivablesKeepEachTermAndRequireTheLinkedReceiptAtTheCutoff() {
  createTables();
  var boss=fixture.post(fixture.store().orgId(),"boss",null);
  long org=boss.orgId();
  jdbc.execute("SET LOCAL TIME ZONE 'UTC'");
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES(100,?,501,'SIGNED','2026-09-01')",org);
  jdbc.update("""
      INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,amount_cents,due_date)
      VALUES (101,?,100,12000,'2026-12-20'), (102,?,100,10000,'2026-11-10')
      """,org,org);
  jdbc.update("INSERT INTO fr_sale_stage_before_change VALUES(?,101,2,'2026-11-01',10000,'2026-10-20',false)",org);
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type)
      VALUES (201,?,7000,'已登记','2026-10-30','business'), (202,?,7000,'已登记','2026-10-31','business'),
             (203,?,9000,'已登记','2026-11-01','business'), (204,?,2000,'已登记','2026-11-01','engineering'),
             (205,?,850000,'已登记','2026-10-02','engineering'), (206,?,850000,'已撤销','2026-10-03','engineering')
      """,org,org,org,org,org+1,org);
  jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,100,101,201,7000),(?,100,101,202,7000),(?,100,102,203,9000)",org,org,org);
  jdbc.update("""
      INSERT INTO fr_fin_refund(company_id,receipt_id,amount_cents,status,date,refund_direction,replaced_by_id)
      VALUES (?,201,1000,'已核实','2026-10-31','client',NULL),(?,201,3000,'已核实','2026-11-01','client',NULL),
             (?,201,8888,'已作废','2026-10-31','client',NULL),(?,201,9999,'已核实','2026-10-31','client',8)
      """,org,org,org,org);
  jdbc.update("INSERT INTO fr_eng_project VALUES(301,?,NULL,504),(302,?,NULL,505)",org,org);
  jdbc.update("""
      INSERT INTO fr_eng_collection_term VALUES
      (?,301,'START',5000,'2026-10-30 16:00:00+00'),(?,302,'START',90000,'2026-10-30 16:00:00+00'),
      (?,301,'TAIL',850,'2026-10-31 16:00:00+00')
      """,org,org,org);
  // A linked receipt not yet eligible must NOT fall back to the engineering entry's amount.
  // The cash allocated to a visible official term also cannot be counted as legacy engineering cash.
  jdbc.update("""
      INSERT INTO fr_eng_collection(company_id,project_id,stage,amount_cents,receipt_id,occurred_at)
      VALUES (?,301,'START',1200,NULL,'2026-10-31'),(?,301,'START',88000,204,'2026-10-31'),
             (?,301,'START',88000,205,'2026-10-31'),(?,301,'START',88000,206,'2026-10-31'),
             (?,301,'START',300,NULL,'2026-11-01'),(?,302,'START',7000,201,'2026-10-31')
      """,org,org,org,org,org,org);
  // A different company's receipt 205 is not a zero receipt. Quarantine just that
  // agreement, then remove the bad link and verify the original month-by-month assertions.
  var ambiguous=operating.analytics(boss,"2026-10");
  assertThat((Map<String,Object>)ambiguous.get("totals")).containsEntry("agreementReviewCount",1L)
      .containsEntry("verifiedReceivableCents",10000L).containsEntry("verifiedCollectedCents",13000L)
      .doesNotContainKeys("receivableCents","collectedCents");
  assertThat((Map<String,Object>)ambiguous.get("verifiedReceivableAging")).containsEntry("undated",0L);
  jdbc.update("DELETE FROM fr_eng_collection WHERE company_id=? AND receipt_id=205",org);
  var october=operating.analytics(boss,"2026-10");
  var november=operating.analytics(boss,"2026-11");
  assertThat(((Map<?,?>)october.get("totals")).get("collectedCents")).isEqualTo(14200L);
  assertThat(((Map<?,?>)october.get("totals")).get("receivableCents")).isEqualTo(13800L);
  assertThat(((Map<?,?>)october.get("receivableAging")).get("notDue")).isEqualTo(10000L);
  assertThat(((Map<?,?>)october.get("receivableAging")).get("undated")).isEqualTo(3800L);
  assertThat(((Map<?,?>)november.get("totals")).get("collectedCents")).isEqualTo(22500L);
  assertThat(((Map<?,?>)november.get("totals")).get("receivableCents")).isEqualTo(5350L);
  assertThat(((Map<?,?>)november.get("receivableAging")).get("d1_30")).isEqualTo(1000L);
  assertThat(((Map<?,?>)november.get("receivableAging")).get("undated")).isEqualTo(2350L);
  assertThat(JsonUtils.toJsonString(operating.analytics(boss,"2026-10"))).isEqualTo(JsonUtils.toJsonString(october));
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void todayNotMonthEndDeterminesTheCurrentBriefIncludingTrendAndAge(){
  createHomeTables();
  var boss=fixture.post(fixture.store().orgId(),"boss",null);
  long org=boss.orgId();
  var today=java.time.LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
  String month=java.time.YearMonth.from(today).toString();
  jdbc.execute("SET LOCAL TIME ZONE 'UTC'");
  jdbc.update("INSERT INTO fr_sale_contract(id,company_id,status,signed_date) VALUES(1,?,'SIGNED',?)",org,today);
  jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,amount_cents,due_date) VALUES(2,?,1,100000,?)",org,today);
  jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type) VALUES(3,?,70000,'已登记',?,'business'),(4,?,30000,'已登记',?,'business')",org,today,org,today.plusDays(1));
  jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,1,2,3,50000),(?,1,2,4,30000)",org,org);
  jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,date,refund_direction) VALUES(5,?,3,10000,'已核实',?,'client'),(6,?,3,9000,'已核实',?,'client')",org,today,org,today.plusDays(1));
  jdbc.update("INSERT INTO fr_customer(id,company_id,name) VALUES(11,?,'当月原单')",org);
  jdbc.update("UPDATE fr_sale_contract SET customer_id=11 WHERE company_id=?",org);
  jdbc.update("UPDATE fr_sale_payment_stage SET customer_id=11, stage='START', deleted=false WHERE company_id=?",org);
  var brief=operating.analytics(boss,month);
  assertThat((Map<String,Object>)brief.get("totals")).containsEntry("receivableCents",60000L)
      .containsEntry("collectedCents",40000L).containsEntry("collectionRate",0.4d);
  assertThat(brief.get("asOf")).isEqualTo(today.toString());
  assertThat((Map<String,Object>)brief.get("receivableAging")).containsEntry("notDue",60000L);
  assertThat(((List<Map<String,Object>>)brief.get("trend")).get(5))
      .containsEntry("period",month).containsEntry("incomeCents",70000L).containsEntry("paidCents",10000L);
  assertThat(((Number)((List<Map<String,Object>>)brief.get("incomeComposition")).get(0).get("cents")).longValue()).isEqualTo(70000L);
  var home=new HomeMetricsService(jdbc);
  assertThat(home.detail(boss,"owner",month,"receivable",1,true)).containsEntry("centsExact","60000");
  assertThat(home.detail(fixture.post(org,"finance",null),"finance",month,"receivable",1,true)).containsEntry("centsExact","60000");
 }

 @Test @org.springframework.transaction.annotation.Transactional
 void operatingLegacyTermsTestTheExplicitBindingBeforeAnyCustomerMatch() {
  createTables();
  jdbc.execute("SET LOCAL TIME ZONE 'UTC'");
  var boss=fixture.post(fixture.store().orgId(),"boss",null);
  long org=boss.orgId();
  jdbc.update("""
      INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date)
      VALUES (11,?,901,'SIGNED','2026-09-01'),(12,?,902,'VOIDED','2026-09-01'),(13,?,903,'WAIT_SIGN',NULL),
             (14,?,905,'SIGNED','2026-09-01'),(15,?,906,'VOIDED','2026-09-01')
      """,org,org,org,org+1,org);
  jdbc.update("""
      INSERT INTO pf_command_event(domain,aggregate_type,aggregate_id,org_id,revision,command,occurred_at)
      VALUES ('franchise','fr-sale-contract',12,?,1,'sale-contract-sign','2026-08-31 16:00:00+00'),
             ('franchise','fr-sale-contract',12,?,2,'sale-contract-void','2026-10-31 16:00:00+00'),
             ('franchise','fr-sale-contract',15,?,2,'sale-contract-void','2026-10-31 16:00:00+00')
      """,org,org,org);
  jdbc.update("""
      INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,amount_cents,due_date,deleted)
      VALUES (21,?,11,20000,'2026-12-01',false),(22,?,12,7500,NULL,true)
      """,org,org);
  // Bound-to-unsigned is not "unbound"; same-client signed history is only consulted without a binding.
  // A signed-then-voided contract suppresses revival of legacy terms, but a never-signed one does not.
  jdbc.update("""
      INSERT INTO fr_eng_project(id,company_id,sale_contract_id,customer_id)
      VALUES (31,?,13,901),(32,?,NULL,901),(33,?,12,902),(34,?,NULL,905),(35,?,NULL,906),(36,?,NULL,907)
      """,org,org,org,org,org,org);
  jdbc.update("""
      INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents,create_time)
      SELECT ?::bigint,id,'START',amount,'2026-09-01 00:00:00+08'::timestamptz
      FROM (VALUES (31,1000),(32,7000),(33,10000),(34,2000),(35,3000),(36,4000)) x(id,amount)
      """,org);
  // Formal allocation suppresses the legacy copy from the recorded collection date, even
  // if that receipt never contributes cash (revoked here). It must not suppress earlier months.
  jdbc.update("""
      INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type)
      VALUES (41,?,18000,'已撤销','2026-11-01','business')
      """,org);
  jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,11,21,41,18000)",org);
  jdbc.update("""
      INSERT INTO fr_eng_collection(company_id,project_id,stage,amount_cents,receipt_id,occurred_at)
      VALUES (?,36,'START',18000,41,'2026-11-01')
      """,org);
  var october=operating.analytics(boss,"2026-10");
  assertThat(((Map<?,?>)october.get("totals")).get("receivableCents")).isEqualTo(37500L);
  assertThat(((Map<?,?>)october.get("receivableAging")).get("undated")).isEqualTo(17500L);
  var november=operating.analytics(boss,"2026-11");
  assertThat(((Map<?,?>)november.get("totals")).get("receivableCents")).isEqualTo(26000L);
  assertThat(((Map<?,?>)november.get("receivableAging")).get("undated")).isEqualTo(6000L);
  assertThat(((Map<?,?>)november.get("totals")).get("collectedCents")).isEqualTo(0L);
  assertThat(JsonUtils.toJsonString(operating.analytics(boss,"2026-10"))).isEqualTo(JsonUtils.toJsonString(october));
 }


 private void createTables(){
  createTablesWithMigratedCommands();
  jdbc.execute("CREATE TEMP TABLE pf_command_event(domain text,aggregate_type text,aggregate_id bigint,org_id bigint,revision bigint,command text,occurred_at timestamptz,id bigint,payload jsonb,actor_user_id bigint,actor_role_code text)");
 }

 private void createTablesWithMigratedCommands(){
  // Transaction-local temporary contract tables prevent older fixtures in the shared database from changing this test.
  jdbc.execute("CREATE TEMP TABLE fr_fin_fund_movement(company_id bigint, kind text, receipt_id bigint, payment_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_fin_receipt(id bigint,company_id bigint,amount_cents bigint,status text,received_date date,source_type text,source_ref text,name text,registrar_user_id bigint,deleted boolean DEFAULT false,book_id bigint,customer_id bigint,project_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_fin_book(id bigint,company_id bigint,project_id bigint,customer_id bigint,commission_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_fin_payment(id bigint,company_id bigint,payable_id bigint,amount_cents bigint,pending_link_cents bigint,status text,pay_date date,funding_type text,operator_user_id bigint,voided_at timestamptz,deleted boolean DEFAULT false)");
  jdbc.execute("CREATE TEMP TABLE fr_fin_refund(id bigint,company_id bigint,receipt_id bigint,payment_id bigint,amount_cents bigint,status text,date date,replaced_by_id bigint,refund_direction text,funding_type text,deleted boolean DEFAULT false)");
  jdbc.execute("CREATE TEMP TABLE fr_fin_payable_terms(company_id bigint, payable_id bigint, version bigint, effective_date date, total_cents bigint, due_date date, kind text)");
  jdbc.execute("CREATE TEMP TABLE fr_fin_payable(id bigint,company_id bigint,total_cents bigint,source_type text,source_ref text,business_date date,create_time timestamptz default now(),due_date date,recipient text,status text DEFAULT '进行中',update_time timestamptz,deleted boolean DEFAULT false)");
  jdbc.execute("CREATE TEMP TABLE fr_sale_contract(id bigint,company_id bigint,customer_id bigint,status text,deleted boolean default false,signed_date date)");
  jdbc.execute("CREATE TEMP TABLE fr_sale_payment_stage(id bigint,company_id bigint,contract_id bigint,amount_cents bigint,deleted boolean default false,due_date date)");
  jdbc.execute("CREATE TEMP TABLE fr_sale_stage_receipt(company_id bigint,contract_id bigint,stage_id bigint,receipt_id bigint,amount_cents bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_sale_stage_before_change(company_id bigint,stage_id bigint,contract_revision bigint,effective_on date,amount_cents bigint,due_date date,deleted boolean)");
  jdbc.execute("CREATE TEMP TABLE fr_eng_project(id bigint,company_id bigint,sale_contract_id bigint,customer_id bigint,source_commission_id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_eng_collection_term(company_id bigint,project_id bigint,stage text,amount_cents bigint,create_time timestamptz,id bigint)");
  jdbc.execute("CREATE TEMP TABLE fr_eng_collection(company_id bigint,project_id bigint,stage text,amount_cents bigint,receipt_id bigint,occurred_at date,id bigint GENERATED ALWAYS AS IDENTITY)");
 }
}
