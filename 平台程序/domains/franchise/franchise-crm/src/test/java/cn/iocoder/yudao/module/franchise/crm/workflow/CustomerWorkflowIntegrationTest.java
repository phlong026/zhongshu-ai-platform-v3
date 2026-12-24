package cn.iocoder.yudao.module.franchise.crm.workflow;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.RESOURCE_FORBIDDEN;
import cn.iocoder.yudao.framework.common.pojo.PageParam;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.api.AssetAccessPort;
import cn.iocoder.yudao.module.franchise.api.CustomerWorkflowFactsPort;
import cn.iocoder.yudao.module.franchise.api.CustomerWorkflowQuotePort;
import cn.iocoder.yudao.module.franchise.api.CustomerWorkflowReferencePort;
import cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort;
import cn.iocoder.yudao.module.franchise.crm.CrmOrgScope;
import cn.iocoder.yudao.module.franchise.crm.CustomerService;
import cn.iocoder.yudao.module.franchise.crm.LeadService;
import cn.iocoder.yudao.module.franchise.crm.dal.CustomerDO;
import cn.iocoder.yudao.module.franchise.crm.dal.CustomerMapper;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.test.FixedCurrentPost;
import cn.iocoder.yudao.module.franchise.test.FranchiseFixture.Store;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.convention.TestBean;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;

import static cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.*;
import static cn.iocoder.yudao.module.franchise.org.FranchiseRoles.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** PostgreSQL/Flyway and real row/advisory locks; only external catalog/asset/source ports are controlled fixtures. */
@Import({LeadService.class, CustomerService.class, CrmOrgScope.class, FranchiseCommands.class, CommandLogImpl.class,
        CustomerWorkflowReadService.class, CustomerWorkflowService.class, CustomerWorkflowSupplementService.class,
        CustomerWorkflowAssetPolicy.class, CustomerWorkflowIntegrationTest.Ports.class})
class CustomerWorkflowIntegrationTest extends FranchisePgIntegrationTest {
    private static final AtomicLong PHONES = new AtomicLong(15_000_000_000L + System.nanoTime() % 900_000_000L);
    @Resource CustomerWorkflowService workflow;
    @Resource CustomerWorkflowReadService reads;
    @Resource CustomerWorkflowSupplementService supplements;
    @Resource CustomerService customers;
    @Resource LeadService leads;
    @Resource JdbcTemplate jdbc;
    @Resource AssetAccessPort assets;
    @Resource StoreServiceAccountPort accounts;
    @Resource SourceFacts facts;
    private Store store;
    private PostSnapshot sales, colleague, teamLead, boss, otherSales, otherTeamSales;
    private long tenant;

    @TestBean(enforceOverride = true)
    private FixedCurrentPost fixedCurrentPost;

    // 同一测试上下文中的并发请求各自持有岗位，避免一个请求结束时清掉另一个请求的身份。
    static FixedCurrentPost fixedCurrentPost() {
        return new FixedCurrentPost() {
            private final ThreadLocal<PostSnapshot> post = new ThreadLocal<>();

            @Override public void use(PostSnapshot value) { post.set(value); }
            @Override public void clear() { post.remove(); }
            @Override public Optional<PostSnapshot> find() { return Optional.ofNullable(post.get()); }
        };
    }

    @TestConfiguration
    static class Ports {
        @Bean AssetAccessPort assets() { return mock(AssetAccessPort.class); }
        @Bean StoreServiceAccountPort accounts() { return mock(StoreServiceAccountPort.class); }
        @Bean SourceFacts facts() { return new SourceFacts(); }
        @Bean CustomerWorkflowQuotePort quotes() {
            return (post, customerId, quoteId) -> new CustomerWorkflowQuotePort.Quote(1_234_500L, "V1 · 原价目");
        }
        @Bean CustomerWorkflowReferencePort references() {
            return (post, id) -> {
                if (id != 7001) throw new ServiceException(404, "户型未公开");
                return new CustomerWorkflowReferencePort.Reference("7001", "公开山居户型");
            };
        }
    }
    static class SourceFacts implements CustomerWorkflowFactsPort {
        volatile List<Fact> rows = List.of();
        @Override public List<Fact> findFacts(long tenant, Map<Long, Long> customers) {
            return rows.stream().filter(row -> customers.containsKey(row.customerId())).toList();
        }
    }

    @BeforeEach
    void setup() {
        store = fixture.store();
        sales = fixture.post(store.orgId(), SALES, store.salesTeamA());
        colleague = fixture.post(store.orgId(), SALES, store.salesTeamA());
        teamLead = fixture.post(store.orgId(), SALES_LEAD, store.salesTeamA());
        boss = fixture.post(store.orgId(), BOSS, null);
        otherTeamSales = fixture.post(store.orgId(), SALES, store.salesTeamB());
        var other = fixture.store();
        otherSales = fixture.post(other.orgId(), SALES, other.salesTeamA());
        tenant = store.orgId();
        bindTenant(store.orgId(), tenant); bindTenant(other.orgId(), tenant);
        TenantContextHolder.setTenantId(tenant);
        reset(assets, accounts); facts.rows = List.of();
        when(accounts.requireServiceAccount(anyLong())).thenReturn(5001L);
        when(assets.validateReference(any(), anyLong(), anySet())).thenAnswer(invocation -> {
            AssetAccessPort.Actor actor = invocation.getArgument(0);
            return actor.orgId() == store.orgId() && java.util.Set.of(9001L,9003L).contains((long) invocation.getArgument(1));
        });
    }
    @AfterEach void clearTenant() { TenantContextHolder.clear(); }

    @Test
    void readDoesNotCreateOrBackfillFromLegacyFollowingAndListUsesTheSameProjection() {
        long id = customer();
        jdbc.update("UPDATE fr_customer SET status='FOLLOWING' WHERE id=?", id);
        View view = as(sales, () -> workflow.get(sales, id));
        assertThat(view.workflowId()).isNull(); assertThat(view.revision()).isZero();
        assertThat(view.steps()).hasSize(8).allSatisfy(step -> assertThat(step.status()).isEqualTo("TODO"));
        assertThat(view.completedCount()).isZero(); assertThat(count("fr_customer_workflow", id)).isZero();
        var page = new PageParam(); page.setPageNo(1); page.setPageSize(20);
        List<CustomerDO> rows = as(sales, () -> customers.page(sales, page, null).getList());
        assertThat(rows).singleElement().satisfies(row -> {
            assertThat(row.getWorkflow().progressPercent()).isEqualByComparingTo("0");
            assertThat(row.getWorkflow().currentStepCode()).isEqualTo("INVITATION");
        });
        assertThat(count("fr_customer_workflow", id)).isZero();
    }

    @Test
    void referenceBudgetConfirmationPreservesOriginalVersionsAndDoesNotCompleteFormalQuotation() {
        long id = customer();
        var original = as(sales, () -> customers.saveSchemeInternal(sales, id,
                new CustomerService.SchemeSaveCommand("BUDGET", "旧版参考预算", "{}",
                        new BigDecimal("10"), new BigDecimal("12"), 2, new BigDecimal("240"), 1_234_567L, null)));
        var legacyConfirmed = as(sales, () -> customers.confirmBudget(sales, id,
                new CustomerService.BudgetConfirmation(original.getId(), "旧版到店确认"), "legacy-budget-confirm"));
        var originalConfirmation = legacyConfirmed.schemes().get(0).getConfirmedAt();
        assertThat(originalConfirmation).isNotNull();
        assertThat(as(sales, () -> workflow.get(sales, id)).steps().get(5).status()).isEqualTo("TODO");
        assertThat(count("fr_customer_workflow", id)).isZero();

        String payload = "{\"itemizedBudget\":{\"model\":\"ITEMIZED_V1\",\"completeness\":\"COMPLETE\",\"totalCents\":2222200}}";
        var current = as(sales, () -> customers.saveItemizedBudgetSnapshot(sales, id,
                new CustomerService.SchemeSaveCommand("BUDGET", "新版分项参考预算", payload,
                        new BigDecimal("11"), new BigDecimal("12"), 2, new BigDecimal("264"), 2_222_200L, null)));
        var confirmation = new CustomerService.BudgetConfirmation(current.getId(), "电话核对新版参考范围");
        var confirmed = as(sales, () -> customers.confirmBudget(sales, id, confirmation, "current-budget-confirm"));
        assertThat(confirmed.customer().getSalesStage()).isEqualTo(legacyConfirmed.customer().getSalesStage());
        assertThat(as(sales, () -> customers.confirmBudget(sales, id, confirmation, "current-budget-confirm")).customer().getRevision())
                .isEqualTo(confirmed.customer().getRevision());
        assertThat(count("fr_customer_scheme", id)).isEqualTo(2);
        assertThat(count("fr_customer_workflow", id)).isZero();
        View beforeQuote = as(sales, () -> workflow.get(sales, id));
        assertThat(beforeQuote.completedCount()).isZero();
        assertThat(beforeQuote.steps().get(5).status()).isEqualTo("TODO");
        assertThat(beforeQuote.steps().get(5).fields()).isEmpty();
        assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getTotal()).isZero();

        // Formal quotation still follows its own source/evidence and explicit completion command.
        View quoted = as(sales, () -> workflow.save(sales, id, "QUOTATION",
                new SaveCommand(0, today(), "已说明正式报价",
                        Map.of("quoteId", "1234567890123456789", "communicated", true, "result", "客户已收到正式报价", "designFileAssetId","9003","quoteFileAssetId","9001"), List.of()), "formal-quote"));
        assertThat(quoted.steps().get(5).status()).isNotEqualTo("COMPLETED");
        assertThat(quoted.steps().get(5).fields()).containsEntry("quoteId", "1234567890123456789");
        View completed = as(sales, () -> workflow.complete(sales, id, "QUOTATION", quoted.revision(), "formal-quote-complete"));
        assertThat(completed.steps().get(5).status()).isEqualTo("COMPLETED");
        assertThat(completed.completedCount()).isEqualTo(1);

        jdbc.update("UPDATE fr_customer SET sales_stage='SIGNED' WHERE id=?", id);
        var archived = as(boss, () -> customers.get(boss, id));
        assertThat(archived.schemes()).hasSize(2);
        assertThat(archived.schemes().get(0).getId()).isEqualTo(original.getId());
        assertThat(archived.schemes().get(0).getVersion()).isEqualTo(1);
        assertThat(archived.schemes().get(0).getTotalCents()).isEqualTo(1_234_567L);
        assertThat(archived.schemes().get(0).getConfirmedAt()).isEqualTo(originalConfirmation);
        assertThat(archived.schemes().get(0).getConfirmationNote()).isEqualTo("旧版到店确认");
        assertThat(archived.schemes().get(1).getPayload()).isEqualTo(payload);
        assertThat(archived.schemes().get(1).getVersion()).isEqualTo(2);
        assertThat(archived.schemes().get(1).getConfirmedAt()).isNotNull();
    }

    @Test
    void budgetArchiveReadsAndConfirmationRespectCustomerVersionAndPostBoundaries() {
        long id = customer(), another = customer(), foreign = as(otherSales, () -> capture(otherSales));
        var input = new CustomerService.SchemeSaveCommand("BUDGET", "原版参考预算", "{}",
                new BigDecimal("10"), new BigDecimal("12"), 2, new BigDecimal("240"), 1_234_567L, null);
        var old = as(sales, () -> customers.saveSchemeInternal(sales, id, input));
        var current = as(sales, () -> customers.saveSchemeInternal(sales, id, input));
        var unrelated = as(sales, () -> customers.saveSchemeInternal(sales, another, input));
        var foreignScheme = as(otherSales, () -> customers.saveSchemeInternal(otherSales, foreign, input));

        assertThat(as(boss, () -> customers.get(boss, id)).schemes()).hasSize(2);
        failure(1_110_000_000, () -> as(colleague, () -> customers.get(colleague, id)));
        failure(1_110_000_000, () -> as(otherSales, () -> customers.get(otherSales, id)));
        failure(1_110_000_000, () -> as(sales, () -> customers.get(sales, foreign)));
        for (PostSnapshot restricted : List.of(boss, colleague, otherSales)) {
            failure(1_110_000_001, () -> as(restricted, () -> customers.confirmBudget(restricted, id,
                    new CustomerService.BudgetConfirmation(current.getId(), "越权确认"), "forbidden-budget-confirm")));
        }
        for (long invalidSource : List.of(old.getId(), unrelated.getId(), foreignScheme.getId())) {
            failure(1_110_000_011, () -> as(sales, () -> customers.confirmBudget(sales, id,
                    new CustomerService.BudgetConfirmation(invalidSource, "错误来源确认"), "invalid-budget-" + invalidSource)));
        }
        assertThat(as(sales, () -> customers.get(sales, id)).schemes()).allSatisfy(scheme -> assertThat(scheme.getConfirmedAt()).isNull());
        assertThat(as(sales, () -> customers.get(sales, another)).schemes()).singleElement().satisfies(scheme -> assertThat(scheme.getConfirmedAt()).isNull());
        assertThat(as(otherSales, () -> customers.get(otherSales, foreign)).schemes()).singleElement().satisfies(scheme -> assertThat(scheme.getConfirmedAt()).isNull());

        var authorized = as(teamLead, () -> customers.confirmBudget(teamLead, id,
                new CustomerService.BudgetConfirmation(current.getId(), "负责人确认最新参考范围"), "lead-budget-confirm"));
        assertThat(authorized.schemes().get(0).getConfirmedAt()).isNull();
        assertThat(authorized.schemes().get(1).getConfirmedByUserId()).isEqualTo(teamLead.userId());
        assertThat(as(teamLead, () -> workflow.get(teamLead, id)).steps().get(5).status()).isEqualTo("TODO");
        assertThat(count("fr_customer_workflow", id)).isZero();
    }

    @Test
    void measurementObservationsSurviveLegacySavesAndKeepEachArchivedVersion() {
        long id = customer();
        var legacy = Map.<String,Object>of("address","宅基地","measurer","陈工","width","12","depth","15","area","180","checked",true);
        var proof = List.of(new Attachment("9001","实测原件.pdf"));
        var first = new SaveCommand(0, today(), "", legacy, proof);
        var original = as(sales, () -> workflow.save(sales,id,"MEASUREMENT",first,"legacy-0"));
        assertThat(CustomerWorkflowRules.missing(Step.MEASUREMENT,first.occurredOn(),original.steps().get(4).fields(),proof)).isEmpty();
        assertThat(original.steps().get(4).fields()).doesNotContainKeys("orientation","siteElevationNote");

        var surveyed = new java.util.LinkedHashMap<>(legacy);
        surveyed.put("orientation"," 南偏东 15° "); surveyed.put("siteElevationNote","北界比南界高 0.45 米，车库入口需放坡");
        var capture = new SaveCommand(1, today(), "", surveyed, proof);
        as(sales, () -> workflow.save(sales,id,"MEASUREMENT",capture,"site-1"));
        var olderApp = new SaveCommand(2, today(), "复查尺寸", legacy, proof);
        var kept = as(sales, () -> workflow.save(sales,id,"MEASUREMENT",olderApp,"legacy-2"));
        assertThat(kept.steps().get(4).fields()).containsEntry("orientation","南偏东 15°")
                .containsEntry("siteElevationNote",surveyed.get("siteElevationNote"));
        var clear = new java.util.LinkedHashMap<>(legacy);
        clear.put("orientation"," ");
        failure(1099000000, () -> as(sales, () -> workflow.save(sales,id,"MEASUREMENT",
                new SaveCommand(2,today(),"复查尺寸",clear,proof),"legacy-2")));
        var updated = as(sales, () -> workflow.save(sales,id,"MEASUREMENT",
                new SaveCommand(3,today(),"更正朝向",clear,proof),"site-3"));
        assertThat(updated.steps().get(4).fields()).doesNotContainKey("orientation")
                .containsEntry("siteElevationNote",surveyed.get("siteElevationNote"));
        assertThat(as(sales, () -> workflow.save(sales,id,"MEASUREMENT",first,"legacy-0")).revision()).isEqualTo(4);
        var history = as(sales, () -> workflow.records(sales,id,1,20)).getList();
        assertThat(history).extracting(record -> record.fields().get("orientation"))
                .containsExactly(null,"南偏东 15°","南偏东 15°",null);
        assertThat(history.get(3).fields()).doesNotContainKey("siteElevationNote");
    }

    @Test
    void savingCompletingAndReopeningAreSeparateVersionedFactsWithImmutableHistory() {
        long id = customer();
        SaveCommand input = invitation(0);
        View draft = as(sales, () -> workflow.save(sales, id, "INVITATION", input, "save-1"));
        assertThat(draft.revision()).isEqualTo(1); assertThat(draft.completedCount()).isZero();
        assertThat(draft.steps().get(0).canComplete()).isTrue();
        View done = as(sales, () -> workflow.complete(sales, id, "INVITATION", 1, "done-1"));
        assertThat(done.revision()).isEqualTo(2); assertThat(done.progressPercent()).isEqualByComparingTo("12.5");
        assertThat(done.currentStepCode()).isEqualTo("INTRODUCTION");
        assertThat(done.steps().get(0).canWrite()).isFalse();
        assertThat(as(sales, () -> workflow.save(sales, id, "INVITATION", input, "save-1")).revision()).isEqualTo(2);
        failure(409, () -> as(sales, () -> workflow.save(sales, id, "INVITATION", invitation(2), "overwrite")));
        failure(400, () -> as(sales, () -> workflow.reopen(sales, id, "INVITATION", new ReopenCommand(2, " "), "empty-reason")));
        View reopened = as(sales, () -> workflow.reopen(sales, id, "INVITATION", new ReopenCommand(2, "到店时间需要更正"), "reopen-1"));
        assertThat(reopened.revision()).isEqualTo(3); assertThat(reopened.completedCount()).isZero();
        var history = as(sales, () -> workflow.records(sales, id, 1, 20));
        assertThat(history.getTotal()).isEqualTo(3);
        assertThat(history.getList()).extracting(RecordView::type).containsExactly("REOPEN", "COMPLETE", "SAVE");
        assertThat(history.getList().get(0).note()).isEqualTo("到店时间需要更正");
        assertThat(history.getList().get(1).fields()).containsEntry("invitationResult", "CONFIRMED");
        assertThat(count("fr_customer_workflow", id)).isEqualTo(1);
    }

    @Test
    void correctionRollsBackAllEventsAndCanRetryWithTheSameKey() {
        long id = customer();
        String code = "MEASUREMENT";
        var fields = Map.<String,Object>of("address","原宅基地","measurer","陈工","width","12","depth","15","area","180","checked",true);
        var attachments = List.of(new Attachment("9001","测量原件"));
        as(sales, () -> workflow.save(sales,id,code,new SaveCommand(0,today(),"原记录",fields,attachments),"measure"));
        var original = as(sales, () -> workflow.complete(sales,id,code,1,"complete"));
        var invalid = new CorrectCommand("现场复核",new SaveCommand(2,today(),"更正",fields,List.of()),true);
        failure(400, () -> as(sales, () -> workflow.correct(sales,id,code,invalid,"correct")));
        var afterFailure = as(sales, () -> workflow.get(sales,id));
        assertThat(afterFailure.revision()).isEqualTo(original.revision());
        assertThat(afterFailure.steps().get(4)).isEqualTo(original.steps().get(4));
        assertThat(afterFailure.events()).isEqualTo(original.events());

        var changed = new java.util.TreeMap<>(fields);
        changed.put("orientation","东南");
        var update = new CorrectCommand("现场复核",new SaveCommand(2,today(),"补充朝向",changed,attachments),true);
        var applied = as(sales, () -> workflow.correct(sales,id,code,update,"correct"));
        assertThat(applied.revision()).isEqualTo(5);
        assertThat(applied.completedCount()).isOne();
        assertThat(applied.steps().get(4).fields()).containsEntry("orientation","东南");
        assertThat(applied.events()).extracting(RecordView::type).containsExactly("COMPLETE","SAVE","REOPEN","COMPLETE","SAVE");
        assertThat(applied.events().get(1).note()).isEqualTo("补充朝向");
        assertThat(applied.events().get(2).note()).isEqualTo("现场复核");
        assertThat(applied.events().get(4).note()).isEqualTo("原记录");
        assertThat(as(sales, () -> workflow.correct(sales,id,code,update,"correct")).revision()).isEqualTo(5);
        failure(409, () -> as(sales, () -> workflow.correct(sales,id,code,update,"outdated")));
        failure(1_099_000_000, () -> as(sales, () -> workflow.correct(sales,id,code,new CorrectCommand("另一原因",update.save(),false),"correct")));
    }

    @Test
    void workerCleanupPreservesOtherRequestPostAndClearsReusedThread() throws Exception {
        currentPost.use(colleague);
        var executor = Executors.newSingleThreadExecutor();
        try {
            var worker = executor.submit(() -> asSalesWorker(new CountDownLatch(0), currentPost::require));
            assertThat(worker.get(5, TimeUnit.SECONDS)).isEqualTo(sales);
            assertThat(currentPost.find()).contains(colleague);
            assertThat(executor.submit(currentPost::find).get(5, TimeUnit.SECONDS)).isEmpty();
        } finally { executor.shutdownNow(); }
    }

    @Test
    void simultaneousCorrectionsOfOneRevisionCommitOnlyOneReplacement() throws Exception {
        long id=customer();
        as(sales, () -> workflow.save(sales,id,"INVITATION",invitation(0),"invite"));
        as(sales, () -> workflow.complete(sales,id,"INVITATION",1,"complete"));
        var start=new CountDownLatch(1);
        var pool=Executors.newFixedThreadPool(2);
        try {
            var attempts=new java.util.ArrayList<Future<Boolean>>();
            for (String reason : List.of("第一次更正","第二次更正")) {
                attempts.add(pool.submit(() -> {
                    try {
                        asSalesWorker(start, () -> workflow.correct(sales,id,"INVITATION",new CorrectCommand(reason,invitation(2),true),reason));
                        return true;
                    } catch (ServiceException stale) {
                        assertThat(stale.getCode()).isEqualTo(409);
                        return false;
                    }
                }));
            }
            start.countDown();
            assertThat(List.of(attempts.get(0).get(10,TimeUnit.SECONDS),attempts.get(1).get(10,TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true,false);
            var finalView=as(sales, () -> workflow.get(sales,id));
            assertThat(finalView.revision()).isEqualTo(5);
            assertThat(finalView.completedCount()).isOne();
        } finally { pool.shutdownNow(); }
    }

    @Test
    void correctionCanSaveAnExplicitDraftWithoutLosingSkippedVisitFiles() {
        long id=customer();
        var draft = new SaveCommand(0,today(),"原草稿",Map.of("siteName","客户选定的现场"),List.of(new Attachment("9001","原计划")));
        as(sales, () -> workflow.save(sales,id,"SITE_VISIT",draft,"visit"));
        var skipped=as(sales, () -> workflow.skipVisit(sales,id,new SkipVisitCommand(1,"客户暂不参观"),"skip"));
        assertThat(skipped.steps().get(3).attachments()).isEmpty();
        assertThatThrownBy(() -> as(boss, () -> workflow.correctionForm(boss,id,"SITE_VISIT"))).isInstanceOf(ServiceException.class);
        var form=as(sales, () -> workflow.correctionForm(sales,id,"SITE_VISIT"));
        assertThat(form.revision()).isEqualTo(skipped.revision());
        assertThat(form.fields()).isEqualTo(draft.fields());
        assertThat(form.note()).isEqualTo(draft.note());
        assertThat(form.attachments()).isEqualTo(draft.attachments());
        assertThat(as(sales, () -> workflow.get(sales,id)).steps().get(3).status()).isEqualTo("SKIPPED");
        var rescheduled=as(sales, () -> workflow.correct(sales,id,"SITE_VISIT",new CorrectCommand("客户重新预约",form,false),"reschedule"));
        assertThat(rescheduled.revision()).isEqualTo(4);
        assertThat(rescheduled.steps().get(3).status()).isEqualTo("DRAFT");
        assertThat(rescheduled.steps().get(3).attachments()).isEqualTo(draft.attachments());
    }

    @Test
    void automaticPlanAndQuoteVersionsFollowFormalContentAndPreserveLegacyLabelsOnRetries() {
        long id=customer();
        List<Attachment> drawing=List.of(new Attachment("9001","设计方案.pdf"));
        Map<String,Object> plan=Map.of("selectionResult","两层四室","confirmed",true);
        var first=new SaveCommand(0,today(),"首次沟通",plan,drawing);
        var saved=as(sales,()->workflow.save(sales,id,"HOUSE_SELECTION",first,"plan-first"));
        assertThat(saved.steps().get(2).fields()).containsEntry("versionLabel","V1");
        assertThat(as(sales,()->workflow.save(sales,id,"HOUSE_SELECTION",first,"plan-first")).revision()).isEqualTo(saved.revision());
        var copied=new SaveCommand(1,today(),"修改说明",plan,List.of(new Attachment("9001","重新命名.pdf")));
        assertThat(as(sales,()->workflow.save(sales,id,"HOUSE_SELECTION",copied,"plan-note")).steps().get(2).fields()).containsEntry("versionLabel","V1");
        var newer=new SaveCommand(2,today(),"",Map.of("selectionResult","三层六室","confirmed",true),drawing);
        assertThat(as(sales,()->workflow.save(sales,id,"HOUSE_SELECTION",newer,"plan-draft")).steps().get(2).fields()).containsEntry("versionLabel","V1");
        as(sales,()->workflow.complete(sales,id,"HOUSE_SELECTION",3,"publish-plan"));
        // The same file with a different actual reference case is a new confirmed selection.
        var referenced=new SaveCommand(4,today(),"",Map.of("referenceCaseId","7001","selectionResult","三层六室","confirmed",true),drawing);
        var correct=new CorrectCommand("修改参考户型",referenced,true);
        assertThat(as(sales,()->workflow.correct(sales,id,"HOUSE_SELECTION",correct,"new-published-plan")).steps().get(2).fields()).containsEntry("versionLabel","V2");
        assertThat(as(sales,()->workflow.correct(sales,id,"HOUSE_SELECTION",correct,"new-published-plan")).revision()).isEqualTo(7);
        failure(409,()->as(sales,()->workflow.correct(sales,id,"HOUSE_SELECTION",correct,"stale-plan")));
        var label=new SaveCommand(7,today(),"",Map.of("selectionResult","三层六室","versionLabel","蓝图初审","confirmed",true),drawing);
        as(sales,()->workflow.correct(sales,id,"HOUSE_SELECTION",new CorrectCommand("保留图纸版本",label,false),"legacy-label"));
        assertThat(as(sales,()->workflow.save(sales,id,"HOUSE_SELECTION",
                new SaveCommand(9,today(),"",newer.fields(),drawing),"preserve-label")).steps().get(2).fields()).containsEntry("versionLabel","蓝图初审");

        var q1=new SaveCommand(10,today(),"",Map.of("amountCents","12000"),List.of());
        assertThat(as(sales,()->workflow.save(sales,id,"QUOTATION",q1,"q1")).steps().get(5).fields()).containsEntry("versionLabel","V1");
        Map<String,Object> formal=Map.of("amountCents","12000","scope","主体","designFileAssetId","9001",
                "quoteFileAssetId","9003","communicated",true,"result","已发送");
        var ready=new SaveCommand(11,today(),"",formal,List.of());
        assertThat(as(sales,()->workflow.save(sales,id,"QUOTATION",ready,"q1-ready")).steps().get(5).fields()).containsEntry("versionLabel","V1");
        as(sales,()->workflow.complete(sales,id,"QUOTATION",12,"q-publish"));
        var quoteNote=new SaveCommand(13,today(),"客户反馈",formal,drawing);
        assertThat(as(sales,()->workflow.correct(sales,id,"QUOTATION",new CorrectCommand("补充沟通附件",quoteNote,true),"q-note"))
                .steps().get(5).fields()).containsEntry("versionLabel","V1");
        var changed=new java.util.LinkedHashMap<>(formal); changed.put("amountCents","13000");
        var q2=new SaveCommand(16,today(),"",changed,List.of());
        assertThat(as(sales,()->workflow.correct(sales,id,"QUOTATION",new CorrectCommand("核对金额",q2,false),"q2"))
                .steps().get(5).fields()).containsEntry("versionLabel","V2");
        changed.put("scope","主体及屋面");
        assertThat(as(sales,()->workflow.save(sales,id,"QUOTATION",new SaveCommand(18,today(),"",changed,List.of()),"q2-scope"))
                .steps().get(5).fields()).containsEntry("versionLabel","V2");
        assertThat(as(sales,()->workflow.save(sales,id,"QUOTATION",new SaveCommand(19,today(),"",formal,List.of()),"q-revert"))
                .steps().get(5).fields()).containsEntry("versionLabel","V1");
    }

    @Test
    void classifyOwnArchivedFilesExplicitlyWithoutReuploadAndRejectConflictingRolesOrOtherCustomers() {
        long id=customer(),otherId=customer();
        var scheme=new SaveCommand(0,today(),"",Map.of("selectionResult","二层方案","confirmed",true),List.of(new Attachment("9001","设计原件.pdf")));
        as(sales,()->workflow.save(sales,id,"HOUSE_SELECTION",scheme,"scheme"));
        as(sales,()->workflow.complete(sales,id,"HOUSE_SELECTION",1,"scheme-done"));
        var measured=new SaveCommand(2,today(),"",Map.of(),List.of(new Attachment("9003","现场带回的预算书.pdf")));
        as(sales,()->workflow.save(sales,id,"MEASUREMENT",measured,"measure"));
        var candidates=as(sales,()->workflow.quotationFileCandidates(sales,id,1,20)).items();
        assertThat(candidates).filteredOn(c->c.assetId().equals("9001")).singleElement().satisfies(c->{
            assertThat(c.allowedSlots()).containsExactly("designFile");assertThat(c.versionLabel()).isEqualTo("V1");
        });
        assertThat(candidates).filteredOn(c->c.assetId().equals("9003")).singleElement()
                .satisfies(c->assertThat(c.source()).isEqualTo("MEASUREMENT_FILE"));
        assertThat(as(sales,()->workflow.quotationFileCandidates(sales,otherId,1,20)).items()).isEmpty();
        assertThatThrownBy(()->as(colleague,()->workflow.quotationFileCandidates(colleague,id,1,20))).isInstanceOf(ServiceException.class);
        var firstPage=as(sales,()->workflow.quotationFileCandidates(sales,id,1,1));
        var secondPage=as(sales,()->workflow.quotationFileCandidates(sales,id,2,1));
        assertThat(firstPage.hasMore()).isTrue();
        assertThat(secondPage.hasMore()).isFalse();
        assertThat(firstPage.items()).extracting(QuotationFileCandidate::assetId).containsExactly("9003");
        assertThat(secondPage.items()).extracting(QuotationFileCandidate::assetId).containsExactly("9001");
        failure(400,()->as(sales,()->workflow.save(sales,id,"QUOTATION",
                new SaveCommand(3,today(),"",Map.of("quoteFileAssetId","9001"),List.of()),"wrong-role")));
        var chosen=as(sales,()->workflow.save(sales,id,"QUOTATION",new SaveCommand(3,today(),"",
                Map.of("designFileAssetId","9001","quoteFileAssetId","9003","quoteFileName","随意改名.pdf","quoteFileOrigin","伪造来源"),List.of()),"assign"));
        var fields=chosen.steps().get(5).fields();
        assertThat(fields).containsEntry("quoteFileName","现场带回的预算书.pdf");
        assertThat(((Map<?,?>)fields.get("quoteFileOrigin")).get("stepCode")).isEqualTo("MEASUREMENT");
        assertThat(((Map<?,?>)fields.get("designFileOrigin")).get("versionLabel")).isEqualTo("V1");
        failure(400,()->as(sales,()->workflow.save(sales,otherId,"QUOTATION",new SaveCommand(0,today(),"",Map.of("quoteFileAssetId","9003"),List.of()),"other")));
    }

    @Test
    void draftQuotationFileCanChangeSlotsWithoutReuploadButPublishedRoleRemains() {
        long id=customer();
        var pickedByMistake=new SaveCommand(0,today(),"",Map.of("designFileAssetId","9001",
                "designFileName","正式报价.pdf"),List.of());
        as(sales,()->workflow.save(sales,id,"QUOTATION",pickedByMistake,"wrong-draft-file-role"));
        var candidates=as(sales,()->workflow.quotationFileCandidates(sales,id,1,20)).items();
        assertThat(candidates).filteredOn(file->file.assetId().equals("9001")).singleElement()
                .satisfies(file->assertThat(file.allowedSlots()).containsExactly("designFile","quoteFile"));
        var corrected=as(sales,()->workflow.save(sales,id,"QUOTATION",new SaveCommand(1,today(),"",Map.of(
                "amountCents","12000","scope","主体","designFileAssetId","9003","designFileName","设计图.pdf",
                "quoteFileAssetId","9001","communicated",true,"result","已发送"),List.of()),"select-correct-slots"));
        assertThat(corrected.steps().get(5).fields()).containsEntry("quoteFileAssetId","9001")
                .containsEntry("quoteFileName","正式报价.pdf").containsEntry("designFileAssetId","9003");
        var published=as(sales,()->workflow.complete(sales,id,"QUOTATION",corrected.revision(),"publish-correct-files"));
        var original=as(sales,()->workflow.quotationFileCandidates(sales,id,1,20)).items();
        assertThat(original).filteredOn(file->file.assetId().equals("9001")).singleElement()
                .satisfies(file->assertThat(file.allowedSlots()).containsExactly("quoteFile"));
        var wrongCorrection=new CorrectCommand("误改正式来源",
                new SaveCommand(published.revision(),today(),"",Map.of("designFileAssetId","9001","quoteFileAssetId",""),List.of()),false);
        failure(400,()->as(sales,()->workflow.correct(sales,id,"QUOTATION",wrongCorrection,"wrong-published-role")));
    }

    @Test
    void removingExternalQuoteKeepsEvidenceButRequiresAnOriginalAcrossFurtherSaves() {
        long id=customer();
        var scheme=new SaveCommand(0,today(),"",Map.of("selectionResult","二层方案","confirmed",true),
                List.of(new Attachment("9001","设计原件.pdf")));
        as(sales,()->workflow.save(sales,id,"HOUSE_SELECTION",scheme,"quote-slot-scheme"));
        var confirmed=as(sales,()->workflow.complete(sales,id,"HOUSE_SELECTION",1,"quote-slot-scheme-done"));
        doAnswer(invocation -> ((AssetAccessPort.Actor) invocation.getArgument(0)).orgId() == store.orgId())
                .when(assets).validateReference(any(), eq(9005L), anySet());
        var evidence=List.of(new Attachment("9005","沟通截图.png"));
        var metadata=Map.<String,Object>of("amountCents","12000","scope","主体","communicated",true,"result","已发送");
        var readyFields=new java.util.LinkedHashMap<>(metadata);
        readyFields.put("quoteFileAssetId","9003");
        readyFields.put("quoteFileName","正式报价.pdf");
        var ready=as(sales,()->workflow.save(sales,id,"QUOTATION",
                new SaveCommand(confirmed.revision(),today(),"",readyFields,evidence),"slot-quote-ready"));
        var remove=new java.util.LinkedHashMap<>(metadata);
        remove.put("quoteFileAssetId","");
        var removed=as(sales,()->workflow.save(sales,id,"QUOTATION",
                new SaveCommand(ready.revision(),today(),"",remove,evidence),"slot-quote-clear"));
        var legacySave=as(sales,()->workflow.save(sales,id,"QUOTATION",
                new SaveCommand(removed.revision(),today(),"沟通已补记",metadata,evidence),"slot-quote-note"));
        var reread=as(sales,()->workflow.get(sales,id)).steps().get(5);
        assertThat(reread.fields()).containsEntry("quoteFileSlotUsed",true).doesNotContainKey("quoteFileAssetId");
        assertThat(reread.attachments()).containsExactlyElementsOf(evidence);
        assertThat(reread.completionErrors()).anyMatch(message->message.contains("正式报价"));
        failure(400,()->as(sales,()->workflow.complete(sales,id,"QUOTATION",legacySave.revision(),"slot-quote-missing")));
        assertThat(CustomerWorkflowRules.deliveryFiles(scheme.fields(),scheme.attachments(),reread.fields(),reread.attachments()).quote())
                .isEmpty();
        var restored=as(sales,()->workflow.save(sales,id,"QUOTATION",
                new SaveCommand(legacySave.revision(),today(),"",readyFields,evidence),"slot-quote-restored"));
        var done=as(sales,()->workflow.complete(sales,id,"QUOTATION",restored.revision(),"slot-quote-completed")).steps().get(5);
        assertThat(done.status()).isEqualTo("COMPLETED");
        assertThat(CustomerWorkflowRules.deliveryFiles(scheme.fields(),scheme.attachments(),done.fields(),done.attachments()).quote())
                .extracting(Attachment::assetId).containsExactly("9003");
    }

    @Test
    void legacyQuotationSaveCannotSilentlyRemoveALinkedFormalQuote() {
        long id = customer();
        String quoteId = "1234567890123456789";
        View saved = as(sales, () -> workflow.save(sales, id, "QUOTATION",
                new SaveCommand(0, today(), "原备注",
                        Map.of("quoteId", quoteId, "communicated", true, "result", "已发给客户"), List.of()), "linked-quote"));
        var before = saved.steps().get(5);
        var old = new SaveCommand(saved.revision(), today(), "只改备注",
                Map.of("amountCents", "1234500", "versionLabel", "V1 · 原价目", "scope", "", "communicated", true), List.of());
        assertThatThrownBy(() -> as(sales, () -> workflow.save(sales, id, "QUOTATION", old, "old-save")))
                .isInstanceOf(ServiceException.class).hasMessageContaining("请更新小程序");
        View unchanged = as(sales, () -> workflow.get(sales, id));
        assertThat(unchanged.revision()).isEqualTo(saved.revision());
        assertThat(unchanged.steps().get(5)).isEqualTo(before);
        assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getTotal()).isEqualTo(1);

        var external = new SaveCommand(saved.revision(), null, "", Map.of("quoteId", "", "communicated", false), List.of());
        View switched = as(sales, () -> workflow.save(sales, id, "QUOTATION", external, "external-quote"));
        assertThat(switched.steps().get(5).fields()).doesNotContainKey("quoteId").containsEntry("communicated", false);
        assertThat(switched.steps().get(5).canComplete()).isFalse();
        assertThat(as(sales, () -> workflow.save(sales, id, "QUOTATION", external, "external-quote")).revision())
                .isEqualTo(switched.revision());
        var history = as(sales, () -> workflow.records(sales, id, 1, 20)).getList();
        assertThat(history).hasSize(2);
        assertThat(history.get(1).fields()).containsEntry("quoteId", quoteId);
    }

    @Test
    void designContractSlotLivesInFieldsAndSurvivesLegacyEdits() {
        long id = customer();
        var measurement = new SaveCommand(0, today(), "实测完成",
                Map.of("address", "村东头", "measurer", "老周", "width", "12", "depth", "15", "area", "180",
                        "floors", "2", "checked", true, "designContractAssetId", "9001", "designContractName", "设计服务合同.pdf"),
                List.of());
        View saved = as(sales, () -> workflow.save(sales, id, "MEASUREMENT", measurement, "slot-save"));
        assertThat(saved.steps().get(4).fields()).containsEntry("designContractAssetId", "9001")
                .containsEntry("designContractName", "设计服务合同.pdf");
        // 未验收或他店资产拒绝引用
        failure(400, () -> as(sales, () -> workflow.save(sales, id, "MEASUREMENT", new SaveCommand(saved.revision(), today(), "换合同",
                Map.of("designContractAssetId", "9002", "designContractName", "别店合同.pdf"), List.of()), "slot-bad")));
        // Old clients can correct the address or dimensions without sending a slot ID.
        View legacy = as(sales, () -> workflow.save(sales, id, "MEASUREMENT", new SaveCommand(saved.revision(), today(), "旧版只改尺寸",
                Map.of("address", "村西头", "width", "13", "designContractName", "不能单独改名.pdf"), List.of()), "slot-legacy"));
        assertThat(legacy.steps().get(4).fields()).containsEntry("address", "村西头").containsEntry("width", "13")
                .containsEntry("designContractAssetId", "9001").containsEntry("designContractName", "设计服务合同.pdf");
        // An explicit blank ID clears both slot fields even if a stale name was sent.
        var cleared = new SaveCommand(legacy.revision(), today(), "删除设计合同",
                Map.of("address", "村东头", "measurer", "老周", "width", "12", "depth", "15", "area", "180",
                        "floors", "2", "checked", true, "designContractAssetId", "", "designContractName", "旧名称.pdf"), List.of());
        assertThat(as(sales, () -> workflow.save(sales, id, "MEASUREMENT", cleared, "slot-clear")).steps().get(4).fields())
                .doesNotContainKeys("designContractAssetId", "designContractName");
        // 已归属本客户的资产（事件历史里仍有引用）不能被另一客户借用
        long other = customer();
        failure(400, () -> as(sales, () -> workflow.save(sales, other, "MEASUREMENT", new SaveCommand(0, today(), "借用合同",
                Map.of("address", "别家", "measurer", "x", "width", "1", "depth", "1", "area", "1", "floors", "1", "checked", true,
                        "designContractAssetId", "9001", "designContractName", "设计服务合同.pdf"), List.of()), "slot-steal")));
        assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getTotal()).isEqualTo(3);
    }

    @Test
    void quotationDesignFileSurvivesQuoteSwitchesAndTicketDownloadAcceptsFieldReferences() {
        long id = customer();
        var withFile = new SaveCommand(0, today(), "报价与设计文件",
                Map.of("amountCents", "12000000", "scope", "主体土建", "versionLabel", "V1", "communicated", true, "result", "客户接受",
                        "designFileAssetId", "9001", "designFileName", "别墅设计方案V1.pdf"), List.of());
        View saved = as(sales, () -> workflow.save(sales, id, "QUOTATION", withFile, "design-file-save"));
        assertThat(saved.steps().get(5).fields()).containsEntry("designFileAssetId", "9001");
        // An older client linking a formal quote does not know the new file fields.
        var linked = new SaveCommand(saved.revision(), today(), "改用原单",
                Map.of("quoteId", "1234567890123456789", "communicated", true, "result", "已发给客户"), List.of());
        View switched = as(sales, () -> workflow.save(sales, id, "QUOTATION", linked, "design-file-linked"));
        assertThat(switched.steps().get(5).fields()).containsEntry("quoteId", "1234567890123456789")
                .containsEntry("designFileAssetId", "9001").containsEntry("designFileName", "别墅设计方案V1.pdf");
        // 下载票据：fields 引用可出票；未被任何记录引用的资产拒绝
        when(assets.createWorkflowDownloadUrl(any(), eq(id), eq("QUOTATION"), eq(9001L)))
                .thenReturn(new AssetAccessPort.DownloadUrlView("https://ticket/design", null));
        assertThat(as(sales, () -> workflow.download(sales, id, "QUOTATION", 9001L)).downloadUrl()).isEqualTo("https://ticket/design");
        failure((int) RESOURCE_FORBIDDEN.getCode(), () -> as(sales, () -> workflow.download(sales, id, "QUOTATION", 9002L)));
    }

    @Test
    void revisionConflictsAndReusedKeysRollbackWithoutExtraFacts() {
        long id = customer(), other = customer();
        as(sales, () -> workflow.save(sales, id, "INVITATION", invitation(0), "one-key"));
        failure(409, () -> as(sales, () -> workflow.save(sales, id, "INVITATION", invitation(0), "stale")));
        failure(1_099_000_000, () -> as(sales, () -> workflow.save(sales, other, "INVITATION", invitation(0), "one-key")));
        failure(1_099_000_000, () -> as(sales, () -> workflow.complete(sales, id, "INVITATION", 1, "one-key")));
        assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getTotal()).isEqualTo(1);
        assertThat(count("fr_customer_workflow", other)).isZero();
    }

    @Test
    void actualCompletionRequiresStructuredEvidenceAndAcceptedAssetReferences() {
        long id = customer();
        var pending = new SaveCommand(0, today(), "仍待确认", Map.of("contactMethod", "微信", "invitationResult", "PENDING"), List.of());
        View draft = as(sales, () -> workflow.save(sales, id, "INVITATION", pending, "pending"));
        assertThat(draft.steps().get(0).canComplete()).isFalse();
        failure(400, () -> as(sales, () -> workflow.complete(sales, id, "INVITATION", 1, "bad-complete")));
        var quote = Map.<String, Object>of("amountCents", "12000000", "scope", "主体土建", "versionLabel", "V1", "communicated", true, "result", "客户接受", "designFileAssetId","9003");
        failure(400, () -> as(sales, () -> workflow.save(sales, id, "QUOTATION",
                new SaveCommand(1, today(), "报价", quote, List.of(new Attachment("9002", "别店报价.pdf"))), "bad-file")));
        assertThat(as(sales, () -> workflow.get(sales, id)).revision()).isEqualTo(1);
        View saved = as(sales, () -> workflow.save(sales, id, "QUOTATION",
                new SaveCommand(1, today(), "报价", quote, List.of(new Attachment("9001", "报价.pdf"))), "good-file"));
        assertThat(saved.steps().get(5).canComplete()).isTrue();
        View completed = as(sales, () -> workflow.complete(sales, id, "QUOTATION", 2, "quote-done"));
        assertThat(completed.progressPercent()).isEqualByComparingTo("12.5");
        assertThat(completed.currentStepCode()).isEqualTo("INVITATION"); // historical records may be supplemented out of order
        verify(assets, atLeastOnce()).validateReference(argThat(actor -> actor.userId() == sales.userId()), eq(9001L), anySet());
    }

    @Test
    void legacyHouseSelectionCannotEraseTheRecordedDirectionButExplicitSwitchMayProceed() {
        long id = customer();
        String step = "HOUSE_SELECTION";
        var custom = Map.<String,Object>of("selectionMode", "EXTERNAL_CUSTOM", "customDirection", "一层无台阶，老人房朝南", "confirmed", true);
        View before = as(sales, () -> workflow.save(sales, id, step, new SaveCommand(0, today(), "原备注", custom, List.of()), "custom-kept"));
        var legacy = new SaveCommand(before.revision(), today(), "旧版只改备注", Map.of("confirmed", true,
                "referenceCaseId", "", "referenceCaseName", "", "selectionResult", "", "versionLabel", ""), List.of());
        assertThatThrownBy(() -> as(sales, () -> workflow.save(sales, id, step, legacy, "legacy-mode-omitted")))
                .isInstanceOf(ServiceException.class).hasMessageContaining("请更新小程序");
        View unchanged = as(sales, () -> workflow.get(sales, id));
        assertThat(unchanged.revision()).isEqualTo(before.revision());
        assertThat(unchanged.steps().get(2)).isEqualTo(before.steps().get(2));
        assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getTotal()).isEqualTo(1);

        var standard = new SaveCommand(before.revision(), null, "主动改用参考户型",
                Map.of("selectionMode", "", "referenceCaseId", "7001", "selectionResult", "改用标准户型", "confirmed", false), List.of());
        View switched = as(sales, () -> workflow.save(sales, id, step, standard, "explicit-standard"));
        assertThat(switched.steps().get(2).fields()).doesNotContainKeys("selectionMode", "customDirection")
                .containsEntry("referenceCaseId", "7001").containsEntry("confirmed", false);
        assertThat(switched.steps().get(2).canComplete()).isFalse();
        assertThat(as(sales, () -> workflow.save(sales, id, step, standard, "explicit-standard")).revision())
                .isEqualTo(switched.revision());
        var history = as(sales, () -> workflow.records(sales, id, 1, 20)).getList();
        assertThat(history).hasSize(2);
        assertThat(history.get(1).fields()).isEqualTo(custom);
    }

    @Test
    void externalCustomDirectionRequiresAnExplicitChoiceAndCustomerConfirmationWithoutInventingAnAttachment() {
        long id = customer();
        String step = "HOUSE_SELECTION", direction = "一层无台阶，老人房朝南，厨房临院";
        var incomplete = Map.<String, Object>of("selectionMode", "EXTERNAL_CUSTOM", "customDirection", direction, "confirmed", false);
        var draft = as(sales, () -> workflow.save(sales, id, step, new SaveCommand(0, today(), "", incomplete, List.of()), "direction-draft"));
        assertThat(draft.steps().get(2).canComplete()).isFalse();
        failure(400, () -> as(sales, () -> workflow.complete(sales, id, step, draft.revision(), "unconfirmed")));
        var confirmed = Map.<String, Object>of("selectionMode", "EXTERNAL_CUSTOM", "customDirection", direction, "confirmed", true);
        var doneDraft = as(sales, () -> workflow.save(sales, id, step, new SaveCommand(draft.revision(), today(), "", confirmed, List.of()), "direction-confirmed"));
        var done = as(sales, () -> workflow.complete(sales, id, step, doneDraft.revision(), "direction-done"));
        assertThat(done.steps().get(2).attachments()).isEmpty();
        assertThat(done.steps().get(2).fields()).containsAllEntriesOf(confirmed).doesNotContainKeys("referenceCaseId", "versionLabel");
        assertThat(done.completedCount()).isEqualTo(1);
        assertThat(as(sales, () -> workflow.complete(sales, id, step, doneDraft.revision(), "direction-done")).revision()).isEqualTo(done.revision());
        assertThat(as(boss, () -> workflow.records(boss, id, 1, 20)).getList()).filteredOn(row -> row.type().equals("COMPLETE"))
                .singleElement().satisfies(row -> assertThat(row.fields()).containsAllEntriesOf(confirmed));
        failure(1_110_000_000, () -> as(colleague, () -> workflow.records(colleague, id, 1, 20)));
    }

    @Test
    void anUnselectedDirectionOrBareConfirmationCannotReplaceAnExistingHousePlan() {
        long id = customer();
        String step = "HOUSE_SELECTION";
        for (var bad : List.of(Map.<String, Object>of("selectionMode", "OTHER", "confirmed", true),
                Map.<String, Object>of("customDirection", "庭院", "confirmed", true),
                Map.<String, Object>of("selectionMode", "EXTERNAL_CUSTOM", "referenceCaseId", "7001", "customDirection", "庭院"),
                Map.<String, Object>of("selectionMode", "EXTERNAL_CUSTOM", "referenceCaseName", "假原单", "confirmed", true))) {
            failure(400, () -> as(sales, () -> workflow.save(sales, id, step, new SaveCommand(0, today(), "", bad, List.of()), "invalid-direction")));
        }
        var blank = Map.<String, Object>of("selectionMode", "EXTERNAL_CUSTOM", "customDirection", "  ", "confirmed", true);
        var draft = as(sales, () -> workflow.save(sales, id, step, new SaveCommand(0, today(), "", blank, List.of()), "empty-direction"));
        assertThat(draft.steps().get(2).completionErrors()).anyMatch(error -> error.contains("定制方向"));
        failure(400, () -> as(sales, () -> workflow.complete(sales, id, step, draft.revision(), "empty-done")));
        var onlyMode = Map.<String, Object>of("selectionMode", "EXTERNAL_CUSTOM", "customDirection", "外部定制", "confirmed", true);
        var placeholder = as(sales, () -> workflow.save(sales, id, step, new SaveCommand(draft.revision(), today(), "", onlyMode, List.of()), "mode-as-direction"));
        assertThat(placeholder.steps().get(2).canComplete()).isFalse();
        var legacy = Map.<String, Object>of("selectionResult", "已确定外部方案", "confirmed", true);
        failure(400, () -> as(sales, () -> workflow.save(sales, id, step,
                new SaveCommand(placeholder.revision(), today(), "", legacy, List.of()), "legacy-cannot-replace-direction")));
        assertThat(as(sales, () -> workflow.get(sales, id)).steps().get(2)).isEqualTo(placeholder.steps().get(2));

        // Legacy external plans remain supported when there is no recorded custom direction to replace.
        long legacyId = customer();
        var missing = as(sales, () -> workflow.save(sales, legacyId, step, new SaveCommand(0, today(), "", legacy, List.of()), "legacy-no-proof"));
        assertThat(missing.steps().get(2).canComplete()).isFalse();
        var file = as(sales, () -> workflow.save(sales, legacyId, step, new SaveCommand(missing.revision(), today(), "", legacy,
                List.of(new Attachment("9001", "客户原户型.pdf"))), "old-external-plan"));
        assertThat(file.steps().get(2).canComplete()).isTrue();
        assertThat(file.steps().get(2).fields()).doesNotContainKeys("selectionMode", "customDirection");
    }

    @Test
    void onlyPublishedCatalogReferencesAreAllowedAndTheirNameIsServerOwned() {
        long id = customer();
        var fields = Map.<String, Object>of("referenceCaseId", "7001", "referenceCaseName", "伪造名称", "selectionResult", "两层方案", "confirmed", true);
        View view = as(sales, () -> workflow.save(sales, id, "HOUSE_SELECTION", new SaveCommand(0, today(), "", fields, List.of()), "public-case"));
        assertThat(view.steps().get(2).fields()).containsEntry("referenceCaseName", "公开山居户型");
        assertThat(view.steps().get(2).canComplete()).isTrue();
        failure(404, () -> as(sales, () -> workflow.save(sales, id, "HOUSE_SELECTION",
                new SaveCommand(1, today(), "", Map.of("referenceCaseId", "7002"), List.of()), "private-case")));
        assertThat(as(sales, () -> workflow.get(sales, id)).revision()).isEqualTo(1);
    }

    @Test
    void ownerTeamCompanyTenantAndReadonlyBossAreEnforcedBeforeAnyMutation() {
        long id = customer();
        assertThatThrownBy(() -> as(colleague, () -> workflow.get(colleague, id))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> as(otherSales, () -> workflow.get(otherSales, id))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> as(boss, () -> workflow.save(boss, id, "INVITATION", invitation(0), "boss-write"))).isInstanceOf(ServiceException.class);
        assertThat(as(boss, () -> workflow.get(boss, id)).canWrite()).isFalse();
        assertThat(as(teamLead, () -> workflow.get(teamLead, id)).canWrite()).isTrue();
        long other = as(otherSales, () -> capture(otherSales));
        failure(404, () -> as(sales, () -> workflow.summaries(sales, List.of(id, other))));
        TenantContextHolder.setTenantId(tenant + 999);
        failure(404, () -> as(sales, () -> workflow.get(sales, id)));
        failure(404, () -> reads.readAuthorized(tenant + 999, store.orgId(), id));
        TenantContextHolder.setTenantId(tenant);
        failure(404, () -> reads.readAuthorized(tenant, otherSales.orgId(), id));
        assertThat(reads.readAuthorized(tenant, store.orgId(), id).canWrite()).isFalse();
        assertThat(count("fr_customer_workflow", id)).isZero();
    }

    @Test
    void contractAndConstructionAreReadonlySourceFactsAndMissingEvidenceNeverCompletes() {
        long id = customer();
        facts.rows = List.of(new CustomerWorkflowFactsPort.Fact(id, store.orgId(), "CONTRACT", null,
                Map.of("contractId", "21", "status", "SIGNED"), false, List.of("待补录签约日期及附件")));
        View incomplete = as(sales, () -> workflow.get(sales, id));
        assertThat(incomplete.steps().get(6).status()).isEqualTo("DRAFT"); assertThat(incomplete.completedCount()).isZero();
        failure(400, () -> as(sales, () -> workflow.complete(sales, id, "CONTRACT", 0, "fabricate-sign")));
        failure(400, () -> as(sales, () -> workflow.save(sales, id, "START", invitation(0), "fabricate-start")));
        facts.rows = List.of(new CustomerWorkflowFactsPort.Fact(id, store.orgId(), "CONTRACT", today(),
                        Map.of("contractId", "21", "status", "SIGNED", "assetId", "9001"), true, List.of()),
                new CustomerWorkflowFactsPort.Fact(id, store.orgId(), "START", today(), Map.of("projectId", "32"), true, List.of()));
        View complete = as(sales, () -> workflow.get(sales, id));
        assertThat(complete.completedCount()).isEqualTo(2); assertThat(complete.progressPercent()).isEqualByComparingTo("25");
        assertThat(complete.steps().subList(6, 8)).allSatisfy(step -> {
            assertThat(step.canWrite()).isFalse(); assertThat(step.canComplete()).isFalse(); assertThat(step.canReopen()).isFalse();
        });
        assertThat(count("fr_customer_workflow", id)).isZero();
    }

    @Test
    void concurrentSameKeyFirstSaveCreatesOnlyOneWorkflowAndOneAuditRecord() throws Exception {
        long id = customer();
        var start = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(4);
        try {
            Callable<View> request = () -> asSalesWorker(start,
                    () -> workflow.save(sales, id, "INVITATION", invitation(0), "concurrent"));
            var futures = java.util.stream.IntStream.range(0, 4).mapToObj(i -> executor.submit(request)).toList();
            start.countDown();
            for (var future : futures) assertThat(future.get(20, TimeUnit.SECONDS).revision()).isEqualTo(1);
        } finally { executor.shutdownNow(); }
        assertThat(count("fr_customer_workflow", id)).isEqualTo(1);
        assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getTotal()).isEqualTo(1);
    }

    @Test
    void pauseAndLostRequireReasonAndResumePreservesEarlierFacts() {
        long id = customer();
        as(sales, () -> workflow.save(sales, id, "INVITATION", invitation(0), "save"));
        View paused = as(sales, () -> workflow.status(sales, id, new StatusCommand(1, "PAUSED", null, "等待客户返乡", today().plusDays(3)), "pause"));
        assertThat(paused.status()).isEqualTo("PAUSED"); assertThat(paused.canWrite()).isFalse();
        failure(409, () -> as(sales, () -> workflow.complete(sales, id, "INVITATION", 2, "paused-complete")));
        View resumed = as(sales, () -> workflow.status(sales, id, new StatusCommand(2, "ACTIVE", "客户已返乡"), "resume"));
        assertThat(resumed.steps().get(0).canComplete()).isTrue();
        assertThat(resumed.events()).extracting(RecordView::type).containsExactly("STATUS", "STATUS", "SAVE");
    }

    @Test
    void skippingVisitCountsProgressAndPreservesBothDraftAndSeparateAudit() {
        long id = customer();
        String code = Step.SITE_VISIT.name();
        var draft = new SaveCommand(0, today(), "之前记下的草稿", Map.of("siteName", "备选现场", "feedback", "先核对地址"),
                List.of(new Attachment("9001", "带看草稿.pdf")));
        as(sales, () -> workflow.save(sales, id, code, draft, "draft"));
        var command = new SkipVisitCommand(1, "客户决定此次免带看");
        var skipped = as(sales, () -> workflow.skipVisit(sales, id, command, "skip"));
        var step = skipped.steps().get(3);
        assertThat(step.status()).isEqualTo("SKIPPED");
        assertThat(step.note()).isEqualTo(command.reason());
        assertThat(step.completedAt()).isNotNull();
        assertThat(step.occurredOn()).isNull();
        assertThat(step.attachments()).isEmpty();
        assertThat(step.fields()).containsOnlyKeys("visitSkip");
        assertThat(step.canWrite()).isFalse();
        assertThat(step.canReopen()).isTrue();
        assertThat(skipped.completedCount()).isOne();
        assertThat(skipped.progressPercent()).isEqualByComparingTo("12.5");
        assertThat(as(sales, () -> workflow.summaries(sales, List.of(id))).get(id).completedCount()).isOne();
        var headquarters = reads.readAuthorized(tenant, store.orgId(), id).steps().get(3);
        assertThat(headquarters.status()).isEqualTo("SKIPPED");
        assertThat(headquarters.canReopen()).isFalse();
        var history = reads.recordsAuthorized(tenant, store.orgId(), id, 1, 20).getList();
        assertThat(history).extracting(RecordView::type).containsExactly("SKIP", "SAVE");
        assertThat(history.get(0).actorUserId()).isEqualTo(Long.toString(sales.userId()));
        assertThat(history.get(0).createdAt()).isNotNull();
        assertThat(history.get(0).fields()).isEqualTo(step.fields());
        assertThat(as(sales, () -> workflow.skipVisit(sales, id, command, "skip"))).isEqualTo(skipped);
        assertThatThrownBy(() -> as(sales, () -> workflow.skipVisit(sales, id, new SkipVisitCommand(1, "另一个原因"), "skip"))).isInstanceOf(ServiceException.class);
        failure(409, () -> as(sales, () -> workflow.complete(sales, id, code, 2, "legacy-complete")));
        var reopened = as(sales, () -> workflow.reopen(sales, id, code, new ReopenCommand(2, "客户重新预约"), "reopen"));
        assertThat(reopened.completedCount()).isZero();
        assertThat(reopened.steps().get(3).fields()).isEqualTo(draft.fields());
        assertThat(reopened.steps().get(3).note()).isEqualTo(draft.note());
        assertThat(reopened.steps().get(3).attachments()).isEqualTo(draft.attachments());
        var visited = as(sales, () -> workflow.complete(sales, id, code, 3, "actual"));
        assertThat(visited.steps().get(3).status()).isEqualTo("COMPLETED");
        assertThat(visited.events()).extracting(RecordView::type).containsExactly("COMPLETE", "REOPEN", "SKIP", "SAVE");
        failure(409, () -> as(sales, () -> workflow.skipVisit(sales, id, new SkipVisitCommand(4, "已实际带看"), "cannot-replace")));
    }

    @Test
    void onlyCurrentWriterCanSkipAnActiveVisitWithExplicitReason() {
        long id = customer();
        var requested = new SkipVisitCommand(0, "客户已确认免带看");
        failure(400, () -> as(sales, () -> workflow.skipVisit(sales, id, new SkipVisitCommand(0, "  "), "empty-reason")));
        failure(400, () -> as(sales, () -> workflow.skipVisit(sales, id, new SkipVisitCommand(0, "长".repeat(1001)), "length")));
        for (var reader : List.of(boss, otherSales, colleague)) {
            assertThatThrownBy(() -> as(reader, () -> workflow.skipVisit(reader, id, requested, "reader"))).isInstanceOf(ServiceException.class);
        }
        failure(400, () -> as(sales, () -> workflow.save(sales, id, "SITE_VISIT",
                new SaveCommand(0, null, "", Map.of("visitSkip", Map.of("reason","伪造")), List.of()), "normal-save")));
        assertThat(count("fr_customer_workflow", id)).isZero();
        as(sales, () -> workflow.save(sales, id, "INVITATION", invitation(0), "first"));
        as(sales, () -> workflow.status(sales, id, new StatusCommand(1, "PAUSED", null, "暂缓", today().plusDays(3)), "pause"));
        failure(409, () -> as(sales, () -> workflow.skipVisit(sales, id, new SkipVisitCommand(2, "免带看"), "paused")));
        assertThat(as(sales, () -> workflow.get(sales, id)).completedCount()).isZero();
    }

    @Test
    void concurrentFirstSkipWritesOneProgressCreditAndOneOriginalEvent() throws Exception {
        long id = customer();
        var start = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        try {
            Callable<View> request = () -> asSalesWorker(start,
                    () -> workflow.skipVisit(sales, id, new SkipVisitCommand(0, "客户已看本村同类工程"), "same-skip"));
            var first = executor.submit(request);
            var second = executor.submit(request);
            start.countDown();
            assertThat(first.get(10, TimeUnit.SECONDS).completedCount()).isOne();
            assertThat(second.get(10, TimeUnit.SECONDS).revision()).isOne();
        } finally { executor.shutdownNow(); }
        assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getList()).singleElement()
                .satisfies(e -> assertThat(e.type()).isEqualTo("SKIP"));
    }

    @Test
    void nextFollowOnIsTheCustomersAppointmentAndDrivesTheDueAndAppointmentLists() {
        long id = customer();
        var page = new PageParam(); page.setPageNo(1); page.setPageSize(50);
        LocalDate day = today().plusDays(2);
        View saved = as(sales, () -> workflow.save(sales, id, "INVITATION",
                new SaveCommand(0, today(), "已约到店", Map.of("contactMethod", "微信"), List.of(), day), "plan"));
        assertThat(saved.nextFollowOn()).isEqualTo(day);
        assertThat(saved.steps().get(0).nextFollowOn()).isEqualTo(day);
        assertThat(jdbc.queryForObject("SELECT next_visit_date::text FROM fr_customer WHERE id=?", String.class, id)).isEqualTo(day.toString());
        assertThat(jdbc.queryForObject("SELECT status FROM fr_customer WHERE id=?", String.class, id)).isEqualTo(CustomerDO.STATUS_FOLLOWING);
        assertThat(jdbc.queryForObject("SELECT last_follow_at IS NOT NULL FROM fr_customer WHERE id=?", Boolean.class, id)).isTrue();
        assertThat(as(sales, () -> customers.page(sales, page, null, null, null, CustomerMapper.FollowFilter.APPOINTMENTS).getList()))
                .extracting(CustomerDO::getId).containsExactly(id);
        assertThat(as(sales, () -> customers.page(sales, page, null, null, null, CustomerMapper.FollowFilter.DUE).getList())).isEmpty();
        assertThat(as(sales, () -> customers.listAwaitingFirstFollow(sales))).isEmpty();

        // 不带日期的保存不改约定；带了就按新的算
        as(sales, () -> workflow.save(sales, id, "INVITATION", new SaveCommand(1, today(), "再沟通", Map.of("contactMethod", "电话"), List.of()), "keep"));
        assertThat(as(sales, () -> customers.get(sales, id).customer().getNextVisitDate())).isEqualTo(day);
        as(sales, () -> workflow.save(sales, id, "INVITATION", new SaveCommand(2, today(), "改到今天", Map.of("contactMethod", "电话"), List.of(), today()), "today"));
        assertThat(as(sales, () -> customers.page(sales, page, null, null, null, CustomerMapper.FollowFilter.DUE).getList()))
                .extracting(CustomerDO::getId).containsExactly(id);
        assertThat(as(sales, () -> customers.listDueVisits(sales, today()))).extracting(CustomerDO::getId).containsExactly(id);
        assertThat(as(sales, () -> customers.page(sales, page, null, null, null, CustomerMapper.FollowFilter.APPOINTMENTS).getList())).isEmpty();
        failure(400, () -> as(sales, () -> workflow.save(sales, id, "INVITATION",
                new SaveCommand(3, today(), "过去", Map.of(), List.of(), today().minusDays(1)), "past")));
        assertThat(as(sales, () -> workflow.get(sales, id).revision())).isEqualTo(3);
    }

    @Test
    void overdueAppointmentSurvivesNoteEditsAndCanBeClearedByExplicitCorrection() {
        long id = customer();
        var overdue = today().minusDays(1);
        jdbc.update("UPDATE fr_customer SET next_visit_date=? WHERE id=?", overdue, id);
        var draft = as(sales, () -> workflow.save(sales, id, "INVITATION", invitation(0), "note"));
        assertThat(draft.nextFollowOn()).isEqualTo(overdue);
        var completed = as(sales, () -> workflow.complete(sales, id, "INVITATION", draft.revision(), "complete"));
        var clear = new SaveCommand(completed.revision(), today(), "更正", invitation(0).fields(), List.of(),
                null, overdue.toString(), true);
        var correction = new CorrectCommand("客户取消预约", clear, true);
        var result = as(sales, () -> workflow.correct(sales, id, "INVITATION", correction, "clear"));
        assertThat(result.nextFollowOn()).isNull();
        assertThat(as(sales, () -> customers.get(sales, id).customer().getNextVisitDate())).isNull();
        assertThat(as(sales, () -> workflow.correct(sales, id, "INVITATION", correction, "clear")).revision())
                .isEqualTo(result.revision());
        var keep = new SaveCommand(clear.revision(), clear.occurredOn(), clear.note(), clear.fields(), clear.attachments(),
                null, overdue.toString());
        failure(1_099_000_000, () -> as(sales, () -> workflow.correct(sales, id, "INVITATION",
                new CorrectCommand("客户取消预约", keep, true), "clear")));
    }

    @Test
    void staleAppointmentClearRollsBackTheEntireCorrection() {
        long id = customer();
        var draft = as(sales, () -> workflow.save(sales, id, "INVITATION", invitation(0), "note"));
        var completed = as(sales, () -> workflow.complete(sales, id, "INVITATION", draft.revision(), "complete"));
        var moved = today().plusDays(3);
        jdbc.update("UPDATE fr_customer SET next_visit_date=? WHERE id=?", moved, id);
        var clear = new SaveCommand(completed.revision(), today(), "更正", invitation(0).fields(), List.of(),
                null, today().toString(), true);
        failure(409, () -> as(sales, () -> workflow.correct(sales, id, "INVITATION",
                new CorrectCommand("客户取消预约", clear, false), "clear-stale")));
        var after = as(sales, () -> workflow.get(sales, id));
        assertThat(after.nextFollowOn()).isEqualTo(moved);
        assertThat(after.revision()).isEqualTo(completed.revision());
    }

    @Test
    void legacyInvitationNextContactStaysAWorkflowDateAndNeverMovesTheCustomersNextFollowDate() {
        var page = new PageParam(); page.setPageNo(1); page.setPageSize(50);
        long id = customer();
        LocalDate day = today().plusDays(3);
        // 升级前的小程序只带第 1 步的“下次联系”：留在步骤里，不改客户的下次跟进日期
        View saved = as(sales, () -> workflow.save(sales, id, "INVITATION",
                new SaveCommand(0, today(), "", Map.of("contactMethod", "微信", "nextContactOn", day.toString()), List.of()), "legacy-next"));
        assertThat(saved.steps().get(0).fields()).containsEntry("nextContactOn", day.toString());
        assertThat(saved.steps().get(0).nextFollowOn()).isNull();
        assertThat(saved.nextFollowOn()).isNull();
        assertThat(as(sales, () -> customers.get(sales, id).customer().getNextVisitDate())).isNull();
        // 客户已经约定的下次跟进日期，不会被旧版本的一次保存改掉
        LocalDate agreed = today().plusDays(5);
        as(sales, () -> workflow.save(sales, id, "INVITATION",
                new SaveCommand(1, today(), "已约到店", Map.of("contactMethod", "微信"), List.of(), agreed), "agree"));
        View legacy = as(sales, () -> workflow.save(sales, id, "INVITATION",
                new SaveCommand(2, today(), "", Map.of("contactMethod", "微信", "nextContactOn", day.toString()), List.of()), "legacy-again"));
        assertThat(legacy.nextFollowOn()).isEqualTo(agreed);
        assertThat(as(sales, () -> customers.page(sales, page, null, null, null, CustomerMapper.FollowFilter.APPOINTMENTS).getList()))
                .extracting(CustomerDO::getId).containsExactly(id);
    }

    @Test
    void lostAndPausedCustomersStayOutOfDueFollowupsUntilExplicitResume() {
        long id = customer();
        as(sales, () -> workflow.save(sales, id, "INVITATION", new SaveCommand(0, today(), "", Map.of(), List.of(), today().plusDays(1)), "plan"));
        failure(400, () -> as(sales, () -> workflow.status(sales, id, new StatusCommand(1, "LOST", "客户不建了"), "lost-without-code")));
        failure(400, () -> as(sales, () -> workflow.status(sales, id, new StatusCommand(1, "LOST", "UNKNOWN", "客户不建了", null), "lost-unknown-code")));
        failure(400, () -> as(sales, () -> workflow.status(sales, id, new StatusCommand(1, "PAUSED", "等宅基地批复"), "pause-without-date")));
        failure(400, () -> as(sales, () -> workflow.status(sales, id, new StatusCommand(1, "PAUSED", null, "等宅基地批复", today()), "pause-today")));
        View lost = as(sales, () -> workflow.status(sales, id, new StatusCommand(1, "LOST", "COMPETITOR", null, null), "lost"));
        assertThat(lost.status()).isEqualTo("LOST");
        assertThat(lost.statusReasonCode()).isEqualTo("COMPETITOR");
        assertThat(lost.statusReason()).isEqualTo("选了同行");
        assertThat(lost.nextFollowOn()).isNull();
        assertThat(lost.canWrite()).isFalse();
        assertThat(lost.canChangeStatus()).isTrue();
        assertThat(as(boss, () -> workflow.get(boss, id)).canChangeStatus()).isFalse();
        assertThat(as(sales, () -> customers.get(sales, id).customer().getNextVisitDate())).isNull();
        assertThat(as(sales, () -> customers.listDueVisits(sales, today()))).isEmpty();
        assertThat(as(sales, () -> customers.listAwaitingFirstFollow(sales))).isEmpty();
        failure(409, () -> as(sales, () -> workflow.status(sales, id, new StatusCommand(lost.revision(), "LOST", "PLAN", null, null), "lost-again")));
        assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getList().get(0).fields()).containsEntry("reasonCode", "COMPETITOR");

        // “其他”必须自己填写原因
        long other = customer();
        failure(400, () -> as(sales, () -> workflow.status(sales, other, new StatusCommand(0, "LOST", "OTHER", " ", null), "lost-other-blank")));
        View custom = as(sales, () -> workflow.status(sales, other, new StatusCommand(0, "LOST", "OTHER", "选了同村施工队", null), "lost-other"));
        assertThat(custom.statusReasonCode()).isEqualTo("OTHER");
        assertThat(custom.statusReason()).isEqualTo("选了同村施工队");
        // 即使客户表的状态列仍是“已登记”，已流失的客户也不提醒首次跟进
        jdbc.update("UPDATE fr_customer SET status='REGISTERED' WHERE id=?", other);
        assertThat(as(sales, () -> customers.listAwaitingFirstFollow(sales))).isEmpty();

        View resumed = as(sales, () -> workflow.status(sales, id, new StatusCommand(lost.revision(), "ACTIVE", null, null, null), "resume"));
        assertThat(resumed.status()).isEqualTo("ACTIVE");
        assertThat(resumed.statusReason()).isNull();
        assertThat(resumed.steps().get(0).canWrite()).isTrue();
        assertThat(as(sales, () -> customers.listDueVisits(sales, today()))).extracting(CustomerDO::getId).containsExactly(id);
        LocalDate later = today().plusMonths(3);
        View deferred = as(sales, () -> workflow.status(sales, id, new StatusCommand(resumed.revision(), "PAUSED", null, "等宅基地批复", later), "pause"));
        assertThat(deferred.nextFollowOn()).isEqualTo(later);
        assertThat(as(sales, () -> customers.listDueVisits(sales, today()))).isEmpty();
        assertThat(as(sales, () -> customers.listDueVisits(sales, later))).isEmpty();
        assertThat(as(sales, () -> workflow.get(sales, id).status())).isEqualTo("PAUSED");
        failure(409, () -> as(sales, () -> workflow.complete(sales, id, "INVITATION", deferred.revision(), "paused-complete")));
    }

    @Test
    void reconsultAppliesTheConfirmedTwelveCombinationStatusAndDateMatrix() {
        LocalDate day = today();
        List<LocalDate> dates = java.util.Arrays.asList(day.minusDays(1), day, day.plusDays(1), null);
        for (String status : List.of("ACTIVE", "PAUSED", "LOST")) {
            for (LocalDate original : dates) {
                long id = customer();
                as(sales, () -> workflow.save(sales, id, "INVITATION",
                        new SaveCommand(0, day, "", Map.of(), List.of()), "reconsult-seed-" + id));
                if (original == null) jdbc.update("UPDATE fr_customer SET next_visit_date=NULL WHERE id=?", id);
                else jdbc.update("UPDATE fr_customer SET next_visit_date=? WHERE id=?", original, id);
                jdbc.update("UPDATE fr_customer_workflow SET status=? WHERE customer_id=? AND company_id=?",
                        status, id, store.orgId());
                String lastFollowBefore = jdbc.queryForObject("SELECT last_follow_at::text FROM fr_customer WHERE id=?", String.class, id);

                as(sales, () -> {
                    workflow.recordConsult(sales, id, id + 1_000_000L, "再次咨询的建房需求", "朋友介绍");
                    return null;
                });

                LocalDate expected = "ACTIVE".equals(status) && (original == null || original.isBefore(day)) ? day : original;
                assertThat(as(sales, () -> customers.get(sales, id).customer().getNextVisitDate())).isEqualTo(expected);
                assertThat(as(sales, () -> workflow.get(sales, id).status())).isEqualTo(status);
                assertThat(jdbc.queryForObject("SELECT last_follow_at::text FROM fr_customer WHERE id=?", String.class, id))
                        .isEqualTo(lastFollowBefore);
                assertThat(as(sales, () -> workflow.timeline(sales, id, 1, 20)).getList())
                        .extracting(RecordView::type).contains("CONSULT");

                var reconsultedIds = as(sales, () -> customers.listReconsulted(sales)).stream()
                        .map(CustomerDO::getId).toList();
                if ("LOST".equals(status)) assertThat(reconsultedIds).contains(id);
                else assertThat(reconsultedIds).doesNotContain(id);
            }
        }
    }

    @Test
    void pausedCustomersKeepTheirOriginalDatesButNeverEnterDueOrStaleReminders() {
        LocalDate day = today();
        List<LocalDate> dates = List.of(day.minusDays(1), day, day.plusDays(1));
        List<Long> ids = new java.util.ArrayList<>();
        for (LocalDate date : dates) {
            long id = customer();
            as(sales, () -> workflow.save(sales, id, "INVITATION",
                    new SaveCommand(0, day, "", Map.of(), List.of()), "paused-reminder-seed-" + id));
            jdbc.update("UPDATE fr_customer_workflow SET status='PAUSED' WHERE customer_id=? AND company_id=?", id, store.orgId());
            jdbc.update("UPDATE fr_customer SET status='REGISTERED',next_visit_date=?,last_follow_at=NULL,create_time=CURRENT_TIMESTAMP - INTERVAL '3 days' WHERE id=?",
                    date, id);
            ids.add(id);
        }

        var page = new PageParam(); page.setPageNo(1); page.setPageSize(50);
        assertThat(as(sales, () -> customers.listDueVisits(sales, day))).isEmpty();
        assertThat(as(sales, () -> customers.listAwaitingFirstFollow(sales))).isEmpty();
        assertThat(as(sales, () -> customers.listStale(sales, day))).isEmpty();
        assertThat(as(sales, () -> customers.page(sales, page, null, null, null, CustomerMapper.FollowFilter.DUE).getList())).isEmpty();
        assertThat(as(sales, () -> customers.page(sales, page, null, null, null, CustomerMapper.FollowFilter.APPOINTMENTS).getList()))
                .extracting(CustomerDO::getId).containsExactly(ids.get(0), ids.get(1), ids.get(2));

        var summary = as(sales, () -> customers.followSummary(sales));
        assertThat(summary.due()).isZero();
        assertThat(summary.overdue()).isZero();
        assertThat(summary.appointments()).isEqualTo(3);
        assertThat(summary.paused()).isEqualTo(3);
    }

    @Test
    void measurementAddressUsesLatestLinkedRegistrationWithoutChangingCustomerOrSavedMeasurement() {
        String phone = Long.toString(PHONES.incrementAndGet());
        long id = as(sales, () -> leads.capture(sales, registration(phone, "一组"), null)).customerId();
        String prefix = "湖北省 武汉市 江岸区 大智街道 保成社区 ";
        View initial = as(sales, () -> workflow.get(sales, id));
        assertThat(registrationAddress(initial)).isEqualTo(prefix + "一组");
        assertThat(initial.steps().get(4).fields()).isEmpty();
        assertThat(count("fr_customer_workflow", id)).isZero();

        as(sales, () -> leads.capture(sales, registration(phone, "二组"), null));
        as(sales, () -> leads.capture(sales, registration(phone, "三组"), null));
        as(sales, () -> leads.capture(sales, new LeadService.CaptureCommand("测试客户", phone, "补充需求", "到店"), null));
        View followed = as(sales, () -> workflow.save(sales, id, "INVITATION",
                invitation(workflowRevision(id)), "address-follow"));
        assertThat(registrationAddress(followed)).isEqualTo(prefix + "三组");
        assertThat(as(sales, () -> customers.get(sales, id).customer().getAddressDetail())).isEqualTo("一组");
        assertThat(registrationAddress(as(boss, () -> workflow.get(boss, id)))).isNull();
        assertThat(registrationAddress(reads.readAuthorized(tenant, store.orgId(), id))).isNull();
        failure(404, () -> reads.readAuthorized(tenant + 1, store.orgId(), id));

        View saved = as(sales, () -> workflow.save(sales, id, "MEASUREMENT",
                new SaveCommand(followed.revision(), today(), "", Map.of("address", "已核实的地点"), List.of()), "address-save"));
        assertThat(registrationAddress(saved)).isNull();
        as(sales, () -> leads.capture(sales, registration(phone, "四组"), null));
        View reopened = as(sales, () -> workflow.get(sales, id));
        assertThat(registrationAddress(reopened)).isNull();
        assertThat(reopened.steps().get(4).fields()).containsEntry("address", "已核实的地点");
    }

    @Test
    void measurementAddressRequiresSameCustomerAndCompanyAndRespectsLaterProfileEdits() {
        String phone = Long.toString(PHONES.incrementAndGet());
        long id = as(sales, () -> leads.capture(sales, registration(phone, "主档"), null)).customerId();
        var pending = as(otherTeamSales, () -> leads.capture(otherTeamSales, registration(phone, "待关联"), null));
        assertThat(registrationAddress(as(sales, () -> workflow.get(sales, id)))).endsWith(" 主档");
        as(boss, () -> leads.link(boss, pending.leadId(), 1L, "address-link"));
        assertThat(registrationAddress(as(sales, () -> workflow.get(sales, id)))).endsWith(" 待关联");

        String otherPhone = Long.toString(PHONES.incrementAndGet());
        as(sales, () -> leads.capture(sales, registration(otherPhone, "其他客户"), null));
        var unrelated = as(sales, () -> leads.capture(sales, registration(otherPhone, "其他客户重登"), null));
        as(otherSales, () -> leads.capture(otherSales, registration(phone, "其他门店"), null));
        var foreign = as(otherSales, () -> leads.capture(otherSales, registration(phone, "其他门店重登"), null));
        currentPost.use(sales);
        workflow.recordConsult(sales, id, unrelated.leadId(), "同店其他客户", "到店");
        workflow.recordConsult(sales, id, foreign.leadId(), "其他门店", "到店");
        assertThat(registrationAddress(workflow.get(sales, id))).endsWith(" 待关联");

        // 旧端省略下级地址，新端可能回传整套旧址。只改姓名、微信和备注都不应覆盖最新登记。
        CustomerDO current = customers.get(sales, id).customer();
        var rename = new CustomerService.UpdateCommand("新姓名", null,
                current.getProvince(), current.getCity(), current.getSummary());
        customers.update(sales, id, rename, current.getRevision(), "address-rename");
        customers.update(sales, id, rename, current.getRevision(), "address-rename");
        assertThat(registrationAddress(workflow.get(sales, id))).endsWith(" 待关联");
        current = customers.get(sales, id).customer();
        customers.update(sales, id, new CustomerService.UpdateCommand(current.getName(), "测试微信",
                current.getProvince(), current.getCity(), "更新备注", current.getDistrict(), current.getTown(),
                current.getVillage(), current.getRegionCode(), current.getAddressDetail()), current.getRevision(), null);
        assertThat(registrationAddress(workflow.get(sales, id))).endsWith(" 待关联");
        assertThat(customers.get(sales, id).customer().getAddressDetail()).isEqualTo("主档");
        leads.capture(sales, registration(phone, "最新重登"), null);
        assertThat(registrationAddress(workflow.get(sales, id))).endsWith(" 最新重登");
        current = customers.get(sales, id).customer();
        customers.update(sales, id, new CustomerService.UpdateCommand(current.getName(), null,
                current.getProvince(), current.getCity(), current.getSummary(), current.getDistrict(),
                current.getTown(), current.getVillage(), current.getRegionCode(), "编辑后的新址"), current.getRevision(), null);
        assertThat(registrationAddress(workflow.get(sales, id))).endsWith(" 编辑后的新址");
        assertThat(jdbc.queryForList("""
                SELECT command FROM pf_command_event
                WHERE domain='franchise' AND aggregate_type='customer' AND aggregate_id=? AND org_id=?
                  AND command IN ('customer-update','customer-profile-update') ORDER BY revision
                """, String.class, id, store.orgId()))
                .containsExactly("customer-profile-update", "customer-profile-update", "customer-update");
    }

    @Test
    void measurementAddressKeepsNewRegistrationOnOldEditReplayButRespectsExplicitClear() {
        String phone = Long.toString(PHONES.incrementAndGet());
        long id = as(sales, () -> leads.capture(sales, registration(phone, "原址"), null)).customerId();
        currentPost.use(sales);
        CustomerDO current = customers.get(sales, id).customer();
        var change = new CustomerService.UpdateCommand(current.getName(), null,
                current.getProvince(), current.getCity(), current.getSummary(), current.getDistrict(),
                current.getTown(), current.getVillage(), current.getRegionCode(), "曾经修改的地址");
        customers.update(sales, id, change, current.getRevision(), "prior-address-edit");
        leads.capture(sales, registration(phone, "再次登记"), null);
        customers.update(sales, id, change, current.getRevision(), "prior-address-edit");
        assertThat(registrationAddress(workflow.get(sales, id))).endsWith(" 再次登记");

        current = customers.get(sales, id).customer();
        customers.update(sales, id, new CustomerService.UpdateCommand(current.getName(), null,
                current.getProvince(), current.getCity(), current.getSummary(), current.getDistrict(),
                current.getTown(), current.getVillage(), current.getRegionCode(), ""), current.getRevision(), null);
        assertThat(registrationAddress(workflow.get(sales, id))).isEqualTo("湖北省 武汉市 江岸区 大智街道 保成社区");
    }

    private static LeadService.CaptureCommand registration(String phone, String detail) {
        return new LeadService.CaptureCommand("测试客户", phone, "建房咨询", "到店",
                "湖北省", "武汉市", "江岸区", "大智街道", "保成社区", "420102002003", detail);
    }

    private static String registrationAddress(View view) {
        return JsonUtils.parseTree(JsonUtils.toJsonString(view)).path("registrationAddress").asText(null);
    }

    @Test
    void replayingSameLeadCaptureKeyDoesNotDuplicateConsultEvent() {
        long customerId = customer();
        String phone = jdbc.queryForObject("SELECT phone FROM fr_customer WHERE id=?", String.class, customerId);
        var command = new LeadService.CaptureCommand("陈先生", phone, "再次咨询的建房需求", "视频号咨询");

        var first = as(sales, () -> leads.capture(sales, command, "biz-a34-capture-replay"));
        assertThat(first.customerId()).isEqualTo(customerId);
        assertThat(first.outcome()).isEqualTo(LeadService.CaptureOutcome.LINKED);
        assertThat(consultEventCount(customerId)).isEqualTo(1);
        long revision = workflowRevision(customerId);

        var replay = as(sales, () -> leads.capture(sales, command, "biz-a34-capture-replay"));
        assertThat(replay.leadId()).isEqualTo(first.leadId());
        assertThat(replay.customerId()).isEqualTo(customerId);
        assertThat(consultEventCount(customerId)).isEqualTo(1);
        assertThat(workflowRevision(customerId)).isEqualTo(revision);
    }

    @Test
    void replayingSameManagerLinkKeyDoesNotDuplicateConsultEvent() {
        long customerId = customer();
        String phone = jdbc.queryForObject("SELECT phone FROM fr_customer WHERE id=?", String.class, customerId);
        var command = new LeadService.CaptureCommand("陈先生", phone, "负责人关联后的再次咨询", "视频号咨询");
        var pending = as(otherTeamSales, () -> leads.capture(otherTeamSales, command, "biz-a34-pending-capture"));
        assertThat(pending.outcome()).isEqualTo(LeadService.CaptureOutcome.LINK_REQUIRED);
        assertThat(pending.customerId()).isNull();
        assertThat(consultEventCount(customerId)).isZero();

        var first = as(boss, () -> leads.link(boss, pending.leadId(), 1L, "biz-a34-manager-link"));
        assertThat(first.getCustomerId()).isEqualTo(customerId);
        assertThat(consultEventCount(customerId)).isEqualTo(1);
        long revision = workflowRevision(customerId);

        var replay = as(boss, () -> leads.link(boss, pending.leadId(), 1L, "biz-a34-manager-link"));
        assertThat(replay.getCustomerId()).isEqualTo(customerId);
        assertThat(consultEventCount(customerId)).isEqualTo(1);
        assertThat(workflowRevision(customerId)).isEqualTo(revision);
    }

    @Test
    void recordedStepAndStatusRequestsReplayAfterMidnightWithoutChangingTheOriginalDates() {
        long id = customer();
        LocalDate firstDay = LocalDate.of(2026, 11, 26);
        LocalDate nextDay = firstDay.plusDays(1);
        try (var clock = org.mockito.Mockito.mockStatic(CustomerWorkflowRules.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            clock.when(CustomerWorkflowRules::today).thenReturn(firstDay);
            var request = new SaveCommand(0, firstDay, "", Map.of(), List.of(), firstDay);
            View saved = as(sales, () -> workflow.save(sales, id, "INVITATION", request, "midnight-save"));
            assertThat(saved.nextFollowOn()).isEqualTo(firstDay);
            clock.when(CustomerWorkflowRules::today).thenReturn(nextDay);
            View retry = as(sales, () -> workflow.save(sales, id, "INVITATION", request, "midnight-save"));
            assertThat(retry.revision()).isEqualTo(saved.revision());
            assertThat(retry.nextFollowOn()).isEqualTo(firstDay);
            var expiredNew = new SaveCommand(saved.revision(), firstDay, "", Map.of(), List.of(), firstDay);
            failure(400, () -> as(sales, () -> workflow.save(sales, id, "INVITATION", expiredNew, "midnight-late-new")));

            clock.when(CustomerWorkflowRules::today).thenReturn(firstDay);
            var pause = new StatusCommand(saved.revision(), "PAUSED", null, "等待批复", nextDay);
            View paused = as(sales, () -> workflow.status(sales, id, pause, "midnight-pause"));
            clock.when(CustomerWorkflowRules::today).thenReturn(nextDay);
            View foundPause = as(sales, () -> workflow.status(sales, id, pause, "midnight-pause"));
            assertThat(foundPause.revision()).isEqualTo(paused.revision());
            assertThat(foundPause.nextFollowOn()).isEqualTo(nextDay);
            var resume = new StatusCommand(paused.revision(), "ACTIVE", null, "", null);
            View resumed = as(sales, () -> workflow.status(sales, id, resume, "midnight-resume"));
            clock.when(CustomerWorkflowRules::today).thenReturn(nextDay.plusDays(1));
            View foundResume = as(sales, () -> workflow.status(sales, id, resume, "midnight-resume"));
            assertThat(foundResume.revision()).isEqualTo(resumed.revision());
            assertThat(foundResume.nextFollowOn()).isEqualTo(nextDay);
            assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getList()).hasSize(3);
        }
    }

    @Test
    void timelineOrdersByBusinessDateSoBackdatedRowsFallIntoTheirDay() {
        long id = customer();
        LocalDate today = today();
        as(sales, () -> workflow.save(sales, id, "INVITATION", new SaveCommand(0, today, "当天",
                Map.of("contactMethod", "微信", "invitationResult", "PENDING"), List.of(), null), "today-save"));
        // 后录入但业务日期更早（补录）：时间线按发生日排序，补录行落到旧日期区段，不再浮在最新位置。
        as(sales, () -> workflow.save(sales, id, "INTRODUCTION", new SaveCommand(1, today.minusDays(2), "补录上周讲解",
                Map.of("receptionist", "张业务", "requirements", "两层", "feedback", "已讲解"), List.of(), null), "backdated-save"));
        var timeline = as(sales, () -> workflow.timeline(sales, id, 1, 20));
        assertThat(timeline.getTotal()).isEqualTo(2L);
        assertThat(timeline.getList()).extracting(RecordView::occurredOn).containsExactly(today, today.minusDays(2));
        assertThat(timeline.getList()).extracting(RecordView::note).containsExactly("当天", "补录上周讲解");
    }

    @Test
    void timelineMergesStepsSupplementsConsultsAndLegacyFollows() {
        long id = customer();
        as(sales, () -> customers.follow(sales, id, new CustomerService.FollowCommand("升级前的电话沟通", today()), null));
        as(sales, () -> workflow.save(sales, id, "INVITATION", invitation(0), "save"));
        as(sales, () -> workflow.complete(sales, id, "INVITATION", 1, "done"));
        as(sales, () -> supplements.append(sales, id, "INVITATION",
                new CustomerWorkflowSupplementService.Input("补充：客户周六到店", List.of()), "supplement"));
        String phone = jdbc.queryForObject("SELECT phone FROM fr_customer WHERE id=?", String.class, id);
        var linked = as(colleague, () -> leads.capture(colleague, new LeadService.CaptureCommand("陈先生", phone, "想了解两层的报价", "朋友介绍"), null));
        assertThat(linked.outcome()).isEqualTo(LeadService.CaptureOutcome.LINKED);

        var timeline = as(sales, () -> workflow.timeline(sales, id, 1, 20));
        assertThat(timeline.getTotal()).isEqualTo(5L);
        assertThat(timeline.getList()).extracting(RecordView::type).containsExactly("CONSULT", "SUPPLEMENT", "COMPLETE", "SAVE", "LEGACY");
        assertThat(timeline.getList().get(0).note()).isEqualTo("想了解两层的报价");
        assertThat(timeline.getList().get(0).fields()).containsEntry("source", "朋友介绍");
        assertThat(timeline.getList().get(4).note()).isEqualTo("升级前的电话沟通");
        assertThat(timeline.getList().get(4).actorUserId()).isEqualTo(Long.toString(sales.userId()));
        assertThat(as(sales, () -> workflow.timeline(sales, id, 2, 4).getList())).extracting(RecordView::type).containsExactly("LEGACY");
        assertThat(as(sales, () -> workflow.timeline(sales, id, 3, 4).getList())).isEmpty();
        assertThat(as(sales, () -> workflow.timeline(sales, id, 3, 4).getTotal())).isEqualTo(5L);
        assertThat(as(sales, () -> workflow.records(sales, id, 1, 20)).getList()).extracting(RecordView::type)
                .containsExactly("CONSULT", "COMPLETE", "SAVE");
        // 再次咨询不是负责人的跟进：最近跟进时间不变；ACTIVE客户没约定的下次跟进日期提到今天
        assertThat(as(sales, () -> workflow.get(sales, id).nextFollowOn())).isEqualTo(today());
        failure(1_110_000_000, () -> as(colleague, () -> workflow.timeline(colleague, id, 1, 20)));
    }

    @Test
    @org.springframework.transaction.annotation.Transactional
    void followSummaryByStoreAndOwnerAtScale() {
        // 每组分别为新客、逾期、未来预约、暂缓、流失。重复的流失历史不能重复计客。
        int[] groups = Boolean.getBoolean("franchise.benchmark") ? new int[]{20, 1000, 6000} : new int[]{2};
        for (int n : groups) {
            long base = PHONES.getAndAdd(10L * n);
            jdbc.update("""
                    INSERT INTO fr_customer(id,company_id,owner_user_id,team_id,name,phone,source,status,last_follow_at,next_visit_date)
                    SELECT ?+i,?,?,?,'基准客户',(?+i)::text,'到店','REGISTERED',
                           CASE WHEN i%5<>0 THEN now() END,
                           ?::date + CASE i%5 WHEN 1 THEN -1 WHEN 2 THEN 1 WHEN 3 THEN 0 WHEN 4 THEN -1 END
                    FROM generate_series(0,?::int-1) i
                    """, base, store.orgId(), sales.userId(), store.salesTeamA(), base, today(), 5 * n);
            jdbc.update("""
                    INSERT INTO fr_customer_workflow(id,tenant_id,company_id,customer_id,status)
                    SELECT ?+i,?,?,?+i,CASE i%5 WHEN 3 THEN 'PAUSED' WHEN 4 THEN 'LOST' ELSE 'ACTIVE' END
                    FROM generate_series(0,?::int-1) i WHERE i%5<>0
                    UNION ALL SELECT ?+i,?,?,?+i,'LOST' FROM generate_series(4,?::int-1,5) i
                    """, base, tenant, store.orgId(), base, 5 * n, base + 5L * n, tenant, store.orgId(), base, 5 * n);
            jdbc.execute("ANALYZE fr_customer");
            jdbc.execute("ANALYZE fr_customer_workflow");
            var expected = new CustomerService.FollowSummary(5L * n, 2L * n, 2L * n, n, 2L * n, n, n);
            checkRead(jdbc, "customer-follow-" + 5 * n, expected, () -> as(sales, () -> customers.followSummary(sales)));
            assertThat(as(boss, () -> customers.followSummary(boss))).isEqualTo(expected);
            assertThat(as(colleague, () -> customers.followSummary(colleague)).total()).isZero();
            assertThat(as(otherSales, () -> customers.followSummary(otherSales)).total()).isZero();
            jdbc.update("DELETE FROM fr_customer_workflow WHERE company_id=?", store.orgId());
            jdbc.update("DELETE FROM fr_customer WHERE company_id=?", store.orgId());
        }
    }

    @Test
    void followSummaryCountsCustomersWithTheSameRulesAsTheListFilters() {
        long planned = customer(), overdue = customer(), lost = customer(), fresh = customer();
        as(sales, () -> workflow.save(sales, planned, "INVITATION", new SaveCommand(0, today(), "", Map.of(), List.of(), today().plusDays(2)), "planned"));
        as(sales, () -> workflow.save(sales, overdue, "INVITATION", new SaveCommand(0, today(), "", Map.of(), List.of(), today()), "overdue"));
        as(sales, () -> workflow.save(sales, lost, "INVITATION", new SaveCommand(0, today(), "", Map.of(), List.of(), today()), "lost-plan"));
        as(sales, () -> workflow.status(sales, lost, new StatusCommand(1, "LOST", "PLAN", null, null), "lost"));

        var summary = as(sales, () -> customers.followSummary(sales));
        assertThat(summary.total()).isEqualTo(4);
        assertThat(summary.due()).isEqualTo(2); // 新客户，加上约定今天跟进的客户；已流失不计
        assertThat(summary.appointments()).isEqualTo(1);
        assertThat(summary.overdue()).isZero();
        assertThat(summary.following()).isEqualTo(2);
        assertThat(summary.lost()).isEqualTo(1);
        assertThat(summary.paused()).isZero();
        assertThat(as(colleague, () -> customers.followSummary(colleague)).total()).isZero();
        assertThat(as(boss, () -> customers.followSummary(boss)).total()).isEqualTo(4);
        assertThat(as(teamLead, () -> customers.followSummary(teamLead))).isEqualTo(summary);
        var otherBoss = fixture.post(otherSales.orgId(), BOSS, null);
        assertThat(as(otherBoss, () -> customers.followSummary(otherBoss)))
                .isEqualTo(new CustomerService.FollowSummary(0, 0, 0, 0, 0, 0, 0));
    }

    private void actualVisit(PostSnapshot actor,long id,LocalDate day) {
        var fields=Map.<String,Object>of("receptionist","经办业务","requirements","两层住宅","feedback","已讲解建房流程");
        var draft=as(actor,()->workflow.save(actor,id,"INTRODUCTION",new SaveCommand(0,day,"已到店",fields,List.of()),"intro-"+id));
        as(actor,()->workflow.complete(actor,id,"INTRODUCTION",draft.revision(),"arrived-"+id));
    }

    @Test
    void completingOrSupplementingOlderDraftNeverMovesNewerCustomerAppointment() {
        long id=customer();
        var old=today().plusDays(7);var current=today().plusDays(2);
        var fields=Map.<String,Object>of("receptionist","经办人","requirements","两层住宅","feedback","了解方案");
        var draft=as(sales,()->workflow.save(sales,id,"INTRODUCTION",new SaveCommand(0,today(),"暂存",fields,List.of(),old),"draft"));
        as(sales,()->customers.follow(sales,id,new CustomerService.FollowCommand("重新约定",current,"FOLLOW",today()),"rescheduled"));
        assertThat(as(sales,()->workflow.get(sales,id)).nextFollowOn()).isEqualTo(current);
        failure(409,()->as(sales,()->workflow.save(sales,id,"INTRODUCTION",
                new SaveCommand(draft.revision(),today(),"旧页面",fields,List.of(),old.plusDays(5),old.toString()),"stale-form")));
        assertThat(as(sales,()->workflow.get(sales,id)).revision()).isEqualTo(draft.revision());
        var done=as(sales,()->workflow.complete(sales,id,"INTRODUCTION",draft.revision(),"complete-old"));
        assertThat(done.nextFollowOn()).isEqualTo(current);
        assertThat(visitedIds(sales)).containsExactly(id);
        var reopened=as(sales,()->workflow.reopen(sales,id,"INTRODUCTION",new ReopenCommand(done.revision(),"补材料"),"reopen-old"));
        var edited=as(sales,()->workflow.save(sales,id,"INTRODUCTION",new SaveCommand(reopened.revision(),today(),"补资料",fields,List.of(),old),"legacy-edit"));
        assertThat(edited.nextFollowOn()).isEqualTo(current);
        var moved=as(sales,()->workflow.save(sales,id,"INTRODUCTION",new SaveCommand(edited.revision(),today(),"再次改约",fields,List.of(),old.plusDays(1)),"new-appointment"));
        assertThat(moved.nextFollowOn()).isEqualTo(old.plusDays(1));
        var explicit=as(sales,()->workflow.save(sales,id,"INTRODUCTION",
                new SaveCommand(moved.revision(),today(),"主动改回",fields,List.of(),old,moved.nextFollowOn().toString()),"explicit-change"));
        assertThat(explicit.nextFollowOn()).isEqualTo(old);
    }

    @Test
    void visitedListKeepsTheVisibilityScopeAndLeavesOutLostCustomers() {
        var page = new PageParam(); page.setPageNo(1); page.setPageSize(50);
        long visited = customer(), lost = customer(), abroad = as(otherSales, () -> capture(otherSales));
        for (long id : List.of(visited, lost)) {
            actualVisit(sales,id,today());
        }
        actualVisit(otherSales,abroad,today());
        as(sales, () -> workflow.status(sales, lost, new StatusCommand(2, "LOST", "PLAN", null, null), "lost"));
        // 到过店的客户在列；已流失的不在；同店其他业务员、别的门店看不到不是自己的客户
        assertThat(as(sales, () -> customers.page(sales, page, null, null, null, CustomerMapper.FollowFilter.VISITED).getList()))
                .extracting(CustomerDO::getId).containsExactly(visited);
        assertThat(as(colleague, () -> customers.page(colleague, page, null, null, null, CustomerMapper.FollowFilter.VISITED).getList())).isEmpty();
        assertThat(as(otherSales, () -> customers.page(otherSales, page, null, null, null, CustomerMapper.FollowFilter.VISITED).getList()))
                .extracting(CustomerDO::getId).containsExactly(abroad);
        assertThat(as(boss, () -> customers.page(boss, page, null, null, null, CustomerMapper.FollowFilter.VISITED).getList()))
                .extracting(CustomerDO::getId).containsExactly(visited);
    }

    @Test
    void visitedListRequiresCurrentCompletedReceptionAndNeverCountsUnconfirmedDrafts() {
        long id=customer();
        var blank=as(sales,()->workflow.save(sales,id,"INTRODUCTION",new SaveCommand(0,null,"",Map.of(),List.of()),"empty-introduction"));
        assertThat(blank.steps().get(1).status()).isEqualTo("DRAFT");
        assertThat(visitedIds(sales)).isEmpty();
        var dated=as(sales,()->workflow.save(sales,id,"INTRODUCTION",new SaveCommand(blank.revision(),today(),"已实际到店，资料待补",Map.of(),List.of()),"dated-introduction"));
        assertThat(dated.steps().get(1).status()).isEqualTo("DRAFT");
        assertThat(visitedIds(sales)).isEmpty();
        var fields=Map.<String,Object>of("receptionist","经办业务","requirements","两层住宅","feedback","已讲解建房流程");
        var completeDraft=as(sales,()->workflow.save(sales,id,"INTRODUCTION",new SaveCommand(dated.revision(),today(),"",fields,List.of()),"complete-introduction-draft"));
        var completed=as(sales,()->workflow.complete(sales,id,"INTRODUCTION",completeDraft.revision(),"complete-introduction"));
        assertThat(visitedIds(sales)).containsExactly(id);
        var reopened=as(sales,()->workflow.reopen(sales,id,"INTRODUCTION",new ReopenCommand(completed.revision(),"核对实际到店日期"),"reopen-introduction"));
        assertThat(visitedIds(sales)).isEmpty();
        var previousMonth=today().withDayOfMonth(1).minusDays(1);
        var corrected=as(sales,()->workflow.save(sales,id,"INTRODUCTION",new SaveCommand(reopened.revision(),previousMonth,"更正实际日期",fields,List.of()),"correct-introduction-date"));
        assertThat(visitedIds(sales)).isEmpty();
        assertThat(corrected.steps().get(1).occurredOn()).isEqualTo(previousMonth);
        assertThat(corrected.events()).extracting(RecordView::occurredOn).contains(today(),previousMonth);
        as(sales,()->workflow.save(sales,id,"INTRODUCTION",new SaveCommand(corrected.revision(),null,"原日期误填，待核对",fields,List.of()),"clear-invalid-date"));
        assertThat(visitedIds(sales)).isEmpty();
        assertThat(as(sales,()->workflow.timeline(sales,id,1,50)).getList()).extracting(RecordView::occurredOn).contains(today(),previousMonth);
    }

    @Test
    void visitedListKeepsHistoricalVisitsWithoutCountingOrdinaryFollowupsOrMissingDatesTwice() {
        long legacy=customer(),both=customer(),lastMonth=customer(),ordinary=customer(),undated=customer();
        for(long id:List.of(legacy,both))
            as(sales,()->customers.follow(sales,id,new CustomerService.FollowCommand("实际到店接待",null,"VISIT",today()),"legacy-visit-"+id));
        as(sales,()->workflow.save(sales,both,"INTRODUCTION",new SaveCommand(0,today(),"同一次接待补资料",Map.of(),List.of()),"both-visit-sources"));
        actualVisit(sales,lastMonth,today().withDayOfMonth(1).minusDays(1));
        as(sales,()->customers.follow(sales,ordinary,new CustomerService.FollowCommand("电话沟通",null,"FOLLOW",today()),"ordinary-follow"));
        jdbc.update("INSERT INTO fr_customer_follow(id,company_id,customer_id,contact_kind,note,author_user_id,author_post_id) VALUES(?,?,?,'VISIT','旧记录日期待核对',?,?)",
                com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),store.orgId(),undated,sales.userId(),sales.postId());
        assertThat(visitedIds(sales)).containsExactlyInAnyOrder(legacy,both,lastMonth);
        assertThat(visitedIds(colleague)).isEmpty();
    }

    private List<Long> visitedIds(PostSnapshot actor) {
        var page=new PageParam();page.setPageNo(1);page.setPageSize(50);
        return as(actor,()->customers.page(actor,page,null,null,null,CustomerMapper.FollowFilter.VISITED).getList())
                .stream().map(CustomerDO::getId).toList();
    }

    private long customer() { return as(sales, () -> capture(sales)); }
    private long capture(PostSnapshot post) {
        return leads.capture(post, new LeadService.CaptureCommand("陈先生", Long.toString(PHONES.incrementAndGet()), "建房咨询", "到店"), null).customerId();
    }
    private <T> T as(PostSnapshot post, Supplier<T> operation) { currentPost.use(post); return operation.get(); }
    private <T> T asSalesWorker(CountDownLatch start, Supplier<T> operation) throws InterruptedException {
        TenantContextHolder.setTenantId(tenant);
        fixedCurrentPost.use(sales);
        try {
            assertThat(start.await(5, TimeUnit.SECONDS)).isTrue();
            return operation.get();
        } finally {
            fixedCurrentPost.clear();
            TenantContextHolder.clear();
        }
    }
    private void bindTenant(long company, long tenant) {
        jdbc.update("INSERT INTO system_dept(id,name,status,deleted,tenant_id) VALUES(?,'流程测试门店',0,0,?) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id,status=0,deleted=0", company, tenant);
    }
    private long count(String table, long customer) { return jdbc.queryForObject("SELECT count(*) FROM " + table + " WHERE customer_id=?", Long.class, customer); }
    private long consultEventCount(long customerId) {
        return jdbc.queryForObject("""
                SELECT count(*) FROM fr_customer_workflow_event e
                JOIN fr_customer_workflow w ON w.id=e.workflow_id
                WHERE w.customer_id=? AND e.action='CONSULT'
                """, Long.class, customerId);
    }
    private long workflowRevision(long customerId) {
        return jdbc.queryForObject("SELECT revision FROM fr_customer_workflow WHERE customer_id=?", Long.class, customerId);
    }
    private static SaveCommand invitation(long revision) {
        return new SaveCommand(revision, today(), "已确认周末到店", Map.of("contactMethod", "微信", "invitationResult", "CONFIRMED",
                "appointmentAt", today().plusDays(1) + "T10:00"), List.of());
    }
    private static LocalDate today() { return LocalDate.now(ZoneId.of("Asia/Shanghai")); }
    private static void failure(int code, Runnable operation) {
        assertThatThrownBy(operation::run).isInstanceOfSatisfying(ServiceException.class, error -> assertThat(error.getCode()).isEqualTo(code));
    }
}
