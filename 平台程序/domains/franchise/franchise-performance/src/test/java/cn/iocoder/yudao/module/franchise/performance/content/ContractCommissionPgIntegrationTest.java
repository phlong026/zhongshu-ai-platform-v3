package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.api.AssetAccessPort;
import cn.iocoder.yudao.module.franchise.api.PerformancePayablePort;
import cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.performance.content.ContractCommissionService.*;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.*;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@Import({FranchiseCommands.class, CommandLogImpl.class})
@Transactional
class ContractCommissionPgIntegrationTest extends FranchisePgIntegrationTest {
    @Resource JdbcTemplate jdbc;
    @Resource FranchiseCommands commands;
    @Resource SystemDirectory directory;
    ContractCommissionService service;
    PostSnapshot boss,finance,sales,engineer;
    long org;
    MutableClock clock;
    private static final class MutableClock extends Clock {
        private Instant now=Instant.now();
        @Override public ZoneId getZone() {return ZoneOffset.UTC;}
        @Override public Clock withZone(ZoneId zone) {return Clock.fixed(now,zone);}
        @Override public Instant instant() {return now;}
        void at(String moment) {now=Instant.parse(moment);}
    }

    @BeforeEach void prepare() {
        var store=fixture.store();
        org=store.orgId();
        boss=fixture.post(org,"boss",null);
        finance=fixture.post(org,"finance",null);
        sales=fixture.post(org,"sales",store.salesTeamA());
        engineer=fixture.post(org,"engineer",store.engineeringTeam());
        // Other domains are ports at build time. Keep their read-model fixtures connection-local.
        jdbc.execute("""
            CREATE TEMP TABLE system_users(id bigint,tenant_id bigint,nickname text,status int,deleted int);
            CREATE TEMP TABLE system_dept(id bigint,tenant_id bigint,status int,deleted int);
            CREATE TEMP TABLE fr_customer(id bigint,company_id bigint,name text);
            CREATE TEMP TABLE fr_sale_contract(id bigint,company_id bigint,customer_id bigint,total_cents bigint,
              signed_date date,status text,payment_plan_version int,deleted boolean,author_user_id bigint);
            CREATE TEMP TABLE fr_sale_payment_stage(id bigint,company_id bigint,customer_id bigint,contract_id bigint,
              stage text,label text,sequence int,amount_cents bigint,trigger_type text,trigger_node_index int,
              after_delivery boolean,plan_version int,deleted boolean);
            CREATE TEMP TABLE fr_sale_stage_receipt(company_id bigint,contract_id bigint,receipt_id bigint,stage_id bigint,amount_cents bigint);
            CREATE TEMP TABLE fr_fin_receipt(id bigint,company_id bigint,customer_id bigint,project_id bigint,
              amount_cents bigint,revision_version int,received_date date,source_type text,status text,deleted boolean,source_ref text);
            CREATE TEMP TABLE fr_eng_project(id bigint,company_id bigint,sale_contract_id bigint,customer_id bigint,name text,
              source_type text,parent_project_id bigint,contract_total_cents bigint,payment_plan_version int,status text,actual_start_at date,manager_user_id bigint);
            CREATE TEMP TABLE fr_eng_plan_node(company_id bigint,project_id bigint,node_index int,milestone text,status text,completed_at date);
            CREATE TEMP TABLE fr_eng_closure(company_id bigint,project_id bigint,delivered_at date,recipient text,file_asset_id bigint,delivered_by bigint);
            CREATE TEMP TABLE fr_fin_payroll_record(company_id bigint,snapshot jsonb);
            CREATE TEMP TABLE fr_fin_payable(id bigint,company_id bigint,project_id bigint,stage text,total_cents bigint,
              source_type text,source_ref text,agreement_ref text,recipient text,status text,deleted boolean);
            CREATE TEMP TABLE fr_fin_payment(id bigint,company_id bigint,payable_id bigint,status text,amount_cents bigint,pending_link_cents bigint,deleted boolean);
            CREATE TEMP TABLE fr_fin_refund(id bigint,company_id bigint,receipt_id bigint,payment_id bigint,amount_cents bigint,
              refund_direction text,status text,replaced_by_id bigint,deleted boolean);
            """);
        jdbc.update("INSERT INTO system_dept VALUES(?,61,0,0)",org);
        for (var post:List.of(boss,sales,finance,engineer)) {
            jdbc.update("INSERT INTO system_users VALUES(?,61,?,0,0)",post.userId(),post.roleCode());
        }
        jdbc.update("INSERT INTO fr_customer VALUES(1,?,'张先生')",org);
        jdbc.update("INSERT INTO fr_sale_contract VALUES(2,?,1,20100,current_date-40,'SIGNED',2,false,?)",org,sales.userId());
        jdbc.update("""
            INSERT INTO fr_sale_payment_stage VALUES
            (101,?,1,2,'STAGE_1','签约',1,10050,'BEFORE_START',NULL,false,2,false),
            (102,?,1,2,'STAGE_2','工程款',2,2050,'NODE_COMPLETED',7,false,2,false),
            (103,?,1,2,'STAGE_3','工程款',3,3000,'NODE_COMPLETED',7,false,2,false),
            (104,?,1,2,'STAGE_4','工程款',4,5000,'DATE',NULL,true,2,false)
            """,org,org,org,org);
        var assets=mock(AssetAccessPort.class);
        var accounts=mock(StoreServiceAccountPort.class);
        when(accounts.requireServiceAccount(org)).thenReturn(777L);
        for (var post:List.of(boss,finance)) {
            when(assets.validateReference(new AssetAccessPort.Actor(org,777L,post.userId(),post.postId()),
                    88L,Set.of("FIN_VOUCHER"))).thenReturn(true);
        }
        PerformancePayablePort payables=(post,cmd)->{
            long id=IdWorker.getId();
            jdbc.update("""
                INSERT INTO fr_fin_payable VALUES(?,?,?,'performance',?,'performance',?,?,?,'进行中',false)
                """,id,post.orgId(),cmd.sourceProjectId(),cmd.amountCents(),cmd.agreementRef(),cmd.agreementRef(),cmd.recipient());
            return id;
        };
        clock=new MutableClock();
        service=new ContractCommissionService(jdbc,commands,payables,currentPost,directory,assets,accounts,clock);
        as(boss);
    }
    void as(PostSnapshot p) {
        currentPost.use(p);
        TenantContextHolder.setTenantId(61L);
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                new LoginUser().setId(p.userId()).setUserType(2).setTenantId(61L),null,List.of()));
    }
    @AfterEach void clear() {TenantContextHolder.clear();SecurityContextHolder.clearContext();}
    Map<String,Object> first(PostSnapshot post,String key) {
        var list=(List<Map<String,Object>>)service.dashboard(post).get(key);
        return list.get(0);
    }
    ConfirmRule rule(PostSnapshot member) {
        return new ConfirmRule("2",member==sales?"BUSINESS":"ENGINEERING",Long.toString(member.userId()),"100",
                "88","已核实签约及既往提成",(String)first(boss,"contracts").get("expected"),true);
    }
    ConfirmRelease release() {
        var row=first(finance,"rows");
        return new ConfirmRelease((String)row.get("ruleId"),(String)row.get("expected"),true);
    }
    void pay(int receipt,int stage,long amount) {
        jdbc.update("INSERT INTO fr_fin_receipt VALUES(?,?,1,NULL,?,1,current_date-1,'business','已登记',false,'sale:2:STAGE_1:9')",receipt,org,amount);
        jdbc.update("INSERT INTO fr_sale_stage_receipt VALUES(?,2,?,?,?)",org,receipt,stage,amount);
    }
    void link() {
        jdbc.update("INSERT INTO fr_eng_project VALUES(3,?,2,1,'张宅','HANDOVER',NULL,20100,2,'IN_PROGRESS',current_date-20,?)",org,engineer.userId());
        jdbc.update("INSERT INTO fr_eng_plan_node VALUES(?,3,7,'TOPPING','IN_PROGRESS',NULL)",org);
    }
    void top() {jdbc.update("UPDATE fr_eng_plan_node SET status='DONE',completed_at=current_date-5");}
    long payable() {return jdbc.queryForObject("SELECT id FROM fr_fin_payable ORDER BY id LIMIT 1",Long.class);}

    @Test void storeRatesAreBossOnlyVersionedAndIsolated() {
        assertThat(service.storeRates(boss).version()).isZero();
        assertThat(service.storeRates(boss).businessBps()).isNull();
        assertThatThrownBy(()->service.saveStoreRates(boss,new SaveStoreRates(0,"1.5","100"),"bad"))
                .isInstanceOf(ServiceException.class);
        var first=new SaveStoreRates(0,"125","200");
        assertThat(service.saveStoreRates(boss,first,"initial").version()).isEqualTo(1);
        assertThat(service.saveStoreRates(boss,first,"initial").version()).isEqualTo(1);
        assertThatThrownBy(()->service.saveStoreRates(boss,first,"stale")).hasMessageContaining("其他人");
        assertThat(service.saveStoreRates(boss,new SaveStoreRates(1,"150","0"),"new-version").engineeringBps()).isZero();
        assertThat(jdbc.queryForList("SELECT business_bps FROM fr_perf_store_commission_rate WHERE company_id=? ORDER BY revision",
                Integer.class,org)).containsExactly(125,150);
        as(finance);
        assertThatThrownBy(()->service.storeRates(finance)).isInstanceOf(ServiceException.class);
        var another=fixture.post(fixture.store().orgId(),"boss",null);
        jdbc.update("INSERT INTO system_dept VALUES(?,61,0,0)",another.orgId());
        jdbc.update("INSERT INTO system_users VALUES(?,61,'第二门店老板',0,0)",another.userId());
        as(another);
        assertThat(service.storeRates(another).version()).isZero();
        assertThatThrownBy(()->service.storeRates(boss)).isInstanceOf(ServiceException.class);
    }

    @Test void shanghaiMidnightAndSameDayLatestRevisionAreStableAcrossBossReplay() {
        // PostgreSQL session timezone must not govern the store's calendar.
        jdbc.execute("SET LOCAL TIME ZONE 'America/Los_Angeles'");
        clock.at("2026-01-01T15:59:57Z");
        var submitted=new SaveStoreRates(0,"100","200");
        var first=service.saveStoreRates(boss,submitted,"boss-a-original");
        assertThat(first.policyMode()).isEqualTo("NEXT_SHANGHAI_DAY");
        assertThat(first.current()).isNull();
        assertThat(first.pending()).isEqualTo(new RateVersion(1,100,200,"2026-01-02"));

        var anotherBoss=fixture.post(org,"boss",null);
        jdbc.update("INSERT INTO system_users VALUES(?,61,'门店老板B',0,0)",anotherBoss.userId());
        as(anotherBoss);
        clock.at("2026-01-01T15:59:59Z");
        var second=service.saveStoreRates(anotherBoss,new SaveStoreRates(1,"120","250"),"boss-b-original");
        assertThat(second.current()).isNull();
        assertThat(second.pending()).isEqualTo(new RateVersion(2,120,250,"2026-01-02"));

        as(boss);
        clock.at("2026-01-01T16:00:00Z");
        var afterMidnight=service.saveStoreRates(boss,submitted,"boss-a-original");
        assertThat(afterMidnight.pending()).isNull();
        assertThat(afterMidnight.current()).isEqualTo(second.pending());
        assertThat(afterMidnight.businessBps()).isEqualTo(120);
        assertThat(afterMidnight.engineeringBps()).isEqualTo(250);
        assertThat(jdbc.queryForList("""
            SELECT effective_at::text FROM fr_perf_store_commission_rate WHERE company_id=? ORDER BY revision
            """,String.class,org)).containsExactly("2026-01-01 08:00:00-08","2026-01-01 08:00:00-08");

        var dayTwo=service.saveStoreRates(boss,new SaveStoreRates(2,"130","260"),"new-day-edit");
        assertThat(dayTwo.current()).isEqualTo(second.pending());
        assertThat(dayTwo.pending()).isEqualTo(new RateVersion(3,130,260,"2026-01-03"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_perf_store_commission_rate WHERE company_id=?",Long.class,org)).isEqualTo(3);
    }

    @Test void formalPaperDateNotSignatureAuditTimeOrReceiptTimeChoosesTheRate() {
        clock.at("2026-01-01T02:00:00Z");
        service.saveStoreRates(boss,new SaveStoreRates(0,"100","200"),"day-one-a");
        clock.at("2026-01-01T15:59:59Z");
        service.saveStoreRates(boss,new SaveStoreRates(1,"120","250"),"day-one-b");
        clock.at("2026-01-01T16:00:00Z");
        service.saveStoreRates(boss,new SaveStoreRates(2,"500","700"),"day-two");
        markSignedBy(sales); // System registration is much later than every original signing date below.
        as(finance);
        pay(91,101,10000);
        for (String old : List.of("2025-12-30","2026-01-01")) {
            jdbc.update("UPDATE fr_sale_contract SET signed_date=?::date WHERE id=2",old);
            assertThat(service.list(finance)).isEmpty();
        }
        jdbc.update("UPDATE fr_sale_contract SET signed_date=NULL WHERE id=2");
        assertThat(service.list(finance)).isEmpty();
        jdbc.update("UPDATE fr_sale_contract SET signed_date='2026-01-03' WHERE id=2");
        assertThat(service.list(finance)).singleElement().satisfies(t->assertThat(t.amountCents()).isEqualTo(500));
        jdbc.update("UPDATE fr_sale_contract SET signed_date='2026-01-02' WHERE id=2");
        assertThat(service.list(finance)).singleElement().satisfies(t->assertThat(t.amountCents()).isEqualTo(120));
        assertThat(service.release(finance,exact("BUSINESS","receipt:91"),"release-with-day-one-rule")).isTrue();

        as(boss);
        clock.at("2026-01-12T00:00:00Z");
        service.saveStoreRates(boss,new SaveStoreRates(3,"900","900"),"new-rate-after-confirmation");
        as(finance);
        assertThat(automaticRow("BUSINESS")).containsEntry("rateBps",120);
        assertThat(jdbc.queryForList("SELECT total_cents FROM fr_fin_payable",Long.class)).containsExactly(120L);
    }

    @Test void databaseRejectsAnOldRateWriterWithoutAnExplicitNextDayMidnight() {
        assertThatThrownBy(()->jdbc.update("""
            INSERT INTO fr_perf_store_commission_rate
                (id,company_id,revision,business_bps,engineering_bps,author_user_id,author_post_id)
            VALUES(?,?,?,?,?,?,?)
            """,IdWorker.getId(),org,1,100,200,boss.userId(),boss.postId())).hasStackTraceContaining("effective_at");
    }

    void prepareEngineeringClaimWithoutSigningAudit() {
        as(boss);
        clock.now=Instant.now().minus(45,ChronoUnit.DAYS);
        service.saveStoreRates(boss,new SaveStoreRates(0,"0","500"),"store-rate");
        link();
        top();
        as(finance);
        pay(91,102,2050);
        pay(92,103,3000);
    }

    void duplicateFormalSigningAudit() {
        jdbc.update("""
            INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,revision,command,org_id,actor_user_id,
                actor_post_id,actor_role_code,payload_hash,occurred_at)
            SELECT ?,domain,aggregate_type,aggregate_id,revision+1,command,org_id,actor_user_id,
                actor_post_id,actor_role_code,payload_hash,occurred_at
            FROM pf_command_event WHERE org_id=? AND aggregate_type='fr-sale-contract' AND aggregate_id=2
                AND command='sale-contract-sign'
            """,IdWorker.getId(),org);
    }

    private void assertAutomaticEngineeringUnavailable() {
        assertThat(service.list(finance)).isEmpty();
        assertThat(StoreCommissionFacts.reservesProject(jdbc,org,3)).isFalse();
        assertThatThrownBy(()->service.release(finance,new ConfirmRelease("store:2:ENGINEERING","stale",true,"topping"),"blocked"))
                .isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable",Integer.class)).isZero();
    }

    @Test void missingFormalEventCannotGenerateOrReserveEngineeringCommission() {
        prepareEngineeringClaimWithoutSigningAudit();
        assertAutomaticEngineeringUnavailable();
    }

    @Test void duplicateFormalEventsCannotGenerateOrReserveEngineeringCommission() {
        prepareEngineeringClaimWithoutSigningAudit();
        markSignedBy(sales);
        duplicateFormalSigningAudit();
        assertAutomaticEngineeringUnavailable();
    }

    @Test void uniqueFormalEventAllowsEngineeringByActualSigningDate() {
        prepareEngineeringClaimWithoutSigningAudit();
        // An event is required, but its timestamp is identity/audit evidence, not the rate-selection date.
        markSignedBy(sales);
        assertThat(StoreCommissionFacts.reservesProject(jdbc,org,3)).isTrue();
        assertThat(service.list(finance)).singleElement().satisfies(t->assertThat(t.appPath()).contains("commissionFact=topping"));
        assertThat(service.release(finance,exact("ENGINEERING","topping"),"engineer-unique")).isTrue();
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable",Long.class)).isEqualTo(502L);
    }

    @Test void namedRoofTriggerRecognizesOnlyActualToppingAndAllItsPaidTerms() {
        jdbc.update("UPDATE fr_sale_payment_stage SET trigger_type='ON_TOPPING',trigger_node_index=NULL WHERE id IN (102,103)");
        jdbc.update("UPDATE fr_sale_payment_stage SET trigger_type='ON_SIGN' WHERE id=101");
        as(boss);
        clock.now=Instant.now().minus(45,ChronoUnit.DAYS);
        service.saveStoreRates(boss,new SaveStoreRates(0,"0","500"),"store-rate");
        link();
        markSignedBy(sales);
        as(finance);
        assertThat(service.list(finance)).isEmpty();
        top();
        pay(91,102,2050);
        assertThat(service.list(finance)).isEmpty();
        pay(92,103,3000);
        assertThat(service.list(finance)).singleElement().satisfies(t->assertThat(t.appPath()).contains("commissionFact=topping"));
        assertThat(service.release(finance,exact("ENGINEERING","topping"),"new-roof")).isTrue();
    }

    @Test void olderPerContractRuleStillWorksWithoutNewFormalEventProof() {
        prepareEngineeringClaimWithoutSigningAudit();
        as(boss);
        assertThat(service.saveRule(boss,rule(engineer),"old-rule")).isTrue();
        as(finance);
        assertThat(service.release(finance,release(),"old-release")).isTrue();
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable",Long.class)).isEqualTo(100L);
        assertThat(jdbc.queryForObject("SELECT store_rate_id FROM fr_perf_contract_rule WHERE company_id=?",Long.class,org)).isNull();
    }

    void enableAutomatic() {
        as(boss);
        clock.now=Instant.now().minus(45,ChronoUnit.DAYS); // Existing fixture signs 40 days ago.
        service.saveStoreRates(boss,new SaveStoreRates(0,"1000","500"),"store-rate");
        markSignedBy(sales);
    }

    void markSignedBy(PostSnapshot signer) {
        var id=IdWorker.getId();
        // Match the immutable formal signing event and actor; its wall-clock time is not a rate selector.
        jdbc.update("""
            INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,revision,command,org_id,actor_user_id,
                                         actor_post_id,actor_role_code,payload_hash,occurred_at)
            VALUES(?,'franchise','fr-sale-contract',2,2,'sale-contract-sign',?,?,?,?,repeat('0',64),clock_timestamp())
            """,id,org,signer.userId(),signer.postId(),signer.roleCode());
    }

    Map<String,Object> automaticRow(String family) {
        return ((List<Map<String,Object>>)service.dashboard(finance).get("rows")).stream()
                .filter(r->family.equals(r.get("family"))).findFirst().orElseThrow();
    }

    ConfirmRelease exact(String family,String fact) {
        var row=automaticRow(family);
        return new ConfirmRelease((String)row.get("ruleId"),(String)row.get("expected"),true,fact);
    }

    @Test void threeContractTermsFiveReceiptsProduceFiveSeparateCommissionFacts() {
        enableAutomatic();
        jdbc.update("UPDATE fr_sale_payment_stage SET amount_cents=5050 WHERE id=102");
        jdbc.update("DELETE FROM fr_sale_payment_stage WHERE id=103");
        as(finance);
        pay(10,101,3350);pay(11,101,6700);pay(12,102,5050);pay(13,104,1500);pay(14,104,3500);
        assertThat(service.list(finance)).hasSize(5).allMatch(t->t.appPath().contains("commissionFact=receipt:"));
        var first=exact("BUSINESS","receipt:10");
        assertThat(service.release(finance,first,"cash10")).isTrue();
        assertThat(service.release(finance,first,"cash10")).isTrue();
        assertThatThrownBy(()->service.release(finance,exact("BUSINESS","receipt:10"),"duplicate"))
                .isInstanceOf(ServiceException.class);
        for (int i=11;i<=14;i++) assertThat(service.release(finance,exact("BUSINESS","receipt:"+i),"cash"+i)).isTrue();
        assertThat(jdbc.queryForList("SELECT fact_key FROM fr_perf_contract_release WHERE company_id=? ORDER BY installment",
                String.class,org)).containsExactly("receipt:10","receipt:11","receipt:12","receipt:13","receipt:14");
        assertThat(jdbc.queryForObject("SELECT SUM(total_cents) FROM fr_fin_payable",Long.class)).isEqualTo(2010L);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment",Integer.class)).isZero();
        service.requirePayable(finance,payable());
        jdbc.update("INSERT INTO fr_fin_payment VALUES(301,?,?,'已核实',335,0,false)",org,payable());
        jdbc.update("INSERT INTO fr_fin_refund VALUES(351,?,10,NULL,50,'client','已核实',NULL,false)",org);
        var afterRefund=automaticRow("BUSINESS");
        assertThat(afterRefund.get("status").toString()).contains("提成差异");
        assertThat(service.list(finance)).anySatisfy(t->assertThat(t.appPath()).contains("commissionFact=receipt:10"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable",Integer.class)).isEqualTo(5);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment",Integer.class)).isEqualTo(1);
    }

    @Test void receiptRefundIsReviewedIndependentlyWithExactEvidenceAndNeverAdjustsPayments() {
        enableAutomatic();
        as(finance);
        pay(61,101,3000);
        assertThat(service.release(finance,exact("BUSINESS","receipt:61"),"receipt-a")).isTrue();
        var original=payable();
        jdbc.update("INSERT INTO fr_fin_refund VALUES(361,?,61,NULL,1000,'client','已核实',NULL,false)",org);
        pay(62,101,3000);
        assertThat(service.list(finance)).anySatisfy(t->assertThat(t.appPath()).contains("commissionFact=receipt:62"))
                .anySatisfy(t->assertThat(t.status()).isEqualTo("提成差异待核对"));
        assertThatThrownBy(()->service.requirePayable(finance,original)).isInstanceOf(ServiceException.class);
        var b=exact("BUSINESS","receipt:62");
        assertThat(service.release(finance,b,"receipt-b")).isTrue();
        var row=automaticRow("BUSINESS");
        var review=new ConfirmReview((String)row.get("ruleId"),(String)row.get("expected"),"88",
                "收款原单 61 退款，原应付保留，待线下差异处理",true,"receipt:61");
        assertThat(service.review(finance,review,"review-61")).isTrue();
        assertThat(service.review(finance,review,"review-61")).isTrue();
        assertThat(service.list(finance)).noneMatch(t->"提成差异待核对".equals(t.status()));
        assertThatThrownBy(()->service.requirePayable(finance,original)).isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForList("SELECT total_cents FROM fr_fin_payable ORDER BY id",Long.class))
                .containsExactly(300L,300L);
        var unaffected=jdbc.queryForObject("SELECT id FROM fr_fin_payable WHERE id<>?",Long.class,original);
        service.requirePayable(finance,unaffected);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment",Integer.class)).isZero();
    }

    @Test void newManualProjectReservesClaimsBeforeFinanceConfirmsFirstPosting() {
        enableAutomatic();link();
        jdbc.update("UPDATE fr_eng_project SET source_type='MANUAL' WHERE id=3");
        assertThat(StoreCommissionFacts.reservesProject(jdbc,org,3)).isTrue();
        assertThatThrownBy(()->ContractCommissionService.excludeContractRule(jdbc,org,3)).hasMessageContaining("重复");
        as(finance);
        top();pay(71,102,2050);pay(72,103,3000);
        assertThat(service.release(finance,exact("ENGINEERING","topping"),"first-manual")).isTrue();
        assertThat(jdbc.queryForObject("SELECT recipient FROM fr_fin_payable",String.class)).isEqualTo("engineer");
    }

    @Test void databaseFenceRejectsLegacyWriterWithoutOriginalFactKey() {
        enableAutomatic();as(finance);pay(81,101,2000);
        assertThat(service.release(finance,exact("BUSINESS","receipt:81"),"real")).isTrue();
        assertThatThrownBy(()->jdbc.update("""
            INSERT INTO fr_perf_contract_release (id,company_id,rule_id,installment,amount_cents,cumulative_cents,
              receipts,payable_id,author_user_id,author_post_id)
            SELECT id+1,company_id,rule_id,installment+1,amount_cents,cumulative_cents+amount_cents,receipts,
              payable_id+1,author_user_id,author_post_id FROM fr_perf_contract_release WHERE company_id=?
            """,org)).hasStackTraceContaining("Exact source fact is required");
    }

    @Test void unsignedHistoryAndDelegatedSigningDoNotGuessAssignees() {
        as(boss);
        markSignedBy(sales);
        clock.now=Instant.now().minus(39,ChronoUnit.DAYS);
        service.saveStoreRates(boss,new SaveStoreRates(0,"1000","500"),"store-rate");
        as(finance);
        pay(10,101,1000);
        assertThat(service.list(finance)).isEmpty();
        jdbc.update("UPDATE fr_sale_contract SET signed_date=current_date-37 WHERE id=2");
        jdbc.update("DELETE FROM pf_command_event WHERE command='sale-contract-sign' AND org_id=?",org);
        markSignedBy(finance);
        assertThat(service.list(finance)).singleElement().satisfies(t->assertThat(t.status()).isEqualTo("暂停核算"));
        assertThat(automaticRow("BUSINESS").get("status").toString()).contains("归属待核");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable",Integer.class)).isZero();
    }

    @Test void engineeringBothOrdersAndLatestRateDoNotReplaceTheSigningSnapshot() {
        enableAutomatic();
        clock.now=Instant.now();
        service.saveStoreRates(boss,new SaveStoreRates(1,"1000","9000"),"changed-rate");
        link();
        as(finance);
        pay(21,102,2050);
        assertThat(((List<?>)automaticRow("ENGINEERING").get("due"))).isEmpty();
        top();
        assertThat(((List<?>)automaticRow("ENGINEERING").get("due"))).isEmpty();
        pay(22,103,3000);
        assertThat(((List<?>)automaticRow("ENGINEERING").get("due"))).hasSize(1);
        assertThat(service.release(finance,exact("ENGINEERING","topping"),"first-engineering")).isTrue();
        jdbc.update("UPDATE fr_eng_project SET status='DELIVERED' WHERE id=3");
        jdbc.update("INSERT INTO fr_eng_closure VALUES(?,3,current_date-1,'业主',88,?)",org,engineer.userId());
        assertThat(((List<?>)automaticRow("ENGINEERING").get("due"))).isEmpty();
        pay(23,101,10050);pay(24,104,5000);
        assertThat(service.release(finance,exact("ENGINEERING","delivery"),"last-engineering")).isTrue();
        assertThat(jdbc.queryForList("SELECT amount_cents FROM fr_perf_contract_release WHERE company_id=? ORDER BY installment",
                Long.class,org)).containsExactly(502L,503L);
        assertThat(jdbc.queryForList("SELECT recipient FROM fr_fin_payable",String.class)).containsOnly("engineer");
    }

    @Test void engineeringReceiptsBeforeMilestonesNeverBypassEitherGate() {
        enableAutomatic();
        link();
        as(finance);
        pay(31,101,10050);pay(32,102,2050);pay(33,103,3000);pay(34,104,5000);
        assertThat((List<?>)automaticRow("ENGINEERING").get("due")).isEmpty();
        top();
        assertThat((List<?>)automaticRow("ENGINEERING").get("due")).hasSize(1);
        jdbc.update("UPDATE fr_eng_project SET status='DELIVERED' WHERE id=3");
        jdbc.update("INSERT INTO fr_eng_closure VALUES(?,3,current_date-1,'业主',88,?)",org,engineer.userId());
        assertThatThrownBy(()->service.release(finance,exact("ENGINEERING","delivery"),"out-of-order"))
                .isInstanceOf(ServiceException.class);
        assertThat(service.release(finance,exact("ENGINEERING","topping"),"first-engineering")).isTrue();
        assertThat(service.release(finance,exact("ENGINEERING","delivery"),"last-engineering")).isTrue();
    }

    @Test void firstReceiptBeforeFilingThenFourRealTermsAndResidualCent() {
        var rule=rule(sales);
        assertThat(service.saveRule(boss,rule,"rule")).isTrue();
        assertThat(service.saveRule(boss,rule,"rule")).isTrue();
        as(finance);
        assertThat(service.list(finance)).isEmpty();
        pay(1,101,10050);
        var task=service.list(finance).get(0);
        assertThat(task.amountCents()).isEqualTo(101);
        assertThat(task.appPath()).contains("contractId=2","ruleId=","post="+finance.postId());
        var first=release();
        assertThat(service.release(finance,first,"first")).isTrue();
        assertThat(service.release(finance,first,"first")).isTrue();
        assertThatThrownBy(()->service.release(finance,first,"duplicate")).isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable WHERE project_id IS NULL",Integer.class)).isEqualTo(1);
        service.requirePayable(finance,payable());
        jdbc.update("INSERT INTO fr_fin_payment VALUES(5,?,?,'已核实',101,0,false)",org,payable());
        assertThat(service.list(finance)).isEmpty();
        link();
        assertThatThrownBy(()->ContractCommissionService.excludeContractRule(jdbc,org,3)).hasMessageContaining("重复");
        pay(2,102,2050);
        var stale=release();
        pay(3,103,3000);
        assertThatThrownBy(()->service.release(finance,stale,"stale")).isInstanceOf(ServiceException.class);
        pay(4,104,2500);pay(5,104,2500);
        assertThat(service.list(finance)).singleElement().satisfies(t->assertThat(t.amountCents()).isEqualTo(100));
        service.release(finance,release(),"rest");
        assertThat(jdbc.queryForObject("SELECT sum(total_cents) FROM fr_fin_payable",Long.class)).isEqualTo(201);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment",Long.class)).isEqualTo(1);
    }

    @Test void engineeringNeedsBothFactsInEitherOrder() {
        link();
        service.saveRule(boss,rule(engineer),"engineering");
        as(finance);
        pay(1,101,10050); pay(2,102,2050); pay(3,103,2999);
        assertThat(service.list(finance)).isEmpty();
        top();
        assertThat(service.list(finance)).isEmpty();
        pay(4,103,1);
        assertThat(service.list(finance).get(0).amountCents()).isEqualTo(100);
        service.release(finance,release(),"cap");
        pay(5,104,5000);
        assertThat(first(finance,"rows")).containsEntry("nextCents",0L);
        jdbc.update("UPDATE fr_eng_project SET status='DELIVERED'");
        assertThat(first(finance,"rows")).containsEntry("nextCents",0L);
        jdbc.update("INSERT INTO fr_eng_closure VALUES(?,3,current_date,'张先生',77,10)",org);
        assertThat(first(finance,"rows")).containsEntry("nextCents",101L);
        service.release(finance,release(),"delivery");
        assertThat(first(finance,"rows")).containsEntry("releasedCents",201L).containsEntry("nextCents",0L);
        jdbc.update("UPDATE fr_eng_plan_node SET status='IN_PROGRESS'");
        assertThatThrownBy(()->service.requirePayable(finance,payable())).isInstanceOf(ServiceException.class);
    }

    @Test void originalChangesRequireProofNeverCreateASecondPayable() {
        service.saveRule(boss,rule(sales),"sales");
        pay(1,102,2000);
        as(finance);
        service.release(finance,release(),"amount");
        jdbc.update("UPDATE fr_sale_stage_receipt SET stage_id=103");
        assertThatThrownBy(()->service.requirePayable(finance,payable())).isInstanceOf(ServiceException.class);
        assertThat(service.list(finance).get(0).status()).isEqualTo("待核对");
        var r=release();
        service.review(finance,new ConfirmReview(r.ruleId(),r.expected(),"88","核对原单",true),"check");
        service.requirePayable(finance,payable());
        jdbc.update("INSERT INTO fr_fin_refund VALUES(55,?,1,NULL,100,'client','已核实',NULL,false)",org);
        assertThat(first(finance,"rows")).containsEntry("reviewDue",false).containsEntry("nextCents",0L);
        var reduced=release();
        assertThatThrownBy(()->service.review(finance,new ConfirmReview(reduced.ruleId(),reduced.expected(),"88","重核",true),"bad"))
                .hasMessageContaining("高于");
        pay(2,103,100);
        var restored=release();
        assertThat(first(finance,"rows")).containsEntry("reviewDue",true);
        service.review(finance,new ConfirmReview(restored.ruleId(),restored.expected(),"88","补收",true),"recheck");
        service.requirePayable(finance,payable());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable",Long.class)).isEqualTo(1);
        jdbc.update("UPDATE fr_sale_contract SET payment_plan_version=3");
        assertThatThrownBy(()->service.requirePayable(finance,payable())).isInstanceOf(ServiceException.class);
    }

    @Test void paymentReturnOrVoidMustBeReviewedBeforeTheOriginalBillCanReopen() {
        service.saveRule(boss,rule(sales),"sales");
        pay(1,101,10050);
        as(finance);
        service.release(finance,release(),"release");
        jdbc.update("INSERT INTO fr_fin_payment VALUES(5,?,?,'已核实',101,0,false)",org,payable());
        assertThat(service.list(finance)).isEmpty();
        jdbc.update("INSERT INTO fr_fin_refund VALUES(9,?,NULL,5,30,'expense','已核实',NULL,false)",org);
        assertThatThrownBy(()->service.requirePayable(finance,payable())).isInstanceOf(ServiceException.class);
        var r=release();
        service.review(finance,new ConfirmReview(r.ruleId(),r.expected(),"88","已退",true),"review");
        service.requirePayable(finance,payable());
        assertThat(service.list(finance)).singleElement().satisfies(t->assertThat(t.amountCents()).isEqualTo(30));
        jdbc.update("UPDATE fr_fin_refund SET id=10 WHERE id=9");
        assertThatThrownBy(()->service.requirePayable(finance,payable())).isInstanceOf(ServiceException.class);
        jdbc.update("UPDATE fr_fin_refund SET status='已作废'");
        jdbc.update("UPDATE fr_fin_payment SET status='已作废'");
        assertThatThrownBy(()->service.requirePayable(finance,payable())).isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable",Long.class)).isEqualTo(1);
    }

    @Test void sameBeneficiaryRenameKeepsOriginalPayableAndLaterReceiptsEligible() {
        service.saveRule(boss,rule(sales),"sales");
        pay(1,101,10050);
        as(finance);
        var first=release();
        service.release(finance,first,"first");
        long firstPayable=payable();
        var beforeRename=first(finance,"rows").get("expected");

        jdbc.update("UPDATE system_users SET nickname='业务新姓名' WHERE id=?",sales.userId());

        assertThat(first(finance,"rows")).containsEntry("expected",beforeRename)
                .containsEntry("assignee","sales").containsEntry("status","待付款");
        assertThat(service.list(finance)).singleElement().satisfies(t->{
            assertThat(t.status()).isEqualTo("待付款");
            assertThat(t.appPath()).contains("payableId="+firstPayable);
        });
        service.requirePayable(finance,firstPayable);
        assertThat(service.release(finance,first,"first")).isTrue();
        assertThatThrownBy(()->service.release(finance,release(),"duplicate")).isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable",Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT recipient FROM fr_fin_payable WHERE id=?",String.class,firstPayable))
                .isEqualTo("sales");
        assertThat(jdbc.queryForObject("SELECT assignee_name FROM fr_perf_contract_rule WHERE company_id=?",String.class,org))
                .isEqualTo("sales");

        jdbc.update("INSERT INTO fr_fin_payment VALUES(5,?,?,'已核实',101,0,false)",org,firstPayable);
        assertThat(service.list(finance)).isEmpty();
        pay(2,102,2050);
        assertThat(first(finance,"rows")).containsEntry("releasedCents",101L).containsEntry("nextCents",20L);
        service.release(finance,release(),"second");
        assertThat(jdbc.queryForObject("SELECT sum(total_cents) FROM fr_fin_payable",Long.class)).isEqualTo(121);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment",Long.class)).isEqualTo(1);
    }

    @Test void anotherEmployeeWithSameNameAndOriginalEmployeeAtAnotherStoreCannotUnblockPayable() {
        service.saveRule(boss,rule(sales),"sales");
        pay(1,101,10050);
        as(finance);
        service.release(finance,release(),"first");
        long firstPayable=payable();

        var colleague=fixture.post(org,"sales",sales.teamId());
        jdbc.update("INSERT INTO system_users VALUES(?,61,'sales',0,0)",colleague.userId());
        var otherStore=fixture.store();
        fixture.postFor(sales.userId(),otherStore.orgId(),"sales",otherStore.salesTeamA());
        fixture.postFor(sales.userId(),org,"engineer",engineer.teamId());
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now() WHERE id=?",sales.postId());

        assertThat(service.list(finance)).singleElement().satisfies(t->assertThat(t.status()).isEqualTo("暂停核算"));
        assertThatThrownBy(()->service.requirePayable(finance,firstPayable)).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->service.release(finance,release(),"new")).isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable",Long.class)).isEqualTo(1);
    }

    @Test void scopeOldPayoutsAndActiveBeneficiaryCheckedOnWrite() {
        link();
        var input=rule(sales);
        as(finance);
        assertThatThrownBy(()->service.saveRule(finance,input,"bad-role")).isInstanceOf(ServiceException.class);
        as(boss);
        TenantContextHolder.setTenantId(62L);
        assertThatThrownBy(()->service.dashboard(boss)).isInstanceOf(ServiceException.class);
        as(boss);
        jdbc.update("INSERT INTO fr_fin_payroll_record VALUES(?,?::jsonb)",org,"{\"commissions\":[{\"projectId\":\"3\"}]}");
        assertThatThrownBy(()->service.saveRule(boss,rule(sales),"old-salary")).hasMessageContaining("工资");
        jdbc.update("DELETE FROM fr_fin_payroll_record");
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now() WHERE id=?",sales.postId());
        assertThatThrownBy(()->service.saveRule(boss,input,"revoked")).isInstanceOf(ServiceException.class);
    }
}
