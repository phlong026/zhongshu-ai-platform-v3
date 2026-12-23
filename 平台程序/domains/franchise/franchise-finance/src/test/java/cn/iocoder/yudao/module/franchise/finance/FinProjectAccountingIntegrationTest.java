package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinCashOverviewController;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinProjectAccountingController;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinProjectLedgerController;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.*;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import java.time.LocalDate;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import org.mockito.Mockito;
import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@Import({FinEvidenceService.class,FinPayrollService.class,FinReconciliationService.class,FinFundMovementService.class,FinCashOverviewService.class,FinProjectLedgerService.class,FinProjectAccountingService.class,FinProjectAccountingAccess.class,FinWorkbenchService.class,FinReceiptService.class,
    FinPaymentService.class,FinRefundService.class,FranchiseCommands.class,CommandLogImpl.class,
    FinRefundThreeDirectionIntegrationTest.Config.class})
class FinProjectAccountingIntegrationTest extends FranchisePgIntegrationTest {
    @Test void closerColumnAlonePreservesThePriorFinancialConfirmationButRealCommissionStillTriggersReview(){
        var before=accounting.get(finance,project);
        accounting.confirm(finance,project,"original-at-signing",command(before));
        var saved=accounting.get(finance,project).get("latestSnapshot");
        boolean alreadyMigrated=Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='fr_sale_contract' AND column_name='actual_closer_user_id')",Boolean.class));
        if(!alreadyMigrated)jdbc.execute("ALTER TABLE fr_sale_contract ADD COLUMN actual_closer_user_id bigint CHECK(actual_closer_user_id IS NULL OR actual_closer_user_id>0)");
        try{
            var after=accounting.get(finance,project);
            assertThat(after).containsEntry("state","CURRENT").containsEntry("sourceHash",before.get("sourceHash"))
                .containsEntry("latestSnapshot",saved).containsEntry("projectContributionProfitCents",before.get("projectContributionProfitCents"));
            assertThat(accounting.review(finance)).isEmpty();
            // This is an actual new project obligation in the financial ledger; it is never projected from the closer field.
            jdbc.update("INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient,status,source_type) VALUES(?,?,?,'回款提成',2000,'本项目成交人','进行中','performance')",IdWorker.getId(),finance.orgId(),project);
            var changed=accounting.get(finance,project);
            assertThat(changed).containsEntry("state","STALE").containsEntry("latestSnapshot",saved);
            assertThat(changed.get("payableOutstandingCents")).isNotEqualTo(before.get("payableOutstandingCents"));
            assertThat(accounting.review(finance)).singleElement().satisfies(r->assertThat(r.id()).isEqualTo(Long.toString(project)));
        }finally{
            if(!alreadyMigrated)jdbc.execute("ALTER TABLE fr_sale_contract DROP COLUMN actual_closer_user_id");
        }
    }
    @Resource cn.iocoder.yudao.module.platform.org.SystemDirectory projectReviewDirectory;
    @Test void confirmedReviewQueryReadsOnlyTheStoresConfirmedProjectSet() throws Exception {
        // The cohort is intentionally broader than the confirmed set; unrelated store/project rows must be excluded.
        long pid=IdWorker.getId(),rid=IdWorker.getId(),snap=IdWorker.getId(),org=finance.orgId();
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) SELECT ?::bigint+n,?, '核算复验'||n,'SETTLED' FROM generate_series(1,32) n",pid,org);
        jdbc.update("INSERT INTO fr_fin_project_accounting(id,company_id,project_id,version,source_hash,snapshot,note,confirmed_by,confirmed_post_id) SELECT ?::bigint+n,?,?::bigint+n,1,repeat('0',64),'{}','已核对历史账',?,? FROM generate_series(1,12) n",snap,org,pid,finance.userId(),finance.postId());
        jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,project_id,name,amount_cents,source_type,status,received_date,registrar_user_id) SELECT ?::bigint+n,?,?::bigint+1+(n%32),'测试资金原单',100,'manual','已登记',current_date,? FROM generate_series(1,960) n",rid,org,pid,finance.userId());
        long q=IdWorker.getId(),m=IdWorker.getId(),f=IdWorker.getId();
        jdbc.update("INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient,source_type) SELECT ?::bigint+n,?,?::bigint+1+(n%32),'现场费',200,'临时对应人','manual' FROM generate_series(1,960) n",q,org,pid);
        jdbc.update("INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,operator_user_id,pay_date) SELECT ?::bigint+n,?,?::bigint+n,100,?,current_date FROM generate_series(1,960) n",m,org,q,finance.userId());
        jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,reason,operator_user_id,date) SELECT ?::bigint+n,?,?::bigint+n,10,'退还客户',?,current_date FROM generate_series(1,320) n",f,org,rid,finance.userId());
        jdbc.execute("ANALYZE fr_fin_payable");jdbc.execute("ANALYZE fr_fin_payment");jdbc.execute("ANALYZE fr_fin_refund");
        jdbc.execute("ANALYZE fr_fin_receipt");jdbc.execute("ANALYZE fr_fin_project_accounting");jdbc.execute("ANALYZE fr_eng_project");
        assertThat(accounting.review(finance)).hasSize(12).allMatch(r->!r.ready());
        assertThat(new cn.iocoder.yudao.module.franchise.finance.todo.ProjectAccountingReviewTodoProvider(accounting,projectReviewDirectory).list(finance)).isEmpty();
        String path=System.getProperty("project.review.explain");
        if(path!=null)Files.writeString(Path.of(path),jdbc.queryForObject("EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) "+FinProjectAccountingService.REVIEW_SCOPE,String.class,org));
    }
    @Test void projectReviewTodoOnlyTracksAConfirmedChangedOriginalAndOldKeyDoesNotClearIt(){
        var provider=new cn.iocoder.yudao.module.franchise.finance.todo.ProjectAccountingReviewTodoProvider(accounting,projectReviewDirectory);
        assertThat(provider.list(finance)).isEmpty();
        String scope="project:"+project;
        workbench.register(finance,"review-first",entry(scope,"receipt",7000,"COMPANY"));
        var original=accounting.get(finance,project);var v1=command(original);
        accounting.confirm(finance,project,"review-v1",v1);assertThat(provider.list(finance)).isEmpty();
        // Same amount, different original evidence. A net-only comparison would miss this.
        long extra=workbench.register(finance,"review-extra",entry(scope,"receipt",1700,"COMPANY"));
        refunds.register(finance,"review-refund",new FinRefundService.RegisterCommand(extra,1700,"业主当日退回",LocalDate.now(),null,null,null));
        var changed=accounting.get(finance,project);assertThat(changed).containsEntry("state","STALE").containsEntry("netReceivedCents",original.get("netReceivedCents"));
        assertThat(provider.list(finance)).singleElement().satisfies(row->{
            assertThat(row.appPath()).isEqualTo("/pages/admin/accounting/index?projectId="+project);
            assertThat(row.actionable()).isTrue();assertThat(row.amountCents()).isNull();
        });
        accounting.confirm(finance,project,"review-v1",v1);
        assertThat(provider.list(finance)).hasSize(1);
        accounting.confirm(finance,project,"review-v2",command(changed));assertThat(provider.list(finance)).isEmpty();
        var boss=fixture.post(finance.orgId(),"boss",null);directory(boss);actor(boss);assertThat(provider.list(boss)).isEmpty();
        var other=fixture.post(fixture.store().orgId(),"finance",null);directory(other);actor(other);assertThat(provider.list(other)).isEmpty();
    }
 @Test void missingCashProofOnlyFillsExplicitEmptyFieldsOnTheSameOrdinaryOriginal() throws Exception {
  var post=finance;long org=post.orgId();long file=IdWorker.getId(),account=IdWorker.getId();
  Mockito.when(serviceAccounts.requireServiceAccount(org)).thenReturn(account);
  var authorizedAsset=new cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor(org,account,post.userId(),post.postId());
  Mockito.when(assets.validateReference(authorizedAsset,file,Set.of("FIN_VOUCHER"))).thenReturn(true);
  var day=LocalDate.now().minusDays(49);
  long in=receiptService.register(post,"proof-in",new FinReceiptService.RegisterCommand("manual",null,"普通收款",40000,day,"bank",null,null,null,null,null,null));
  long out=workbench.register(post,"proof-out",new FinWorkbenchService.EntryCommand("company","expense","现场运费","物流",40000,day,"运输商","现金",null,null));
  long refund=refunds.registerExpense(post,"proof-expense-return",new FinRefundService.ExpenseRefundCommand(out,1000,"运输退回",day,null,null,null,"COMPANY"));
  long q=jdbc.queryForObject("SELECT payable_id FROM fr_fin_payment WHERE id=?",Long.class,out);
  long over=payments.register(post,"proof-over",new FinPaymentService.PaymentCommand(q,5000,day,null,null,"COMPANY",null,null,"现金"));
  // The 1,000-cent real supplier refund reopened that part of the payable; only 4,000 of the 5,000 is pending.
  assertThat(jdbc.queryForMap("SELECT amount_cents,pending_link_cents,link_status FROM fr_fin_payment WHERE id=?",over))
    .containsEntry("amount_cents",5000L).containsEntry("pending_link_cents",4000L).containsEntry("link_status","PENDING_LINK");
  assertThatThrownBy(()->evidence.original(post,"payment",over)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
  var m=Long.toString(in);var provider=new cn.iocoder.yudao.module.franchise.finance.todo.FinEvidenceTodoProvider(evidence,systemDirectory);
  for(String withdrawn:List.of("franchise:fin:query","franchise:fin:register")){
   var limited=Mockito.mock(cn.iocoder.yudao.module.platform.org.SystemDirectory.class);
   Mockito.when(limited.roleHasPermission(Mockito.eq(post.roleCode()),Mockito.anyString()))
    .thenAnswer(i->!withdrawn.equals(i.getArgument(1)));
   assertThat(new cn.iocoder.yudao.module.franchise.finance.todo.FinEvidenceTodoProvider(evidence,limited).list(post)).isEmpty();
  }
  assertThat(provider.list(post)).extracting(cn.iocoder.yudao.module.platform.workflow.TodoItem::key).contains("fr-fin-evidence:receipt:"+in,"fr-fin-evidence:payment:"+out,"fr-fin-evidence:refund:"+refund);
  assertThat(provider.list(post)).filteredOn(t->t.key().equals("fr-fin-evidence:receipt:"+in)).singleElement()
    .satisfies(t->assertThat(t.appPath()).endsWith("&evidenceType=receipt&evidenceId="+in).doesNotContain("messageType","messageObject"));
  assertThat(evidence.original(post,"receipt",in)).isEqualTo(new FinEvidenceService.Original("receipt",m,"普通收款",day.toString(),"40000",true,true));
  workbench.supplement(post,in,"proof-note",new FinWorkbenchService.Supplement("receipt","稍后补附件",null));
  assertThat(evidence.original(post,"receipt",in).missingNumber()).isTrue();
  var one=new FinEvidenceService.Fill("  TEST-"+org+"  ",null);
  evidence.fill(post,"receipt",in,"proof-one",one);
  assertThat(evidence.original(post,"receipt",in)).isEqualTo(new FinEvidenceService.Original("receipt",m,"普通收款",day.toString(),"40000",false,true));
  long otherBank=receiptService.register(post,"proof-other-bank",new FinReceiptService.RegisterCommand("manual",null,"同额银行收款",40000,day,"bank",null,null,null,null,null,null));
  cn.iocoder.yudao.module.franchise.test.FranchiseAssertions.assertError(()->evidence.fill(post,"receipt",otherBank,"proof-reused",one),cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.TXN_NO_OCCUPIED);
  assertThatThrownBy(()->evidence.fill(post,"receipt",in,"proof-overwrite",new FinEvidenceService.Fill("OTHER",null))).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
  assertThat(evidence.original(post,"payment",out).missingNumber()).isFalse();
  evidence.fill(post,"receipt",in,"proof-two",new FinEvidenceService.Fill(null,file));evidence.fill(post,"receipt",in,"proof-one",one);
  assertThat(evidence.missing(post)).extracting(FinEvidenceService.Original::id).doesNotContain(m);
  assertThat(evidence.original(post,"refund",refund).missingNumber()).isFalse();
  evidence.fill(post,"refund",refund,"proof-r",new FinEvidenceService.Fill(null,file));
  assertThat(jdbc.queryForMap("SELECT amount_cents,payable_id FROM fr_fin_payment WHERE id=?",out).get("amount_cents")).isEqualTo(40000L);
  long cash=workbench.register(post,"proof-cash",new FinWorkbenchService.EntryCommand("company","receipt","现金收款","服务",40000,day,"客户","现金",null,null));
  assertThat(evidence.original(post,"receipt",cash).missingNumber()).isFalse();
  assertThatThrownBy(()->evidence.fill(post,"receipt",cash,"proof-impossible",new FinEvidenceService.Fill("CASHNUMBER",null))).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
  assertThat(evidence.accepted(post,"receipt",in,"proof-one")).isTrue();
  assertThat(evidence.accepted(post,"receipt",in,"unreturned")).isFalse();
  assertThatThrownBy(()->evidence.accepted(post,"receipt",otherBank,"proof-one")).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
  var http=MockMvcBuilders.standaloneSetup(new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinEvidenceController(evidence,currentPost)).build();
  http.perform(get("/franchise/finance/evidence/receipt/{id}/receipt",in).param("key","proof-two")).andExpect(status().isOk()).andExpect(jsonPath("$.data").value(true));
  long stage=refundStage("FLOW-CASH",10000),allocation=stageReceipt(stage,4000);
  assertThat(evidence.missing(post)).extracting(FinEvidenceService.Original::id).doesNotContain(Long.toString(allocation),m);
  jdbc.update("UPDATE fr_fin_payment SET deleted=true WHERE id=?",out);
  assertThat(evidence.missing(post)).extracting(FinEvidenceService.Original::id).doesNotContain(Long.toString(out),Long.toString(refund));
  assertThatThrownBy(()->evidence.fill(post,"payment",out,"proof-deleted",one)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
  var other=fixture.post(fixture.store().orgId(),"finance",null);directory(other);actor(other);
  assertThatThrownBy(()->evidence.original(other,"receipt",in)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
  assertThat(evidence.accepted(other,"receipt",in,"proof-one")).isFalse();

 }
    @Test @SuppressWarnings("unchecked")
    void payableSplitRetainsPaidCashAndCountsZeroBalanceCancellations() throws Exception {
        long org=finance.orgId();
        String scope="project:"+project;
        var ids=new ArrayList<Long>();
        for (int i=0;i<2;i++) {
            long due=i==0?10000:4000, paid=i==0?3000:4000;
            long q=payments.registerPayable(finance,"a06-registered-"+i,
                    new FinPaymentService.PayableCommand(org,project,"engineering",due,"材料商"+i,"原材料凭据"+i));
            ids.add(q);
            long material=IdWorker.getId(), supply=IdWorker.getId();
            jdbc.update("INSERT INTO fr_eng_material(id,company_id,project_id,name) VALUES(?,?,?,'材料')",material,org,project);
            jdbc.update("INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,payable_id,quantity,status) VALUES(?,?,?,?,?,1,'READY_FINANCE')",
                    supply,org,project,material,q);
            payments.register(finance,"a06-paid-"+i,new FinPaymentService.PaymentCommand(
                    q,paid,LocalDate.now(BusinessDateGuard.BUSINESS_ZONE),null,null,"COMPANY",null,null,"现金"));
            jdbc.update("UPDATE fr_eng_supply SET quantity=0,status='CANCELLED' WHERE id=?",supply);
            jdbc.update("""
                INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,org_id,revision,command,payload,actor_user_id,payload_hash)
                VALUES(?,'franchise','fr-eng-project',?,?,?,'eng-material-adjust',jsonb_build_object('materialId',?::text,'quantity',0)::text,?,repeat('a',64))
                """,IdWorker.getId(),project,org,i+1,material,finance.userId());
        }
        workbench.register(finance,"a06-normal",new FinWorkbenchService.EntryCommand(
                scope,"payable","其他费用","其他费用",2000,LocalDate.now(BusinessDateGuard.BUSINESS_ZONE),"代办",null,null,null));
        jdbc.update("INSERT INTO fr_eng_expense(id,company_id,project_id,name,purpose,amount_cents,author_user_id) VALUES(?,?,?,'确认未挂账','LABOR',700,?)",
                IdWorker.getId(),org,project,finance.userId());
        var ledger=workbench.ledger(org,scope);
        var s=(Map<String,Object>)ledger.get("summary");
        assertThat(((Number)s.get("outstanding_cents")).longValue()).isEqualTo(2000);
        assertThat(((Number)s.get("committed_cents")).longValue()).isEqualTo(16700);
        assertThat(((Number)s.get("paid_cents")).longValue()).isEqualTo(7000);
        assertThat(s).containsEntry("posted_outstanding_cents","9000").containsEntry("material_review_cents","7000")
                .containsEntry("material_review_count",2L).containsEntry("actionable_outstanding_cents","2000")
                .containsEntry("unlinked_expense_cents","700").containsEntry("contract_linked",true);
        assertThat((List<Map<String,Object>>)ledger.get("entries")).filteredOn(r->"CANCELLED".equals(r.get("payable_hold")))
                .extracting(r->r.get("payable_id")).containsExactlyInAnyOrder(ids.get(0).toString(),ids.get(1).toString());
        assertThat((Map<String,Object>)ledger.get("accounting")).containsEntry("payableOutstandingCents","2000")
                .containsEntry("postedOutstandingCents","9000").containsEntry("materialReviewCents","7000")
                .containsEntry("materialReviewCount",2L).containsEntry("actionableOutstandingCents","2000")
                .containsEntry("unlinkedExpenseCents","700").containsEntry("companyNetPaidCents","7000");
        var page=projectLedger.pageInSection(org,project,1,20,"payables");
        assertThat(page.entries().getList()).filteredOn(r->ids.contains(r.id())).hasSize(2)
                .allSatisfy(r->{
                    assertThat(r.details().payableRemainingCents()).isEqualTo("0");
                    assertThat(r.details().payableHold()).isEqualTo("CANCELLED");
                    assertThat(r.details().postedRemainingCents()).isEqualTo(r.id()==ids.get(0)?"7000":"0");
                });
        var path=System.getProperty("ledger.fixture.a06Path");
        if(path!=null) Files.writeString(Path.of(path),cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(
                Map.of("ledger",ledger,"page",page)));
        var manager=fixture.post(org,"project-manager",null);
        var boss=fixture.post(org,"boss",null);
        jdbc.update("UPDATE fr_eng_project SET manager_user_id=? WHERE id=?",manager.userId(),project);
        var hidden=projectLedger.managerPage(manager,project,1,20,"payables",accounting);
        assertThat(cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(hidden.summary()))
                .doesNotContain("postedOutstandingCents","materialReviewCount","unlinkedExpenseCents");
        projectLedger.saveManagerAccess(boss,project,manager.userId(),List.of("payments"));
        var visible=projectLedger.managerPage(manager,project,1,20,"payables",accounting);
        assertThat(cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(visible.summary()))
                .contains("\"postedOutstandingCents\":\"9000\"","\"materialReviewCount\":\"2\"","\"actionableOutstandingCents\":\"2000\"")
                .doesNotContain("unlinkedExpenseCents");
        assertThat(visible.breakdown().list()).extracting(FinProjectAccountingService.BreakdownLine::amountCents).containsExactly("2000");
        jdbc.update("UPDATE fr_eng_supply SET quantity=2,status='PENDING_TERMS' WHERE payable_id=?",ids.get(0));
        assertThat((Map<String,Object>)workbench.ledger(org,scope).get("summary"))
                .containsEntry("material_review_count",1L).containsEntry("material_review_cents","0")
                .containsEntry("other_hold_count",1L).containsEntry("other_hold_cents","7000")
                .containsEntry("posted_outstanding_cents","9000").containsEntry("actionable_outstanding_cents","2000");
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?",project);
        assertThat((Map<String,Object>)workbench.ledger(org,scope).get("summary")).containsEntry("contract_linked",false);
        assertThat(jdbc.queryForObject("SELECT sum(amount_cents) FROM fr_fin_payment WHERE project_id=?",Long.class,project)).isEqualTo(7000);
    }

    @Test void explicitCompanyAssignmentResolvesAnUncategorisedHistoricalPayment() {
        var date = LocalDate.now();
        var month = java.time.YearMonth.from(date).toString();
        long id = workbench.register(finance,"audit-old-payable",new FinWorkbenchService.EntryCommand(
            "company","payable","历史运费","其他费用",18000,date,"车队",null,null,null));
        jdbc.update("UPDATE fr_fin_payable SET category=NULL WHERE id=?",id);
        payments.register(finance,"audit-old-payment",new FinPaymentService.PaymentCommand(
            id,18000,date,null,null,"COMPANY",null,null,"现金"));
        long before = cash.entries(finance,month,"unassigned",1,30).getTotal();
        workbench.assignPayable(finance,id,"audit-assign-company",new FinWorkbenchService.Assignment("company","门店日常开支",":"));
        long after = cash.entries(finance,month,"unassigned",1,30).getTotal();
        long count = jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE aggregate_id=? AND command='fin-payable-assign'",Long.class,id);

        assertThat(before).isEqualTo(1);
        assertThat(after).isZero();
        var classified=cash.entries(finance,month,"company:其他费用",1,30);
        assertThat(classified.getTotal()).isEqualTo(1);
        assertThat(classified.getList().get(0)).containsEntry("payableId",Long.toString(id));
        assertThat(jdbc.queryForObject("SELECT sum(amount_cents) FROM fr_fin_payment WHERE payable_id=?",Long.class,id)).isEqualTo(18000L);
        assertThat(count).isEqualTo(1);
    }

    @Test void purchaseBatchEvidenceUsesOneTransferWithoutCountingCashTwice() {
        var date=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        var month=java.time.YearMonth.from(date).toString();
        var ids=new java.util.ArrayList<Long>();
        for(int i=0;i<3;i++) {
            long amount=i==1?20000:10000;
            long payable=workbench.register(finance,"batch-due-"+i,new FinWorkbenchService.EntryCommand(
                "company","payable","合成测试采购 "+i,"其他费用",amount,date,"测试供应商 "+i,null,null,null));
            ids.add(payments.register(finance,"batch-pay-"+i,new FinPaymentService.PaymentCommand(
                payable,amount,date,i==0?"one-real-transfer":null,null,"COMPANY",null,null,"公司账户")));
        }
        long batch=IdWorker.getId(),voucher=IdWorker.getId();
        for(int i=0;i<2;i++) {
            jdbc.update("""
                INSERT INTO fr_fin_purchase_allocation(company_id,batch_id,supply_id,payment_id,transaction_no,amount_cents,total_cents)
                VALUES(?,?,?,?,?,?,30000)
                """,finance.orgId(),batch,IdWorker.getId(),ids.get(i),"one-real-transfer",i==0?10000:20000);
            jdbc.update("UPDATE fr_fin_payment SET voucher_file_id=? WHERE id=?",voucher,ids.get(i));
        }
        var rows=cash.entries(finance,month,"ALL",1,30).getList();
        assertThat(rows).hasSize(3);
        for(long id:ids.subList(0,2))assertThat(rows).filteredOn(r->Long.toString(id).equals(r.get("id")))
            .singleElement().satisfies(r->assertThat(r).containsEntry("voucherFileId",Long.toString(voucher)).containsEntry("missingEvidence",false));
        assertThat(rows).filteredOn(r->Long.toString(ids.get(2)).equals(r.get("id"))).singleElement()
            .satisfies(r->assertThat(r).containsEntry("missingEvidence",true));
        assertThat((Map<String,Object>)cash.overview(finance,month).get("month")).containsEntry("netPaymentsCents","40000");
        jdbc.update("UPDATE fr_fin_payment SET voucher_file_id=NULL WHERE id=?",ids.get(1));
        assertThat(cash.entries(finance,month,"ALL",1,30).getList()).filteredOn(r->Long.toString(ids.get(1)).equals(r.get("id")))
            .singleElement().satisfies(r->assertThat(r).containsEntry("missingEvidence",true));
    }

    @Test void purchaseBatchRejectsVoidingEitherSplitButKeepsRealExpenseReturns() {
        var date = LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
        var month = java.time.YearMonth.from(date).toString();
        long batch = IdWorker.getId();
        var ids = new ArrayList<Long>();
        // 同项目、同供应商：一笔银行实付 300 分到两张应付，另有一笔独立误登记作对照。
        for (int i = 0; i < 3; i++) {
            long amount = i == 1 ? 20000 : 10000;
            long bill = payments.registerPayable(finance, "split-bill-" + i, new FinPaymentService.PayableCommand(
                    finance.orgId(), project, "engineering", amount, "合成供应商", "采购单 " + i));
            long payment = payments.register(finance, "split-pay-" + i, new FinPaymentService.PaymentCommand(
                    bill, amount, date, i == 0 ? "split-transfer" : null, null, "COMPANY", null, null, "公司账户"));
            ids.add(payment);
            if (i < 2) {
                jdbc.update("""
                    INSERT INTO fr_fin_purchase_allocation(company_id,batch_id,supply_id,payment_id,transaction_no,amount_cents,total_cents)
                    VALUES(?,?,?,?,'split-transfer',?,30000)
                    """, finance.orgId(), batch, IdWorker.getId(), payment, amount);
            }
        }

        payments.void_(finance, ids.get(2), "独立付款误录");
        payments.void_(finance, ids.get(2), "重复提交不影响批次");
        for (long id : ids.subList(0, 2)) {
            assertThatThrownBy(() -> payments.void_(finance, id, "仅分摊归属有误", "split-void-" + id))
                    .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class)
                    .hasMessageContaining("合并采购付款不能单笔作废");
        }
        assertThat(jdbc.queryForObject("""
            SELECT sum(p.amount_cents) FROM fr_fin_purchase_allocation a
            JOIN fr_fin_payment p ON p.company_id=a.company_id AND p.id=a.payment_id
            JOIN fr_fin_payable q ON q.company_id=p.company_id AND q.id=p.payable_id
            WHERE a.company_id=? AND a.batch_id=? AND a.transaction_no='split-transfer' AND a.total_cents=30000
              AND p.status='已核实' AND p.amount_cents=a.amount_cents AND q.status='已结清'
            """, Long.class, finance.orgId(), batch)).isEqualTo(30000L);
        assertThat((Map<String,Object>) cash.overview(finance, month).get("month")).containsEntry("netPaymentsCents", "30000");

        var returned = new FinRefundService.ExpenseRefundCommand(
                ids.get(1), 5000, "供应商实退", date, "split-return", null, null);
        long refund = refunds.registerExpense(finance, "split-expense-return", returned);
        assertThat(refunds.registerExpense(finance, "split-expense-return", returned)).isEqualTo(refund);
        assertThat((Map<String,Object>) cash.overview(finance, month).get("month")).containsEntry("netPaymentsCents", "25000");
        assertThat(jdbc.queryForObject("""
            SELECT owner_id FROM fr_fin_txn_no WHERE company_id=? AND txn_no='split-transfer' AND owner_type='payment'
            """, Long.class, finance.orgId())).isEqualTo(ids.get(0));
    }

    @Resource FinProjectAccountingService accounting;
    @Resource FinProjectLedgerService projectLedger;
    @Resource FinCashOverviewService cash;
    @Resource FinPayrollService payroll;
    @Resource FinWorkbenchService workbench;
    @Resource FinFundMovementService funds;
    @Resource FinReconciliationService reconciliation;
    @org.springframework.test.context.bean.override.mockito.MockitoBean cn.iocoder.yudao.module.franchise.api.AssetAccessPort assets;
    @org.springframework.test.context.bean.override.mockito.MockitoBean cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort serviceAccounts;
    @Resource FinEvidenceService evidence;
    @Resource cn.iocoder.yudao.module.platform.org.SystemDirectory systemDirectory;
    @Resource FinReceiptService receiptService;
    @Resource FinPaymentService payments;
    @Resource FinRefundService refunds;
    @Resource JdbcTemplate jdbc;
    @Resource PlatformTransactionManager transactions;
    PostSnapshot finance;
    long project,contract,commission,bookCustomer;
    private static final long TENANT=41L;
    @AfterEach void clearActor(){TenantContextHolder.clear();org.springframework.security.core.context.SecurityContextHolder.clearContext();}

    @BeforeEach void prepare() {
        finance=fixture.post(fixture.store().orgId(),"finance",null);
        jdbc.execute("CREATE TABLE IF NOT EXISTS system_users(id bigint primary key,tenant_id bigint,username varchar(64),nickname varchar(64),password varchar(100),mobile varchar(32),status int default 0,deleted int2 default 0)");
        directory(finance);actor(finance);
        // 财务模块单独运行的真实 PG 契约夹具；业务全量启动时由各领域迁移创建这些表。
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_project(id bigint primary key,company_id bigint,name text,status text,source_commission_id bigint,sale_contract_id bigint)");
        jdbc.execute("ALTER TABLE fr_eng_project ADD COLUMN IF NOT EXISTS manager_user_id bigint, "
                + "ADD COLUMN IF NOT EXISTS assigned_engineer_user_id bigint, ADD COLUMN IF NOT EXISTS revision bigint DEFAULT 1, "
                + "ADD COLUMN IF NOT EXISTS update_time timestamptz, "
                + "ADD COLUMN IF NOT EXISTS ledger_viewer_user_id bigint, ADD COLUMN IF NOT EXISTS ledger_visibility integer NOT NULL DEFAULT 0");
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_sale_contract(id bigint primary key,company_id bigint,status text,deleted boolean default false,signed_date date)");
        jdbc.execute("ALTER TABLE fr_sale_contract ADD COLUMN IF NOT EXISTS total_cents bigint");
        jdbc.execute("ALTER TABLE fr_sale_contract ADD COLUMN IF NOT EXISTS revision bigint DEFAULT 1");
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_sale_payment_stage(id bigint primary key,company_id bigint,contract_id bigint,stage text,amount_cents bigint,status text,deleted boolean default false)");
        jdbc.execute("ALTER TABLE fr_sale_payment_stage ADD COLUMN IF NOT EXISTS label text, ADD COLUMN IF NOT EXISTS sequence integer");
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_sale_stage_receipt(id bigint,company_id bigint,contract_id bigint,receipt_id bigint,stage_id bigint)");
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_closure(id bigint primary key,company_id bigint,project_id bigint,settled_at date)");
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_collection(company_id bigint,project_id bigint,receipt_id bigint)");
        jdbc.execute("ALTER TABLE fr_eng_collection ADD COLUMN IF NOT EXISTS id bigint, ADD COLUMN IF NOT EXISTS stage text, ADD COLUMN IF NOT EXISTS amount_cents bigint");
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_collection_term(company_id bigint,project_id bigint,stage text)");
        jdbc.execute("ALTER TABLE fr_eng_collection ADD COLUMN IF NOT EXISTS occurred_at date");
        jdbc.execute("ALTER TABLE fr_eng_collection_term ADD COLUMN IF NOT EXISTS id bigint, ADD COLUMN IF NOT EXISTS amount_cents bigint, ADD COLUMN IF NOT EXISTS create_time timestamptz DEFAULT now()");
        jdbc.execute("ALTER TABLE fr_sale_contract ADD COLUMN IF NOT EXISTS customer_id bigint");
        jdbc.execute("ALTER TABLE fr_sale_stage_receipt ADD COLUMN IF NOT EXISTS amount_cents bigint");
        FinExpenseSourceFixture.install(jdbc);
        jdbc.execute("""
            CREATE TABLE IF NOT EXISTS fr_eng_expense(
              id bigint PRIMARY KEY,company_id bigint NOT NULL,project_id bigint NOT NULL,name varchar(100) NOT NULL,
              purpose varchar(32) NOT NULL,amount_cents bigint NOT NULL,payable_id bigint,status varchar(16) NOT NULL DEFAULT 'REGISTERED',
              note varchar(500),author_user_id bigint NOT NULL,create_time timestamptz NOT NULL DEFAULT now(),update_time timestamptz NOT NULL DEFAULT now())
            """);
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_customer(id bigint primary key,company_id bigint,name text,phone text)");
        jdbc.execute("ALTER TABLE fr_eng_project ADD COLUMN IF NOT EXISTS customer_id bigint");
        bookCustomer=IdWorker.getId();
        jdbc.update("INSERT INTO fr_customer(id,company_id,name,phone) VALUES(?,?,'前期账客户',?)",bookCustomer,finance.orgId(),Long.toString(bookCustomer));
        project=IdWorker.getId();contract=IdWorker.getId();commission=IdWorker.getId();
        jdbc.update("INSERT INTO fr_sale_contract(id,company_id,status,signed_date,total_cents) VALUES(?,?,'SIGNED',?,100000)",contract,finance.orgId(),LocalDate.now());
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status,source_commission_id,sale_contract_id) VALUES(?,?,'项目核算','SETTLED',?,?)",project,finance.orgId(),commission,contract);
        jdbc.update("UPDATE fr_eng_project SET customer_id=? WHERE id=?",bookCustomer,project);
        jdbc.update("INSERT INTO fr_eng_closure(id,company_id,project_id,settled_at) VALUES(?,?,?,?)",IdWorker.getId(),finance.orgId(),project,LocalDate.now());
    }

    @Test void managementProfitUsesConfirmedDeltaAndUnallocatedCompanyCosts() throws Exception {
        var period=java.time.YearMonth.now(java.time.ZoneId.of("Asia/Shanghai")).toString();
        workbench.register(finance,"owner-project-cost",entry("project:"+project,"expense",30000,"COMPANY"));
        long cost=workbench.register(finance,"owner-company-cost",new FinWorkbenchService.EntryCommand(
                "company","payable","管理费","其他费用",12000,LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")),"车队",null,null,null));
        var boss=fixture.post(finance.orgId(),"boss",null);
        directory(boss);
        assertThat(cash.overview(finance,period)).doesNotContainKey("managementProfit");
        actor(boss);
        var before=cash.overview(boss,period);
        assertThat((Map<String,Object>)before.get("managementProfit")).containsEntry("profitCents","-12000");
        actor(finance);
        accounting.confirm(finance,project,"owner-confirm",command(accounting.get(finance,project)));
        workbench.register(finance,"owner-extra-cost",entry("project:"+project,"expense",5000,"COMPANY"));
        accounting.confirm(finance,project,"owner-reconfirm",command(accounting.get(finance,project)));
        actor(boss);
        var http=MockMvcBuilders.standaloneSetup(new FinCashOverviewController(cash,currentPost),
                new FinProjectAccountingController(accounting,currentPost)).build();
        var exchange=new ArrayList<Map<String,Object>>();
        var base="/franchise/finance/workbench";
        capture(http,exchange,"owner",base+"/cash-overview?period="+period,"$.data.managementProfit.profitCents","53000");
        capture(http,exchange,"owner",base+"/projects/"+project+"/accounting","$.data.projectContributionProfitCents","65000");
        var output=System.getProperty("owner.pair.output");
        if(output!=null) Files.writeString(Path.of(output),new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(exchange));
        assertThat(cash.overview(boss,period)).containsEntry("companyProfitCents",null);
        jdbc.update("UPDATE fr_fin_payable SET category=NULL WHERE id=?",cost);
        assertThat((Map<String,Object>)cash.overview(boss,period).get("managementProfit"))
                .containsEntry("profitCents",null).containsEntry("incompleteCount",1L);
    }

    @Test void financePeriodCashOverviewEntriesAndOriginalUseTheSameWindow() throws Exception {
        long org=finance.orgId(),other=fixture.store().orgId();
        String period="2026-01",range="week",asOf="2026-01-01";
        long original=IdWorker.getId(),future=IdWorker.getId(),foreign=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_fin_receipt(id,company_id,name,amount_cents,source_type,registrar_user_id,received_date) VALUES
             (?,?,'跨年前月原单',10000,'manual',?,'2025-12-29'),
             (?,?,'以后入账',5000,'manual',?,'2026-01-02'),
             (?,?,'外店同额',10000,'manual',?,'2026-01-01')
            """,original,org,finance.userId(),future,org,finance.userId(),foreign,other,finance.userId());
        assertThat(cash.overview(finance,period,range,asOf,"finance"))
             .containsEntry("role","finance").containsEntry("startDate","2025-12-29")
             .doesNotContainKeys("managementProfit","throughToday","throughMonthEnd");
        assertThat(cash.overview(finance,period)).doesNotContainKeys("range","role");
        assertThatThrownBy(()->cash.overview(finance,period,range,asOf)).isInstanceOf(RuntimeException.class);
        assertThatThrownBy(()->cash.overview(finance,"2025-12",range,asOf,"finance")).isInstanceOf(RuntimeException.class);
        assertThatThrownBy(()->cash.record(finance,period,"RECEIPT",future,false,range,asOf,"finance")).isInstanceOf(RuntimeException.class);
        assertThatThrownBy(()->cash.record(finance,period,"RECEIPT",foreign,false,range,asOf,"finance")).isInstanceOf(RuntimeException.class);
        var http=MockMvcBuilders.standaloneSetup(new FinCashOverviewController(cash,currentPost)).build();
        String base="/franchise/finance/workbench",suffix="?rangeView=finance&period="+period+"&range="+range+"&asOf="+asOf;
        var exchange=new ArrayList<Map<String,Object>>();
        capture(http,exchange,"finance-overview",base+"/cash-overview"+suffix,"$.data.month.netCashCents","10000");
        capture(http,exchange,"finance-pending",base+"/cash-entries"+suffix+"&groupKey=unassigned&pageSize=1","$.data.list[0].id",Long.toString(original));
        http.perform(get(base+"/cash-entries"+suffix+"&groupKey=unassigned&pageSize=1&countOnly=true"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(1))
                .andExpect(jsonPath("$.data.countOnly").value(true))
                .andExpect(jsonPath("$.data.startDate").value("2025-12-29"))
                .andExpect(jsonPath("$.data.list").doesNotExist())
                .andExpect(jsonPath("$.data.revision").doesNotExist());
        assertThatThrownBy(()->cash.rangedEntryCount(finance,period,"ALL",1,1,range,asOf,"finance"))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        capture(http,exchange,"finance-original",base+"/cash-record"+suffix+"&type=RECEIPT&id="+original,"$.data.row.id",Long.toString(original));
        var boss=fixture.post(org,"boss",null);
        directory(boss);actor(boss);
        assertThatThrownBy(()->cash.overview(boss,period,range,asOf,"finance")).isInstanceOf(RuntimeException.class);
        assertThat(cash.overview(boss,period,range,asOf)).containsEntry("role","owner").containsKey("managementProfit");
    }

    @Test void bossPeriodCashAndProfitShareOriginalsAcrossMonthBoundary() throws Exception {
        long org=finance.orgId(),outside=fixture.store().orgId();
        var boss=fixture.post(org,"boss",null);
        directory(boss);
        String period="2026-03",range="week",asOf="2026-03-01";
        long in=IdWorker.getId(),later=IdWorker.getId(),old=IdWorker.getId(),foreign=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_fin_receipt(id,company_id,name,amount_cents,source_type,registrar_user_id,received_date) VALUES
             (?,?,'本周期前月原单',10000,'manual',?,'2026-02-23'),
             (?,?,'以后入账',5000,'manual',?,'2026-03-02'),
             (?,?,'周期以前',4000,'manual',?,'2026-02-22'),
             (?,?,'外店同额',10000,'manual',?,'2026-03-01')
            """,in,org,finance.userId(),later,org,finance.userId(),old,org,finance.userId(),foreign,outside,finance.userId());
        long expense=workbench.register(finance,"owner-period-company-cost",new FinWorkbenchService.EntryCommand(
                "company","payable","周期公司费用","其他费用",1200,LocalDate.of(2026,2,27),"同店费用",null,null,null));
        long unclassified=workbench.register(finance,"owner-period-unassigned",new FinWorkbenchService.EntryCommand(
                "company","payable","归属待核","其他费用",900,LocalDate.of(2026,2,28),"同店待核",null,null,null));
        jdbc.update("UPDATE fr_fin_payable SET category=NULL WHERE id=?",unclassified);
        assertThatThrownBy(()->cash.overview(finance,period,range,asOf))
            .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        actor(boss);
        assertThatThrownBy(()->cash.record(boss,period,"RECEIPT",later,false,range,asOf)).isInstanceOf(RuntimeException.class);
        assertThatThrownBy(()->cash.record(boss,period,"RECEIPT",foreign,false,range,asOf)).isInstanceOf(RuntimeException.class);
        assertThatThrownBy(()->cash.overview(boss,"2026-02",range,asOf)).isInstanceOf(RuntimeException.class);
        var http=MockMvcBuilders.standaloneSetup(new FinCashOverviewController(cash,currentPost)).build();
        String url="/franchise/finance/workbench", suffix="?period="+period+"&range="+range+"&asOf="+asOf;
        var exchange=new ArrayList<Map<String,Object>>();
        capture(http,exchange,"period",url+"/cash-overview"+suffix,"$.data.month.netCashCents","10000");
        capture(http,exchange,"period",url+"/cash-entries"+suffix,"$.data.list[0].id",Long.toString(in));
        capture(http,exchange,"period",url+"/cash-record"+suffix+"&type=RECEIPT&id="+in,"$.data.row.id",Long.toString(in));
        capture(http,exchange,"period",url+"/profit-review"+suffix,"$.data.list[0].id",Long.toString(unclassified));
        actor(finance);
        assertThat(cash.overview(finance,period)).doesNotContainKeys("range","role");
        actor(boss);
        jdbc.update("UPDATE fr_fin_payable SET category='其他费用' WHERE id=?",unclassified);
        var profit=(Map<?,?>)cash.overview(boss,period,range,asOf).get("managementProfit");
        assertThat(profit.get("profitCents")).isEqualTo("-2100");
        assertThat(cash.profitReview(boss,period,1,5,range,asOf)).containsEntry("total",0L);
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable WHERE id=?",Long.class,expense)).isEqualTo(1200L);
        var output=System.getProperty("owner.period.cash.output");
        if(output!=null)Files.writeString(Path.of(output),new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(exchange));
    }

    @Test void legacyCompanyPayablesNeedBothAttributionAndBusinessDate() {
        long bill=payments.registerPayable(finance,"legacy-undated",
                new FinPaymentService.PayableCommand(finance.orgId(),null,"管理费",2400,"车队","月结"));
        var boss=fixture.post(finance.orgId(),"boss",null);
        directory(boss);
        actor(boss);
        var month=java.time.YearMonth.now(java.time.ZoneId.of("Asia/Shanghai"));
        assertThat((Map<String,Object>)cash.overview(boss,month.toString()).get("managementProfit"))
                .containsEntry("incompleteCount",1L).containsEntry("profitCents",null);
        jdbc.update("UPDATE fr_fin_payable SET category='其他费用',source_type='manual' WHERE id=?",bill);
        assertThat((Map<String,Object>)cash.overview(boss,month.toString()).get("managementProfit"))
                .containsEntry("incompleteCount",1L).containsEntry("companyExpenseCents",null);
        jdbc.update("UPDATE fr_fin_payable SET business_date=? WHERE id=?",month.atDay(1),bill);
        assertThat((Map<String,Object>)cash.overview(boss,month.toString()).get("managementProfit"))
                .containsEntry("incompleteCount",0L).containsEntry("profitCents","-2400");
        assertThat((Map<String,Object>)cash.overview(boss,month.minusMonths(1).toString()).get("managementProfit"))
                .containsEntry("incompleteCount",0L).containsEntry("profitCents","0");
    }

    @Test void bossProfitReviewSourcesMatchTheCountAndClearAfterTheOriginalIsCompleted() throws Exception {
        String period=java.time.YearMonth.now(BusinessDateGuard.BUSINESS_ZONE).toString();
        long bill=payments.registerPayable(finance,"profit-missing-date",
                new FinPaymentService.PayableCommand(finance.orgId(),null,"管理费",2400,"车队","月结"));
        assertThatThrownBy(()->cash.profitReview(finance,period,1,5))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        var boss=fixture.post(finance.orgId(),"boss",null);
        directory(boss);actor(boss);
        var http=MockMvcBuilders.standaloneSetup(new FinCashOverviewController(cash,currentPost)).build();
        http.perform(get("/franchise/finance/workbench/profit-review").param("period",period))
            .andExpect(status().isOk()).andExpect(jsonPath("$.data.total").value(1))
            .andExpect(jsonPath("$.data.list[0].id").value(Long.toString(bill)))
            .andExpect(jsonPath("$.data.list[0].sourceType").value("PAYABLE"))
            .andExpect(jsonPath("$.data.list[0].reason").value("BUSINESS_DATE"));
        assertThat(cash.profitReview(boss,period,2,1)).containsEntry("total",1L).containsEntry("list",List.of());
        jdbc.update("UPDATE fr_fin_payable SET business_date=? WHERE id=?",LocalDate.now(BusinessDateGuard.BUSINESS_ZONE),bill);
        assertThat((List<Map<String,Object>>)cash.profitReview(boss,period,1,5).get("list")).singleElement()
            .satisfies(row->assertThat(row).containsEntry("reason","ATTRIBUTION"));
        jdbc.update("UPDATE fr_fin_payable SET category='其他费用' WHERE id=?",bill);
        assertThat(cash.profitReview(boss,period,1,5)).containsEntry("total",0L).containsEntry("list",List.of());
        assertThat((Map<String,Object>)cash.overview(boss,period).get("managementProfit"))
                .containsEntry("incompleteCount",0L).containsEntry("profitCents","-2400");
    }

    @Test void profitReviewUsesOnlyActiveOwnersInTheCurrentStoreAcrossPages() {
        String period=java.time.YearMonth.now(BusinessDateGuard.BUSINESS_ZONE).toString();
        for (int i=0;i<2;i++) payments.registerPayable(finance,"f11-review-"+i,
            new FinPaymentService.PayableCommand(finance.orgId(),null,"管理费",2400+i,"车队","月结"));
        var boss=fixture.post(finance.orgId(),"boss",null);
        var other=fixture.post(fixture.store().orgId(),"boss",null);
        var coOwner=fixture.post(finance.orgId(),"boss",null);
        directory(boss);directory(other);directory(coOwner);
        actor(boss);
        var first=cash.profitReview(boss,period,1,1);
        var second=cash.profitReview(boss,period,2,1);
        assertThat(first).containsEntry("total",2L);
        assertThat(second).containsEntry("total",2L);
        assertThat(first.get("list")).isNotEqualTo(second.get("list"));
        actor(other);
        assertThat(cash.profitReview(other,period,1,5)).containsEntry("total",0L).containsEntry("list",List.of());
        actor(coOwner);
        assertThat(cash.profitReview(coOwner,period,1,1)).isEqualTo(first);
        jdbc.update("UPDATE system_users SET status=1 WHERE id=?",coOwner.userId());
        assertThatThrownBy(()->cash.profitReview(coOwner,period,1,5)).hasMessageContaining("当前岗位");
    }

    @Test void missingProjectProfitRetainsExactSnapshotIdVersionAndProject() {
        var date=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
        String period=java.time.YearMonth.from(date).toString();
        long id=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_fin_project_accounting(id,company_id,project_id,version,source_hash,snapshot,note,
                    confirmed_by,confirmed_post_id,confirmed_at)
            VALUES(?,?,?,1,repeat('a',64),'{}'::jsonb,'历史核算',?,?,?::date::timestamp AT TIME ZONE 'Asia/Shanghai')
            """,id,finance.orgId(),project,finance.userId(),finance.postId(),date);
        var boss=fixture.post(finance.orgId(),"owner",null);
        directory(boss);actor(boss);
        assertThat((Map<String,Object>)cash.overview(boss,period).get("managementProfit"))
                .containsEntry("incompleteCount",1L).containsEntry("profitCents",null);
        assertThat((List<Map<String,Object>>)cash.profitReview(boss,period,1,5).get("list")).singleElement()
            .satisfies(row->assertThat(row).containsEntry("sourceType","PROJECT_SNAPSHOT")
                .containsEntry("id",Long.toString(id)).containsEntry("projectId",Long.toString(project))
                .containsEntry("version","1").containsEntry("reason","CONTRIBUTION"));
    }

    @Test void managementProfitBooksOnlyThisMonthsCorrectionAcrossShanghaiMidnight() {
        var start=java.time.YearMonth.now(java.time.ZoneId.of("Asia/Shanghai")).atDay(1);
        for (int version=1; version<=2; version++) {
            jdbc.update("""
                INSERT INTO fr_fin_project_accounting(id,company_id,project_id,version,source_hash,snapshot,note,
                        confirmed_by,confirmed_post_id,confirmed_at)
                VALUES(?,?,?,?,repeat('a',64),jsonb_build_object('projectContributionProfitCents',?::text),
                        '复核',?,?,?::date::timestamp AT TIME ZONE 'Asia/Shanghai')
                """,IdWorker.getId(),finance.orgId(),project,version,version==1?"30000":"25000",
                    finance.userId(),finance.postId(),version==1?start.minusDays(1):start);
        }
        var boss=fixture.post(finance.orgId(),"owner",null);
        directory(boss);
        actor(boss);
        var month=java.time.YearMonth.from(start);
        assertThat((Map<String,Object>)cash.overview(boss,month.minusMonths(1).toString()).get("managementProfit"))
                .containsEntry("profitCents","30000");
        assertThat((Map<String,Object>)cash.overview(boss,month.toString()).get("managementProfit"))
                .containsEntry("profitCents","-5000");
    }

    @Test void originalEngineeringReceiptAndRefundStayOnTheirProjectWhenAnotherProjectHasTheContract() {
        long org = finance.orgId(), original = IdWorker.getId();
        jdbc.update("UPDATE fr_sale_contract SET customer_id=? WHERE id=?", bookCustomer, contract);
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,customer_id,name,status) VALUES(?,?,?,'申报工程','IN_PROGRESS')",
                original, org, bookCustomer);
        long stage = refundStage("SIGN_AFTER", 10000);
        long receipt = stageReceipt(stage, 7500);
        jdbc.update("UPDATE fr_fin_receipt SET project_id=?,customer_id=?,source_ref=? WHERE id=?",
                original, bookCustomer, "sale:" + contract + ":SIGN_AFTER:" + receipt, receipt);
        long refund = stageRefund(receipt, 1000);
        String month = java.time.YearMonth.now().toString();
        var originalLedger = (Map<?,?>)workbench.ledger(org, "project:" + original).get("summary");
        var otherLedger = (Map<?,?>)workbench.ledger(org, "project:" + project).get("summary");
        var originalAccounting = accounting.get(finance, original);
        var otherAccounting = accounting.get(finance, project);
        var manager = fixture.post(org, "project-manager", null);
        jdbc.update("UPDATE fr_eng_project SET manager_user_id=? WHERE id IN (?,?)", manager.userId(), original, project);
        actor(manager);
        var originalPage = projectLedger.managerPage(manager, original, 1, 20, "receipts", accounting);
        var otherPage = projectLedger.managerPage(manager, project, 1, 20, "receipts", accounting);
        actor(finance);
        Assertions.assertAll(
                () -> assertThat(cash.entries(finance, month, "project:" + original, 1, 30).getList())
                        .extracting(row -> row.get("id")).containsExactlyInAnyOrder(Long.toString(receipt), Long.toString(refund)),
                () -> assertThat(cash.entries(finance, month, "project:" + project, 1, 30).getList()).isEmpty(),
                () -> assertThat(originalAccounting).containsEntry("netReceivedCents", "6500")
                        .containsEntry("contractNetReceiptsCents", "6500"),
                () -> assertThat(otherAccounting).containsEntry("contractNetReceiptsCents", "0"),
                () -> assertThat(originalPage.summary().receivedCents()).isEqualTo("6500"),
                () -> assertThat(originalPage.breakdown().list()).extracting(FinProjectAccountingService.BreakdownLine::amountCents)
                        .containsExactlyInAnyOrder("7500", "-1000"),
                () -> assertThat(otherPage.breakdown().list()).isEmpty(),
                () -> assertThat(((Number)originalLedger.get("received_cents")).longValue()).isEqualTo(7500),
                () -> assertThat(((Number)originalLedger.get("refunded_cents")).longValue()).isEqualTo(1000),
                () -> assertThat(((Number)otherLedger.get("received_cents")).longValue()).isZero(),
                () -> assertThat(((Number)otherLedger.get("refunded_cents")).longValue()).isZero(),
                () -> assertThat(stageNet(stage)).isEqualTo(6500));
    }

    @Test void directSaleWithoutProjectUsesContractButAConflictingProjectCannotClaimTheCash() {
        long org = finance.orgId(), stage = refundStage("SIGN_AFTER", 10000);
        jdbc.update("UPDATE fr_sale_contract SET customer_id=? WHERE id=?", bookCustomer, contract);
        long receipt = stageReceipt(stage, 7500);
        jdbc.update("UPDATE fr_fin_receipt SET project_id=NULL,customer_id=?,source_ref=? WHERE id=?",
                bookCustomer, "sale:" + contract + ":SIGN_AFTER:" + receipt, receipt);
        String month = java.time.YearMonth.now().toString(), scope = "project:" + project;
        assertThat(cash.entries(finance, month, scope, 1, 30).getTotal()).isEqualTo(1);
        assertThat((List<?>)workbench.ledger(org, scope).get("entries")).hasSize(1);
        assertThat(accounting.get(finance, project)).containsEntry("contractNetReceiptsCents", "7500");

        long unrelated = IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,customer_id,name,status) VALUES(?,?,?,'其他客户工程','IN_PROGRESS')",
                unrelated, org, IdWorker.getId());
        jdbc.update("UPDATE fr_fin_receipt SET project_id=? WHERE id=?", unrelated, receipt);
        assertThat(cash.entries(finance, month, "unassigned", 1, 30).getTotal()).isEqualTo(1);
        assertThat((List<?>)workbench.ledger(org, scope).get("entries")).isEmpty();
        assertThat((List<?>)workbench.ledger(org, "project:" + unrelated).get("entries")).isEmpty();
        assertThat(accounting.get(finance, unrelated)).containsEntry("contractNetReceiptsCents", "0");
        assertThat(accounting.get(finance, project)).containsEntry("contractNetReceiptsCents", "0");
        assertThat(stageNet(stage)).isEqualTo(7500);
    }

    @Test void pairedNovemberCashKeepsReceiptsCostsObligationsAndCompanyCashOnTheirOwnBasis() throws Exception {
        LocalDate date=LocalDate.parse("2026-11-12");
        long org=finance.orgId(),stage=IdWorker.getId(), laterStage=IdWorker.getId();
        jdbc.update("UPDATE fr_sale_contract SET signed_date=?,total_cents=10000000 WHERE id=?",date,contract);
        jdbc.update("""
            INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,stage,amount_cents,status)
            VALUES(?,?,?,'SIGN_AFTER',4000000,'OPEN'),(?,?,?,'CAP_DONE',6000000,'OPEN')
            """,stage,org,contract,laterStage,org,contract);
        long deposit=workbench.register(finance,"paired-deposit",new FinWorkbenchService.EntryCommand(
                "project:"+project,"receipt","原定金","客户收款",1500000,date,"匿名业主","公司账户",null,null));
        long receipt=workbench.register(finance,"paired-receipt",new FinWorkbenchService.EntryCommand(
                "project:"+project,"receipt","首期分笔款","客户收款",2500000,date.plusDays(1),"匿名业主","公司账户",null,null));
        jdbc.update("UPDATE fr_fin_receipt SET source_ref=? WHERE id=?","sale-allocation:"+contract+":"+stage+":"+deposit,deposit);
        jdbc.update("""
            INSERT INTO fr_sale_stage_receipt(id,company_id,contract_id,stage_id,receipt_id,amount_cents)
            VALUES(?,?,?,?,?,1500000),(?,?,?,?,?,2500000)
            """,IdWorker.getId(),org,contract,stage,deposit,IdWorker.getId(),org,contract,stage,receipt);
        long refund=refunds.register(finance,"paired-refund",new FinRefundService.RegisterCommand(
                receipt,500000,"客户退款",date.plusDays(2),null,null,null));
        long payable=workbench.register(finance,"paired-payable",new FinWorkbenchService.EntryCommand(
                "project:"+project,"payable","材料应付","材料",2400000,date,"匿名供应商",null,null,null));
        long payment=payments.register(finance,"paired-payment",new FinPaymentService.PaymentCommand(
                payable,2000000,date,null,null));
        jdbc.update("""
            INSERT INTO fr_eng_expense(id,company_id,project_id,name,purpose,amount_cents,author_user_id)
            VALUES(?,?,?,'已确认原费用','LABOR',600000,?)
            """,IdWorker.getId(),org,project,finance.userId());
        workbench.register(finance,"paired-office",new FinWorkbenchService.EntryCommand(
                "company","expense","办公","办公",500000,date,"匿名办公供应商","公司账户",null,null));
        var overview=cash.overview(finance,"2026-11");
        assertThat((Map<String,Object>)overview.get("month")).containsEntry("contractNetReceiptsCents","3500000")
                .containsEntry("netCashCents","1000000");
        assertThat((List<Map<String,Object>>)overview.get("groups")).anySatisfy(group->assertThat(group)
                .containsEntry("groupKey","project:"+project).containsEntry("netCashCents","1500000"));
        assertThat(overview).containsEntry("companyProfitCents",null).containsEntry("bankBalanceCents",null);
        assertThat(accounting.get(finance,project)).containsEntry("contractRevenueCents","10000000")
                .containsEntry("contractNetReceiptsCents","3500000").containsEntry("receivableCents","6500000")
                .containsEntry("confirmedCostCents","3000000").containsEntry("grossProfitCents","7000000")
                .containsEntry("cashNetCents","1500000").containsEntry("payableOutstandingCents","400000");
        assertThat(cash.entries(finance,"2026-11","project:"+project,1,30).getList())
                .anySatisfy(row->assertThat(row).containsEntry("id",Long.toString(deposit))
                        .containsEntry("allocationKind","PRELIMINARY_DEPOSIT").containsEntry("date",date.toString()))
                .anySatisfy(row->assertThat(row).containsEntry("id",Long.toString(payment)).containsEntry("payableId",Long.toString(payable)))
                .anySatisfy(row->assertThat(row).containsEntry("id",Long.toString(refund)).containsEntry("receiptId",Long.toString(receipt)));
        var boss=fixture.post(org,"boss",null);
        directory(boss);
        actor(boss);
        MockMvc http=MockMvcBuilders.standaloneSetup(new FinCashOverviewController(cash,currentPost),
                new FinProjectAccountingController(accounting,currentPost)).build();
        var exchange=new ArrayList<Map<String,Object>>();
        String base="/franchise/finance/workbench";
        capture(http,exchange,"november-base",base+"/cash-overview?period=2026-11","$.data.month.netCashCents","1000000");
        capture(http,exchange,"november-base",base+"/cash-entries?period=2026-11&groupKey=ALL&pageNo=1&pageSize=30","$.data.total",5);
        capture(http,exchange,"november-base",base+"/cash-entries?period=2026-11&groupKey=project:"+project+"&pageNo=1&pageSize=30","$.data.total",4);
        capture(http,exchange,"november-base",base+"/cash-record?period=2026-11&type=RECEIPT&id="+deposit,"$.data.row.allocationKind","PRELIMINARY_DEPOSIT");
        capture(http,exchange,"november-base",base+"/projects/"+project+"/accounting","$.data.payableOutstandingCents","400000");
        actor(finance);

        workbench.register(finance,"paired-other",new FinWorkbenchService.EntryCommand(
                "project:"+project,"receipt","独立项目收款","其他",10000,date,"匿名业主","公司账户",null,null));
        refunds.register(finance,"paired-december",new FinRefundService.RegisterCommand(
                receipt,20000,"跨月客户退款",LocalDate.parse("2026-12-02"),null,null,null));
        jdbc.update("""
            INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,registrar_user_id,received_date)
            SELECT 990000000000000000+g,?,'manual','未关联历史',1,?,'2026-11-25' FROM generate_series(1,510) g
            """,org,finance.userId());
        overview=cash.overview(finance,"2026-11");
        assertThat((Map<String,Object>)overview.get("month")).containsEntry("contractNetReceiptsCents","3500000")
                .containsEntry("projectOtherNetReceiptsCents","10000").containsEntry("unclaimedNetReceiptsCents","510");
        assertThat((Map<String,Object>)overview.get("throughMonthEnd")).containsEntry("contractNetReceiptsCents","3500000");
        assertThat((Map<String,Object>)overview.get("throughToday")).containsEntry("contractNetReceiptsCents","3480000");
        assertThat(cash.entries(finance,"2026-11","unassigned",17,30).getTotal()).isEqualTo(510);
        assertThat(cash.entries(finance,"2026-11","unassigned",17,30).getList()).hasSize(30);
        assertThat((Map<String,Object>)cash.overview(finance,"2026-12").get("month"))
                .containsEntry("contractNetReceiptsCents","-20000");
        assertThatThrownBy(()->cash.record(finance,"2026-12","RECEIPT",receipt,false)).isInstanceOf(RuntimeException.class);
        actor(boss);
        capture(http,exchange,"later-refund-and-unclaimed",base+"/cash-overview?period=2026-11","$.data.throughToday.contractNetReceiptsCents","3480000");
        capture(http,exchange,"later-refund-and-unclaimed",base+"/cash-entries?period=2026-11&groupKey=ALL&pageNo=1&pageSize=30","$.data.total",516);
        capture(http,exchange,"later-refund-and-unclaimed",base+"/cash-entries?period=2026-11&groupKey=unassigned&pageNo=1&pageSize=1","$.data.total",510);
        if (System.getProperty("ledger.fixture.path")!=null) {
            for (int page=1; page<=17;page++) {
                capture(http,exchange,"later-refund-and-unclaimed",base+"/cash-entries?period=2026-11&groupKey=unassigned&pageNo="+page+"&pageSize=30","$.data.total",510);
            }
        } else {
            capture(http,exchange,"later-refund-and-unclaimed",base+"/cash-entries?period=2026-11&groupKey=unassigned&pageNo=17&pageSize=30","$.data.total",510);
        }
        capture(http,exchange,"later-refund-and-unclaimed",base+"/cash-overview?period=2026-12","$.data.month.contractNetReceiptsCents","-20000");
        capture(http,exchange,"later-refund-and-unclaimed",base+"/cash-entries?period=2026-12&groupKey=ALL&pageNo=1&pageSize=30","$.data.list[0].receiptId",Long.toString(receipt));
        String path=System.getProperty("ledger.fixture.path");
        if (path!=null) {
            var evidence=Map.of("backendSha",System.getProperty("ledger.fixture.backendSha","working-tree"),
                    "transport","Spring MockMvc controllers, real isolated PostgreSQL", "role","boss",
                    "projectId",Long.toString(project),"receiptId",Long.toString(receipt),"http",exchange);
            Files.writeString(Path.of(path),new com.fasterxml.jackson.databind.ObjectMapper()
                    .writerWithDefaultPrettyPrinter().writeValueAsString(evidence));
        }
    }

    private void capture(MockMvc http,List<Map<String,Object>> exchange,String phase,String url,String assertion,Object expected) throws Exception {
        var response=http.perform(get(url)).andExpect(status().isOk()).andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath(assertion).value(expected)).andReturn().getResponse();
        exchange.add(Map.of("phase",phase,"method","GET","path",url,"status",response.getStatus(),
                "body",new com.fasterxml.jackson.databind.ObjectMapper().readTree(response.getContentAsByteArray())));
    }

    @Test void managerPaginationRevisionChangesOnNewPaymentAndSameCountDateCorrection() {
        var manager = fixture.post(finance.orgId(), "project-manager", null);
        var boss = fixture.post(finance.orgId(), "boss", null);
        jdbc.update("UPDATE fr_eng_project SET manager_user_id=? WHERE id=?", manager.userId(), project);
        projectLedger.saveManagerAccess(boss, project, manager.userId(), List.of("payments"));
        long payable = workbench.register(finance, "revision-payable", entry("project:" + project, "payable", 30000, "COMPANY"));
        LocalDate firstDay = LocalDate.of(2026, 11, 1);
        payments.register(finance, "revision-pay-1", new FinPaymentService.PaymentCommand(payable, 100, firstDay, null, null));
        payments.register(finance, "revision-pay-2", new FinPaymentService.PaymentCommand(payable, 100, firstDay.plusDays(1), null, null));
        var first = projectLedger.managerPage(manager, project, 1, 1, "payments", accounting).breakdown();
        long third = payments.register(finance, "revision-pay-3",
                new FinPaymentService.PaymentCommand(payable, 200, firstDay.plusDays(2), null, null));
        var shifted = projectLedger.managerPage(manager, project, 2, 1, "payments", accounting).breakdown();
        assertThat(shifted.list()).isEqualTo(first.list());
        assertThat(shifted.total()).isEqualTo(3);
        assertThat(shifted.revision()).isNotEqualTo(first.revision());
        jdbc.update("UPDATE fr_fin_payment SET pay_date=? WHERE id=?", firstDay.plusDays(3), third);
        var corrected = projectLedger.managerPage(manager, project, 2, 1, "payments", accounting).breakdown();
        assertThat(corrected.total()).isEqualTo(shifted.total());
        assertThat(corrected.list()).isEqualTo(shifted.list());
        assertThat(corrected.revision()).isNotEqualTo(shifted.revision());
        projectLedger.saveManagerAccess(boss, project, manager.userId(), List.of());
        assertThat(projectLedger.managerPage(manager, project, 2, 1, "payments", accounting).breakdown()).isNull();
    }

    @Test void ordinaryPaginationRevisionTracksScopedRowsDatesAndLivePayableBalances() {
        String scope = "project:" + project;
        LocalDate firstDay = LocalDate.of(2026, 11, 1);
        long firstReceipt = workbench.register(finance, "ordinary-first", entry(scope, "receipt", 100, "COMPANY"));
        long secondReceipt = workbench.register(finance, "ordinary-second", entry(scope, "receipt", 100, "COMPANY"));
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", firstDay, firstReceipt);
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", firstDay.plusDays(1), secondReceipt);

        var initial = projectLedger.page(finance.orgId(), project, 1, 1);
        var stable = projectLedger.page(finance.orgId(), project, 2, 1);
        assertThat(initial.revision()).matches("[a-f0-9]{32}").isEqualTo(stable.revision());
        assertThat(initial.entries().getList()).extracting(FinProjectLedgerService.Row::id).containsExactly(secondReceipt);
        long thirdReceipt = workbench.register(finance, "ordinary-third", entry(scope, "receipt", 200, "COMPANY"));
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", firstDay.plusDays(2), thirdReceipt);
        var shifted = projectLedger.page(finance.orgId(), project, 2, 1);
        assertThat(shifted.entries().getList()).extracting(FinProjectLedgerService.Row::id).containsExactly(secondReceipt);
        assertThat(shifted.revision()).isNotEqualTo(initial.revision());
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", firstDay.plusDays(3), thirdReceipt);
        var corrected = projectLedger.page(finance.orgId(), project, 2, 1);
        assertThat(corrected.summary()).isEqualTo(shifted.summary());
        assertThat(corrected.entries()).isEqualTo(shifted.entries());
        assertThat(corrected.revision()).isNotEqualTo(shifted.revision());

        long payable = workbench.register(finance, "ordinary-payable", entry(scope, "payable", 10000, "COMPANY"));
        var pending = projectLedger.pageInSection(finance.orgId(), project, 1, 1, "payables");
        // Changes to a receipt do not alter the scoped payable list revision.
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", firstDay, thirdReceipt);
        assertThat(projectLedger.pageInSection(finance.orgId(), project, 1, 1, "payables").revision())
                .isEqualTo(pending.revision());
        payments.register(finance, "ordinary-partial",
                new FinPaymentService.PaymentCommand(payable, 4000, firstDay, null, null));
        var partPaid = projectLedger.pageInSection(finance.orgId(), project, 1, 1, "payables");
        assertThat(partPaid.entries().getTotal()).isEqualTo(pending.entries().getTotal());
        assertThat(partPaid.entries().getList()).singleElement().satisfies(row -> {
            assertThat(row.recordId()).isEqualTo(Long.toString(payable));
            assertThat(row.details().payableRemainingCents()).isEqualTo("6000");
        });
        assertThat(partPaid.revision()).isNotEqualTo(pending.revision());
    }

    @Test void managerGrantsAreProjectScopedReadOnlyAndKeepOnePayableAndPaymentChain() throws Exception {
        var company = fixture.store();
        var manager = fixture.post(finance.orgId(), "project-manager", null);
        var replacement = fixture.post(finance.orgId(), "engineer", null);
        var boss = fixture.post(finance.orgId(), "boss", null);
        var foreignBoss = fixture.post(company.orgId(), "boss", null);
        jdbc.update("UPDATE fr_eng_project SET manager_user_id=? WHERE id=?", manager.userId(), project);
        long payable = workbench.register(finance, "one-payable", entry("project:" + project, "payable", 30000, "COMPANY"));
        payments.register(finance, "part-1", new FinPaymentService.PaymentCommand(payable, 10000, LocalDate.now(), "private-reference", null));
        payments.register(finance, "part-2", new FinPaymentService.PaymentCommand(payable, 5000, LocalDate.now(), null, null));
        long stage = IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,stage,amount_cents,status,label,sequence)
            VALUES(?,?,?,'SIGN_AFTER',100000,'OPEN','开工首款',1)
            """, stage, finance.orgId(), contract);
        long receipt = workbench.register(finance, "first-collection", entry("project:" + project, "receipt", 40000, "COMPANY"));
        jdbc.update("""
            INSERT INTO fr_sale_stage_receipt(id,company_id,contract_id,stage_id,receipt_id,amount_cents)
            VALUES(?,?,?,?,?,40000)
            """, IdWorker.getId(), finance.orgId(), contract, stage, receipt);
        workbench.register(finance, "unclaimed-receipt", entry("project:" + project, "receipt", 9000, "COMPANY"));
        refunds.register(finance, "manager-client-return",
                new FinRefundService.RegisterCommand(receipt,5000,"客户退款",LocalDate.now(),null,null,null));
        String hash = accounting.readAuthorized(finance.orgId(), project).get("sourceHash").toString();

        MockMvc http = MockMvcBuilders.standaloneSetup(new FinProjectLedgerController(currentPost, projectLedger, accounting)).build();
        String url = "/franchise/finance/projects/" + project + "/ledger";
        List<Map<String,Object>> exchange = new ArrayList<>();
        List<Map<String,Object>> breakdown = new ArrayList<>();
        actor(manager);
        capture(http, breakdown, "receipts", url + "/manager?section=receipts", "$.data.breakdown.total", 2);
        capture(http, breakdown, "receivables", url + "/manager?section=receivables", "$.data.breakdown.list[0].amountCents", "65000");
        capture(http, exchange, "default", url + "/manager", "$.data.entries.total", 0);
        var initial = projectLedger.managerPage(manager, project, 1, 20, "", accounting);
        assertThat(initial.entries().getTotal()).isZero();
        assertThat(initial.summary().confirmedCostCents()).isNull();
        assertThat(initial.summary().grossProfitCents()).isNull();
        assertThat(initial.summary().companyNetPaidCents()).isNull();
        assertThat(projectLedger.managerPage(manager, project, 1, 20, "payments", accounting).breakdown()).isNull();
        assertThat(projectLedger.managerPage(manager, project, 1, 20, "costs", accounting).breakdown()).isNull();
        var receiptRows = projectLedger.managerPage(manager, project, 1, 20, "receipts", accounting).breakdown().list();
        assertThat(receiptRows).extracting(FinProjectAccountingService.BreakdownLine::amountCents)
                .containsExactlyInAnyOrder("40000", "-5000");
        assertThat(initial.summary().receivedCents()).isEqualTo("35000");
        assertThatThrownBy(() -> projectLedger.saveManagerAccess(finance, project, manager.userId(), List.of("cost")))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThatThrownBy(() -> projectLedger.saveManagerAccess(foreignBoss, project, manager.userId(), List.of("cost")))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);

        actor(boss);
        http.perform(put(url + "/manager-access").contentType("application/json").content(
                    new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(
                        Map.of("managerUserId", Long.toString(manager.userId()), "sections", List.of("payments", "cost")))))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.managerUserId").value(Long.toString(manager.userId())));
        actor(manager);
        capture(http, exchange, "granted", url + "/manager", "$.data.summary.confirmedCostCents", "30000");
        capture(http, breakdown, "payments", url + "/manager?section=payments", "$.data.breakdown.total", 2);
        capture(http, breakdown, "payables", url + "/manager?section=payables", "$.data.breakdown.list[0].amountCents", "15000");
        capture(http, breakdown, "costs", url + "/manager?section=costs", "$.data.breakdown.list[0].amountCents", "30000");
        var second = projectLedger.managerPage(manager, project, 2, 1, "payments", accounting).breakdown();
        assertThat(second.total()).isEqualTo(2);
        assertThat(second.list()).hasSize(1);
        var first = projectLedger.managerPage(manager, project, 1, 1, "payments", accounting).breakdown();
        assertThat(first.revision()).matches("[a-f0-9]{32}").isEqualTo(second.revision());

        var visible = projectLedger.managerPage(manager, project, 1, 20, "", accounting);
        assertThat(visible.sections()).containsExactly("payments", "cost");
        assertThat(visible.summary().confirmedCostCents()).isEqualTo("30000");
        assertThat(visible.summary().grossProfitCents()).isNull();
        assertThat(visible.summary().companyNetPaidCents()).isEqualTo("15000");
        assertThat(visible.entries().getTotal()).isEqualTo(3);
        assertThat(visible.entries().getList()).allSatisfy(row -> {
            assertThat(row.details().voucherFileId()).isNull();
            assertThat(row.details().transactionNo()).isNull();
            assertThat(row.details().accountName()).isNull();
        });
        assertThat(projectLedger.pageInSection(finance.orgId(), project, 1, 20, "payables").entries().getList())
                .singleElement().satisfies(row -> {
                    assertThat(row.id()).isEqualTo(payable);
                    assertThat(row.details().payablePaidCents()).isEqualTo("15000");
                    assertThat(row.details().payableRemainingCents()).isEqualTo("15000");
                });
        assertThat(accounting.readAuthorized(finance.orgId(), project)).containsEntry("sourceHash", hash);

        projectLedger.saveManagerAccess(boss, project, manager.userId(), List.of());
        capture(http, exchange, "revoked", url + "/manager", "$.data.entries.total", 0);
        assertThat(projectLedger.managerPage(manager, project, 1, 20, "payables", accounting).breakdown()).isNull();
        capture(http, breakdown, "revoked", url + "/manager?section=costs", "$.data.entries.total", 0);
        projectLedger.saveManagerAccess(boss, project, manager.userId(), List.of("payments"));
        String fixturePath = System.getProperty("project.ledger.fixture.path");
        if (fixturePath != null) {
            Files.writeString(Path.of(fixturePath), new com.fasterxml.jackson.databind.ObjectMapper()
                    .writeValueAsString(Map.of("backendSha", System.getProperty("project.ledger.fixture.backendSha", "working-tree"),
                            "projectId", Long.toString(project), "http", exchange, "breakdown", breakdown)));
        }

        jdbc.update("UPDATE fr_eng_project SET manager_user_id=? WHERE id=?", replacement.userId(), project);
        assertThatThrownBy(() -> projectLedger.managerPage(manager, project, 1, 20, "", accounting))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThat(projectLedger.managerPage(replacement, project, 1, 20, "", accounting).sections()).isEmpty();
        assertThatThrownBy(() -> projectLedger.saveManagerAccess(boss, project, manager.userId(), List.of("cost")))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
    }

    @Test void preliminaryCostsAndReimbursementAreCountedOnceAndCashIsNotProfit() {
        long book=workbench.createBook(finance,"pre-book",new FinWorkbenchService.BookCommand("客户前期费用",bookCustomer,null));
        workbench.register(finance,"survey",entry("book:"+book,"expense",10000,"COMPANY"));
        workbench.linkProject(finance,book,project,"link");
        long design=payments.registerPayable(finance,"design",new FinPaymentService.PayableCommand(finance.orgId(),null,"外部设计",20000,"设计方","设计合同"));
        jdbc.update("UPDATE fr_fin_payable SET source_type='design',source_ref=? WHERE id=?",commission+":1:FULL",design);
        payments.register(finance,"advance",new FinPaymentService.PaymentCommand(design,20000,LocalDate.now(),null,null,"EMPLOYEE",finance.userId(),"业务经办",null));
        workbench.register(finance,"customer-paid",entry("project:"+project,"receipt",40000,"COMPANY"));
        workbench.register(finance,"unrelated",entry("company","expense",7000,"COMPANY"));
        workbench.register(finance,"company-debt",entry("company","payable",9000,"COMPANY"));
        var before=accounting.get(finance,project);
        assertThat(before).containsEntry("confirmedCostCents","30000").containsEntry("grossProfitCents","70000")
            .containsEntry("cashNetCents","30000").containsEntry("companyNetPaidCents","10000")
            .containsEntry("payableOutstandingCents","20000");
        long debt=Long.parseLong((String)workbench.reimbursements(finance.orgId()).get(0).get("payable_id"));
        long reimbursement=payments.register(finance,"reimburse",new FinPaymentService.PaymentCommand(debt,20000,LocalDate.now(),null,null));
        assertThat(cash.entries(finance,java.time.YearMonth.now().toString(),"project:"+project,1,30).getList())
            .filteredOn(row->Long.toString(reimbursement).equals(row.get("id"))).hasSize(1);
        assertThat(accounting.get(finance,project)).containsEntry("confirmedCostCents","30000")
            .containsEntry("grossProfitCents","70000").containsEntry("cashNetCents","10000")
            .containsEntry("payableOutstandingCents","0");
        @SuppressWarnings("unchecked") var readOnly=(Map<String,Object>)workbench.ledger(finance.orgId(),"project:"+project).get("accounting");
        assertThat(readOnly).containsEntry("canConfirm",false).containsEntry("confirmedCostCents","30000")
            .containsEntry("payableOutstandingCents","0");
    }

    // 与普通换人和离职交接一致：改派工、工程乐观锁和时间戳，清空原负责人额外可见范围。
    private void reassignProject(long manager) {
        assertThat(jdbc.update("""
                UPDATE fr_eng_project SET manager_user_id=?,assigned_engineer_user_id=?,
                  revision=revision+1,update_time=now(),ledger_viewer_user_id=NULL,ledger_visibility=0
                WHERE id=? AND company_id=?
                """, manager, manager, project, finance.orgId())).isEqualTo(1);
    }

    @Test void transferKeepsConfirmationUnlessOriginalVoucherOrCostChanges() {
        reassignProject(IdWorker.getId());
        long due=workbench.register(finance,"transfer-due",entry("project:"+project,"payable",30000,"COMPANY"));
        long paid=payments.register(finance,"transfer-paid",
                new FinPaymentService.PaymentCommand(due,10000,LocalDate.now(),"transfer-wire",null));
        var first=accounting.confirm(finance,project,"transfer-confirm",command(accounting.get(finance,project)));
        var evidence=accounting.history(finance,project,1,10);
        reassignProject(IdWorker.getId());
        var unchanged=accounting.get(finance,project);
        assertThat(unchanged).containsEntry("state","CURRENT").containsEntry("sourceHash",first.get("sourceHash"));
        assertThat(accounting.history(finance,project,1,10)).isEqualTo(evidence);

        // 只换付款原单凭证，金额不变也不能沿用原确认。
        jdbc.update("UPDATE fr_fin_payment SET voucher_file_id=? WHERE id=? AND company_id=?",
                IdWorker.getId(),paid,finance.orgId());
        var changed=accounting.get(finance,project);
        assertThat(changed).containsEntry("state","STALE").containsEntry("confirmedCostCents","30000");
        assertThat(changed.get("sourceHash")).isNotEqualTo(first.get("sourceHash"));
        assertThatThrownBy(()->accounting.confirm(finance,project,"old-transfer",command(unchanged)))
                .hasMessageContaining("请刷新后重新核对");
        accounting.confirm(finance,project,"transfer-recheck",command(changed));
        reassignProject(IdWorker.getId());
        workbench.adjustPayable(finance,due,"transfer-extra",new FinWorkbenchService.PayableAdjustment(40000,"新增已确认费用",null));
        assertThat(accounting.get(finance,project)).containsEntry("state","STALE")
                .containsEntry("confirmedCostCents","40000").containsEntry("grossProfitCents","60000");
    }

    @Test void reassignmentDoesNotRebookLastMonthsConfirmationInThisMonthsManagementProfit() {
        var month=java.time.YearMonth.now(BusinessDateGuard.BUSINESS_ZONE);
        var boss=fixture.post(finance.orgId(),"boss",null);
        directory(boss);
        reassignProject(IdWorker.getId());
        String hash=accounting.get(finance,project).get("sourceHash").toString();
        // 模拟上月已确认的原始快照，而不是回写确认日期。
        jdbc.update("""
                INSERT INTO fr_fin_project_accounting
                   (id,company_id,project_id,version,source_hash,snapshot,note,confirmed_by,confirmed_post_id,confirmed_at)
                VALUES(?,?,?,1,?,jsonb_build_object('projectId',?::text,'sourceHash',?::text,
                       'projectContributionProfitCents','100000'),'上月已核对',?,?,?::timestamp AT TIME ZONE 'Asia/Shanghai')
                """,IdWorker.getId(),finance.orgId(),project,hash,project,hash,finance.userId(),finance.postId(),month.minusMonths(1).atDay(15));
        var history=accounting.history(finance,project,1,10);
        reassignProject(IdWorker.getId());
        assertThat(accounting.get(finance,project)).containsEntry("state","CURRENT").containsEntry("sourceHash",hash);
        assertThat(accounting.history(finance,project,1,10)).isEqualTo(history);
        actor(boss);
        assertThat((Map<String,Object>)cash.overview(boss,month.minusMonths(1).toString()).get("managementProfit"))
                .containsEntry("projectCount",1L).containsEntry("confirmedContributionCents","100000");
        assertThat((Map<String,Object>)cash.overview(boss,month.toString()).get("managementProfit"))
                .containsEntry("projectCount",0L).containsEntry("confirmedContributionCents","0");
    }

    @Test void unverifiableLegacyTransferNeedsOneRealRecheckAndNeverAcceptsAnOldCommand() {
        reassignProject(IdWorker.getId());
        String legacyHash=insertLegacyConfirmation();
        var before=accounting.history(finance,project,1,10);
        var read=accounting.get(finance,project);
        assertThat(read).containsEntry("state","CURRENT");
        assertThat(read.get("sourceHash")).isNotEqualTo(legacyHash);
        assertThatThrownBy(()->accounting.confirm(finance,project,"old-client",
                new FinProjectAccountingService.Confirm(legacyHash,1,true,"升级前已打开的页面")))
                .hasMessageContaining("请刷新后重新核对");
        reassignProject(IdWorker.getId());
        var review=accounting.get(finance,project);
        assertThat(review).containsEntry("state","STALE");
        assertThat(accounting.history(finance,project,1,10)).isEqualTo(before);
        var verified=accounting.confirm(finance,project,"verified-again",command(review));
        reassignProject(IdWorker.getId());
        assertThat(accounting.get(finance,project)).containsEntry("state","CURRENT")
                .containsEntry("sourceHash",verified.get("sourceHash"));
        assertThat(accounting.history(finance,project,1,10)).containsEntry("total",2L);
    }

    private String insertLegacyConfirmation() {
        // The pre-commission projection of the untouched settled fixture had no payroll key.
        String legacyBasis = jdbc.queryForObject("""
                SELECT jsonb_build_object(
                  'basis','CONTRACT_CONFIRMED_COST_V1','project',to_jsonb(p)-'ledger_viewer_user_id'-'ledger_visibility',
                  'contract',to_jsonb(c),'closure',to_jsonb(k),'books','[]'::jsonb,'stages','[]'::jsonb,
                  'stageReceipts','[]'::jsonb,'payables',md5('[]'),'receipts',md5('[]'),
                  'payments',md5('[]'),'refunds',md5('[]'))::text
                FROM fr_eng_project p
                JOIN fr_sale_contract c ON c.id=p.sale_contract_id AND c.company_id=p.company_id
                JOIN fr_eng_closure k ON k.project_id=p.id AND k.company_id=p.company_id
                WHERE p.id=? AND p.company_id=?
                """, String.class, project, finance.orgId());
        String legacyHash = cn.hutool.crypto.digest.DigestUtil.sha256Hex(legacyBasis);
        jdbc.update("""
                INSERT INTO fr_fin_project_accounting
                   (id,company_id,project_id,version,source_hash,snapshot,note,confirmed_by,confirmed_post_id)
                VALUES(?,?,?,1,?,jsonb_build_object('projectId',?::text,'sourceHash',?::text,'grossProfitCents','100000'),
                       '旧版确认',?,?)
                """, IdWorker.getId(), finance.orgId(), project, legacyHash, project, legacyHash, finance.userId(), finance.postId());
        return legacyHash;
    }

    @Test void preFilingBusinessAndEngineeringCommissionsReduceContributionNotEngineeringMarginOrWages() {
        long org=finance.orgId();
        long first=payments.registerPayable(finance,"business-claim",new FinPaymentService.PayableCommand(
                org,null,"performance",900,"业务员","perf-commission:contract:"+contract+":BUSINESS:81:1:75"));
        payments.registerPayable(finance,"engineering-claim",new FinPaymentService.PayableCommand(
                org,project,"performance",600,"工程师","perf-commission:contract:"+contract+":ENGINEERING:82:1:76"));
        var read=accounting.get(finance,project);
        assertThat(read).containsEntry("confirmedCostCents","0").containsEntry("grossProfitCents","100000")
                .containsEntry("projectContributionProfitCents","98500").containsEntry("projectCommissionCents","1500");
        var lines=(List<Map<String,Object>>)read.get("projectCommissionLines");
        assertThat(lines).hasSize(2).anySatisfy(line->assertThat(line)
                .containsEntry("source","CONTRACT").containsEntry("payableId",Long.toString(first))
                .containsEntry("jobFamily","BUSINESS").containsEntry("payrollRecordId",null));
    }

    @Test void preFilingCommissionPaymentAndReturnFollowOnlyTheSingleOriginalContractProject() {
        long org=finance.orgId(), payment=IdWorker.getId();
        LocalDate date=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        String month=java.time.YearMonth.from(date).toString();
        long bill=payments.registerPayable(finance,"prior-claim",new FinPaymentService.PayableCommand(
                org,null,"performance",900,"业务员","perf-commission:contract:"+contract+":BUSINESS:81:1:75"));
        jdbc.update("""
            INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,operator_user_id,pay_date)
            VALUES(?,?,?,900,?,?)
            """,payment,org,bill,finance.userId(),date);
        long refund=refunds.registerExpense(finance,"commission-return",new FinRefundService.ExpenseRefundCommand(
                payment,150,"提成实退",date,"commission-refund",null,null));
        assertThat(cash.entries(finance,month,"project:"+project,1,30).getList())
                .extracting(line->line.get("id")).containsExactlyInAnyOrder(Long.toString(payment),Long.toString(refund));
        assertThat(cash.entries(finance,month,"unassigned",1,30).getList()).isEmpty();
        var boss=fixture.post(org,"boss",null);
        directory(boss);actor(boss);
        assertThat((List<Map<String,Object>>)cash.overview(boss,month).get("groups")).anySatisfy(row->assertThat(row)
                .containsEntry("groupKey","project:"+project).containsEntry("netCashCents","-750"));
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?",project);
        assertThat(cash.entries(boss,month,"project:"+project,1,30).getList()).isEmpty();
        assertThat(cash.entries(boss,month,"unassigned",1,30).getList()).hasSize(2);
    }

    @Test void preCommissionConfirmationRemainsCurrentUntilProjectCommissionIsAdded() {
        String legacyHash=insertLegacyConfirmation();
        var read=accounting.get(finance, project);
        assertThat((Map<String,Object>)read.get("latestSnapshot")).containsEntry("sourceHash", legacyHash);
        assertThat(read).containsEntry("state", "CURRENT").containsEntry("projectCommissionCents", "0");

        insertCommissionPayroll(1, "{\"commissions\":[{\"projectId\":\"" + project
                + "\",\"amountCents\":\"5000\",\"basis\":\"新增项目提成\"}]}");
        assertThat(accounting.get(finance, project)).containsEntry("state", "STALE")
                .containsEntry("projectCommissionCents", "5000");
        assertThat(jdbc.queryForObject("""
                SELECT source_hash FROM fr_fin_project_accounting WHERE project_id=? AND company_id=? AND version=1
                """, String.class, project, finance.orgId())).isEqualTo(legacyHash);
    }

    private void insertCommissionPayroll(int version, String snapshot) {
        jdbc.update("""
                INSERT INTO fr_fin_payroll_record(id,company_id,user_id,job_family,month,version,rule_id,snapshot,note,author_user_id,author_post_id)
                VALUES(?,?,?,'BUSINESS','2026-11',?,NULL,?::jsonb,'人工核算',?,?)
                """, IdWorker.getId(), finance.orgId(), finance.userId(), version, snapshot, finance.userId(), finance.postId());
    }

    private long legacyWageWithCommission(int version) {
        jdbc.update("UPDATE fr_sale_contract SET total_cents=600000 WHERE company_id=? AND id=?",finance.orgId(),contract);
        insertCommissionPayroll(version,"""
                {"userName":"历史员工","calculationMode":"MANUAL_ONLY","baseSalaryCents":"60000",
                 "commissionCents":"10000","totalCents":"70000","commissions":[
                   {"projectId":"%s","amountCents":"10000","basis":"原项目提成"}]}
                """.formatted(project));
        return jdbc.queryForObject("""
                SELECT id FROM fr_fin_payroll_record WHERE company_id=? AND user_id=? AND job_family='BUSINESS'
                  AND month='2026-11' AND version=?
                """,Long.class,finance.orgId(),finance.userId(),version);
    }

    @Test void confirmedLegacyCommissionIsNotChargedAgainOnTheCompanyPayroll() {
        var today=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
        var month=java.time.YearMonth.from(today).toString();
        long wage=legacyWageWithCommission(1);
        payroll.registerPayment(finance,wage,"wage-a",new FinPayrollService.PayoutCommand(0L,30000,today,"工资账户",null,null));
        var confirmed=accounting.confirm(finance,project,"commission-v1",command(accounting.get(finance,project)));
        var boss=fixture.post(finance.orgId(),"boss",null);directory(boss);actor(boss);
        // 部分发放未指明其中提成占比，不能仅凭金额推测。
        assertThat((Map<String,Object>)cash.overview(boss,month).get("managementProfit"))
            .containsEntry("incompleteCount",1L).containsEntry("profitCents",null);
        actor(finance);
        payroll.registerPayment(finance,wage,"wage-b",new FinPayrollService.PayoutCommand(1L,40000,today,"工资账户",null,null));
        accounting.confirm(finance,project,"commission-v2",command(accounting.get(finance,project)));
        actor(boss);
        var report=cash.overview(boss,month);
        assertThat((Map<String,Object>)report.get("managementProfit"))
            .containsEntry("confirmedContributionCents","590000").containsEntry("companyExpenseCents","60000")
            .containsEntry("payrollCommissionOverlapCents","10000").containsEntry("profitCents","530000")
            .containsEntry("incompleteCount",0L);
        assertThat((Map<String,Object>)report.get("month")).containsEntry("netPaymentsCents","70000");
        assertThat(((Map<?,?>)confirmed.get("snapshot")).get("projectCommissionCents")).isEqualTo("10000");
        assertThat(jdbc.queryForObject("SELECT sum(total_cents) FROM fr_fin_payable WHERE payroll_record_id=?",Long.class,wage))
            .isEqualTo(70000L);
    }

    @Test void priorPayrollOnlyOffsetsCommissionWhenTheProjectIsConfirmed() {
        var month=java.time.YearMonth.now(BusinessDateGuard.BUSINESS_ZONE);
        long wage=legacyWageWithCommission(1);
        payroll.registerPayment(finance,wage,"prior-wage",new FinPayrollService.PayoutCommand(
            0L,70000,month.atDay(1).minusDays(1),"工资账户",null,null));
        accounting.confirm(finance,project,"later-project",command(accounting.get(finance,project)));
        var boss=fixture.post(finance.orgId(),"boss",null);directory(boss);actor(boss);
        assertThat((Map<String,Object>)cash.overview(boss,month.minusMonths(1).toString()).get("managementProfit"))
            .containsEntry("profitCents","-70000").containsEntry("payrollCommissionOverlapCents","0");
        assertThat((Map<String,Object>)cash.overview(boss,month.toString()).get("managementProfit"))
            .containsEntry("profitCents","600000").containsEntry("payrollCommissionOverlapCents","10000");
    }

    @Test void identicalAmountsDoNotIdentifyAnUnlinkedOrRevisedPayrollOriginal() {
        var today=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
        var month=java.time.YearMonth.from(today).toString();
        long wage=legacyWageWithCommission(1);
        accounting.confirm(finance,project,"first",command(accounting.get(finance,project)));
        workbench.register(finance,"ordinary-cost",new FinWorkbenchService.EntryCommand(
            "company","expense","办公支出","办公费",70000,today,"历史员工","公司账户",null,null));
        var boss=fixture.post(finance.orgId(),"boss",null);directory(boss);actor(boss);
        assertThat((Map<String,Object>)cash.overview(boss,month).get("managementProfit"))
            .containsEntry("profitCents","520000").containsEntry("payrollCommissionOverlapCents","0");
        actor(finance);
        long revised=legacyWageWithCommission(2);
        assertThat(revised).isNotEqualTo(wage);
        payroll.registerPayment(finance,revised,"other-version",new FinPayrollService.PayoutCommand(
            0L,70000,today,"工资账户",null,null));
        actor(boss);
        assertThat((Map<String,Object>)cash.overview(boss,month).get("managementProfit"))
            .containsEntry("incompleteCount",1L).containsEntry("companyExpenseCents",null).containsEntry("profitCents",null);
        assertThat((List<Map<String,Object>>)cash.profitReview(boss,month,1,5).get("list")).singleElement()
            .satisfies(row->assertThat(row).containsEntry("sourceType","PAYROLL_MATCH")
                .containsEntry("id",null).containsEntry("projectId",Long.toString(project))
                .doesNotContainKeys("amountCents","employee","snapshot"));
    }

    @Test void unlinkedHistoricalWageWithConfirmedCommissionNeedsReviewNotAnAmountBasedDeduction() {
        var today=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
        legacyWageWithCommission(1);
        accounting.confirm(finance,project,"known-project",command(accounting.get(finance,project)));
        workbench.register(finance,"no-wage-reference",new FinWorkbenchService.EntryCommand(
            "company","expense","旧工资","绩效薪酬",70000,today,"历史员工","工资账户",null,null));
        var boss=fixture.post(finance.orgId(),"owner",null);directory(boss);actor(boss);
        var report=cash.overview(boss,java.time.YearMonth.from(today).toString());
        assertThat((Map<String,Object>)report.get("managementProfit"))
            .containsEntry("incompleteCount",1L).containsEntry("profitCents",null);
        assertThat((Map<String,Object>)report.get("month")).containsEntry("netPaymentsCents","70000");
    }

    @Test void latestProjectCommissionChangesContributionProfitAndInvalidatesConfirmation() {
        var before = accounting.get(finance, project);
        assertThat(before).containsEntry("projectCommissionCents", "0")
                .containsEntry("projectContributionProfitCents", "100000")
                .containsEntry("grossProfitCents", "100000");
        String v1 = "{\"commissions\":[{\"projectId\":\"" + project + "\",\"amountCents\":\"5000\",\"basis\":\"业务提成\"}]}";
        String targetLine = "{\"projectId\":\"" + project + "\",\"amountCents\":\"7000\",\"basis\":\"业务提成复核\","
                + "\"stage\":{\"stageId\":\"771\",\"label\":\"首款\",\"planVersion\":1,\"netCollectedCents\":\"30000\"}}";
        long other = IdWorker.getId();
        String otherLine = "{\"projectId\":\"" + other + "\",\"amountCents\":\"2000\",\"basis\":\"另一项目\"}";
        String v2 = "{\"baseSalaryCents\":\"60000\",\"commissions\":[" + targetLine + "," + otherLine + "]}";
        jdbc.update("""
                INSERT INTO fr_fin_payroll_record(id,company_id,user_id,job_family,month,version,rule_id,snapshot,note,author_user_id,author_post_id)
                VALUES(?,?,?,'BUSINESS','2026-11',1,NULL,?::jsonb,'人工核算 V1',?,?)
                """, IdWorker.getId(), finance.orgId(), finance.userId(), v1, finance.userId(), finance.postId());
        jdbc.update("""
                INSERT INTO fr_fin_payroll_record(id,company_id,user_id,job_family,month,version,rule_id,snapshot,note,author_user_id,author_post_id)
                VALUES(?,?,?,'BUSINESS','2026-11',2,NULL,?::jsonb,'人工核算 V2',?,?)
                """, IdWorker.getId(), finance.orgId(), finance.userId(), v2, finance.userId(), finance.postId());

        var latest = accounting.get(finance, project);
        assertThat(latest).containsEntry("projectCommissionCents", "7000")
                .containsEntry("projectContributionProfitCents", "93000")
                .containsEntry("grossProfitCents", "100000")
                .containsEntry("confirmedCostCents", "0");
        @SuppressWarnings("unchecked") var commissionLines = (List<Map<String,Object>>) latest.get("projectCommissionLines");
        assertThat(commissionLines).singleElement().satisfies(line -> {
            assertThat(line).containsEntry("month", "2026-11")
                    .containsEntry("version", 2)
                    .containsEntry("stage", "首款")
                    .containsEntry("amountCents", "7000")
                    .containsEntry("basis", "业务提成复核");
        });
        assertThat(latest.get("sourceHash")).isNotEqualTo(before.get("sourceHash"));

        // 实际发放工资进入公司现金账，不得再次增加项目直接成本或项目提成。
        workbench.register(finance, "company-payroll-expense", entry("company", "expense", 7000, "COMPANY"));
        var afterPayrollPayment = accounting.get(finance, project);
        assertThat(afterPayrollPayment).containsEntry("confirmedCostCents", "0")
                .containsEntry("projectCommissionCents", "7000")
                .containsEntry("projectContributionProfitCents", "93000");

        var confirmed = accounting.confirm(finance, project, "commission-confirm-v1", command(afterPayrollPayment));
        assertThat(accounting.get(finance, project)).containsEntry("state", "CURRENT");
        // Revisions of base salary, a different project, and payroll line order are not changes to this project.
        insertCommissionPayroll(3, "{\"baseSalaryCents\":\"61000\",\"commissions\":["
                + otherLine.replace("\"amountCents\":\"2000\"","\"amountCents\":\"2500\"") + "," + targetLine + "]}");
        var unrelatedRevision = accounting.get(finance, project);
        assertThat(unrelatedRevision).containsEntry("state", "CURRENT")
                .containsEntry("sourceHash", confirmed.get("sourceHash"));
        @SuppressWarnings("unchecked") var currentLines = (List<Map<String,Object>>) unrelatedRevision.get("projectCommissionLines");
        assertThat(currentLines).singleElement().satisfies(line -> assertThat(line).containsEntry("version", 3));

        insertCommissionPayroll(4, "{\"commissions\":[" + targetLine.replace("\"amountCents\":\"7000\"","\"amountCents\":\"8000\"") + "]}");
        var revised = accounting.get(finance, project);
        assertThat(revised).containsEntry("state", "STALE")
                .containsEntry("projectCommissionCents", "8000")
                .containsEntry("projectContributionProfitCents", "92000")
                .containsEntry("grossProfitCents", "100000");
        assertThat(revised.get("sourceHash")).isNotEqualTo(confirmed.get("sourceHash"));
        assertThat(((Map<?, ?>) confirmed.get("snapshot")).get("projectCommissionCents")).isEqualTo("7000");
        assertThat(((Map<?, ?>) confirmed.get("snapshot")).get("projectContributionProfitCents")).isEqualTo("93000");
    }

    @Test void removingOneMonthsProjectCommissionKeepsOtherMonthsAndCompanyScope() {
        String nov = "{\"commissions\":[{\"projectId\":\"" + project + "\",\"amountCents\":\"5000\",\"basis\":\"十一月确认\"}]}";
        String oct = "{\"commissions\":[{\"projectId\":\"" + project + "\",\"amountCents\":\"2000\",\"basis\":\"十月确认\"}]}";
        insertCommissionPayroll(1,nov);
        jdbc.update("""
                INSERT INTO fr_fin_payroll_record(id,company_id,user_id,job_family,month,version,rule_id,snapshot,note,author_user_id,author_post_id)
                VALUES(?,?,?,'BUSINESS','2026-10',1,NULL,?::jsonb,'十月人工核算',?,?)
                """, IdWorker.getId(),finance.orgId(),finance.userId(),oct,finance.userId(),finance.postId());
        var foreign=fixture.post(fixture.store().orgId(),"finance",null);
        jdbc.update("""
                INSERT INTO fr_fin_payroll_record(id,company_id,user_id,job_family,month,version,rule_id,snapshot,note,author_user_id,author_post_id)
                VALUES(?,?,?,'BUSINESS','2026-11',1,NULL,?::jsonb,'跨公司引用测试',?,?)
                """, IdWorker.getId(),foreign.orgId(),foreign.userId(),nov,foreign.userId(),foreign.postId());
        var combined=accounting.get(finance,project);
        assertThat(combined).containsEntry("projectCommissionCents","7000")
                .containsEntry("projectContributionProfitCents","93000")
                .containsEntry("confirmedCostCents","0");
        var first=accounting.confirm(finance,project,"two-month-commission",command(combined));
        insertCommissionPayroll(2,"{\"commissions\":[]}");
        var revised=accounting.get(finance,project);
        assertThat(revised).containsEntry("projectCommissionCents","2000")
                .containsEntry("projectContributionProfitCents","98000")
                .containsEntry("grossProfitCents","100000")
                .containsEntry("state","STALE");
        assertThat(revised.get("sourceHash")).isNotEqualTo(first.get("sourceHash"));
        @SuppressWarnings("unchecked") var lines=(List<Map<String,Object>>)revised.get("projectCommissionLines");
        assertThat(lines).singleElement().satisfies(line->assertThat(line)
                .containsEntry("month","2026-10").containsEntry("amountCents","2000"));
        assertThat(((Map<?,?>)first.get("snapshot")).get("projectCommissionCents")).isEqualTo("7000");
        accounting.confirm(finance,project,"remove-november-commission",command(revised));
        assertThat(accounting.get(finance,project)).containsEntry("state","CURRENT")
                .containsEntry("projectContributionProfitCents","98000");
    }

    @Test void payableRowsMatchAccountingAfterOverpaymentAndEmployeeReturn() {
        String scope = "project:" + project;
        long payable = workbench.register(finance, "supplier-payable", entry(scope, "payable", 10000, "COMPANY"));
        payments.register(finance, "supplier-payment",
                new FinPaymentService.PaymentCommand(payable, 15000, LocalDate.now(), "supplier-payment", null));
        workbench.adjustPayable(finance, payable, "increase", new FinWorkbenchService.PayableAdjustment(20000, "补录已确认应付", null));

        long advance = workbench.register(finance, "staff-advance", new FinWorkbenchService.EntryCommand(
                scope, "expense", "员工垫付运输", "运输", 10000, LocalDate.now(), "运输商", "员工个人账户",
                null, null, "EMPLOYEE", finance.userId(), "经办人"));
        long debt = Long.parseLong((String) workbench.reimbursements(finance.orgId()).get(0).get("payable_id"));
        refunds.registerExpense(finance, "staff-return",
                new FinRefundService.ExpenseRefundCommand(advance, 4000, "供应商退回员工", LocalDate.now(), null, null, null, "EMPLOYEE"));
        payments.register(finance, "reimburse",
                new FinPaymentService.PaymentCommand(debt, 6000, LocalDate.now(), null, null));

        var details = new HashMap<Long,FinProjectLedgerService.Details>();
        projectLedger.pageInSection(finance.orgId(), project, 1, 20, "payables").entries().getList()
                .forEach(row -> details.put(row.id(), row.details()));
        assertThat(details.get(payable).payablePaidCents()).isEqualTo("10000");
        assertThat(details.get(payable).payableRemainingCents()).isEqualTo("10000");
        assertThat(details.get(debt).payablePaidCents()).isEqualTo("6000");
        assertThat(details.get(debt).payableRemainingCents()).isEqualTo("0");
        // Include the supplier obligation reopened by the return to the employee.
        assertThat(details.values().stream().mapToLong(row -> Long.parseLong(row.payableRemainingCents())).sum())
                .isEqualTo(Long.parseLong(accounting.get(finance, project).get("payableOutstandingCents").toString()));
    }

    @Test void refundsChangeCashAndCostChangesRequireChangingTheOriginalObligation() {
        long payment=workbench.register(finance,"paid",entry("project:"+project,"expense",30000,"COMPANY"));
        long receipt=workbench.register(finance,"received",entry("project:"+project,"receipt",80000,"COMPANY"));
        refunds.register(finance,"client-return",new FinRefundService.RegisterCommand(receipt,5000,"客户退款",LocalDate.now(),null,null,null));
        refunds.registerExpense(finance,"supplier-return",new FinRefundService.ExpenseRefundCommand(payment,10000,"材料款退回",LocalDate.now(),null,null,null));
        var row=accounting.get(finance,project);
        assertThat(row).containsEntry("netReceivedCents","75000").containsEntry("companyNetPaidCents","20000")
            .containsEntry("cashNetCents","55000").containsEntry("confirmedCostCents","30000").containsEntry("grossProfitCents","70000")
            .containsEntry("payableOutstandingCents","10000");
        long payable=jdbc.queryForObject("SELECT payable_id FROM fr_fin_payment WHERE id=?",Long.class,payment);
        workbench.adjustPayable(finance,payable,"reduce",new FinWorkbenchService.PayableAdjustment(20000,"退料确认后减少成本",null));
        assertThat(accounting.get(finance,project)).containsEntry("cashNetCents","55000").containsEntry("grossProfitCents","80000")
            .containsEntry("payableOutstandingCents","0");
    }

    @Test void supplierRefundAndCostCorrectionRequireSeparateAccountingVersions() {
        String scope="project:"+project;
        long payment=workbench.register(finance,"supplier-audit-payment",entry(scope,"expense",30000,"COMPANY"));
        workbench.register(finance,"supplier-audit-receipt",entry(scope,"receipt",80000,"COMPANY"));
        var before=accounting.get(finance,project);
        assertThat(before).containsEntry("confirmedCostCents","30000").containsEntry("grossProfitCents","70000")
                .containsEntry("companyNetPaidCents","30000").containsEntry("payableOutstandingCents","0");
        var original=command(before);
        var first=accounting.confirm(finance,project,"supplier-audit-v1",original);
        refunds.registerExpense(finance,"supplier-audit-refund",new FinRefundService.ExpenseRefundCommand(
                payment,10000,"材料款退回",LocalDate.now(),null,null,null));
        var returned=accounting.get(finance,project);
        assertThat(returned).containsEntry("state","STALE").containsEntry("confirmedCostCents","30000")
                .containsEntry("grossProfitCents","70000").containsEntry("companyNetPaidCents","20000")
                .containsEntry("payableOutstandingCents","10000").containsEntry("netReceivedCents","80000");
        assertThatThrownBy(()->accounting.confirm(finance,project,"supplier-audit-stale",original))
                .hasMessageContaining("已有变化");
        var second=accounting.confirm(finance,project,"supplier-audit-v2",command(returned));
        long payable=jdbc.queryForObject("SELECT payable_id FROM fr_fin_payment WHERE id=?",Long.class,payment);
        workbench.adjustPayable(finance,payable,"supplier-audit-adjust",
                new FinWorkbenchService.PayableAdjustment(20000,"退料核实后减少原应付",null));
        var corrected=accounting.get(finance,project);
        assertThat(corrected).containsEntry("state","STALE").containsEntry("confirmedCostCents","20000")
                .containsEntry("grossProfitCents","80000").containsEntry("companyNetPaidCents","20000")
                .containsEntry("payableOutstandingCents","0").containsEntry("netReceivedCents","80000");
        var third=accounting.confirm(finance,project,"supplier-audit-v3",command(corrected));
        assertThat(third.get("version")).isEqualTo(3L);
        assertThat(accounting.get(finance,project)).containsEntry("state","CURRENT");
        assertThat(accounting.confirm(finance,project,"supplier-audit-v1",original)).isEqualTo(first);
        assertThat(((Map<?,?>)first.get("snapshot")).get("confirmedCostCents")).isEqualTo("30000");
        assertThat(((Map<?,?>)second.get("snapshot")).get("payableOutstandingCents")).isEqualTo("10000");
        assertThat(((Map<?,?>)third.get("snapshot")).get("confirmedCostCents")).isEqualTo("20000");
        assertThat(accounting.history(finance,project,1,10)).containsEntry("total",3L);
    }

    @Test void clientRefundsInvalidateAccountingWithoutRewritingContractProfit() {
        String scope="project:"+project;
        workbench.register(finance,"refund-audit-cost",entry(scope,"payable",30000,"COMPANY"));
        long receipt=workbench.register(finance,"refund-audit-receipt",entry(scope,"receipt",80000,"COMPANY"));
        var before=accounting.get(finance,project);
        assertThat(before).containsEntry("netReceivedCents","80000")
                .containsEntry("confirmedCostCents","30000").containsEntry("grossProfitCents","70000");
        var originalCommand=command(before);
        var first=accounting.confirm(finance,project,"refund-audit-v1",originalCommand);
        refunds.register(finance,"refund-audit-part",new FinRefundService.RegisterCommand(
                receipt,5000,"部分客户退款",LocalDate.now(),null,null,null));
        var partial=accounting.get(finance,project);
        assertThat(partial).containsEntry("state","STALE").containsEntry("netReceivedCents","75000")
                .containsEntry("confirmedCostCents","30000").containsEntry("grossProfitCents","70000");
        assertThat(partial.get("sourceHash")).isNotEqualTo(first.get("sourceHash"));
        var second=accounting.confirm(finance,project,"refund-audit-v2",command(partial));
        refunds.register(finance,"refund-audit-rest",new FinRefundService.RegisterCommand(
                receipt,75000,"剩余全额退款",LocalDate.now(),null,null,null));
        var full=accounting.get(finance,project);
        assertThat(full).containsEntry("state","STALE").containsEntry("netReceivedCents","0")
                .containsEntry("confirmedCostCents","30000").containsEntry("grossProfitCents","70000");
        assertThat(full.get("sourceHash")).isNotEqualTo(second.get("sourceHash"));
        var third=accounting.confirm(finance,project,"refund-audit-v3",command(full));
        assertThat(third.get("version")).isEqualTo(3L);
        assertThat(accounting.get(finance,project)).containsEntry("state","CURRENT");
        assertThat(accounting.confirm(finance,project,"refund-audit-v1",originalCommand)).isEqualTo(first);
        assertThat(((Map<?,?>)first.get("snapshot")).get("netReceivedCents")).isEqualTo("80000");
        assertThat(((Map<?,?>)second.get("snapshot")).get("netReceivedCents")).isEqualTo("75000");
        assertThat(((Map<?,?>)third.get("snapshot")).get("netReceivedCents")).isEqualTo("0");
        assertThat(accounting.history(finance,project,1,10)).containsEntry("total",3L);
    }

    @Test void unlinkedEngineeringAgreementIsSeparateUntilTheReceiptAndProjectMoveToTheFormalContract() {
        long org=finance.orgId(),stage=IdWorker.getId();
        String scope="project:"+project;
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?",project);
        jdbc.update("INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents) VALUES(?,?,'BASE_DONE',0)",org,project);
        assertThat(accounting.get(finance,project).get("engineeringAgreedReceivableCents")).isNull();
        jdbc.update("INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents) VALUES(?,?,'SIGN_AFTER',100000)",org,project);
        long receipt=workbench.register(finance,"f07-original",entry(scope,"receipt",50000,"COMPANY"));
        workbench.register(finance,"f07-unrelated",entry(scope,"receipt",1000,"COMPANY"));
        jdbc.update("""
            INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,occurred_at,receipt_id)
            VALUES(?,?,?,'SIGN_AFTER',50000,?,?)
            """,IdWorker.getId(),org,project,LocalDate.now(),receipt);
        refunds.register(finance,"f07-refund",new FinRefundService.RegisterCommand(receipt,10000,"部分退款",LocalDate.now(),null,null,null));
        var ledger=workbench.ledger(org,scope);
        var facts=(Map<String,Object>)ledger.get("accounting");
        assertThat(facts).containsEntry("contractId",null).containsEntry("ready",false)
                .containsEntry("engineeringAgreedReceivableCents","60000").containsEntry("receivableCents","0")
                .containsEntry("netReceivedCents","41000").containsEntry("contractNetReceiptsCents","40000");
        assertThat(((Number)((Map<?,?>)ledger.get("summary")).get("receivable_cents")).longValue()).isZero();

        jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,stage,amount_cents,status) VALUES(?,?,?,'SIGN_AFTER',100000,'OPEN')",stage,org,contract);
        jdbc.update("INSERT INTO fr_sale_stage_receipt(id,company_id,contract_id,stage_id,receipt_id,amount_cents) VALUES(?,?,?,?,?,50000)",IdWorker.getId(),org,contract,stage,receipt);
        // An allocated receipt must not cause the agreement to reappear while the direct link is pending.
        assertThat(accounting.get(finance,project).get("engineeringAgreedReceivableCents")).isNull();
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=? WHERE id=?",contract,project);
        var linked=accounting.get(finance,project);
        assertThat(linked).containsEntry("contractId",Long.toString(contract)).containsEntry("receivableCents","60000")
                .containsEntry("contractNetReceiptsCents","40000");
        assertThat(linked.get("engineeringAgreedReceivableCents")).isNull();
        // Only the allocated 500, not the entire 700, is credited against the payment stage.
        jdbc.update("UPDATE fr_fin_receipt SET amount_cents=70000 WHERE id=? AND company_id=?",receipt,org);
        var summary=(Map<?,?>)workbench.ledger(org,scope).get("summary");
        assertThat(((Number)summary.get("receivable_cents")).longValue()).isEqualTo(60000L);
        // A future receipt and its future refund cannot reduce today's balance.
        var tomorrow=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE).plusDays(1);
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=? AND company_id=?",tomorrow,receipt,org);
        jdbc.update("UPDATE fr_fin_refund SET date=? WHERE receipt_id=? AND company_id=?",tomorrow,receipt,org);
        assertThat(accounting.get(finance,project)).containsEntry("receivableCents","100000");
        assertThat(((Number)((Map<?,?>)workbench.ledger(org,scope).get("summary")).get("receivable_cents")).longValue())
                .isEqualTo(100000L);

    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"10000,0,40000,60000","30000,30000,0,100000"})
    void legacyAgreementUsesTheSameReceiptAndRefundCapsAsNetReceipts(int firstRefund,int secondRefund,
            String expectedNet,String expectedRemaining,
            @org.springframework.beans.factory.annotation.Autowired FinReceiptService receipts) {
        long org=finance.orgId();
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?",project);
        jdbc.update("INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents) VALUES(?,?,'START',100000)",org,project);
        long receipt=workbench.register(finance,"f07-manual-"+project,entry("project:"+project,"receipt",50000,"COMPANY"));
        jdbc.update("""
            INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,occurred_at,receipt_id)
            VALUES(?,?,?,'START',50000,?,?)
            """,IdWorker.getId(),org,project,LocalDate.now(),receipt);
        receipts.revision(finance,receipt,1,70000,"原收据含其他金额");
        refunds.register(finance,"f07-return-"+project,new FinRefundService.RegisterCommand(
                receipt,firstRefund,"第一笔退回",LocalDate.now(),null,null,null));
        if (secondRefund>0) refunds.register(finance,"f07-more-"+project,new FinRefundService.RegisterCommand(
                receipt,secondRefund,"第二笔退回",LocalDate.now(),null,null,null));
        assertThat(accounting.get(finance,project)).containsEntry("contractNetReceiptsCents",expectedNet)
                .containsEntry("engineeringAgreedReceivableCents",expectedRemaining).doesNotContainKey("engineeringAgreementNeedsReview");
    }


    @Test void onlyATraceableUniqueVoidedReceiptIsKnownZeroAndOtherCollectionsStillCount() {
        long org=finance.orgId();
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?",project);
        jdbc.update("INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents) VALUES(?,?,'START',100000)",org,project);
        long receipt=workbench.register(finance,"f07-revoked",entry("project:"+project,"receipt",50000,"COMPANY"));
        jdbc.update("""
            INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,occurred_at,receipt_id)
            VALUES(?,?,?,'START',50000,?,?),(?,?,?,'START',15000,?,NULL)
            """,IdWorker.getId(),org,project,LocalDate.now(),receipt,IdWorker.getId(),org,project,LocalDate.now());
        jdbc.update("UPDATE fr_fin_receipt SET status='已撤销' WHERE id=?",receipt);
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreedReceivableCents","85000")
                .doesNotContainKey("engineeringAgreementNeedsReview");
        jdbc.update("UPDATE fr_eng_collection SET receipt_id=? WHERE company_id=? AND project_id=? AND receipt_id IS NULL",receipt,org,project);
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreementNeedsReview",true)
                .doesNotContainKey("engineeringAgreedReceivableCents");
        jdbc.update("UPDATE fr_eng_collection SET receipt_id=NULL WHERE company_id=? AND project_id=? AND amount_cents=15000",org,project);
        jdbc.update("UPDATE fr_fin_receipt SET deleted=true WHERE id=?",receipt);
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreementNeedsReview",true)
                .doesNotContainKey("engineeringAgreedReceivableCents");
    }

    @Test void unlinkedBookMustIdentifyTheOriginalProjectBeforeAgreementCanCountItsReceipt() {
        long org=finance.orgId(), otherCustomer=IdWorker.getId();
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?",project);
        jdbc.update("INSERT INTO fr_customer(id,company_id,name,phone) VALUES(?,?,'另一户前期客户',?)",
                otherCustomer,org,Long.toString(otherCustomer));
        jdbc.update("INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents) VALUES(?,?,'SIGN_AFTER',100000)",org,project);
        long book=workbench.createBook(finance,"f07-other-customer-book",new FinWorkbenchService.BookCommand("另一户前期账",otherCustomer,null));
        long receipt=workbench.register(finance,"f07-book-receipt",entry("book:"+book,"receipt",50000,"COMPANY"));
        assertThat(jdbc.queryForMap("SELECT book_id,project_id,customer_id FROM fr_fin_receipt WHERE id=?",receipt))
                .containsEntry("book_id",book).containsEntry("project_id",null).containsEntry("customer_id",null);
        var day=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        jdbc.update("""
            INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,occurred_at,receipt_id)
            VALUES(?,?,?,'SIGN_AFTER',50000,?,?)
            """,IdWorker.getId(),org,project,day,receipt);
        assertUnknownOriginalBook();

        jdbc.update("UPDATE fr_fin_book SET customer_id=? WHERE id=?",bookCustomer,book);
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreedReceivableCents","50000")
                .doesNotContainKey("engineeringAgreementNeedsReview");
        // The same customer alone no longer identifies this project when that customer has two projects.
        long otherProject=IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,customer_id,name,status) VALUES(?,?,?,'客户第二个项目','PENDING_START')",
                otherProject,org,bookCustomer);
        assertUnknownOriginalBook();
        jdbc.update("UPDATE fr_fin_book SET commission_id=? WHERE id=?",IdWorker.getId(),book);
        assertUnknownOriginalBook();

        jdbc.update("UPDATE fr_fin_book SET commission_id=? WHERE id=?",commission,book);
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreedReceivableCents","50000")
                .doesNotContainKey("engineeringAgreementNeedsReview");
        jdbc.update("UPDATE fr_fin_receipt SET status='已撤销' WHERE id=?",receipt);
        jdbc.update("""
            INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,occurred_at,receipt_id)
            VALUES(?,?,?,'SIGN_AFTER',15000,?,NULL)
            """,IdWorker.getId(),org,project,day);
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreedReceivableCents","85000")
                .doesNotContainKey("engineeringAgreementNeedsReview");
        jdbc.update("UPDATE fr_fin_book SET customer_id=NULL,commission_id=NULL WHERE id=?",book);
        assertUnknownOriginalBook();
    }

    private void assertUnknownOriginalBook() {
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreementNeedsReview",true)
                .doesNotContainKey("engineeringAgreedReceivableCents");
    }

    @Test void sharedOrUnresolvedEngineeringReceiptsRequireReviewOfTheWholeAgreement() {
        long org=finance.orgId(),second=IdWorker.getId();
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?",project);
        jdbc.update("""
            INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents)
            VALUES(?,?,'START',50000),(?,?,'TOPPING',50000)
            """,org,project,org,project);
        long receipt=workbench.register(finance,"f07-shared",entry("project:"+project,"receipt",40000,"COMPANY"));
        refunds.register(finance,"f07-shared-return",new FinRefundService.RegisterCommand(
                receipt,10000,"部分退回",LocalDate.now(),null,null,null));
        jdbc.update("""
            INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,occurred_at,receipt_id)
            VALUES(?,?,?,'START',40000,?,?),(?,?,?,'TOPPING',40000,?,?)
            """,IdWorker.getId(),org,project,LocalDate.now(),receipt,second,org,project,LocalDate.now(),receipt);
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreementNeedsReview",true)
                .doesNotContainKey("engineeringAgreedReceivableCents");
        assertThat(accounting.get(finance,project)).containsEntry("agreementReviewCount",2L)
                .doesNotContainKey("verifiedEngineeringAgreedReceivableCents");
        jdbc.update("INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents) VALUES(?,?,'tail',60000)",org,project);
        assertThat(accounting.get(finance,project)).containsEntry("agreementReviewCount",2L)
                .containsEntry("verifiedEngineeringAgreedReceivableCents","60000")
                .doesNotContainKey("engineeringAgreedReceivableCents");
        jdbc.update("DELETE FROM fr_eng_collection_term WHERE company_id=? AND project_id=? AND stage='tail'",org,project);
        jdbc.update("UPDATE fr_eng_collection SET receipt_id=? WHERE id=?",IdWorker.getId(),second);
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreementNeedsReview",true)
                .doesNotContainKey("engineeringAgreedReceivableCents");
        assertThat(accounting.get(finance,project)).containsEntry("agreementReviewCount",1L)
                .containsEntry("verifiedEngineeringAgreedReceivableCents","20000");
        // A historical record with no receipt link is not a dangling receipt reference.
        jdbc.update("UPDATE fr_eng_collection SET receipt_id=NULL WHERE id=?",second);
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreedReceivableCents","30000")
                .doesNotContainKey("engineeringAgreementNeedsReview");
    }

    @Test void oldEngineeringAgreementUsesRealStageBalancesAndNeverInfersAContract() {
        long org=finance.orgId();
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?",project);
        jdbc.update("""
            INSERT INTO fr_eng_collection_term(company_id,project_id,stage,amount_cents)
            VALUES(?,?,'START',30000),(?,?,'TOPPING',70000),(?,?,'TOPPING',80000)
            """,org,project,org,project,org+1,project);
        jdbc.update("""
            INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,occurred_at,receipt_id)
            VALUES(?,?,?,'START',40000,?,NULL),(?,?,?,'TOPPING',70000,?,NULL)
            """,IdWorker.getId(),org,project,LocalDate.now(),IdWorker.getId(),org,project,LocalDate.now().plusDays(2));
        assertThat(accounting.get(finance,project)).containsEntry("engineeringAgreedReceivableCents","70000");
        jdbc.update("UPDATE fr_sale_contract SET customer_id=? WHERE id=?",bookCustomer,contract);
        var ambiguous=accounting.get(finance,project);
        assertThat(ambiguous).containsEntry("contractId",null).containsEntry("receivableCents","0");
        assertThat(ambiguous.get("engineeringAgreedReceivableCents")).isNull();
    }

    @Test void dynamicStagesAndInactiveFactsHaveTheSameEffectiveBasisInBothLedgers() {
        long active=workbench.register(finance,"active",entry("project:"+project,"payable",10000,"COMPANY"));
        long advance=payments.register(finance,"advance-to-void",new FinPaymentService.PaymentCommand(active,9000,LocalDate.now(),null,null,"EMPLOYEE",finance.userId(),"经办员工",null));
        long voided=jdbc.queryForObject("SELECT id FROM fr_fin_payable WHERE company_id=? AND source_type='reimbursement' AND source_ref=?",Long.class,finance.orgId(),Long.toString(advance));
        payments.void_(finance,advance,"原垫付登记有误");
        assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,voided)).isEqualTo("已作废");
        long deleted=workbench.register(finance,"deleted",entry("project:"+project,"payable",8000,"COMPANY"));
        jdbc.update("UPDATE fr_fin_payable SET deleted=true WHERE id=?",deleted);
        long s1=IdWorker.getId(),s2=IdWorker.getId();
        jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,stage,amount_cents,status) VALUES(?,?,?,'STAGE_CUSTOM_A',40000,'PENDING'),(?,?,?,'STAGE_CUSTOM_B',60000,'PENDING')",s1,finance.orgId(),contract,s2,finance.orgId(),contract);
        long receipt=workbench.register(finance,"stage-receipt",entry("project:"+project,"receipt",25000,"COMPANY"));
        jdbc.update("INSERT INTO fr_sale_stage_receipt(id,company_id,contract_id,stage_id,receipt_id,amount_cents) VALUES(?,?,?,?,?,25000)",IdWorker.getId(),finance.orgId(),contract,s1,receipt);
        refunds.register(finance,"partial-return",new FinRefundService.RegisterCommand(receipt,5000,"部分退款",LocalDate.now(),null,null,null));
        assertThat(accounting.get(finance,project)).containsEntry("confirmedCostCents","10000").containsEntry("receivableCents","80000")
            .containsEntry("payableOutstandingCents","10000");
        var ledger=(Map<?,?>)workbench.ledger(finance.orgId(),"project:"+project).get("summary");
        assertThat(((Number)ledger.get("committed_cents")).longValue()).isEqualTo(10000);
        assertThat(((Number)ledger.get("outstanding_cents")).longValue()).isEqualTo(10000);
        assertThat(((Number)ledger.get("paid_cents")).longValue()).isZero();
        assertThat(((Number)ledger.get("receivable_cents")).longValue()).isEqualTo(80000);
        var old=new FinProjectLedgerService(jdbc).page(finance.orgId(),project,1,20).summary();
        assertThat(old.receivableCents()).isEqualTo(100000);assertThat(old.payableCents()).isEqualTo(10000);
        assertThat(new FinProjectLedgerService(jdbc).costAmounts(finance.orgId(),project)).containsOnly(Map.entry(active,10000L));
    }

    @Test void cashReceiptWithVoucherOnlyExemptsItsOwnBankReference() {
        var day=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
        var month=java.time.YearMonth.from(day).toString();
        long voucher=IdWorker.getId(),account=IdWorker.getId();
        org.mockito.Mockito.when(serviceAccounts.requireServiceAccount(finance.orgId())).thenReturn(account);
        var actor=new cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor(
                finance.orgId(),account,finance.userId(),finance.postId());
        org.mockito.Mockito.when(assets.validateReference(actor,voucher,Set.of("FIN_VOUCHER"))).thenReturn(true);

        long cashId=receiptService.register(finance,"cash-complete",new FinReceiptService.RegisterCommand(
                "manual",null,"现金已留凭据",10000,day,"cash",null,voucher,project,null,null,null));
        long noVoucher=receiptService.register(finance,"cash-incomplete",new FinReceiptService.RegisterCommand(
                "manual",null,"现金未留凭据",20000,day,"cash",null,null,project,null,null,null));
        long noReference=receiptService.register(finance,"wire-incomplete",new FinReceiptService.RegisterCommand(
                "manual",null,"转账缺流水",30000,day,"bank"," ",voucher,project,null,null,null));
        long wire=receiptService.register(finance,"wire-complete",new FinReceiptService.RegisterCommand(
                "manual",null,"转账已留凭据",40000,day,"bank","wire-reference",voucher,project,null,null,null));
        long refund=refunds.register(finance,"cash-refund",new FinRefundService.RegisterCommand(
                cashId,1000,"退还客户",day,null,voucher,null));
        var page=cash.entries(finance,month,"ALL",1,30);
        assertThat(page.getList()).hasSize(5);
        for(var check:Map.of(cashId,false,noVoucher,true,noReference,true,wire,false,refund,true).entrySet()) {
            long id=check.getKey();
            String type=id==refund?"REFUND":"RECEIPT";
            assertThat(page.getList()).filteredOn(row->Long.toString(id).equals(row.get("id")))
                    .singleElement().satisfies(row->assertThat(row).containsEntry("missingEvidence",check.getValue()));
            var detail=(Map<String,Object>)cash.record(finance,month,type,id,false).get("row");
            assertThat(detail).containsEntry("missingEvidence",check.getValue());
        }
        assertThat((Map<String,Object>)cash.overview(finance,month).get("month"))
                .containsEntry("netReceiptsCents","99000").containsEntry("recordCount",5L);
    }

    @Test void monthlyCashOverviewKeepsExternalLoansAndLeavesBothTransferLegsAtTheirOriginal() {
        var day=LocalDate.now();String month=java.time.YearMonth.from(day).toString();
        var transfer=funds.register(finance,"wire",new FinFundMovementService.Entry(FinFundMovementService.Kind.TRANSFER,
                null,1000000,day,null,"公司甲","公司乙",null,null,null,null));
        funds.register(finance,"loan",new FinFundMovementService.Entry(FinFundMovementService.Kind.LOAN_IN,
                null,12000,day,"股东",null,"公司甲",null,null,null,null));
        assertThat((Map<String,Object>)cash.overview(finance,month).get("month")).containsEntry("netReceiptsCents","12000")
                .containsEntry("netPaymentsCents","0").containsEntry("recordCount",1L);
        assertThat(cash.entries(finance,month,"ALL",1,30).getTotal()).isEqualTo(1L);
        assertThat(reconciliation.monthReconciliation(finance.orgId(),month).grossReceiptsCents()).isEqualTo(12000L);
        var original=funds.detail(finance.orgId(),Long.parseLong(transfer.get("id")));
        assertThat(original.get("receiptId")).isNotNull();assertThat(original.get("paymentId")).isNotNull();
    }

    @Resource FranchiseCommands returnCommands;

    @Test void postedPayableCorrectionInvalidatesReturnOffsetButIndependentPurchaseDoesNot() {
        var lead=fixture.post(finance.orgId(),"finance-lead",null);
        directory(lead);actor(lead);
        long voucher=IdWorker.getId(),account=IdWorker.getId();
        org.mockito.Mockito.when(serviceAccounts.requireServiceAccount(finance.orgId())).thenReturn(account);
        var actor=new cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor(finance.orgId(),account,lead.userId(),lead.postId());
        org.mockito.Mockito.when(assets.validateReference(actor,voucher,Set.of("FIN_VOUCHER"))).thenReturn(true);
        new TransactionTemplate(transactions).executeWithoutResult(tx->{
            new MaterialReturnResolutionPgFixture(jdbc,finance,returnCommands,payments)
                    .postedOriginalCorrectionReopensTheReturn(workbench,lead,voucher);
            tx.setRollbackOnly();
        });
    }

    @Test void payableTermsAndPairedTransferCorrectionExposeTheSameOriginalThroughHttp() throws Exception {
        long company=finance.orgId();
        var lead=fixture.post(company,"finance-lead",null);
        var foreign=fixture.post(fixture.store().orgId(),"finance-lead",null);
        var now=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
        var effective=now.withDayOfMonth(1);
        var original=effective.minusDays(4);
        long asset=IdWorker.getId(),account=IdWorker.getId();
        org.mockito.Mockito.when(serviceAccounts.requireServiceAccount(company)).thenReturn(account);
        for (var actor:List.of(finance,lead)) {
            var assetActor=new cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor(company,account,actor.userId(),actor.postId());
            org.mockito.Mockito.when(assets.validateReference(assetActor,asset,Set.of("FIN_VOUCHER"))).thenReturn(true);
        }
        long q=workbench.register(finance,"terms-original",new FinWorkbenchService.EntryCommand(
                "company","payable","供应商费用","外购",100000,original,"原班组",null,null,null));
        jdbc.update("UPDATE fr_fin_payable SET due_date=? WHERE id=?",original.plusDays(1),q);
        var termsBefore=workbench.payableTerms(finance,q);
        var change=new FinWorkbenchService.PayableAdjustment(150000L,"新增约定",effective.plusDays(14),
                FinWorkbenchService.PayableChange.ADJUST,effective,null,0L);
        workbench.adjustPayable(finance,q,"terms-adjust",change);
        workbench.adjustPayable(finance,q,"terms-adjust",change);
        var termsAfter=workbench.payableTerms(finance,q);
        assertThat(termsAfter).containsEntry("version",1L).containsEntry("totalCents",150000L);
        assertThat(termsAfter.get("history").toString()).contains("ORIGINAL","100000","ADJUST","150000");
        var correction=new FinWorkbenchService.PayableAdjustment(110000L,"原合同金额误录",original.plusDays(1),
                FinWorkbenchService.PayableChange.CORRECT,null,asset,1L);
        assertThatThrownBy(()->workbench.adjustPayable(finance,q,"unauthorized-terms",correction)).isInstanceOf(RuntimeException.class);
        assertThatThrownBy(()->workbench.adjustPayable(lead,q,"stale-terms",change)).isInstanceOf(RuntimeException.class);
        workbench.adjustPayable(lead,q,"correct-terms",correction);
        assertThat(workbench.payableTerms(finance,q)).containsEntry("version",2L).containsEntry("totalCents",150000L);
        assertThat(workbench.payableTerms(lead,q).get("history").toString()).contains("CORRECT","110000","100000");
        assertThatThrownBy(()->workbench.payableTerms(foreign,q)).isInstanceOf(RuntimeException.class);

        var originalWire=funds.register(finance,"transfer-original",new FinFundMovementService.Entry(
                FinFundMovementService.Kind.TRANSFER,null,100000,original,null,"账户甲","账户乙",
                "bank-out-"+company,"bank-in-"+company,asset,null));
        long id=Long.parseLong(originalWire.get("id"));
        var before=funds.detail(company,id);
        var proposal=new FinFundMovementService.TransferProposal(
                new FinFundMovementService.TransferTerms(150000,effective,"账户甲","账户丙"),0L,asset,"与银行回单核对");
        assertThatThrownBy(()->funds.proposeTransferCorrection(foreign,"foreign-correction",id,proposal)).isInstanceOf(RuntimeException.class);
        var pending=funds.proposeTransferCorrection(finance,"transfer-propose",id,proposal);
        var versions=(List<Map<String,Object>>)pending.get("corrections");
        long correctionId=Long.parseLong((String)versions.get(0).get("id"));
        assertThat(versions.get(0)).containsEntry("state","PENDING");
        assertThat(pending.get("amountCents")).isEqualTo(before.get("amountCents"));
        assertThat(funds.list(company,effective.toString().substring(0,7)).get("pendingCorrections").toString()).contains(Long.toString(id));
        assertThat(funds.proposeTransferCorrection(finance,"transfer-propose",id,proposal)).isEqualTo(pending);
        var review=new FinFundMovementService.TransferReview(true,"核对双方银行原流水");
        assertThatThrownBy(()->funds.reviewTransferCorrection(finance,"self-review",id,correctionId,review)).isInstanceOf(RuntimeException.class);
        assertThatThrownBy(()->funds.reviewTransferCorrection(foreign,"foreign-review",id,correctionId,review)).isInstanceOf(RuntimeException.class);
        assertThatThrownBy(()->funds.reverse(lead,"reverse-pending",id,new FinFundMovementService.Reversal("重复")))
                .hasMessageContaining("待复核");
        long payment=Long.parseLong((String)before.get("paymentId"));
        long receipt=Long.parseLong((String)before.get("receiptId"));
        jdbc.update("UPDATE fr_fin_payment SET account_name='另一项变动' WHERE id=?",payment);
        assertThatThrownBy(()->funds.reviewTransferCorrection(lead,"stale-legs",id,correctionId,review))
                .hasMessageContaining("人工核对");
        assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_fin_receipt WHERE id=?",Long.class,receipt)).isEqualTo(100000L);
        jdbc.update("UPDATE fr_fin_payment SET account_name='账户甲' WHERE id=?",payment);
        var approved=funds.reviewTransferCorrection(lead,"transfer-approve",id,correctionId,review);
        assertThat(funds.reviewTransferCorrection(lead,"transfer-approve",id,correctionId,review)).isEqualTo(approved);
        assertThat(approved).containsEntry("amountCents",150000L).containsEntry("correctionVersion",Long.toString(correctionId))
                .containsEntry("outgoingReference",before.get("outgoingReference"))
                .containsEntry("incomingReference",before.get("incomingReference")).containsEntry("paymentId",before.get("paymentId"))
                .containsEntry("receiptId",before.get("receiptId"));
        var pair=jdbc.queryForMap("""
                SELECT p.amount_cents outgoing,r.amount_cents incoming,p.pay_date,r.received_date,p.account_name outgoing_account,
                    r.account_name incoming_account,p.voucher_file_id outgoing_voucher,r.voucher_file_id incoming_voucher
                FROM fr_fin_payment p CROSS JOIN fr_fin_receipt r WHERE p.id=? AND r.id=?
                """,payment,receipt);
        assertThat(pair).containsEntry("outgoing",150000L).containsEntry("incoming",150000L)
                .containsEntry("outgoing_account","账户甲").containsEntry("incoming_account","账户丙")
                .containsEntry("outgoing_voucher",asset).containsEntry("incoming_voucher",asset);
        assertThat(pair.get("pay_date").toString()).isEqualTo(effective.toString());
        assertThat(pair.get("received_date").toString()).isEqualTo(effective.toString());
        assertThat(reconciliation.monthReconciliation(company,effective.toString().substring(0,7)).grossReceiptsCents()).isZero();

        var returned=new FinFundMovementService.Entry(FinFundMovementService.Kind.TRANSFER,id,50000,effective,
                null,"账户丙","账户甲","return-out-"+company,"return-in-"+company,asset,"银行实际回转");
        var reversed=funds.register(finance,"real-return",returned);
        assertThat(funds.register(finance,"real-return",returned)).isEqualTo(reversed);
        var returnDetails=funds.detail(company,Long.parseLong(reversed.get("id")));
        assertThat(returnDetails).containsEntry("originId",Long.toString(id))
                .containsEntry("amountCents",50000L).containsEntry("outgoingReference","return-out-"+company);
        assertThat(funds.detail(company,id)).containsEntry("returnableCents",100000L)
                .containsEntry("amountCents",150000L).containsEntry("outgoingReference",before.get("outgoingReference"));
        assertThatThrownBy(()->funds.register(finance,"over-return",new FinFundMovementService.Entry(
                FinFundMovementService.Kind.TRANSFER,id,100001,effective,null,"账户丙","账户甲",
                "too-much-"+company,null,asset,null))).hasMessageContaining("金额");
        assertThatThrownBy(()->funds.reverse(lead,"reverse-linked-origin",id,new FinFundMovementService.Reversal("误撤")))
                .hasMessageContaining("银行回转");
        assertThat(reconciliation.monthReconciliation(company,effective.toString().substring(0,7)).grossReceiptsCents()).isZero();

        String path=System.getProperty("ledger.rules.fixture.path");
        {
            var mapper=new com.fasterxml.jackson.databind.ObjectMapper().findAndRegisterModules()
                    .enable(com.fasterxml.jackson.databind.SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
            MockMvc http=MockMvcBuilders.standaloneSetup(
                    new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController(workbench,currentPost),
                    new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinLedgerBusinessController(null,funds,currentPost))
                    .setMessageConverters(new org.springframework.http.converter.json.MappingJackson2HttpMessageConverter(mapper)).build();
            String base="/franchise/finance/workbench";
            var terms=mapper.readTree(http.perform(get(base+"/payables/{id}/terms",q)).andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsByteArray()).get("data");
            var wire=mapper.readTree(http.perform(get(base+"/fund-movements/{id}",id)).andExpect(status().isOk())
                    .andReturn().getResponse().getContentAsByteArray()).get("data");
            assertThat(terms.get("originalDate").asText()).isEqualTo(original.toString());
            assertThat(terms.get("dueDate").asText()).isEqualTo(effective.plusDays(14).toString());
            assertThat(wire.get("businessDate").asText()).isEqualTo(effective.toString());
            assertThat(wire.get("corrections").get(0).get("original").get("businessDate").asText()).isEqualTo(original.toString());
            if (path!=null) Files.writeString(Path.of(path),mapper.writeValueAsString(Map.of(
                    "backendSha",System.getProperty("ledger.fixture.backendSha","working-tree"),"payableId",Long.toString(q),
                    "beforeTerms",termsBefore,"terms",terms,"transfer",wire,"proposed",pending,"today",now.toString(),
                    "requester",Long.toString(finance.userId()),"reviewer",Long.toString(lead.userId()))));
        }
    }

    @Test void afterSaleExpenseBelongsToTheArchivedProjectAndRequiresAnotherAccountingConfirmation() {
        String scope="project:"+project;
        var date=LocalDate.now().minusDays(1);
        long voucher=IdWorker.getId(), account=IdWorker.getId();
        var assetActor=new cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor(finance.orgId(),account,finance.userId(),finance.postId());
        org.mockito.Mockito.when(serviceAccounts.requireServiceAccount(finance.orgId())).thenReturn(account);
        org.mockito.Mockito.when(assets.validateReference(assetActor,voucher,Set.of("FIN_VOUCHER"))).thenReturn(true);
        var repair=new FinWorkbenchService.EntryCommand(scope,"expense","屋面返修","售后返修",12000,date,
                "防水班组","公司账户",null,voucher,"COMPANY",null,null,null,null,"WX-17 屋面渗水");
        assertThatThrownBy(()->workbench.register(finance,"before-archive",repair)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        jdbc.update("UPDATE fr_eng_project SET status='ARCHIVED' WHERE id=?",project);
        var confirmation=command(accounting.get(finance,project));
        var original=accounting.confirm(finance,project,"original-settlement",confirmation);
        var firstSnapshot=(Map<String,Object>)original.get("snapshot");
        assertThat(firstSnapshot).containsEntry("confirmedCostCents","0");
        long paid=workbench.register(finance,"after-sale",repair);
        assertThat(workbench.register(finance,"after-sale",repair)).isEqualTo(paid);
        var ledger=workbench.ledger(finance.orgId(),scope);
        assertThat((List<Map<String,Object>>)ledger.get("entries")).anySatisfy(row->{
            assertThat(row).containsEntry("id",Long.toString(paid)).containsEntry("after_sale_reference","WX-17 屋面渗水").containsEntry("voucher_file_id",""+voucher);
            assertThat(row.get("date").toString()).isEqualTo(date.toString());
        });
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_after_sale_expense WHERE company_id=? AND project_id=? AND operator_user_id=?",
                Long.class,finance.orgId(),project,finance.userId())).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_project WHERE id=?",String.class,project)).isEqualTo("ARCHIVED");
        assertThat(accounting.get(finance,project)).containsEntry("state","STALE").containsEntry("confirmedCostCents","12000").containsEntry("cashNetCents","-12000");
        var second=accounting.confirm(finance,project,"review-service",command(accounting.get(finance,project)));
        assertThat(second).containsEntry("version",2L);
        assertThat(accounting.confirm(finance,project,"original-settlement",confirmation)).isEqualTo(original);
        var unpaid=new FinWorkbenchService.EntryCommand(scope,"payable","售后窗框修理","售后返修",3600,date,
                "门窗班组",null,null,voucher,"COMPANY",null,null,null,null,"WX-18 窗框松动");
        long payable=workbench.register(finance,"unpaid-service",unpaid);
        assertThat((List<Map<String,Object>>)workbench.ledger(finance.orgId(),scope).get("entries")).anySatisfy(row->
                assertThat(row).containsEntry("id",""+payable).containsEntry("type","PAYABLE")
                    .containsEntry("voucher_file_id",""+voucher).containsEntry("after_sale_reference","WX-18 窗框松动"));
        assertThat(accounting.get(finance,project)).containsEntry("cashNetCents","-12000").containsEntry("payableOutstandingCents","3600");
    }

    @Test void afterSalePaymentUsesItsActualMonthAndSuggestsTheSameWorkOrder() {
        jdbc.update("UPDATE fr_eng_project SET status='ARCHIVED' WHERE id=?",project);
        String scope="project:"+project;
        LocalDate occurred=LocalDate.of(2026,11,28), paidOn=LocalDate.of(2026,12,2);
        var repair=new FinWorkbenchService.EntryCommand(scope,"expense","屋面返修","售后返修",120000,occurred,
                "防水班组","公司账户",null,null,"COMPANY",null,null,null,50000L,"WX-17",paidOn);
        long payment=workbench.register(finance,"after-sale-two-dates",repair);
        assertThat(jdbc.queryForMap("""
            SELECT q.business_date,m.pay_date FROM fr_fin_payment m JOIN fr_fin_payable q ON q.id=m.payable_id WHERE m.id=?
            """,payment)).containsEntry("business_date",java.sql.Date.valueOf(occurred)).containsEntry("pay_date",java.sql.Date.valueOf(paidOn));
        assertThat(accounting.get(finance,project)).containsEntry("confirmedCostCents","120000")
            .containsEntry("companyNetPaidCents","50000").containsEntry("payableOutstandingCents","70000");
        assertThat(cash.entries(finance,"2026-11","ALL",1,30).getList()).noneMatch(row->String.valueOf(payment).equals(row.get("id")));
        assertThat(cash.entries(finance,"2026-12","ALL",1,30).getList()).anySatisfy(row->
            assertThat(row).containsEntry("id",Long.toString(payment)).containsEntry("date","2026-12-02"));
        var sameWorkOrder=new FinWorkbenchService.EntryCommand(scope,"payable","另一个事项简称","售后返修",12000,occurred.plusDays(1),
                "另一个班组",null,null,null,"COMPANY",null,null,null,null," wx-17 ");
        assertThat(workbench.expenseCandidates(finance,sameWorkOrder)).anySatisfy(row->assertThat(row).containsEntry("type","PAYABLE"));
        assertThatThrownBy(()->workbench.register(finance,"another-request",sameWorkOrder))
            .isInstanceOf(FinWorkbenchService.DuplicateExpenseReview.class);
    }

    @Test void anotherProjectsChangeInTheSameAllocationKeepsThisProjectConfirmed() {
        long payable=workbench.register(finance,"company-allocation",entry("company","payable",100000,"COMPANY"));
        jdbc.update("UPDATE fr_fin_payable SET business_date=? WHERE id=?",LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")),payable);
        long other=IdWorker.getId();
        String insert="""
            INSERT INTO fr_fin_cost_allocation(id,company_id,payable_id,version,shares,reason,operator_user_id)
            VALUES(?,?,?,?,?::jsonb,?,?)
            """;
        String shares="[{\"project_id\":"+project+",\"amount_cents\":30000,\"basis\":\"本项目人工\"},"
            +"{\"project_id\":"+other+",\"amount_cents\":20000,\"basis\":\"其他工程\"}]";
        jdbc.update(insert,IdWorker.getId(),finance.orgId(),payable,1,shares,"首次分摊",finance.userId());
        var source=accounting.get(finance,project);
        accounting.confirm(finance,project,"confirm-unchanged-allocation",command(source));
        jdbc.update(insert,IdWorker.getId(),finance.orgId(),payable,2,shares.replace("20000","25000"),"调整其他工程",finance.userId());
        var boss=fixture.post(finance.orgId(),"boss",null);
        directory(boss);
        actor(boss);
        var month=java.time.YearMonth.now(java.time.ZoneId.of("Asia/Shanghai")).toString();
        assertThat((Map<String,Object>)cash.overview(boss,month).get("managementProfit"))
                .containsEntry("companyExpenseCents","45000").containsEntry("confirmedContributionCents","70000")
                .containsEntry("profitCents","25000");
        actor(finance);
        assertThat(accounting.get(finance,project)).containsEntry("sourceHash",source.get("sourceHash")).containsEntry("state","CURRENT");
        assertThat(accounting.review(finance)).isEmpty();
        jdbc.update(insert,IdWorker.getId(),finance.orgId(),payable,3,shares.replace("本项目人工","本项目返工"),"修订本项目依据",finance.userId());
        assertThat(accounting.get(finance,project)).containsEntry("state","STALE");
    }

    @Test void confirmationIsImmutableIdempotentAndNewFinancialFactsRequireAnotherVersion() {
        long q=workbench.register(finance,"cost",entry("project:"+project,"payable",30000,"COMPANY"));
        var first=command(accounting.get(finance,project));
        var confirmed=accounting.confirm(finance,project,"confirm-v1",first);
        assertThat(accounting.confirm(finance,project,"confirm-v1",first)).isEqualTo(confirmed);
        assertThat(accounting.get(finance,project)).containsEntry("state","CURRENT");
        workbench.adjustPayable(finance,q,"extra-cost",new FinWorkbenchService.PayableAdjustment(40000,"追加已确认人工费",null));
        assertThat(accounting.get(finance,project)).containsEntry("state","STALE").containsEntry("grossProfitCents","60000");
        assertThatThrownBy(()->accounting.confirm(finance,project,"stale",first)).hasMessageContaining("已有变化");
        var second=accounting.confirm(finance,project,"confirm-v2",command(accounting.get(finance,project)));
        assertThat(second.get("version")).isEqualTo(2L);
        assertThat(((Map<?,?>)confirmed.get("snapshot")).get("grossProfitCents")).isEqualTo("70000");
        assertThat(((Map<?,?>)confirmed.get("snapshot")).get("payableOutstandingCents")).isEqualTo("30000");
        assertThat(((Map<?,?>)second.get("snapshot")).get("payableOutstandingCents")).isEqualTo("40000");
        assertThat(accounting.history(finance,project,1,1)).containsEntry("total",2L);
        assertThatThrownBy(()->jdbc.update("UPDATE fr_fin_project_accounting SET note='覆盖' WHERE id=?",Long.parseLong((String)confirmed.get("id"))))
            .hasMessageContaining("immutable");
        assertThatThrownBy(()->accounting.confirm(finance,project,"confirm-v1",new FinProjectAccountingService.Confirm(first.sourceHash(),0,true,"另一份说明")))
            .isInstanceOf(RuntimeException.class);
    }

    @Test void engineeringCostIsRecognisedExactlyOnceBeforeAndAfterPostingAndPartialPayment() {
        long expense=IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_expense(id,company_id,project_id,name,purpose,amount_cents,author_user_id) VALUES(?,?,?,'人工费','LABOR',100000,?)",
                expense,finance.orgId(),project,finance.userId());
        assertThat(accounting.get(finance,project)).containsEntry("confirmedCostCents","100000")
                .containsEntry("unlinkedExpenseCents","100000").containsEntry("payableOutstandingCents","0");
        long payable=payments.registerPayable(finance,"f08-post",new FinPaymentService.PayableCommand(
                finance.orgId(),project,"人工费",100000,"劳务方","原费用对应的应付"));
        jdbc.update("UPDATE fr_eng_expense SET payable_id=? WHERE id=?",payable,expense);
        assertThat(accounting.get(finance,project)).containsEntry("confirmedCostCents","100000")
                .containsEntry("unlinkedExpenseCents","0").containsEntry("payableOutstandingCents","100000");
        payments.register(finance,"f08-paid",new FinPaymentService.PaymentCommand(payable,40000,LocalDate.now(BusinessDateGuard.BUSINESS_ZONE),null,null));
        assertThat(accounting.get(finance,project)).containsEntry("confirmedCostCents","100000")
                .containsEntry("unlinkedExpenseCents","0").containsEntry("payableOutstandingCents","60000");
    }

    @Test void originalExpenseChangesInvalidateAccountingBeforeAndAfterItsPayableExists() {
        long expense=IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_expense(id,company_id,project_id,name,purpose,amount_cents,author_user_id) VALUES(?,?,?,'劳务确认','LABOR',10000,?)",expense,finance.orgId(),project,finance.userId());
        var first=command(accounting.get(finance,project));
        var confirmed=accounting.confirm(finance,project,"expense-v1",first);
        assertThat(accounting.get(finance,project)).containsEntry("state","CURRENT").containsEntry("confirmedCostCents","10000").containsEntry("companyNetPaidCents","0");
        jdbc.update("UPDATE fr_eng_expense SET amount_cents=8000 WHERE id=?",expense);
        assertThat(accounting.get(finance,project)).containsEntry("state","STALE").containsEntry("confirmedCostCents","8000");
        assertThat(accounting.review(finance)).singleElement().satisfies(x->assertThat(x.id()).isEqualTo(""+project));
        assertThatThrownBy(()->accounting.confirm(finance,project,"stale-expense",first)).hasMessageContaining("已有变化");
        long payable=payments.registerPayable(finance,"expense-payable",new FinPaymentService.PayableCommand(finance.orgId(),project,"劳务确认",8000,"劳务方","原费用付款凭据"));
        jdbc.update("UPDATE fr_eng_expense SET payable_id=? WHERE id=?",payable,expense);
        payments.register(finance,"expense-payment",new FinPaymentService.PaymentCommand(payable,1000,LocalDate.now(),null,null));
        assertThat(accounting.get(finance,project)).containsEntry("confirmedCostCents","8000").containsEntry("companyNetPaidCents","1000");
        accounting.confirm(finance,project,"expense-v2",command(accounting.get(finance,project)));
        jdbc.update("UPDATE fr_eng_expense SET amount_cents=7000,note='已付款后原费用核减，待原应付核对' WHERE id=?",expense);
        assertThat(accounting.get(finance,project)).containsEntry("state","STALE").containsEntry("confirmedCostCents","8000");
        assertThat(((Map<?,?>)confirmed.get("snapshot")).get("confirmedCostCents")).isEqualTo("10000");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable WHERE project_id=?",Long.class,project)).isEqualTo(1);
    }

    @Test void allRowsContributeToHashEvenOutsideTheFiveHundredRowLedgerWindow() {
        var args=new ArrayList<Object[]>();
        for(int i=0;i<510;i++)args.add(new Object[]{IdWorker.getId(),finance.orgId(),project});
        jdbc.batchUpdate("INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient,status,source_type) VALUES(?,?,?,'项目费用',100,'供应方','进行中','manual')",args);
        var expenseArgs=new ArrayList<Object[]>();
        for(int i=0;i<501;i++)expenseArgs.add(new Object[]{IdWorker.getId(),finance.orgId(),project,finance.userId()});
        jdbc.batchUpdate("INSERT INTO fr_eng_expense(id,company_id,project_id,author_user_id,name,purpose,amount_cents) VALUES(?,?,?,?,'未挂应付原费用','OTHER',100)",expenseArgs);
        var original=accounting.get(finance,project);
        assertThat(original).containsEntry("confirmedCostCents","101100");
        accounting.confirm(finance,project,"full-source",command(original));
        jdbc.update("UPDATE fr_fin_payable SET recipient='已核对的供应方' WHERE id=?",args.get(0)[0]);
        assertThat(accounting.get(finance,project)).containsEntry("state","STALE").containsEntry("confirmedCostCents","101100");
        accounting.confirm(finance,project,"full-expense-source",command(accounting.get(finance,project)));
        jdbc.update("UPDATE fr_eng_expense SET note='核对最早的原费用凭据' WHERE id=?",expenseArgs.get(0)[0]);
        assertThat(accounting.get(finance,project)).containsEntry("state","STALE").containsEntry("confirmedCostCents","101100");
        var ledger=workbench.ledger(finance.orgId(),"project:"+project);
        assertThat((List<?>)ledger.get("entries")).hasSize(500);
        assertThat(((Number)((Map<?,?>)ledger.get("summary")).get("committed_cents")).longValue()).isEqualTo(101100);
    }

    @Test void storeScopeRolesAndSettlementPrerequisitesCannotBeBypassed() {
        var foreign=fixture.post(fixture.store().orgId(),"finance",null);
        var owner=fixture.post(finance.orgId(),"owner",null);
        var hq=fixture.post(fixture.headquarters(),"finance",null);
        var cmd=command(accounting.get(finance,project));
        directory(foreign);directory(owner);directory(hq);
        actor(foreign);
        assertThatThrownBy(()->accounting.get(foreign,project)).isInstanceOf(RuntimeException.class);
        assertThatThrownBy(()->accounting.history(foreign,project,1,20)).isInstanceOf(RuntimeException.class);
        actor(owner);
        assertThat(accounting.get(owner,project)).containsEntry("canConfirm",false);
        assertThatThrownBy(()->accounting.confirm(owner,project,"owner",cmd)).hasMessageContaining("仅本公司财务");
        actor(hq);
        assertThatThrownBy(()->accounting.confirm(hq,project,"hq",cmd)).hasMessageContaining("当前岗位");
        actor(finance);
        assertThatThrownBy(()->accounting.confirm(finance,project,"no-ack",new FinProjectAccountingService.Confirm(cmd.sourceHash(),0,false,"未完成")))
            .hasMessageContaining("完整归集");
        jdbc.update("UPDATE fr_eng_closure SET settled_at=NULL WHERE project_id=?",project);
        assertThat(accounting.get(finance,project)).containsEntry("ready",false).containsEntry("canConfirm",false);
        assertThatThrownBy(()->accounting.confirm(finance,project,"not-settled",command(accounting.get(finance,project)))).hasMessageContaining("工程已结算");
        jdbc.update("UPDATE fr_sale_contract SET status='VOIDED' WHERE id=?",contract);
        assertThat(accounting.get(finance,project)).containsEntry("contractRevenueCents",null).containsEntry("grossProfitCents",null);
        assertThatThrownBy(()->accounting.history(finance,project,0,20)).hasMessageContaining("分页");
    }

    @Test void concurrentConfirmationsKeepOnlyOneExpectedVersion() throws Exception {
        var cmd=command(accounting.get(finance,project));
        var pool=Executors.newFixedThreadPool(2);var start=new CyclicBarrier(2);Long tenant=TenantContextHolder.getTenantId();
        try {
            List<Future<Boolean>> pending=new ArrayList<>();
            for(int i=0;i<2;i++){final String key="race-"+i;pending.add(pool.submit(()->{
                actor(finance);TenantContextHolder.setTenantId(tenant);
                try {start.await(10,TimeUnit.SECONDS);accounting.confirm(finance,project,key,cmd);return true;}
                catch(cn.iocoder.yudao.framework.common.exception.ServiceException error){assertThat(error.getCode()).isEqualTo(409);return false;}
                finally {TenantContextHolder.clear();org.springframework.security.core.context.SecurityContextHolder.clearContext();}
            }));}
            int success=0;for(var future:pending)if(future.get(20,TimeUnit.SECONDS))success++;
            assertThat(success).isEqualTo(1);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_project_accounting WHERE project_id=?",Long.class,project)).isEqualTo(1);
        } finally {pool.shutdownNow();}
    }

    @Test void outerTransactionRollbackLeavesNeitherSnapshotNorAudit() {
        var tx=new TransactionTemplate(transactions);var cmd=command(accounting.get(finance,project));
        assertThatThrownBy(()->tx.execute(status->{accounting.confirm(finance,project,"rollback",cmd);throw new IllegalStateException("rollback fixture");}))
            .hasMessageContaining("rollback fixture");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_project_accounting WHERE project_id=?",Long.class,project)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE aggregate_type='fin-project-accounting' AND org_id=?",Long.class,finance.orgId())).isZero();
    }

    @Test void tenantRevocationAndForgedCurrentIdentityFailClosed() {
        var cmd=command(accounting.get(finance,project));
        TenantContextHolder.setTenantId(TENANT+1);
        assertThatThrownBy(()->accounting.get(finance,project)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThatThrownBy(()->accounting.confirm(finance,project,"wrong-tenant",cmd)).isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        TenantContextHolder.setTenantId(TENANT);
        var forged=new PostSnapshot(finance.postId()+1,finance.userId(),finance.orgId(),"store","finance",null,false,Set.of());
        assertThatThrownBy(()->accounting.get(forged,project)).hasMessageContaining("当前岗位");
        jdbc.update("UPDATE pf_org_unit SET status='DISABLED' WHERE dept_id=?",finance.orgId());
        assertThatThrownBy(()->accounting.get(finance,project)).hasMessageContaining("当前岗位");
        assertThatThrownBy(()->accounting.confirm(finance,project,"disabled-org",cmd)).hasMessageContaining("当前岗位");
        jdbc.update("UPDATE pf_org_unit SET status='ACTIVE' WHERE dept_id=?",finance.orgId());
        jdbc.update("UPDATE system_dept SET tenant_id=? WHERE id=?",TENANT+1,finance.orgId());
        assertThatThrownBy(()->accounting.history(finance,project,1,20)).hasMessageContaining("当前岗位");
        jdbc.update("UPDATE system_dept SET tenant_id=? WHERE id=?",TENANT,finance.orgId());
        jdbc.update("UPDATE system_users SET status=1 WHERE id=?",finance.userId());
        assertThatThrownBy(()->accounting.get(finance,project)).hasMessageContaining("当前岗位");
        jdbc.update("UPDATE system_users SET status=0 WHERE id=?",finance.userId());
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now(),revoked_by=? WHERE id=?",finance.userId(),finance.postId());
        assertThatThrownBy(()->accounting.confirm(finance,project,"revoked-post",cmd)).hasMessageContaining("当前岗位");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_project_accounting WHERE project_id=?",Long.class,project)).isZero();
    }
    @Test void coOwnersReadTheSameCompanyProjectAccountingAndBothRemainReadOnly() {
        var financeSnapshot = accounting.get(finance, project);
        var boss = fixture.post(finance.orgId(), "boss", null);
        directory(boss);
        actor(boss);
        var primaryRead = accounting.get(boss, project);
        assertThat(primaryRead).containsEntry("canConfirm", false)
                .containsEntry("confirmedCostCents", financeSnapshot.get("confirmedCostCents"))
                .containsEntry("grossProfitCents", financeSnapshot.get("grossProfitCents"));

        var coOwner = fixture.post(finance.orgId(), "boss", null);
        directory(coOwner);
        actor(coOwner);
        var coOwnerRead = accounting.get(coOwner, project);
        assertThat(coOwnerRead).containsEntry("canConfirm", false)
                .containsEntry("confirmedCostCents", primaryRead.get("confirmedCostCents"))
                .containsEntry("grossProfitCents", primaryRead.get("grossProfitCents"))
                .containsEntry("sourceHash", primaryRead.get("sourceHash"));
        var cmd = command(coOwnerRead);
        assertThatThrownBy(() -> accounting.confirm(coOwner, project, "co-owner-write", cmd))
                .hasMessageContaining("仅本公司财务");

        var forged = new PostSnapshot(coOwner.postId(), coOwner.userId(), coOwner.orgId(), "store", "finance", null, false, Set.of());
        currentPost.use(forged);
        assertThatThrownBy(() -> accounting.confirm(forged, project, "forged-finance", cmd))
                .hasMessageContaining("当前岗位");
    }

    @Test
    void bossCanReadButCannotConfirmEvenWithAForgedFinanceRole() {
        var cmd=command(accounting.get(finance,project));
        var boss=fixture.post(finance.orgId(),"boss",null);directory(boss);actor(boss);
        assertThat(accounting.get(boss,project)).containsEntry("canConfirm",false);
        assertThatThrownBy(()->accounting.confirm(boss,project,"boss-write",cmd)).hasMessageContaining("仅本公司财务");
        var forged=new PostSnapshot(boss.postId(),boss.userId(),boss.orgId(),"store","finance",null,false,Set.of());
        currentPost.use(forged);
        assertThatThrownBy(()->accounting.confirm(forged,project,"forged-finance",cmd)).hasMessageContaining("当前岗位");
    }

    @Test void refundVoidRejectsEvenOneCentOverTheCurrentInstallmentAndLeavesOriginalIntact() {
        long stage = refundStage("STAGE_17", 10_000);
        long receipt = stageReceipt(stage, 10_000);
        long refund = stageRefund(receipt, 2_000);
        stageReceipt(stage, 1); // the installment has already been partly refilled
        var before = jdbc.queryForMap("SELECT * FROM fr_fin_refund WHERE id=?", refund);
        var lead = fixture.post(finance.orgId(), "finance-lead", null);
        directory(lead);
        actor(lead);
        assertThatThrownBy(() -> refunds.void_(lead, refund, "核对后作废"))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class)
                .hasMessageContaining("请财务核对原单");
        assertThat(jdbc.queryForMap("SELECT * FROM fr_fin_refund WHERE id=?", refund)).isEqualTo(before);
        assertThat(stageNet(stage)).isEqualTo(8_001);
    }

    @Test void refundVoidAtExactLimitUsesOnlyItsOwnStageAndEffectiveRefundsAndIsIdempotent() {
        long stage = refundStage("SIGN_AFTER", 10_000);
        long original = stageReceipt(stage, 10_000);
        long refund = stageRefund(original, 2_000);
        stageRefund(original, 1_000);
        stageReceipt(stage, 1_000);
        stageReceipt(refundStage("CAP_DONE", 90_000), 90_000);
        var lead = fixture.post(finance.orgId(), "finance-lead", null);
        directory(lead);
        actor(lead);
        refunds.void_(lead, refund, "误退更正");
        refunds.void_(lead, refund, "重复点击");
        assertThat(stageNet(stage)).isEqualTo(10_000);
        assertThat(jdbc.queryForMap("SELECT status,void_reason FROM fr_fin_refund WHERE id=?", refund))
                .containsEntry("status", "已作废").containsEntry("void_reason", "误退更正");
    }

    @Test void simultaneousVoidsOnDifferentReceiptsCannotSpendTheSameStageCapacityTwice() throws Exception {
        long stage = refundStage("STAGE_8", 10_000);
        long a = stageRefund(stageReceipt(stage, 8_000), 2_000);
        long b = stageRefund(stageReceipt(stage, 4_000), 2_000);
        assertThat(stageNet(stage)).isEqualTo(8_000);
        var lead = fixture.post(finance.orgId(), "finance-lead", null);
        directory(lead);
        var pool = Executors.newFixedThreadPool(2);
        var start = new CyclicBarrier(2);
        try {
            List<Future<Boolean>> results = new ArrayList<>();
            for (long refund : List.of(a, b)) {
                results.add(pool.submit(() -> {
                    actor(lead);
                    try {
                        start.await(10, TimeUnit.SECONDS);
                        refunds.void_(lead, refund, "并发更正");
                        return true;
                    } catch (cn.iocoder.yudao.framework.common.exception.ServiceException error) {
                        assertThat(error.getMessage()).contains("请财务核对原单");
                        return false;
                    } finally {
                        currentPost.clear();
                        clearActor();
                    }
                }));
            }
            assertThat(List.of(results.get(0).get(20, TimeUnit.SECONDS), results.get(1).get(20, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(stageNet(stage)).isEqualTo(10_000);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test void refundVoidWaitsForCollectionAndChecksTheNewBalanceAfterTheContractLock() throws Exception {
        long stage = refundStage("SIGN_AFTER", 10_000);
        long refund = stageRefund(stageReceipt(stage, 10_000), 2_000);
        var lead = fixture.post(finance.orgId(), "finance-lead", null);
        directory(lead);
        var pool = Executors.newSingleThreadExecutor();
        try {
            var pending = new TransactionTemplate(transactions).execute(tx -> {
                int holder = jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class);
                jdbc.queryForObject("SELECT id FROM fr_sale_contract WHERE id=? FOR UPDATE", Long.class, contract);
                var request = pool.submit(() -> {
                    actor(lead);
                    try {
                        assertThatThrownBy(() -> refunds.void_(lead, refund, "与补收同时办理"))
                                .hasMessageContaining("请财务核对原单");
                    } finally {
                        currentPost.clear();
                        clearActor();
                    }
                });
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(8);
                while (!Boolean.TRUE.equals(jdbc.queryForObject(
                        "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE NOT granted AND ?=ANY(pg_blocking_pids(pid)))",
                        Boolean.class, holder))) {
                    if (request.isDone() || System.nanoTime() > deadline) throw new AssertionError("作废未等待同一合同锁");
                    java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(10));
                }
                jdbc.queryForObject("SELECT id FROM fr_sale_payment_stage WHERE id=? FOR UPDATE", Long.class, stage);
                stageReceipt(stage, 2_000);
                return request;
            });
            pending.get(10, TimeUnit.SECONDS);
            assertThat(stageNet(stage)).isEqualTo(10_000);
            assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_refund WHERE id=?", String.class, refund)).isEqualTo("已核实");
        } finally {
            pool.shutdownNow();
        }
    }

    private long refundStage(String code, long limit) {
        long stage = IdWorker.getId();
        jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,stage,amount_cents,status) VALUES(?,?,?,?,?,'OPEN')",
                stage, finance.orgId(), contract, code, limit);
        return stage;
    }

    private long stageReceipt(long stage, long amount) {
        long receipt = workbench.register(finance, "stage-cash-" + IdWorker.getId(),
                entry("project:" + project, "receipt", amount, "COMPANY"));
        jdbc.update("UPDATE fr_fin_receipt SET source_type='business',source_ref=? WHERE id=?",
                "sale-allocation:" + contract + ":" + stage + ":" + receipt, receipt);
        jdbc.update("INSERT INTO fr_sale_stage_receipt(id,company_id,contract_id,stage_id,receipt_id,amount_cents) VALUES(?,?,?,?,?,?)",
                IdWorker.getId(), finance.orgId(), contract, stage, receipt, amount);
        return receipt;
    }

    private long stageRefund(long receipt, long amount) {
        return refunds.register(finance, "stage-refund-" + IdWorker.getId(),
                new FinRefundService.RegisterCommand(receipt, amount, "部分退款", LocalDate.now(), null, null, null));
    }

    private long stageNet(long stage) {
        return jdbc.queryForObject("SELECT collected FROM ("
                + cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort.STAGE_NET
                + ") t WHERE company_id=? AND stage_id=?", Long.class, finance.orgId(), stage);
    }

    private void directory(PostSnapshot post) {
        jdbc.update("INSERT INTO system_dept(id,name,tenant_id,status,deleted) VALUES(?,'核算测试公司',?,0,0) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id,status=0,deleted=0",post.orgId(),TENANT);
        jdbc.update("INSERT INTO system_users(id,tenant_id,username,nickname,password,mobile,status,deleted) VALUES(?, ?, ?, '核算测试用户', 'unused', NULL, 0, 0) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id,status=0,deleted=0",post.userId(),TENANT,"accounting-"+post.userId());
    }
    private void actor(PostSnapshot post) {
        currentPost.use(post);TenantContextHolder.setTenantId(TENANT);
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
            new cn.iocoder.yudao.framework.security.core.LoginUser().setId(post.userId()).setUserType(2).setTenantId(TENANT),null,List.of()));
    }
    private FinWorkbenchService.EntryCommand entry(String scope,String type,long cents,String funding) {
        return new FinWorkbenchService.EntryCommand(scope,type,"核算原单","项目费用",cents,LocalDate.now(),"交易对方","登记账户",null,null,funding,finance.userId(),"经办人");
    }
    private FinProjectAccountingService.Confirm command(Map<String,Object> row) {
        return new FinProjectAccountingService.Confirm((String)row.get("sourceHash"),Long.parseLong(row.get("version").toString()),true,"已核对合同与全部已发生项目费用");
    }
}
