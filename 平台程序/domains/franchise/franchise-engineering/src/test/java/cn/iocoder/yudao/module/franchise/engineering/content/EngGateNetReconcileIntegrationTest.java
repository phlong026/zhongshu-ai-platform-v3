package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.engineering.todo.EngTodoProvider;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO;
import cn.iocoder.yudao.module.franchise.sales.SaleContractService;
import cn.iocoder.yudao.module.franchise.sales.SaleRequirementService;
import cn.iocoder.yudao.module.franchise.sales.UnifiedStageAccountAdapter;
import cn.iocoder.yudao.module.franchise.sales.todo.SalesTodoProvider;
import cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageDO;
import cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageMapper;
import cn.iocoder.yudao.module.franchise.test.FranchiseFixture.Store;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoServiceImpl;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.CLOSURE_ORDER_INVALID;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.ENGINEERING_INPUT_INVALID;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.GATE_NOT_MET;
import static cn.iocoder.yudao.module.franchise.test.FranchiseAssertions.assertError;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * M09-T03（批次#35）：退款后未来资金门槛按净实收 + 门槛不足待办 + M10-T07 收款只算一次核对。
 * 真实链（真 SaleContractService.collect→BusinessReceiptPortTestStub→fr_sale_stage_receipt）：
 * 1. 收满→退款回缺→requireStartGate 拒 GATE_NOT_MET（净口径=Σ分笔−Σ已核实退款，同源
 *    UnifiedStageAccountPort）；补收恢复后放行；
 * 2. 门槛不足投影 fr-eng:gate-shortfall 待办（owner 可见/非 owner 不可见/补收后消失）；
 * 3. 单次计数结构固化：fr_sale_stage_receipt 一笔 receipt 至多归一期（uk 结构直插反证）、
 *    期次读数不串（资格/门禁/待办同源一个 port）。
 */
@Import({EngProjectService.class, EngMaterialService.class, EngPlanService.class, EngCollectionService.class, EngFollowupService.class,
        EngClosureService.class, EngExpenseService.class, EngTodoProvider.class,
        SalesTodoProvider.class, SalePaymentProjectDatesAdapter.class,
        SaleContractService.class, SaleRequirementService.class,
        cn.iocoder.yudao.module.franchise.sales.SalesAccess.class, UnifiedStageAccountAdapter.class,
        FranchiseCommands.class, CommandLogImpl.class,
        EngGateNetReconcileIntegrationTest.Config.class})
class EngGateNetReconcileIntegrationTest extends FranchisePgIntegrationTest {

    @TestConfiguration
    static class Config {

        @Bean
        cn.iocoder.yudao.module.franchise.api.AssetAccessPort assetAccessPort() {
            var port = org.mockito.Mockito.mock(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.class);
            org.mockito.Mockito.when(port.validateReference(org.mockito.ArgumentMatchers.any(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor.class),
                    org.mockito.ArgumentMatchers.eq(9001L), org.mockito.ArgumentMatchers.eq(java.util.Set.of("CONTRACT_ATTACHMENT")))).thenReturn(true);
            org.mockito.Mockito.when(port.validateReference(org.mockito.ArgumentMatchers.any(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor.class),
                    org.mockito.ArgumentMatchers.eq(9002L), org.mockito.ArgumentMatchers.eq(java.util.Set.of("ENG_SITE_PHOTO", "ENG_DRAWING", "FIN_VOUCHER")))).thenReturn(true);
            org.mockito.Mockito.when(port.validateReference(org.mockito.ArgumentMatchers.any(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor.class),
                    org.mockito.ArgumentMatchers.eq(9002L), org.mockito.ArgumentMatchers.eq(java.util.Set.of("ENG_SITE_PHOTO", "ENG_DRAWING")))).thenReturn(true);
            org.mockito.Mockito.when(port.validateReference(org.mockito.ArgumentMatchers.any(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor.class),
                    org.mockito.ArgumentMatchers.eq(9003L), org.mockito.ArgumentMatchers.eq(java.util.Set.of("ENG_SITE_PHOTO", "ENG_DRAWING", "FIN_VOUCHER")))).thenReturn(true);
            org.mockito.Mockito.when(port.validateReference(org.mockito.ArgumentMatchers.any(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor.class),
                    org.mockito.ArgumentMatchers.eq(9004L), org.mockito.ArgumentMatchers.eq(java.util.Set.of("ENG_SITE_PHOTO", "ENG_DRAWING", "FIN_VOUCHER")))).thenReturn(true);
            org.mockito.Mockito.when(port.validateReference(org.mockito.ArgumentMatchers.any(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor.class),
                    org.mockito.ArgumentMatchers.eq(9002L), org.mockito.ArgumentMatchers.eq(java.util.Set.of("ENG_SITE_PHOTO", "ENG_DRAWING", "FIN_VOUCHER", "CONTRACT_ATTACHMENT")))).thenReturn(true);
            org.mockito.Mockito.when(port.isOwnAcceptedUpload(org.mockito.ArgumentMatchers.any(),
                    org.mockito.ArgumentMatchers.eq(9002L), org.mockito.ArgumentMatchers.eq("FIN_VOUCHER"))).thenReturn(true);
            org.mockito.Mockito.when(port.isOwnAcceptedUpload(org.mockito.ArgumentMatchers.any(),
                    org.mockito.ArgumentMatchers.eq(9003L), org.mockito.ArgumentMatchers.eq("FIN_VOUCHER"))).thenReturn(true);
            org.mockito.Mockito.when(port.isOwnAcceptedUpload(org.mockito.ArgumentMatchers.any(),
                    org.mockito.ArgumentMatchers.eq(9004L), org.mockito.ArgumentMatchers.eq("FIN_VOUCHER"))).thenReturn(true);
            org.mockito.Mockito.when(port.validateReference(org.mockito.ArgumentMatchers.any(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor.class),
                    org.mockito.ArgumentMatchers.eq(9002L), org.mockito.ArgumentMatchers.eq(java.util.Set.of("ENG_DRAWING", "ENG_SITE_PHOTO", "CONTRACT_ATTACHMENT")))).thenReturn(true);
            return port;
        }

        @Bean cn.iocoder.yudao.module.franchise.api.AssetEvidenceQueryPort evidence() {
            return (tenant, ids, types) -> ids.contains(9001L) && types.contains("CONTRACT_ATTACHMENT")
                    ? java.util.Map.of(9001L, tenant) : java.util.Map.of();
        }

        @Bean
        cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort storeServiceAccountPort() {
            return orgId -> orgId;
        }

        @Bean
        cn.iocoder.yudao.module.franchise.api.DesignServicePort designServicePort() {
            return untouchedStub(cn.iocoder.yudao.module.franchise.api.DesignServicePort.class);
        }

        /** SalesAccess 客户组织校验桩：客户存在且同组织即过 */
        @Bean
        cn.iocoder.yudao.module.franchise.api.CustomerSchemePort customerSchemePort(JdbcTemplate jdbc) {
            return new cn.iocoder.yudao.module.franchise.api.CustomerSchemePort() {
                @Override
                public void requireAccessible(PostSnapshot post, long customerId) {
                    Integer count = jdbc.queryForObject(
                            "SELECT COUNT(*) FROM fr_customer WHERE id = ? AND company_id = ?",
                            Integer.class, customerId, post.orgId());
                    if (count == null || count == 0) {
                        throw new ServiceException(
                                cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.REFERENCE_INVALID);
                    }
                }

                @Override
                public SchemeSaved saveScheme(PostSnapshot post, long customerId, SchemeSave command) {
                    throw new UnsupportedOperationException("本测试不触达方案回写");
                }

                @Override
                public void requireWritable(PostSnapshot post, long customerId) {
                    requireAccessible(post, customerId);
                }

                @Override
                public java.util.List<Long> listDesignProjectIds(PostSnapshot post, long customerId) {
                    return java.util.List.of();
                }

                @Override
                public CustomerBrief getCustomerBrief(PostSnapshot post, long customerId) {
                    return new CustomerBrief(customerId, "陈先生", "");
                }

                @Override
                public SchemeSnapshot getSchemeSnapshot(PostSnapshot post, long schemeId) {
                    return null;
                }

                @Override
                public SchemeSnapshot promoteToFormal(PostSnapshot post, long schemeId, String idempotencyKey) {
                    throw new UnsupportedOperationException("本测试不触达方案升级");
                }
            };
        }

        /** 统一合同三期查询桩：本测试合同经冻结列解析，不触达回退查询 */
        @Bean
        cn.iocoder.yudao.module.franchise.api.SaleContractQueryPort saleContractQueryPort() {
            return new cn.iocoder.yudao.module.franchise.api.SaleContractQueryPort() {
                @Override
                public Long findActiveSignedId(PostSnapshot post, long customerId) {
                    return null; // 冻结列优先；回退桩恒 null（解析失败=门禁读数 0，用例不触达）
                }

                @Override
                public StageAmounts findStageAmounts(PostSnapshot post, long customerId) {
                    return null;
                }
            };
        }

        @Bean
        cn.iocoder.yudao.module.franchise.api.BusinessReceiptPort businessReceiptPort(JdbcTemplate jdbc) {
            return new cn.iocoder.yudao.module.franchise.test.BusinessReceiptPortTestStub(jdbc);
        }

        @Bean
        cn.iocoder.yudao.module.franchise.api.EngineeringLedgerQueryPort engineeringLedgerQueryPort() {
            return org.mockito.Mockito.mock(cn.iocoder.yudao.module.franchise.api.EngineeringLedgerQueryPort.class);
        }

        @SuppressWarnings("unchecked")
        private static <T> T untouchedStub(Class<T> type) {
            return (T) java.lang.reflect.Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[]{type},
                    (proxy, method, args) -> {
                        throw new UnsupportedOperationException("本测试不触达 " + type.getSimpleName() + "." + method.getName());
                    });
        }
    }

    private static final AtomicLong IDS = new AtomicLong(960_000_000_000L + System.nanoTime() % 90_000_000L);
    private static final String SIGN_AFTER = "SIGN_AFTER";

    @Resource
    private EngPlanService planService;
    @Resource private EngProjectService projectService;
    @Resource
    private EngCollectionService collectionService;
    @Resource
    private EngTodoProvider todoProvider;
    @jakarta.annotation.Resource private org.mybatis.spring.SqlSessionTemplate testSqlSession;
    @Resource private SalesTodoProvider salesTodoProvider;
    @Resource
    private SaleContractService contracts;
    @Resource
    private SalePaymentStageMapper stageRows;
    @Resource
    private UnifiedStageAccountPort unifiedStages;
    @Resource
    private JdbcTemplate jdbc;
    @Resource private EngFollowupService followupService;
    @Resource private EngClosureService closureService;
    @Resource private org.springframework.transaction.PlatformTransactionManager transactions;

    private Store store;
    private PostSnapshot engineer;
    private PostSnapshot finance;
    private long projectId;
    private long customerId;
    private long signStageId;

    @BeforeEach
    void setUpProjectWithRealContract() {
        store = fixture.store();
        jdbc.update("INSERT INTO system_dept(id,name,status,deleted,tenant_id) VALUES(?,'工程合同测试',0,0,?) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id", store.orgId(), store.orgId());
        TenantContextHolder.setTenantId(store.orgId());
        engineer = fixture.post(store.orgId(), "engineer", store.engineeringTeam());
        finance = fixture.post(engineer.orgId(), "finance", null);
        seedProjectWithSignedPlan(null);
    }

    private void seedProjectWithSignedPlan(java.util.List<cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input> installments) {
        seedProjectWithSignedPlan(installments, LocalDate.now());
    }

    private void seedProjectWithSignedPlan(java.util.List<cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input> installments,
                                           LocalDate signedOn) {
        customerId = IDS.incrementAndGet();
        jdbc.update("INSERT INTO fr_customer (id, company_id, owner_user_id, name, phone, source, status, create_time, update_time) "
                        + "VALUES (?, ?, ?, '陈先生', ?, '视频号咨询', 'REGISTERED', now(), now())",
                customerId, store.orgId(), engineer.userId(), String.valueOf(IDS.incrementAndGet()));
        SaleContractDO created = as(engineer, () -> contracts.create(engineer,
                new SaleContractService.ContractCommand(customerId, 68_000_000L, 40_000_000L, 18_000_000L,
                        10_000_000L, null, null, null, installments),
                idem()));
        as(engineer, () -> contracts.sign(engineer, created.getId(),
                new SaleContractService.SignCommand(signedOn, 9001L),
                revisionOf(created.getId()), idem()));
        if (installments==null) signStageId = stageRowOf(created.getId(), SIGN_AFTER);
        // 工程项目：挂同一客户 + 冻结统一合同 id；约定行（term）SIGN_AFTER 40 万
        projectId = IDS.incrementAndGet();
        jdbc.update("INSERT INTO fr_eng_project (id, company_id, customer_id, customer_name, name, status, "
                        + "manager_user_id, assigned_engineer_user_id, sale_contract_id, source_commission_id, source_type, "
                        + "revision, author_user_id, create_time, update_time) "
                        + "VALUES (?, ?, ?, '陈先生', ?, 'PENDING_START', ?, ?, ?, ?, 'HANDOVER', "
                        + "1, ?, now(), now())",
                projectId, store.orgId(), customerId, "陈先生 · 乡墅" + customerId, engineer.userId(), engineer.userId(),
                created.getId(), IDS.incrementAndGet(), engineer.userId());
        jdbc.update("INSERT INTO fr_eng_closure (id, company_id, project_id, create_time) "
                + "VALUES (?, ?, ?, now())", IDS.incrementAndGet(), store.orgId(), projectId);
        jdbc.update("INSERT INTO fr_eng_collection_term (id, company_id, project_id, stage, amount_cents) "
                + "VALUES (?, ?, ?, ?, 40000000)", IDS.incrementAndGet(), store.orgId(), projectId, SIGN_AFTER);
    }

    @AfterEach void clearTenant() { TenantContextHolder.clear(); }

    @Test
    void signedPlanWithoutNodeReferencesGetsEssentialTemplateAndReceiveKeepsItsExistingPlan() {
        var received = receiveUnbuiltContract(java.util.List.of(
                installment("开工款", 40_000_000L, "BEFORE_START"), installment("交付后款", 28_000_000L, "ON_FINISH")));
        var original = jdbc.queryForList("SELECT id,node_index,name,milestone,status FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index", received.project());
        assertThat(original).hasSize(12).allMatch(row -> "PENDING".equals(row.get("status")));
        assertThat(original.stream().map(row -> row.get("name")).toList()).doesNotContain("开工准备", "施工准备");
        assertThat(original.stream().map(row -> ((Number)row.get("node_index")).intValue()).toList())
                .containsExactly(1,4,5,6,7,8,9,10,11,12,13,14);
        var inputs = original.stream().map(row -> new EngPlanService.NodeInput(((Number)row.get("node_index")).intValue(),
                (String)row.get("name"), "START".equals(row.get("milestone")) ? LocalDate.now() : null,
                "START".equals(row.get("milestone")) ? LocalDate.now() : null)).toList();
        as(engineer, () -> planService.savePlan(engineer, received.project(), inputs, idem()));
        var saved = as(engineer, () -> planService.planView(engineer, received.project()));
        var history = as(engineer, () -> planService.history(engineer, received.project()));
        long again = as(engineer, () -> projectService.receiveFromHandover(engineer, received.commission(), received.customer(),
                received.name(), "武汉", "13900008158", new BigDecimal("100"), 2, engineer.userId(), "V1", "", java.util.List.of(),
                received.contract(), "V1"));
        assertThat(again).isEqualTo(received.project());
        assertThat(as(engineer, () -> planService.planView(engineer, again))).isEqualTo(saved);
        assertThat(as(engineer, () -> planService.history(engineer, again))).isEqualTo(history);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_plan_node WHERE project_id=? AND status='DONE'", Integer.class, again)).isZero();
        assertThat(jdbc.queryForObject("SELECT actual_start_at FROM fr_eng_project WHERE id=?", LocalDate.class, again)).isNull();
    }

    @Test
    void namedMilestonesKeepEssentialTemplateAndActualStartDoesNotBlockItsOwnOpening() {
        var received=receiveUnbuiltContract(java.util.List.of(
                installment("合同签约",40_000_000L,"ON_SIGN"), installment("工程开工",10_000_000L,"ON_START"),
                installment("主体封顶",10_000_000L,"ON_TOPPING"), installment("整房交付",8_000_000L,"ON_FINISH")));
        long project=received.project(), contract=received.contract();
        var today=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_plan_node WHERE project_id=?",Integer.class,project)).isEqualTo(12);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_plan_node WHERE project_id=? AND milestone='TOPPING'",Integer.class,project)).isEqualTo(1);
        jdbc.update("UPDATE fr_eng_project SET payment_plan_version=1 WHERE id=?",project);
        var balances=as(engineer,()->unifiedStages.stageBalances(engineer,contract));
        var signing=balances.stream().filter(b->"ON_SIGN".equals(b.trigger())).findFirst().orElseThrow();
        var start=balances.stream().filter(b->"ON_START".equals(b.trigger())).findFirst().orElseThrow();
        var roof=balances.stream().filter(b->"ON_TOPPING".equals(b.trigger())).findFirst().orElseThrow();
        var terms=java.util.List.of(
                new cn.iocoder.yudao.module.franchise.api.SalePaymentProjectDatesPort.Term(start.stageId(),start.stage(),start.trigger(),null,null,1,false),
                new cn.iocoder.yudao.module.franchise.api.SalePaymentProjectDatesPort.Term(roof.stageId(),roof.stage(),roof.trigger(),null,null,1,false));
        assertThat(projectDates.dueDates(store.orgId(),contract,terms,today)).isEmpty();
        assertError(()->asRun(engineer,()->planService.requireStartGate(engineer,project)),GATE_NOT_MET);
        as(finance,()->contracts.collect(finance,signing.stageId(),
                new SaleContractService.CollectCommand(signing.expectedCents(),"bank",txn(),today),idem()));
        asRun(engineer,()->planService.requireStartGate(engineer,project));
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=?,status='IN_PROGRESS' WHERE id=?",today,project);
        assertThat(projectDates.dueDates(store.orgId(),contract,terms,today)).containsOnlyKeys(start.stageId()).containsEntry(start.stageId(),today);
        jdbc.update("UPDATE fr_eng_plan_node SET status='DONE',completed_at=? WHERE project_id=? AND milestone='TOPPING'",today,project);
        assertThat(projectDates.dueDates(store.orgId(),contract,terms,today)).containsEntry(start.stageId(),today).containsEntry(roof.stageId(),today);
    }

    @Test
    void alreadySignedUnbuiltContractWithNodePaymentsKeepsOriginalNodeMeanings() {
        var received = receiveUnbuiltContract(java.util.List.of(
                new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null,"准备完成款",20_000_000L,null,null,"NODE_COMPLETED",2),
                new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null,"封顶款",48_000_000L,null,null,"NODE_COMPLETED",8)));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_plan_node WHERE project_id=?", Integer.class, received.project())).isEqualTo(14);
        assertThat(jdbc.queryForObject("SELECT name FROM fr_eng_plan_node WHERE project_id=? AND node_index=2", String.class, received.project())).isEqualTo("开工准备");
        assertThat(jdbc.queryForObject("SELECT name FROM fr_eng_plan_node WHERE project_id=? AND node_index=3", String.class, received.project())).isEqualTo("施工准备");
        assertThat(jdbc.queryForObject("SELECT milestone FROM fr_eng_plan_node WHERE project_id=? AND node_index=8", String.class, received.project())).isEqualTo("TOPPING");
        assertThat(jdbc.queryForList("SELECT trigger_node_index FROM fr_sale_payment_stage WHERE contract_id=? AND NOT deleted ORDER BY sequence", Integer.class, received.contract()))
                .containsExactly(2, 8);
    }

    @Test
    void legacyContractsAndExistingUnlinkedArchivesKeepTheOriginalTemplate() {
        var legacy = receiveUnbuiltContract(null);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_plan_node WHERE project_id=?", Integer.class, legacy.project())).isEqualTo(14);
        var nodes = jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index", legacy.project());
        var versions = jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version", legacy.project());
        // A historical unlinked archive already has its plan; it must not use the new-project entry to rebuild it.
        jdbc.update("UPDATE fr_eng_project SET customer_id=NULL,sale_contract_id=NULL WHERE id=?", legacy.project());
        long unknown = as(engineer, () -> projectService.receiveFromHandover(engineer, legacy.commission(), null,
                legacy.name(), "武汉", "13900008158", new BigDecimal("100"), 2, engineer.userId(), "V1", "", java.util.List.of(), null, "V1"));
        assertThat(unknown).isEqualTo(legacy.project());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_plan_node WHERE project_id=?", Integer.class, unknown)).isEqualTo(14);
        assertThat(jdbc.queryForObject("SELECT name FROM fr_eng_plan_node WHERE project_id=? AND node_index=2", String.class, unknown)).isEqualTo("开工准备");
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index", unknown)).isEqualTo(nodes);
        assertThat(jdbc.queryForList("SELECT * FROM fr_eng_plan_version WHERE project_id=? ORDER BY version", unknown)).isEqualTo(versions);
    }

    private record ReceivedTemplate(long project, long customer, long contract, long commission, String name) { }

    private ReceivedTemplate receiveUnbuiltContract(java.util.List<cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input> installments) {
        long customer = IDS.incrementAndGet(), commission = IDS.incrementAndGet();
        String name = "模板核对客户" + customer;
        jdbc.update("INSERT INTO fr_customer(id,company_id,owner_user_id,name,phone,source,status,create_time,update_time) VALUES(?,?,?,?,?,'视频号咨询','REGISTERED',now(),now())",
                customer, store.orgId(), engineer.userId(), name, String.valueOf(customer));
        var contract = as(engineer, () -> contracts.create(engineer, new SaleContractService.ContractCommand(customer,
                68_000_000L, 40_000_000L, 18_000_000L, 10_000_000L, null, null, null, installments), idem()));
        as(engineer, () -> contracts.sign(engineer, contract.getId(), new SaleContractService.SignCommand(LocalDate.now(), 9001L),
                revisionOf(contract.getId()), idem()));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE sale_contract_id=?", Integer.class, contract.getId())).isZero();
        var payment = jdbc.queryForList("SELECT id,trigger_type,trigger_node_index,plan_version,amount_cents FROM fr_sale_payment_stage WHERE contract_id=? ORDER BY sequence", contract.getId());
        long project = as(engineer, () -> projectService.receiveFromHandover(engineer, commission, customer, name, "武汉",
                "13900008158", new BigDecimal("100"), 2, engineer.userId(), "V1", "", java.util.List.of(), contract.getId(), "V1"));
        assertThat(jdbc.queryForList("SELECT id,trigger_type,trigger_node_index,plan_version,amount_cents FROM fr_sale_payment_stage WHERE contract_id=? ORDER BY sequence", contract.getId()))
                .isEqualTo(payment);
        return new ReceivedTemplate(project, customer, contract.getId(), commission, name);
    }

    @Test
    void engineeringResubmissionSupersedesOnlyTheExactReturnedDeclarationAndNeverRegistersCash() {
        LocalDate date=LocalDate.now().minusDays(1);
        var a=new EngCollectionService.CollectCommand(SIGN_AFTER,new BigDecimal("200"),null,date,9002L,signStageId,1L,"cash");
        var b=new EngCollectionService.CollectCommand(SIGN_AFTER,new BigDecimal("200"),null,date,9003L,signStageId,1L,"cash");
        long first=((Number)as(engineer,()->collectionService.register(engineer,projectId,a,idem())).get("declarationId")).longValue();
        long second=((Number)as(engineer,()->collectionService.register(engineer,projectId,b,idem())).get("declarationId")).longValue();
        asRun(finance,()->contracts.returnDeclaration(finance,first,"原单一补凭据",idem()));
        asRun(finance,()->contracts.returnDeclaration(finance,second,"原单二补凭据",idem()));
        assertThat(as(engineer,()->collectionService.declarations(engineer,projectId)))
                .allSatisfy(row->assertThat(row).containsEntry("status","RETURNED").containsEntry("canResubmit",true));
        long newOrdinary=((Number)as(engineer,()->collectionService.register(engineer,projectId,a,idem()))
                .get("declarationId")).longValue();
        assertThat(jdbc.queryForObject("SELECT status FROM fr_sale_collection_declaration WHERE id=?",String.class,first))
                .isEqualTo("RETURNED");
        asRun(finance,()->contracts.returnDeclaration(finance,newOrdinary,"新申报独立退回",idem()));
        var wrongVersion=new EngCollectionService.CollectCommand(SIGN_AFTER,a.amount(),null,date,9002L,signStageId,2L,"cash");
        assertThatThrownBy(()->as(engineer,()->collectionService.resubmit(engineer,projectId,first,wrongVersion,idem())))
                .isInstanceOf(ServiceException.class);
        String key=idem();
        var result=as(engineer,()->collectionService.resubmit(engineer,projectId,first,a,key));
        long replacement=((Number)result.get("declarationId")).longValue();
        assertThat(result).containsEntry("replacementDeclarationId",Long.toString(first)).containsEntry("receiptId",0);
        assertThat(replacement).isNotIn(first,second,newOrdinary);
        assertThat(as(engineer,()->collectionService.resubmit(engineer,projectId,first,a,key)))
                .containsEntry("declarationId",replacement).containsEntry("replayed",true);
        assertThatThrownBy(()->as(engineer,()->collectionService.resubmit(engineer,projectId,second,a,key)))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(engineer,()->collectionService.resubmit(engineer,projectId,first,a,idem())))
                .isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForList("SELECT status FROM fr_sale_collection_declaration WHERE id IN (?,?,?) ORDER BY id",
                String.class,first,second,newOrdinary)).containsExactlyInAnyOrder("SUPERSEDED","RETURNED","RETURNED");
        assertThat(jdbc.queryForMap("SELECT status,receipt_id FROM fr_sale_collection_declaration WHERE id=?",replacement))
                .containsEntry("status","PENDING").containsEntry("receipt_id",null);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE company_id=? AND stage_id=?",
                Long.class,store.orgId(),signStageId)).isZero();
        as(finance,()->contracts.confirmDeclaration(finance,replacement,new SaleContractService.DeclarationConfirmation("现金","cash"),idem()));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE company_id=? AND stage_id=?",
                Long.class,store.orgId(),signStageId)).isOne();
    }

    @Test
    void receiptCorrectionsProjectCurrentFactsWithoutChangingOriginalEngineeringInputs() {
        LocalDate originalDate = LocalDate.now().minusDays(3), correctedDate = originalDate.plusDays(1);
        String directKey = idem(), declarationKey = idem();
        var directCommand = new EngCollectionService.CollectCommand(SIGN_AFTER, new BigDecimal("100"), txn(), originalDate, 9002L);
        var direct = as(finance, () -> collectionService.register(finance, projectId, directCommand, directKey));
        long directReceipt = ((Number) direct.get("receiptId")).longValue();
        var declarationCommand = new EngCollectionService.CollectCommand(SIGN_AFTER, new BigDecimal("200"), txn(),
                originalDate, 9002L, signStageId, 1L);
        var declaration = as(engineer, () -> collectionService.register(engineer, projectId, declarationCommand, declarationKey));
        long declarationId = ((Number) declaration.get("declarationId")).longValue();
        assertThat(as(engineer, () -> collectionService.declarations(engineer, projectId))).singleElement().satisfies(row ->
                assertThat(row).containsEntry("status", "PENDING").containsEntry("amountCents", 20000L)
                        .containsEntry("receivedDate", originalDate.toString()).containsEntry("stage", SIGN_AFTER));
        var confirmed = as(finance, () -> contracts.confirmDeclaration(finance, declarationId,
                new SaleContractService.DeclarationConfirmation("实际收款账户", "bank"), idem()));
        long declaredReceipt = ((Number) confirmed.get("receiptId")).longValue();
        var originalCollection = jdbc.queryForMap("SELECT * FROM fr_eng_collection WHERE id=?", direct.get("collectionId"));
        var originalDeclaration = jdbc.queryForMap("SELECT * FROM fr_sale_collection_declaration WHERE id=?", declarationId);
        long contract = jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?", Long.class, projectId);
        long correctedStage = stageRowOf(contract, "BASE_DONE");
        // The correction command changes only these financial facts. The engineering snapshots remain evidence.
        for (var correction : Map.of(directReceipt, 12000L, declaredReceipt, 25000L).entrySet()) {
            jdbc.update("UPDATE fr_fin_receipt SET amount_cents=?,received_date=?,revision_version=revision_version+1 WHERE id=?",
                    correction.getValue(), correctedDate, correction.getKey());
            jdbc.update("UPDATE fr_sale_stage_receipt SET amount_cents=?,stage_id=? WHERE receipt_id=?",
                    correction.getValue(), correctedStage, correction.getKey());
        }

        assertThat(as(engineer, () -> collectionService.list(engineer, projectId))).singleElement().satisfies(row ->
                assertThat(row).containsEntry("amountCents", 12000L).containsEntry("stage", "BASE_DONE")
                        .containsEntry("occurredAt", correctedDate).containsEntry("originalAmountCents", 10000L)
                        .containsEntry("originalStage", SIGN_AFTER).containsEntry("originalOccurredAt", originalDate));
        assertThat(as(engineer, () -> collectionService.declarations(engineer, projectId))).singleElement().satisfies(row ->
                assertThat(row).containsEntry("amountCents", 25000L).containsEntry("stage", "BASE_DONE")
                        .containsEntry("receivedDate", correctedDate.toString()).containsEntry("originalAmountCents", 20000L)
                        .containsEntry("originalStage", SIGN_AFTER).containsEntry("originalReceivedDate", originalDate.toString()));
        assertThat(as(engineer, () -> collectionService.summary(engineer, projectId)))
                .anySatisfy(row -> assertThat(row).containsEntry("stage", "BASE_DONE").containsEntry("confirmedCents", 37000L));
        assertThat(as(finance, () -> collectionService.register(finance, projectId, directCommand, directKey)))
                .containsEntry("collectionId", direct.get("collectionId")).containsEntry("replayed", true);
        assertThat(as(engineer, () -> collectionService.register(engineer, projectId, declarationCommand, declarationKey)))
                .containsEntry("declarationId", declarationId).containsEntry("replayed", true);
        assertThat(jdbc.queryForMap("SELECT * FROM fr_eng_collection WHERE id=?", direct.get("collectionId"))).isEqualTo(originalCollection);
        assertThat(jdbc.queryForMap("SELECT * FROM fr_sale_collection_declaration WHERE id=?", declarationId)).isEqualTo(originalDeclaration);
    }

    @Test
    void cashCollectionsCanBeRegisteredAndDeclaredWithoutBankTransactionNumbers() {
        LocalDate receivedDate = LocalDate.now().minusDays(1);
        var missingMethod = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("100.00"), null, receivedDate, 9002L,
                null, null, null);
        assertThatThrownBy(() -> as(finance, () ->
                collectionService.register(finance, projectId, missingMethod, idem())))
                .isInstanceOf(ServiceException.class);

        var directCommand = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("100.00"), null, receivedDate, 9002L,
                null, null, "cash");
        var direct = as(finance, () -> collectionService.register(finance, projectId, directCommand, idem()));
        assertThat(jdbc.queryForObject("SELECT transaction_no FROM fr_eng_collection WHERE id=?",
                String.class, direct.get("collectionId"))).isNull();
        assertThat(jdbc.queryForObject("SELECT method FROM fr_fin_receipt WHERE id=?",
                String.class, direct.get("receiptId"))).isEqualTo("cash");

        var declarationCommand = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("200.00"), null, receivedDate, 9003L,
                signStageId, 1L, "cash");
        var declaration = as(engineer, () -> collectionService.register(engineer, projectId, declarationCommand, idem()));
        long declarationId = ((Number) declaration.get("declarationId")).longValue();
        assertThat(jdbc.queryForMap("SELECT method,transaction_no FROM fr_sale_collection_declaration WHERE id=?",
                declarationId)).containsEntry("method", "cash").containsEntry("transaction_no", null);

        var confirmed = as(finance, () -> contracts.confirmDeclaration(finance, declarationId,
                new SaleContractService.DeclarationConfirmation("现金收款", "cash"), idem()));
        long receiptId = ((Number) confirmed.get("receiptId")).longValue();
        assertThat(jdbc.queryForObject("SELECT method FROM fr_fin_receipt WHERE id=?",
                String.class, receiptId)).isEqualTo("cash");
        assertThat(as(finance, () -> collectionService.summary(finance, projectId)))
                .anySatisfy(row -> assertThat(row).containsEntry("confirmedCents", 30000L));
    }

    @Test
    void collectionRegistrationRejectsSameKeyWhenProjectDateOrEvidenceChanges() {
        String key = idem();
        String transactionNo = txn();
        LocalDate occurredAt = LocalDate.now().minusDays(1);
        var command = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("100.00"), transactionNo, occurredAt, 9002L);

        var first = as(finance, () -> collectionService.register(finance, projectId, command, key));
        var replay = as(finance, () -> collectionService.register(finance, projectId, command, key));
        assertThat(replay.get("replayed")).isEqualTo(true);
        assertThat(replay.get("collectionId")).isEqualTo(first.get("collectionId"));
        assertThat(replay.get("receiptId")).isEqualTo(first.get("receiptId"));

        var changedDate = new EngCollectionService.CollectCommand(
                SIGN_AFTER, command.amount(), transactionNo, occurredAt.plusDays(1), 9002L);
        assertThatThrownBy(() -> as(finance,
                () -> collectionService.register(finance, projectId, changedDate, key)))
                .isInstanceOf(ServiceException.class);

        var changedEvidence = new EngCollectionService.CollectCommand(
                SIGN_AFTER, command.amount(), transactionNo, occurredAt, 9003L);
        assertThatThrownBy(() -> as(finance,
                () -> collectionService.register(finance, projectId, changedEvidence, key)))
                .isInstanceOf(ServiceException.class);

        // Same actor and command shape on another project must never replay the first project's collection.
        long anotherProjectId = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_project (id, company_id, customer_id, customer_name, name, status,
                    manager_user_id, assigned_engineer_user_id, sale_contract_id, source_commission_id,
                    source_type, revision, author_user_id, create_time, update_time)
                SELECT ?, company_id, customer_id, customer_name, '同合同第二工程', status,
                    manager_user_id, assigned_engineer_user_id, sale_contract_id, ?, source_type,
                    1, author_user_id, now(), now()
                FROM fr_eng_project WHERE id=?
                """, anotherProjectId, IDS.incrementAndGet(), projectId);
        jdbc.update("INSERT INTO fr_eng_closure (id, company_id, project_id, create_time) VALUES (?, ?, ?, now())",
                IDS.incrementAndGet(), store.orgId(), anotherProjectId);
        assertThatThrownBy(() -> as(finance,
                () -> collectionService.register(finance, anotherProjectId, command, key)))
                .isInstanceOf(ServiceException.class);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_collection WHERE project_id=?",
                Long.class, projectId)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_collection WHERE project_id=?",
                Long.class, anotherProjectId)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE stage_id=?",
                Long.class, signStageId)).isEqualTo(1L);
    }

    @Test
    void overlappingIdenticalCollectionsReturnTheOriginalReceipt() throws Exception {
        String key = idem();
        var cmd = new EngCollectionService.CollectCommand(SIGN_AFTER, new java.math.BigDecimal("100.00"), txn(), null, 9002L);
        var tx = new org.springframework.transaction.support.TransactionTemplate(transactions);
        var pool = java.util.concurrent.Executors.newSingleThreadExecutor();
        var waiter = new java.util.concurrent.atomic.AtomicInteger();
        try {
            var second = tx.execute(status -> {
                int firstPid = jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class);
                var first = as(finance, () -> collectionService.register(finance, projectId, cmd, key));
                var pending = pool.submit(() -> {
                    TenantContextHolder.setTenantId(store.orgId());
                    try {
                        return tx.execute(other -> {
                            waiter.set(jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                            var replay = as(finance, () -> collectionService.register(finance, projectId, cmd, key));
                            assertThat(replay.get("receiptId")).isEqualTo(first.get("receiptId"));
                            return replay.get("replayed");
                        });
                    } finally { TenantContextHolder.clear(); }
                });
                org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(8)).until(() ->
                        waiter.get() != 0 && Boolean.TRUE.equals(jdbc.queryForObject(
                                "SELECT ? = ANY(pg_blocking_pids(?))", Boolean.class, firstPid, waiter.get())));
                return pending;
            });
            assertThat(second.get(10, java.util.concurrent.TimeUnit.SECONDS)).isEqualTo(true);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM fr_eng_collection WHERE project_id=?", Integer.class, projectId)).isOne();
        } finally { pool.shutdownNow(); }
    }

    @Test
    void collectionWithoutDateReplaysAfterTheBusinessDayChanges() {
        String key = idem();
        String transactionNo = txn();
        var zone = java.time.ZoneId.of("Asia/Shanghai");
        LocalDate yesterday = LocalDate.now(zone).minusDays(1);
        var firstClock = java.time.Clock.fixed(yesterday.atTime(23, 55).atZone(zone).toInstant(), java.time.ZoneOffset.UTC);
        var retryClock = java.time.Clock.fixed(yesterday.plusDays(1).atTime(0, 5).atZone(zone).toInstant(), java.time.ZoneOffset.UTC);
        var command = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("100.00"), transactionNo, null, 9002L);
        Map<String, Object> first;
        Map<String, Object> replay;
        try (var clock = org.mockito.Mockito.mockStatic(java.time.Clock.class, org.mockito.Mockito.CALLS_REAL_METHODS)) {
            clock.when(java.time.Clock::systemUTC).thenReturn(firstClock);
            first = as(finance, () -> collectionService.register(finance, projectId, command, key));
            clock.when(java.time.Clock::systemUTC).thenReturn(retryClock);
            replay = as(finance, () -> collectionService.register(finance, projectId, command, key));
        }
        assertThat(replay.get("replayed")).isEqualTo(true);
        assertThat(replay.get("collectionId")).isEqualTo(first.get("collectionId"));
        assertThat(replay.get("receiptId")).isEqualTo(first.get("receiptId"));
        assertThat(jdbc.queryForObject("SELECT CAST(occurred_at AS text) FROM fr_eng_collection WHERE id=?",
                String.class, first.get("collectionId"))).isEqualTo(yesterday.toString());
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE stage_id=?",
                Long.class, signStageId)).isEqualTo(1L);
    }

    @Test
    void collectionWithoutDateReplaysAPreviousVersionFingerprintUsingTheRecordedDay() {
        String key = idem();
        String transactionNo = txn();
        LocalDate yesterday = LocalDate.now().minusDays(1);
        var dated = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("100.00"), transactionNo, yesterday, 9002L);
        var first = as(finance, () -> collectionService.register(finance, projectId, dated, key));
        var old = new java.util.LinkedHashMap<String, Object>();
        old.put("projectId", projectId);
        old.put("stage", SIGN_AFTER);
        old.put("amountCents", 10_000L);
        old.put("transactionNo", transactionNo);
        old.put("occurredAt", yesterday.toString());
        old.put("fileAssetId", 9002L);
        String payload = cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(old);
        jdbc.update("UPDATE pf_command_event SET occurred_at=?,payload=?,payload_hash=? "
                        + "WHERE aggregate_id=? AND command='eng-collect'",
                yesterday.atTime(12, 0).atZone(java.time.ZoneId.systemDefault()).toOffsetDateTime(),
                payload, cn.hutool.crypto.digest.DigestUtil.sha256Hex(payload), first.get("collectionId"));
        var original = new EngCollectionService.CollectCommand(
                SIGN_AFTER, dated.amount(), transactionNo, null, 9002L);
        var replay = as(finance, () -> collectionService.register(finance, projectId, original, key));

        assertThat(replay.get("replayed")).isEqualTo(true);
        assertThat(replay.get("collectionId")).isEqualTo(first.get("collectionId"));
        assertThat(replay.get("receiptId")).isEqualTo(first.get("receiptId"));
        assertThatThrownBy(() -> as(finance, () -> collectionService.register(finance, projectId,
                new EngCollectionService.CollectCommand(
                        SIGN_AFTER, dated.amount(), transactionNo, yesterday.plusDays(1), 9002L), key)))
                .isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE stage_id=?",
                Long.class, signStageId)).isEqualTo(1L);
    }

    @Test
    void existingMiniProgramBankRequestCanOmitMethodWithoutRelaxingOtherValidation() {
        var controller = new cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngCollectionController();
        var currentPost = org.mockito.Mockito.mock(cn.iocoder.yudao.module.platform.authz.CurrentPost.class);
        org.mockito.Mockito.when(currentPost.require()).thenReturn(finance);
        org.springframework.test.util.ReflectionTestUtils.setField(controller, "currentPost", currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(controller, "collections", collectionService);
        var body = Map.<String,Object>of("stage", SIGN_AFTER, "amount", "100.00", "transactionNo", txn(),
                "occurredAt", LocalDate.now().minusDays(1).toString(), "fileAssetId", 9002L);
        var blankMethod = new java.util.LinkedHashMap<String,Object>(body);
        blankMethod.put("method", "");
        assertThatThrownBy(() -> as(finance, () -> controller.register(projectId, blankMethod, idem())))
                .isInstanceOf(ServiceException.class);
        var noTransaction = new java.util.LinkedHashMap<String,Object>(body);
        noTransaction.remove("transactionNo");
        assertThatThrownBy(() -> as(finance, () -> controller.register(projectId, noTransaction, idem())))
                .isInstanceOf(ServiceException.class);

        var saved = as(finance, () -> controller.register(projectId, body, idem())).getData();
        assertThat(jdbc.queryForObject("SELECT method FROM fr_fin_receipt WHERE id=?",
                String.class, saved.get("receiptId"))).isEqualTo("bank");
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {true, false})
    void collectionReplaysPreviousFullBankFingerprintWithoutMethod(boolean dateProvided) {
        String key = idem();
        String transactionNo = txn();
        LocalDate occurredAt = dateProvided ? LocalDate.now().minusDays(1) : null;
        var command = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("100.00"), transactionNo, occurredAt, 9002L);
        var first = as(finance, () -> collectionService.register(finance, projectId, command, key));

        var previous = new java.util.LinkedHashMap<String, Object>();
        previous.put("projectId", projectId);
        previous.put("stage", SIGN_AFTER);
        previous.put("amountCents", 10_000L);
        previous.put("transactionNo", transactionNo);
        previous.put("occurredAt", occurredAt == null ? null : occurredAt.toString());
        previous.put("fileAssetId", 9002L);
        previous.put("dateProvided", dateProvided);
        String payload = cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(previous);
        assertThat(jdbc.update("UPDATE pf_command_event SET payload=?,payload_hash=? "
                        + "WHERE aggregate_id=? AND command='eng-collect'",
                payload, cn.hutool.crypto.digest.DigestUtil.sha256Hex(payload), first.get("collectionId"))).isOne();

        var replay = as(finance, () -> collectionService.register(finance, projectId, command, key));
        assertThat(replay).containsEntry("collectionId", first.get("collectionId"))
                .containsEntry("receiptId", first.get("receiptId")).containsEntry("replayed", true);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE stage_id=?",
                Long.class, signStageId)).isEqualTo(1L);
    }

    @Test
    void declarationReplayPreservesStageAndPlanVersionForPreviousBankFingerprint() {
        String key = idem();
        String transactionNo = txn();
        LocalDate occurredAt = LocalDate.now().minusDays(1);
        var command = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("200.00"), transactionNo, occurredAt, 9002L,
                signStageId, 1L);
        var first = as(engineer, () -> collectionService.register(engineer, projectId, command, key));
        long declarationId = ((Number) first.get("declarationId")).longValue();

        var previous = new java.util.LinkedHashMap<String, Object>();
        previous.put("projectId", projectId);
        previous.put("stage", SIGN_AFTER);
        previous.put("amountCents", 20_000L);
        previous.put("transactionNo", transactionNo);
        previous.put("occurredAt", occurredAt.toString());
        previous.put("fileAssetId", 9002L);
        previous.put("dateProvided", true);
        previous.put("stageId", signStageId);
        previous.put("planVersion", 1L);
        String payload = cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(previous);
        assertThat(jdbc.update("UPDATE pf_command_event SET payload=?,payload_hash=? "
                        + "WHERE aggregate_id=? AND command='eng-collection-declare'",
                payload, cn.hutool.crypto.digest.DigestUtil.sha256Hex(payload), declarationId)).isOne();

        var replay = as(engineer, () -> collectionService.register(engineer, projectId, command, key));
        assertThat(replay).containsEntry("declarationId", declarationId).containsEntry("replayed", true);
        var changedPlan = new EngCollectionService.CollectCommand(
                SIGN_AFTER, command.amount(), transactionNo, occurredAt, 9002L, signStageId, 2L);
        assertThatThrownBy(() -> as(engineer,
                () -> collectionService.register(engineer, projectId, changedPlan, key)))
                .isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_collection_declaration WHERE id=?",
                Long.class, declarationId)).isEqualTo(1L);
    }

    @Test
    void legacyCollectionReplayChecksTheOriginalReceiptFacts() {
        String key = idem();
        String txn = txn();
        LocalDate date = LocalDate.now().minusDays(1);
        var command = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("100.00"), txn, date, 9002L);
        var first = as(finance, () -> collectionService.register(finance, projectId, command, key));
        String legacy = "{\"stage\":\"SIGN_AFTER\",\"amount\":\"100.00\",\"transactionNo\":\"" + txn + "\"}";
        assertThat(jdbc.update("UPDATE pf_command_event SET payload=?,payload_hash=? "
                        + "WHERE aggregate_id=? AND command='eng-collect'",
                legacy, cn.hutool.crypto.digest.DigestUtil.sha256Hex(legacy), first.get("collectionId"))).isOne();
        var replay = as(finance, () -> collectionService.register(finance, projectId, command, key));
        assertThat(replay).containsEntry("collectionId", first.get("collectionId"))
                .containsEntry("receiptId", first.get("receiptId")).containsEntry("replayed", true);
        var changed = new EngCollectionService.CollectCommand(SIGN_AFTER, command.amount(), txn, date, 9003L);
        assertError(() -> as(finance, () -> collectionService.register(finance, projectId, changed, key)),
                cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.IDEMPOTENCY_KEY_REUSED);
    }

    @Test
    void retryCannotRemoveAnExplicitCollectionDate() {
        String key = idem();
        var original = new EngCollectionService.CollectCommand(
                SIGN_AFTER, new java.math.BigDecimal("100.00"), txn(), LocalDate.now().minusDays(1), 9002L);
        as(finance, () -> collectionService.register(finance, projectId, original, key));
        var omitted = new EngCollectionService.CollectCommand(
                SIGN_AFTER, original.amount(), original.transactionNo(), null, 9002L);
        assertError(() -> as(finance, () -> collectionService.register(finance, projectId, omitted, key)),
                cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.IDEMPOTENCY_KEY_REUSED);
    }

    @Test
    void existingAmendedContractIncludesItsOriginalTailInEngineeringBalances() {
        long contractId = jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",Long.class,projectId);
        // 已部署版本历史上保存的 V2 已签合同及尾款，不回溯重签。
        jdbc.update("UPDATE fr_sale_contract SET total_cents=69500000,first_cents=41000000,payment_plan_version=2 WHERE id=?",contractId);
        jdbc.update("UPDATE fr_sale_payment_stage SET plan_version=2,amount_cents=CASE WHEN stage='SIGN_AFTER' THEN 41000000 ELSE amount_cents END WHERE contract_id=?",contractId);
        jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,customer_id,contract_id,stage,label,sequence,plan_version,amount_cents,after_delivery,trigger_type,status,deleted) VALUES (?,?,?,?, 'tail','历史尾款',4,2,500000,true,'ON_FINISH','PENDING',false)",IDS.incrementAndGet(),store.orgId(),customerId,contractId);
        assertThatThrownBy(()->asRun(finance,()->contracts.changeAmounts(finance,contractId,
                new SaleContractService.ContractChange(40_000_000L,18_000_000L,10_000_000L,0,null,"移除尾款"),idem())))
                .hasMessageContaining("付款计划已锁定");
        var summary=as(finance,()->collectionService.summary(finance,projectId));
        assertThat(summary).hasSize(4);
        assertThat(as(finance,()->planService.termAmount(finance,projectId,SIGN_AFTER))).isEqualTo(41_000_000L);
        assertThat(summary.stream().mapToLong(s->((Number)s.get("expectedCents")).longValue()).sum()).isEqualTo(69_500_000L);
        assertThat(summary.stream().filter(s->SIGN_AFTER.equals(s.get("stage"))).findFirst().orElseThrow().get("expectedCents")).isEqualTo(41_000_000L);
        assertThat(summary.stream().filter(s->"tail".equals(s.get("stage"))).findFirst().orElseThrow().get("remainingCents")).isEqualTo(500_000L);
    }

    @Test
    void refundReopensStartGateAndShortfallTodoFlows() {
        // 收满 40 万：门槛过（不抛）
        as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(40_000_000L, "bank", txn(), LocalDate.now()), idem()));
        asRun(engineer, () -> planService.requireStartGate(engineer, projectId));
        assertThat(gateShortfallTodo(engineer)).isNull();
        // 业务已收齐时，工程催收和资金门槛都从统一实收读取，不再重复催收。
        assertThat(engCollectTodo(engineer)).as("统一款项已收齐，不重复催收").isNull();
        assertThat(gateShortfallTodo(engineer)).isNull();

        // 退款 10 万（真 fr_fin_refund 行，替代链未闭合）：净 30<40 → 门槛重新不足
        long receiptId = jdbc.queryForObject(
                "SELECT receipt_id FROM fr_sale_stage_receipt WHERE stage_id = ?", Long.class, signStageId);
        jdbc.update("INSERT INTO fr_fin_refund (id, receipt_id, company_id, amount_cents, status, reason, "
                        + "operator_user_id, refund_direction, date) "
                        + "VALUES (?, ?, ?, 10000000, '已核实', '协商退款', ?, 'client', CURRENT_DATE)",
                IDS.incrementAndGet(), receiptId, store.orgId(), engineer.userId());
        assertError(() -> asRun(engineer, () -> planService.requireStartGate(engineer, projectId)), GATE_NOT_MET);

        // 退款后催收及门槛都显示同一净缺口。
        assertThat(engCollectTodo(engineer)).as("退款后恢复催收").isNotNull();
        assertThat(engCollectTodo(engineer).amountCents()).isEqualTo(10_000_000L);
        // 门槛不足待办：owner 可见（缺口=10 万）、非 owner 不可见
        TodoItem shortfall = gateShortfallTodo(engineer);
        assertThat(shortfall).as("退款回缺后门槛待办出现").isNotNull();
        assertThat(shortfall.amountCents()).isEqualTo(10_000_000L);
        PostSnapshot otherEngineer = fixture.post(store.orgId(), "engineer", store.salesTeamB());
        assertThat(gateShortfallTodo(otherEngineer)).as("非 owner 不可见").isNull();

        // 补收 10 万：待办消失 + 门禁放行（不撤任何事实——项目从未被改状态）
        as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(10_000_000L, "bank", txn(), LocalDate.now()), idem()));
        asRun(engineer, () -> planService.requireStartGate(engineer, projectId));
        assertThat(gateShortfallTodo(engineer)).as("补收后待办消失").isNull();
        assertThat(engCollectTodo(engineer)).as("补收后催收消失").isNull();
    }

    private long b02ManualProject() {
        long id = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,customer_name,name,manager_user_id,assigned_engineer_user_id,
                    source_type,revision,author_user_id,actual_start_at)
                VALUES(?,?,'合成客户',?,?,?,'MANUAL',1,?,CURRENT_DATE)
                """, id,store.orgId(),"历史工程" + id,engineer.userId(),engineer.userId(),engineer.userId());
        jdbc.update("INSERT INTO fr_eng_closure(id,company_id,project_id) VALUES(?,?,?)",
                IDS.incrementAndGet(),store.orgId(),id);
        return id;
    }

    private long b02CompletedRoof(long project) {
        long node = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,milestone,status,end_date,completed_at)
                VALUES (?,?,?,9,'封顶节点','TOPPING','DONE',CURRENT_DATE,CURRENT_DATE)
                """, node,store.orgId(),project);
        return node;
    }

    private void b02LegacyCash(long project, String stage, Long receipt) {
        jdbc.update("""
                INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,transaction_no,occurred_at,
                  file_asset_id,receipt_id,purpose,registrar_user_id)
                VALUES(?,?,?,?,10000,?,CURRENT_DATE,9002,?,?,?)
                """, IDS.incrementAndGet(),store.orgId(),project,stage,txn(),receipt,
                "BASE_DONE".equals(stage) ? "基础完成款" : "工程尾款",engineer.userId());
    }

    private void b02AssertReview(long project, long node) {
        assertThatThrownBy(() -> asRun(engineer, () -> planService.reopenNode(engineer,project,node,"调整",idem())))
                .isInstanceOfSatisfying(ServiceException.class, ex -> {
                    assertThat(ex.getCode()).isEqualTo(1115000003);
                    assertThat(ex.getMessage()).contains("核对原单");
                });
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_plan_node WHERE id=?",String.class,node)).isEqualTo("DONE");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE aggregate_id=? AND command='eng-node-reopen'",
                Integer.class, project)).isZero();
    }

    @Test
    void b02HistoricalRoofCollectionSurvivesMissingZeroAndMismatchedTerm() {
        long project = b02ManualProject(), node = b02CompletedRoof(project);
        b02LegacyCash(project,"CAP_DONE",null);
        b02AssertReview(project,node);
        jdbc.update("INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents) VALUES(?,?,?,'CAP_DONE',0)",
                IDS.incrementAndGet(),store.orgId(),project);
        b02AssertReview(project,node);
        jdbc.update("UPDATE fr_eng_collection_term SET stage='TOPPING',amount_cents=10000 WHERE project_id=?",project);
        b02AssertReview(project,node);
        assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_eng_collection WHERE project_id=?",
                Long.class,project)).isEqualTo(10000L);
    }

    @Test
    void b02HistoricalRoofOnlyEffectiveNetBlocksAndNoUnrelatedMoneyIsBorrowed() {
        long project = b02ManualProject(), node = b02CompletedRoof(project), receipt = IDS.incrementAndGet();
        b02LegacyCash(project,"TOPPING",receipt);
        b02AssertReview(project,node); // 仅有失联收据，不能当已冲销
        jdbc.update("""
                INSERT INTO fr_fin_receipt(id,company_id,project_id,source_type,name,amount_cents,status,received_date,registrar_user_id)
                VALUES(?,?,?,'engineering','历史封顶款',10000,'已登记',CURRENT_DATE,?)
                """,receipt,store.orgId(),project,finance.userId());
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,receipt_id,company_id,amount_cents,status,reason,operator_user_id,refund_direction,date)
                VALUES(?,?,?,9999,'已核实','部分退回',?,'client',CURRENT_DATE)
                """,IDS.incrementAndGet(),receipt,store.orgId(),finance.userId());
        b02AssertReview(project,node); // 剩 1 分也不可撤
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,receipt_id,company_id,amount_cents,status,reason,operator_user_id,refund_direction,date)
                VALUES(?,?,?,1,'已核实','退清',?,'client',CURRENT_DATE)
                """,IDS.incrementAndGet(),receipt,store.orgId(),finance.userId());
        jdbc.update("UPDATE fr_fin_receipt SET project_id=? WHERE id=?",projectId,receipt);
        b02AssertReview(project,node); // 别的项目退清，不能拿来抵本项目封顶款
        jdbc.update("UPDATE fr_fin_receipt SET project_id=?,received_date=CURRENT_DATE+2 WHERE id=?",project,receipt);
        b02AssertReview(project,node); // 历史记录与未来日期冲突，不能当已退清
        jdbc.update("UPDATE fr_fin_receipt SET received_date=CURRENT_DATE WHERE id=?",receipt);
        b02LegacyCash(project,"BASE_DONE",null);
        b02LegacyCash(b02ManualProject(),"CAP_DONE",null);
        as(engineer, () -> planService.reopenNode(engineer,project,node,"调整",idem()));
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_plan_node WHERE id=?",String.class,node)).isEqualTo("IN_PROGRESS");
        assertThat(jdbc.queryForObject("SELECT sum(amount_cents) FROM fr_fin_refund WHERE receipt_id=?",Long.class,receipt))
                .isEqualTo(10000L);
    }

    @Test
    void b02FormalOrphanReceiptNeedsReviewButReassignmentFollowsItsActualNonRoofStage() {
        long node = b02CompletedRoof(projectId), stage = stageRowOf(contractsActiveId(),"CAP_DONE");
        as(finance, () -> contracts.collect(finance, stage,
                new SaleContractService.CollectCommand(10000L,"bank",txn(),LocalDate.now()),idem()));
        long receipt = jdbc.queryForObject("SELECT receipt_id FROM fr_sale_stage_receipt WHERE stage_id=?",Long.class,stage);
        b02LegacyCash(projectId,"CAP_DONE",receipt);
        jdbc.update("DELETE FROM fr_sale_stage_receipt WHERE receipt_id=?",receipt);
        b02AssertReview(projectId,node);
        jdbc.update("""
                INSERT INTO fr_sale_stage_receipt(id,company_id,contract_id,stage_id,receipt_id,amount_cents)
                VALUES(?,?,?,?,?,10000)
                """,IDS.incrementAndGet(),store.orgId(),contractsActiveId(),signStageId,receipt);
        long other = b02ManualProject();
        jdbc.update("UPDATE fr_fin_receipt SET project_id=? WHERE id=?",other,receipt);
        b02AssertReview(projectId,node); // Broken cross-project ownership cannot prove reassignment.
        jdbc.update("UPDATE fr_fin_receipt SET project_id=?,received_date=CURRENT_DATE+2 WHERE id=?",projectId,receipt);
        b02AssertReview(projectId,node); // Current historical fact vs future receipt remains unverified.
        jdbc.update("UPDATE fr_fin_receipt SET received_date=CURRENT_DATE,deleted=true WHERE id=?",receipt);
        b02AssertReview(projectId,node); // A missing active receipt cannot prove its new stage.
        jdbc.update("UPDATE fr_fin_receipt SET deleted=false WHERE id=?",receipt);
        jdbc.update("UPDATE fr_sale_stage_receipt SET amount_cents=10001 WHERE receipt_id=?",receipt);
        b02AssertReview(projectId,node); // Allocation above the original receipt is not verified.
        jdbc.update("UPDATE fr_sale_stage_receipt SET amount_cents=10000 WHERE receipt_id=?",receipt);
        as(engineer, () -> planService.reopenNode(engineer,projectId,node,"调整",idem()));
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_plan_node WHERE id=?",String.class,node)).isEqualTo("IN_PROGRESS");
    }

    @Test
    void b02ReadHintUsesActualRefundAndReopenRechecksAfterItChanges() {
        long node = b02CompletedRoof(projectId), stage = stageRowOf(contractsActiveId(),"CAP_DONE");
        as(finance, () -> contracts.collect(finance, stage,
                new SaleContractService.CollectCommand(10000L,"bank",txn(),LocalDate.now()),idem()));
        long receipt = jdbc.queryForObject("SELECT receipt_id FROM fr_sale_stage_receipt WHERE stage_id=?",Long.class,stage);
        b02LegacyCash(projectId,"CAP_DONE",receipt);
        var controller = new cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngCollectionController();
        org.springframework.test.util.ReflectionTestUtils.setField(controller,"currentPost",currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(controller,"collections",collectionService);
        assertThat(as(engineer, () -> controller.summary(projectId,null)).getData()).doesNotContainKey("toppingReopen");
        var blocked = (Map<?,?>) as(engineer, () -> controller.summary(projectId,"verified-v1")).getData().get("toppingReopen");
        assertThat(blocked.get("cleared")).isEqualTo(false);
        // 到日工程留痕与未来收据冲突需核原单；两边均未到日则不把未来款当实收。
        jdbc.update("UPDATE fr_fin_receipt SET received_date=CURRENT_DATE+2 WHERE id=?",receipt);
        b02AssertReview(projectId,node);
        jdbc.update("UPDATE fr_eng_collection SET occurred_at=CURRENT_DATE+2 WHERE receipt_id=?",receipt);
        var future = (Map<?,?>) as(engineer, () -> controller.summary(projectId,"verified-v1")).getData().get("toppingReopen");
        assertThat(future.get("cleared")).isEqualTo(true);
        jdbc.update("UPDATE fr_eng_collection SET occurred_at=CURRENT_DATE WHERE receipt_id=?",receipt);
        jdbc.update("UPDATE fr_fin_receipt SET received_date=CURRENT_DATE WHERE id=?",receipt);
        long refund = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,receipt_id,company_id,amount_cents,status,reason,operator_user_id,refund_direction,date)
                VALUES(?,?,?,10000,'已核实','退清',?,'client',CURRENT_DATE)
                """,refund,receipt,store.orgId(),finance.userId());
        assertThat(as(engineer, () -> controller.summary(projectId,"verified-v1")).getData().get("toppingReopen"))
                .isEqualTo(Map.of("cleared",true,"reason","","nodeId",Long.toString(node),"projectId",Long.toString(projectId),
                        "userId",Long.toString(engineer.userId()),"postId",Long.toString(engineer.postId())));
        jdbc.update("UPDATE fr_fin_refund SET amount_cents=9999 WHERE id=?",refund);
        assertError(() -> asRun(engineer, () -> planService.reopenNode(engineer,projectId,node,"调整",idem())),
                cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.NODE_ACTION_INVALID);
        jdbc.update("UPDATE fr_fin_refund SET amount_cents=10000 WHERE id=?",refund);
        as(engineer, () -> planService.reopenNode(engineer,projectId,node,"调整",idem()));
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_plan_node WHERE id=?",String.class,node)).isEqualTo("IN_PROGRESS");
        assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_eng_collection WHERE receipt_id=?",Long.class,receipt))
                .isEqualTo(10000L);
    }

    @Test
    void b02NoRoofPaymentStillAllowsReopenWithoutAnAgreement() {
        long project = b02ManualProject(), node = b02CompletedRoof(project);
        as(engineer, () -> planService.reopenNode(engineer,project,node,"调整",idem()));
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_plan_node WHERE id=?",String.class,node)).isEqualTo("IN_PROGRESS");
    }

    @Test
    void b02SharedContractCannotClearTwoProjectsOrAuthoriseReopen() {
        long other = b02ManualProject(), contract = contractsActiveId(), node = b02CompletedRoof(projectId);
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=CURRENT_DATE WHERE id=?",projectId);
        jdbc.update("UPDATE fr_sale_payment_stage SET after_delivery=true WHERE contract_id=?",contract);
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=?,customer_id=? WHERE id=?",contract,customerId,other);
        var cmd = new EngClosureService.DeliverCommand(LocalDate.now(),"接收人",null,9002L,"交付");
        b02AssertReview(projectId,node);
        assertError(() -> asRun(engineer, () -> closureService.deliver(engineer,projectId,cmd,idem())), GATE_NOT_MET);
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?",other);
        as(engineer, () -> closureService.deliver(engineer,projectId,cmd,idem()));
        assertThat(jdbc.queryForObject("SELECT delivered_at FROM fr_eng_closure WHERE project_id=?",LocalDate.class,projectId))
                .isEqualTo(cmd.date());
    }

    @Test
    void b02ReceiptWithConflictingProjectOrCustomerCannotClearTheContract() {
        long other = b02ManualProject(), contract = contractsActiveId();
        as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(40000000L, "bank", txn(), LocalDate.now()), idem()));
        long receipt = jdbc.queryForObject("SELECT receipt_id FROM fr_sale_stage_receipt WHERE stage_id=?",Long.class,signStageId);
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=CURRENT_DATE WHERE id=?",projectId);
        jdbc.update("UPDATE fr_sale_payment_stage SET after_delivery=true WHERE contract_id=? AND id<>?",contract,signStageId);
        var cmd = new EngClosureService.DeliverCommand(LocalDate.now(),"接收人",null,9002L,"交付");
        jdbc.update("UPDATE fr_fin_receipt SET project_id=? WHERE id=?",other,receipt);
        assertError(() -> asRun(engineer, () -> closureService.deliver(engineer,projectId,cmd,idem())), GATE_NOT_MET);
        jdbc.update("UPDATE fr_fin_receipt SET project_id=?,customer_id=? WHERE id=?",projectId,IDS.incrementAndGet(),receipt);
        assertError(() -> asRun(engineer, () -> closureService.deliver(engineer,projectId,cmd,idem())), GATE_NOT_MET);
        jdbc.update("UPDATE fr_fin_receipt SET customer_id=? WHERE id=?",customerId,receipt);
        as(engineer, () -> closureService.deliver(engineer,projectId,cmd,idem()));
        assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_fin_receipt WHERE id=?",Long.class,receipt)).isEqualTo(40000000L);
    }

    @Test
    void b02NoBeforeDeliveryStagesIsNotTheSameAsMissingOrVoidedContract() {
        long contract = contractsActiveId();
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=CURRENT_DATE WHERE id=?", projectId);
        jdbc.update("UPDATE fr_sale_payment_stage SET after_delivery=true WHERE contract_id=?",contract);
        var cmd = new EngClosureService.DeliverCommand(LocalDate.now(), "接收人", null, 9002L, "交付");
        jdbc.update("UPDATE fr_sale_contract SET status='VOIDED' WHERE id=?",contract);
        assertError(() -> asRun(engineer, () -> closureService.deliver(engineer, projectId, cmd, idem())), GATE_NOT_MET);
        jdbc.update("UPDATE fr_sale_contract SET status='SIGNED' WHERE id=?",contract);
        jdbc.update("UPDATE fr_sale_payment_stage SET deleted=true WHERE contract_id=?",contract);
        assertError(() -> asRun(engineer, () -> closureService.deliver(engineer, projectId, cmd, idem())), GATE_NOT_MET);
        jdbc.update("UPDATE fr_sale_payment_stage SET deleted=false WHERE contract_id=?",contract);
        as(engineer, () -> closureService.deliver(engineer, projectId, cmd, idem()));
        assertThat(jdbc.queryForObject("SELECT delivered_at FROM fr_eng_closure WHERE project_id=?",LocalDate.class,projectId))
                .isEqualTo(cmd.date());
    }

    @Test
    void b02LegacyUnlinkedProjectDoesNotBorrowAContractsPaymentPlanOrUseAStaleVersion() {
        long contract=contractsActiveId();
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=CURRENT_DATE,sale_contract_id=NULL WHERE id=?",projectId);
        jdbc.update("UPDATE fr_sale_payment_stage SET after_delivery=true WHERE contract_id=?",contract);
        var cmd = new EngClosureService.DeliverCommand(LocalDate.now(),"接收人",null,9002L,"交付");
        assertError(() -> asRun(engineer, () -> closureService.deliver(engineer, projectId, cmd, idem())), GATE_NOT_MET);
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=?,payment_plan_version=99 WHERE id=?",contract,projectId);
        assertError(() -> asRun(engineer, () -> closureService.deliver(engineer, projectId, cmd, idem())), GATE_NOT_MET);
        assertThat(jdbc.queryForObject("SELECT delivered_at FROM fr_eng_closure WHERE project_id=?",LocalDate.class,projectId)).isNull();
    }

    @Test
    void b02FinanceRegisteredToppingWithoutEngineeringMirrorStillBlocksReopen() {
        long node = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,milestone,status,end_date,completed_at)
                VALUES (?,?,?,9,'封顶节点','TOPPING','DONE',CURRENT_DATE,CURRENT_DATE)
                """, node,store.orgId(),projectId);
        long stage = stageRowOf(contractsActiveId(),"CAP_DONE");
        as(finance, () -> contracts.collect(finance, stage,
                new SaleContractService.CollectCommand(10000L, "bank", txn(), LocalDate.now()), idem()));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_collection WHERE project_id=?",Integer.class,projectId)).isZero();
        assertError(() -> asRun(engineer, () -> planService.reopenNode(engineer,projectId,node,"调整",idem())),
                cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.NODE_ACTION_INVALID);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE stage_id=?", Integer.class, stage)).isOne();
    }

    @Test
    void deliveryUsesEachCustomInstallmentsNetAndIgnoresUnpaidTail() {
        var inputs = java.util.List.of(
                installment("签约款", 10_000_000L, "ON_SIGN"),
                installment("施工前款", 15_000_000L, "BEFORE_START"),
                new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null,"主体进度款",12_000_000L,null,null,"NODE_COMPLETED",2),
                new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null,"交付前款",8_000_000L,null,LocalDate.now(),"DATE",null),
                installment("交付后尾款", 23_000_000L, "ON_FINISH"));
        seedProjectWithSignedPlan(inputs);
        long contractId=contractsActiveId();
        var ids = jdbc.queryForList("""
                SELECT id FROM fr_sale_payment_stage WHERE contract_id=? AND NOT deleted ORDER BY sequence
                """, Long.class, contractId);
        assertThat(ids).hasSize(5);
        var projected = as(engineer, () -> collectionService.summary(engineer, projectId));
        assertThat(projected).hasSize(5);
        assertThat(projected.get(3)).containsEntry("afterDelivery", false);
        assertThat(projected.get(4)).containsEntry("afterDelivery", true);
        assertThat(as(engineer, () -> collectionService.declarations(engineer, projectId))).isEmpty();
        var settlement = new EngClosureService.SettleCommand(LocalDate.now(), "已核对项目原账", 9002L);
        assertError(() -> asRun(engineer, () -> closureService.settle(engineer, projectId, settlement, idem())), CLOSURE_ORDER_INVALID);
        assertError(() -> asRun(engineer, () -> closureService.archive(engineer, projectId, idem())), CLOSURE_ORDER_INVALID);
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=CURRENT_DATE WHERE id=?", projectId);
        var command = new EngClosureService.DeliverCommand(LocalDate.now(), "接收人", null, 9002L, "交付");
        for (int i = 0; i < 4; i++) {
            int n = i;
            assertError(() -> asRun(engineer, () -> closureService.deliver(engineer, projectId, command, idem())), GATE_NOT_MET);
            as(finance, () -> contracts.collect(finance, ids.get(n),
                    new SaleContractService.CollectCommand(inputs.get(n).amountCents(), "bank", txn(), LocalDate.now()), idem()));
        }
        long receiptId = jdbc.queryForObject(
                "SELECT receipt_id FROM fr_sale_stage_receipt WHERE stage_id=?", Long.class, ids.get(2));
        jdbc.update("""
                INSERT INTO fr_fin_refund (id, receipt_id, company_id, amount_cents, status, reason, operator_user_id, refund_direction, date)
                VALUES (?, ?, ?, 10000, '已核实', '协商退款', ?, 'client', CURRENT_DATE)
                """, IDS.incrementAndGet(), receiptId, store.orgId(), finance.userId());
        assertError(() -> asRun(engineer, () -> closureService.deliver(engineer, projectId, command, idem())), GATE_NOT_MET);
        var controller = new cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngClosureController();
        org.springframework.test.util.ReflectionTestUtils.setField(controller, "currentPost", currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(controller, "closures", closureService);
        var response = as(engineer, () -> controller.deliver(projectId,
                Map.of("date", command.date().toString(), "recipient", command.recipient(), "fileAssetId", command.fileAssetId()), idem()));
        assertThat(response.getCode()).isEqualTo(GATE_NOT_MET.getCode());
        var blockers = (java.util.List<?>) response.getData().get("blockers");
        assertThat(blockers).hasSize(1);
        var gap = (Map<?, ?>) blockers.get(0);
        assertThat(gap.get("installmentId")).isEqualTo(ids.get(2).toString());
        assertThat(gap.get("shortfallCents")).isEqualTo(10_000L);
        assertThat(gap.get("netReceivedCents")).isEqualTo(11_990_000L);
        as(finance, () -> contracts.collect(finance, ids.get(2),
                new SaleContractService.CollectCommand(10_000L, "bank", txn(), LocalDate.now()), idem()));
        String deliverKey = idem(), settleKey = idem(), archiveKey = idem();
        assertThat(as(engineer, () -> closureService.deliver(engineer, projectId, command, deliverKey))).containsEntry("status", "DELIVERED");
        assertThat(as(engineer, () -> closureService.deliver(engineer, projectId, command, deliverKey))).containsEntry("status", "DELIVERED");
        assertError(() -> asRun(engineer, () -> closureService.archive(engineer, projectId, idem())), CLOSURE_ORDER_INVALID);
        as(engineer, () -> closureService.settle(engineer, projectId, settlement, settleKey));
        as(engineer, () -> closureService.settle(engineer, projectId, settlement, settleKey));
        assertThat((Map<?, ?>) as(engineer, () -> projectService.detail(engineer, projectId)).get("closure"))
                .satisfies(closure -> assertThat(closure.get("settleAssetId")).isEqualTo(9002L));
        for (int i = 0; i < 2; i++) {
            assertThat(as(engineer, () -> closureService.archive(engineer, projectId, archiveKey))).containsEntry("status", "ARCHIVED");
        }
        assertThat(jdbc.queryForList("""
                SELECT command FROM pf_command_event WHERE domain='franchise' AND aggregate_type='fr-eng-project'
                  AND aggregate_id=? AND command IN ('eng-deliver','eng-settle','eng-archive') ORDER BY revision
                """, String.class, projectId)).containsExactly("eng-deliver", "eng-settle", "eng-archive");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE stage_id=?", Long.class, ids.get(4))).isZero();
        var unchanged=as(finance,()->contracts.stageSummary(finance,contractId));
        assertThatThrownBy(()->as(finance,()->contracts.replacePaymentPlan(finance,contractId,
                new SaleContractService.PaymentPlanCommand(68_000_000L,inputs,revisionOf(contractId),"交付后重排"),idem())))
                .hasMessageContaining("付款计划已锁定");
        assertThat(as(finance,()->contracts.paymentPlanDetail(finance,contractId))).containsEntry("canEdit",false).containsEntry("stages",unchanged);
    }

    @Test
    void completionDoesNotStartATailReminderUntilTheRealDelivery() {
        LocalDate today = LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        Tail tail = completedProjectWithDeliveryTail(today);
        var sales = fixture.post(store.orgId(), "sales", store.salesTeamA());
        var dunning = new EngFollowupService.DunningCommand(tail.stage(), null, "请按合同核对原期次");
        assertThat(tailBalance(tail)).containsEntry("due", null).containsEntry("waitingForWork", false)
                .containsEntry("dunningNotDue", true);
        assertThat(tailTodo(engineer, tail)).isNull();
        assertThat(salesTailTodo(sales, tail)).isNull();
        assertError(() -> asRun(engineer, () -> followupService.dunning(engineer, projectId, dunning, idem())),
                ENGINEERING_INPUT_INVALID);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_followup WHERE company_id=? AND project_id=?",
                Long.class, store.orgId(), projectId)).isZero();

        deliverTailProject(today);
        assertThat(jdbc.queryForObject("SELECT delivered_at FROM fr_eng_closure WHERE company_id=? AND project_id=?",
                LocalDate.class, store.orgId(), projectId)).isEqualTo(today);
        assertThat(tailBalance(tail)).containsEntry("due", today).containsEntry("waitingForWork", false)
                .containsEntry("dunningNotDue", false);
        assertThat(tailTodo(engineer, tail)).satisfies(todo -> {
            assertThat(todo.status()).isEqualTo("pending");
            assertThat(todo.title()).doesNotContain("已逾期");
            assertThat(todo.amountCents()).isEqualTo(28_000_000L);
        });
        assertThat(tailTodo(fixture.post(store.orgId(), "engineer", store.engineeringTeam()), tail)).isNull();

        // A retained clause can say both "after delivery" and a later explicit date.
        jdbc.update("UPDATE fr_sale_payment_stage SET trigger_type='DATE',due_date=? WHERE company_id=? AND id=?",
                today.plusDays(1), store.orgId(), tail.id());
        assertThat(tailBalance(tail)).containsEntry("due", today.plusDays(1)).containsEntry("dunningNotDue", true)
                .containsEntry("waitingForWork", false);
        assertThat(tailTodo(engineer, tail)).isNull();
        assertThat(salesTailTodo(sales, tail)).isNull();
        assertError(() -> asRun(engineer, () -> followupService.dunning(engineer, projectId, dunning, idem())),
                ENGINEERING_INPUT_INVALID);
        jdbc.update("UPDATE fr_sale_payment_stage SET trigger_type='ON_FINISH',due_date=NULL WHERE company_id=? AND id=?",
                store.orgId(), tail.id());
        assertThat(as(engineer, () -> followupService.dunning(engineer, projectId, dunning, idem())))
                .anySatisfy(row -> assertThat(row).containsEntry("stage", tail.stage()));
        assertThat(salesTailTodo(sales, tail)).satisfies(todo -> {
            assertThat(todo.amountCents()).isEqualTo(28_000_000L);
            assertThat(todo.appPath()).endsWith("&todoStageId=" + tail.id());
        });
        receiveTailInFull(tail,today);
        assertThat(salesTailTodo(sales, tail)).isNull();
        refundTail(tail,today);
        assertThat(salesTailTodo(sales, tail)).satisfies(todo -> assertThat(todo.amountCents()).isEqualTo(12500L));

        // Even a completed project cannot borrow a formal date across plan revisions.
        jdbc.update("UPDATE fr_eng_project SET payment_plan_version=payment_plan_version+1 WHERE id=?", projectId);
        assertThat(tailBalance(tail)).containsEntry("due", null).containsEntry("waitingForWork", false)
                .containsEntry("dunningNotDue", true);
        assertThat(tailTodo(engineer, tail)).isNull();
        assertThat(salesTailTodo(sales, tail)).isNull();
    }

    @Test
    void theOriginalTailBecomesOverdueTheNextDayAndReopensAfterItsVerifiedRefund() {
        LocalDate today = LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        Tail tail = completedProjectWithDeliveryTail(today);
        LocalDate deliveredOn = today.minusDays(1);
        var sales = fixture.post(store.orgId(), "sales", store.salesTeamA());
        deliverTailProject(deliveredOn);
        assertThat(salesTailTodo(sales, tail)).isNull(); // Sales keeps its existing due-day-only schedule.
        assertThat(tailBalance(tail)).containsEntry("due", deliveredOn);
        assertThat(tailTodo(engineer, tail)).satisfies(todo -> assertThat(todo.status()).isEqualTo("overdue"));

        receiveTailInFull(tail,today);
        assertThat(tailBalance(tail)).containsEntry("remainingCents", 0L);
        assertThat(tailTodo(engineer, tail)).isNull();
        refundTail(tail,today);
        assertThat(tailBalance(tail)).containsEntry("due", deliveredOn)
                .containsEntry("stageId", tail.id()).containsEntry("remainingCents", 12500L);
        assertThat(tailTodo(engineer, tail)).satisfies(todo -> {
            assertThat(todo.status()).isEqualTo("overdue");
            assertThat(todo.amountCents()).isEqualTo(12500L);
        });
    }

    private void receiveTailInFull(Tail tail, LocalDate today) {
        as(finance, () -> contracts.collect(finance, tail.id(),
                new SaleContractService.CollectCommand(28_000_000L, "bank", txn(), today), idem()));
    }

    private void refundTail(Tail tail, LocalDate today) {
        long receipt = jdbc.queryForObject("SELECT receipt_id FROM fr_sale_stage_receipt WHERE company_id=? AND stage_id=?",
                Long.class, store.orgId(), tail.id());
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,receipt_id,company_id,amount_cents,status,reason,operator_user_id,refund_direction,date)
                VALUES (?,?,?,12500,'已核实','合成退款',?,'client',?)
                """, IDS.incrementAndGet(), receipt, store.orgId(), finance.userId(), today);
    }

    private record Tail(long id, String stage) {}

    private Tail completedProjectWithDeliveryTail(LocalDate today) {
        seedProjectWithSignedPlan(java.util.List.of(
                installment("签约款", 40_000_000L, "ON_SIGN"),
                installment("交付尾款", 28_000_000L, "ON_FINISH")), today.minusDays(5));
        long contract = contractsActiveId();
        long first = jdbc.queryForObject("SELECT id FROM fr_sale_payment_stage WHERE contract_id=? AND trigger_type='ON_SIGN'",
                Long.class, contract);
        as(finance, () -> contracts.collect(finance, first,
                new SaleContractService.CollectCommand(40_000_000L, "bank", txn(), today.minusDays(4)), idem()));
        jdbc.update("""
                UPDATE fr_eng_project p SET actual_start_at=?,status='READY_DELIVER',payment_plan_version=c.payment_plan_version
                FROM fr_sale_contract c WHERE p.id=? AND c.id=p.sale_contract_id AND c.company_id=p.company_id
                """, today.minusDays(3), projectId);
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,milestone,status,end_date,completed_at)
                VALUES(?,?,?,8,'主体完工','TOPPING','DONE',?,?)
                """, IDS.incrementAndGet(), store.orgId(), projectId, today.minusDays(2), today.minusDays(2));
        return jdbc.queryForObject("SELECT id,stage FROM fr_sale_payment_stage WHERE contract_id=? AND after_delivery",
                (rs, i) -> new Tail(rs.getLong("id"), rs.getString("stage")), contract);
    }

    private void deliverTailProject(LocalDate date) {
        var command = new EngClosureService.DeliverCommand(date, "合成签收人", null, 9002L, "正式交付");
        assertThat(as(engineer, () -> closureService.deliver(engineer, projectId, command, idem())))
                .containsEntry("status", "DELIVERED");
    }

    private Map<String, Object> tailBalance(Tail tail) {
        return as(engineer, () -> collectionService.summary(engineer, projectId, true)).stream()
                .filter(row -> java.util.Objects.equals(row.get("stageId"), tail.id())).findFirst().orElseThrow();
    }

    private TodoItem tailTodo(PostSnapshot post, Tail tail) {
        return as(post, () -> todoProvider.list(post)).stream()
                .filter(row -> row.key().equals("eng-collect:" + projectId + ":" + tail.stage())).findFirst().orElse(null);
    }

    private TodoItem salesTailTodo(PostSnapshot post, Tail tail) {
        var result = as(post, () -> new TodoServiceImpl(java.util.List.of(salesTodoProvider)).list(post));
        assertThat(result.failedDomains()).isEmpty();
        return result.items().stream().filter(row -> row.key().equals("fr-sale:stage-pending:" + tail.id()))
                .findFirst().orElse(null);
    }

    private static cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input installment(String label, long cents, String trigger) {
        return new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null, label, cents, null, null, trigger, null);
    }

    @Test
    @org.springframework.transaction.annotation.Transactional
    void legacyProjectSummaryUsesTheOriginalReceiptNetAndOriginalStage() {
        long legacyId = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,customer_name,name,status,manager_user_id,
                    assigned_engineer_user_id,source_type,revision,author_user_id,create_time,update_time)
                VALUES (?,?,'合成旧客户','合成旧工程','PENDING_START',?,?,'HANDOVER',1,?,now(),now())
                """, legacyId, store.orgId(), engineer.userId(), engineer.userId(), engineer.userId());
        LocalDate day = LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")).minusDays(2);
        long receipt = IDS.incrementAndGet(), voidReceipt = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_receipt (id,company_id,source_type,source_ref,name,amount_cents,status,
                    received_date,registrar_user_id,method)
                VALUES (?,?,'business',?,'合成原单',25000,'已登记',?,?,'cash'),
                       (?,?,'business',?,'合成原单已撤销',30000,'已撤销',?,?,'cash')
                """, receipt, store.orgId(), "legacy:" + receipt, day, finance.userId(),
                voidReceipt, store.orgId(), "legacy:" + voidReceipt, day, finance.userId());
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,receipt_id,company_id,amount_cents,status,reason,
                    operator_user_id,refund_direction,date,voided_at)
                VALUES (?,?,?,2000,'已核实','合成退款',?,'client',?,NULL),
                       (?,?,?,900,'已作废','合成原退款',?,'client',?,now())
                """, IDS.incrementAndGet(), receipt, store.orgId(), finance.userId(), day.plusDays(1),
                IDS.incrementAndGet(), receipt, store.orgId(), finance.userId(), day);
        jdbc.update("""
                INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents)
                VALUES (?,?,?,'SIGN_AFTER',100000),(?,?,?,'TOPPING',50000)
                """, IDS.incrementAndGet(), store.orgId(), legacyId,
                IDS.incrementAndGet(), store.orgId(), legacyId);
        jdbc.update("""
                INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,transaction_no,
                    occurred_at,file_asset_id,receipt_id,purpose,registrar_user_id)
                VALUES (?,?,?,'SIGN_AFTER',26000,?,?,9002,?,'工程预收款',?),
                       (?,?,?,'SIGN_AFTER',5000,?,?,9002,NULL,'工程预收款',?),
                       (?,?,?,'SIGN_AFTER',30000,?,?,9002,?,'工程预收款',?),
                       (?,?,?,'TOPPING',1000,?,?,9002,NULL,'工程尾款',?)
                """, IDS.incrementAndGet(), store.orgId(), legacyId, txn(), day, receipt, finance.userId(),
                IDS.incrementAndGet(), store.orgId(), legacyId, txn(), day, finance.userId(),
                IDS.incrementAndGet(), store.orgId(), legacyId, txn(), day, voidReceipt, finance.userId(),
                IDS.incrementAndGet(), store.orgId(), legacyId, txn(), day, finance.userId());
        var stages = as(finance, () -> collectionService.summary(finance, legacyId));
        assertThat(stages).anySatisfy(row -> assertThat(row).containsEntry("stage", "SIGN_AFTER")
                .containsEntry("expectedCents", 100000L).containsEntry("confirmedCents", 28000L)
                .containsEntry("remainingCents", 72000L));
        assertThat(stages).anySatisfy(row -> assertThat(row).containsEntry("stage", "TOPPING")
                .containsEntry("expectedCents", 50000L).containsEntry("confirmedCents", 1000L)
                .containsEntry("remainingCents", 49000L));
        var reminders=as(engineer,()->todoProvider.list(engineer));
        assertThat(reminders).filteredOn(t->t.key().equals("eng-collect:"+legacyId+":SIGN_AFTER")).singleElement()
                .satisfies(t->assertThat(t.amountCents()).isEqualTo(72000L));
        assertThat(reminders).filteredOn(t->t.key().equals("fr-eng:gate-shortfall:"+legacyId)).singleElement()
                .satisfies(t->assertThat(t.amountCents()).isEqualTo(72000L));
        assertThat(reminders).noneMatch(t->t.key().equals("eng-collect:"+legacyId+":TOPPING"));
        // Advance this isolated project to the actual roof milestone before checking the outstanding roof instalment.
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=CURRENT_DATE WHERE company_id=? AND id=?",store.orgId(),legacyId);
        b02CompletedRoof(legacyId);
        testSqlSession.clearCache(); // JDBC fixture writes bypass the mapper cache in this test transaction.
        reminders=as(engineer,()->todoProvider.list(engineer));
        assertThat(reminders).filteredOn(t->t.key().equals("eng-collect:"+legacyId+":TOPPING")).singleElement()
                .satisfies(t->assertThat(t.amountCents()).isEqualTo(49000L));
    }


    @Test
    @org.springframework.transaction.annotation.Transactional
    void legacyTermUsesOnlyItsClaimAndReturnsReviewInsteadOfZeroOrAnActionableStage() {
        long org=store.orgId(), legacy=IDS.incrementAndGet(), term=IDS.incrementAndGet(), receipt=IDS.incrementAndGet();
        LocalDate day=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")).minusDays(2);
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,customer_name,name,status,manager_user_id,
                    assigned_engineer_user_id,source_type,revision,author_user_id,create_time,update_time)
                VALUES (?,?,'合成客户','历史约定','PENDING_START',?,?,'HANDOVER',1,?,now(),now())
                """,legacy,org,engineer.userId(),engineer.userId(),engineer.userId());
        jdbc.update("INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents) VALUES(?,?,?,'START',100000)",term,org,legacy);
        jdbc.update("""
                INSERT INTO fr_fin_receipt(id,company_id,source_type,source_ref,name,amount_cents,status,received_date,registrar_user_id,method)
                VALUES(?,?,'business',?,'合成收据',70000,'已登记',?,?,'cash')
                """,receipt,org,"legacy:"+receipt,day,finance.userId());
        jdbc.update("""
                INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,transaction_no,occurred_at,
                  file_asset_id,receipt_id,purpose,registrar_user_id) VALUES(?,?,?,'START',50000,?,?,9002,?,'工程预收款',?)
                """,IDS.incrementAndGet(),org,legacy,txn(),day,receipt,finance.userId());
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,receipt_id,company_id,amount_cents,status,reason,operator_user_id,refund_direction,date)
                VALUES(?,?,?,10000,'已核实','合成退回',?,'client',?)
                """,IDS.incrementAndGet(),receipt,org,finance.userId(),day.plusDays(1));
        for(var reader:java.util.List.of(engineer,finance,fixture.post(org,"boss",null))) {
            var rows=as(reader,()->collectionService.summary(reader,legacy,true));
            assertThat(rows).singleElement().satisfies(row->assertThat(row)
                .containsEntry("agreementTermId",Long.toString(term)).containsEntry("engineeringAgreement",true)
                .containsEntry("confirmedCents",40000L).containsEntry("remainingCents",60000L)
                .doesNotContainKeys("stageId","engineeringAgreementNeedsReview"));
        }
        // Presentation was previously using all 700 - 100. Do not silently rewrite delivery behavior.
        jdbc.update("UPDATE fr_eng_collection_term SET amount_cents=60000 WHERE id=?",term);
        assertThat(as(engineer,()->collectionService.summary(engineer,legacy,true)).get(0))
                .containsEntry("remainingCents",20000L).containsEntry("legacyDeliveryPending",false);
        jdbc.update("UPDATE fr_fin_receipt SET deleted=true WHERE id=?",receipt);
        assertThat(as(engineer,()->collectionService.summary(engineer,legacy,true)).get(0))
                .containsEntry("engineeringAgreementNeedsReview",true)
                .containsEntry("expectedCents",60000L).doesNotContainKeys("stageId","confirmedCents","remainingCents");
        var reminders=as(engineer,()->todoProvider.list(engineer));
        assertThat(reminders).filteredOn(t->t.key().equals("eng-collect:"+legacy+":START")).singleElement().satisfies(t->{
            assertThat(t.amountCents()).isNull();
            assertThat(t.title()).contains("待核");
            assertThat(t.appPath()).startsWith("/pages/build/record/index?id="+legacy+"&view=collection&stage=START&")
                    .contains("&agreementTermId=").endsWith("&todoReadOnly=1");
            assertThat(t.actionable()).isFalse();
        });
        assertThat(reminders).noneMatch(t->t.key().equals("fr-eng:gate-shortfall:"+legacy));
    }

    @Test
    @org.springframework.transaction.annotation.Transactional
    void voidingASignedContractDoesNotRestoreItsLegacyProjectExpectations() {
        long legacyId = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,customer_id,customer_name,name,status,manager_user_id,
                    assigned_engineer_user_id,source_type,revision,author_user_id,create_time,update_time)
                VALUES (?,?,?,'合成客户','转合同旧工程','PENDING_START',?,?,'HANDOVER',1,?,now(),now())
                """, legacyId, store.orgId(), customerId, engineer.userId(), engineer.userId(), engineer.userId());
        long legacyTerm = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents)
                VALUES (?,?,?,'START',200000)
                """, legacyTerm, store.orgId(), legacyId);
        Long contractId = jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",
                Long.class, projectId);
        assertThat(as(finance, () -> collectionService.summary(finance, legacyId))).isNotEmpty();

        as(engineer, () -> contracts.void_(engineer, contractId, "合成合同作废", revisionOf(contractId), idem()));

        assertThat(as(finance, () -> collectionService.summary(finance, legacyId))).isEmpty();
        // A project with an explicit link must also not fall back to the old amount.
        assertThat(as(finance, () -> collectionService.summary(finance, projectId))).isEmpty();
        assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_eng_collection_term WHERE id=?",
                Long.class, legacyTerm)).isEqualTo(200000L);
    }

    @Test
    void singleCountStructureOneReceiptOneStage() {
        as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(25_000_000L, "bank", txn(), LocalDate.now()), idem()));
        long receiptId = jdbc.queryForObject(
                "SELECT receipt_id FROM fr_sale_stage_receipt WHERE stage_id = ?", Long.class, signStageId);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM fr_sale_stage_receipt WHERE receipt_id = ?",
                Long.class, receiptId)).isEqualTo(1L);

        // 同一笔 receipt 归另一期（BASE_DONE）→ uk_fr_sale_stage_receipt 结构拒绝（单次计数的结构保证）
        // R1 P2-1：INSERT 列齐全（排除非空约束干扰）+ 断言 DuplicateKey/SQLState 23505/约束名——防唯一约束反证假绿
        long baseStageId = stageRowOf(contractsActiveId(), "BASE_DONE");
        long contractId = contractsActiveId();
        assertThatThrownBy(() -> jdbc.update("INSERT INTO fr_sale_stage_receipt (id, company_id, contract_id, stage_id, "
                        + "receipt_id, amount_cents) VALUES (?, ?, ?, ?, ?, 100)",
                IDS.incrementAndGet(), store.orgId(), contractId, baseStageId, receiptId))
                .isInstanceOfSatisfying(org.springframework.dao.DuplicateKeyException.class, e -> {
                    org.postgresql.util.PSQLException pg = findPg(e);
                    assertThat((Object) pg).as("根因应为 PG 异常").isNotNull();
                    assertThat(pg.getSQLState()).as("SQLState=23505 唯一约束冲突").isEqualTo("23505");
                    assertThat(pg.getServerErrorMessage().getConstraint()).as("约束名").isEqualTo("uk_fr_sale_stage_receipt");
                });

        // 期次读数不串：SIGN_AFTER 含该笔、BASE_DONE 恒 0
        assertThat(unifiedStages.stageCollectedCents(engineer, contractsActiveId(), SIGN_AFTER)).isEqualTo(25_000_000L);
        assertThat(unifiedStages.stageCollectedCents(engineer, contractsActiveId(), "BASE_DONE")).isZero();
    }

    @Test
    void dunningWaitsForTheProjectBeforeTakingTheContractLock() throws Exception {
        long contractId = contractsActiveId();
        var pool = java.util.concurrent.Executors.newSingleThreadExecutor();
        var waitingPid = new java.util.concurrent.atomic.AtomicInteger();
        var pending = new java.util.concurrent.atomic.AtomicReference<java.util.concurrent.Future<java.util.List<java.util.Map<String,Object>>>>();
        currentPost.use(engineer);
        try {
            new org.springframework.transaction.support.TransactionTemplate(transactions).executeWithoutResult(status -> {
                jdbc.queryForObject("SELECT id FROM fr_eng_project WHERE id=? FOR UPDATE", Long.class, projectId);
                int holdingPid = jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class);
                pending.set(pool.submit(() -> {
                    TenantContextHolder.setTenantId(store.orgId());
                    try {
                        return new org.springframework.transaction.support.TransactionTemplate(transactions).execute(tx -> {
                            waitingPid.set(jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                            return followupService.dunning(engineer, projectId,
                                    new EngFollowupService.DunningCommand(SIGN_AFTER, LocalDate.now().plusDays(1), "并发催收"), idem());
                        });
                    } finally { TenantContextHolder.clear(); }
                }));
                boolean waiting = false;
                for (int attempt = 0; attempt < 250; attempt++) {
                    if (waitingPid.get() != 0 && Boolean.TRUE.equals(jdbc.queryForObject(
                            "SELECT ? = ANY(pg_blocking_pids(?))", Boolean.class, holdingPid, waitingPid.get()))) {
                        waiting = true; break;
                    }
                    try { Thread.sleep(20); }
                    catch (InterruptedException error) { Thread.currentThread().interrupt(); throw new IllegalStateException(error); }
                }
                assertThat(waiting).as("催收正在等待本事务持有的工程锁").isTrue();
                // With the old lock order the waiting dunning request already owns
                // this contract lock; NOWAIT proves the inversion without hanging.
                assertThat(jdbc.queryForObject("SELECT id FROM fr_sale_contract WHERE id=? FOR UPDATE NOWAIT", Long.class, contractId)).isEqualTo(contractId);
                collectionService.register(finance, projectId,
                        new EngCollectionService.CollectCommand(SIGN_AFTER, new java.math.BigDecimal("100.00"), txn(), LocalDate.now(), 9002L), idem());
            });
            assertThat(pending.get().get(10, java.util.concurrent.TimeUnit.SECONDS)).hasSize(1);
            assertThat(unifiedStages.stageCollectedCents(engineer, contractId, SIGN_AFTER)).isEqualTo(10000);
            assertThat(jdbc.queryForObject("SELECT revision FROM fr_eng_project WHERE id=?", Long.class, projectId)).isEqualTo(3);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_followup WHERE project_id=?", Long.class, projectId)).isEqualTo(1);
        } finally { pool.shutdownNow(); currentPost.clear(); }
    }

    @Resource private SalePaymentProjectDatesAdapter projectDates;

    @Resource private org.mybatis.spring.SqlSessionTemplate roofSession;

    @Test @org.springframework.transaction.annotation.Transactional
    void pairedSequentialRoofReceiptOriginal() {
        // This engineering module does not install the optional commissioning module.
        // No handover is involved: the original below is the existing signed contract.
        jdbc.execute("""
                CREATE TEMP TABLE fr_customer_engineering_handover(tenant_id bigint,company_id bigint,customer_id bigint,
                  frozen jsonb,status text,project_id bigint,created_at timestamptz) ON COMMIT DROP;
                CREATE TEMP TABLE fr_commission(id bigint,company_id bigint,customer_id bigint,handover_version int,status text) ON COMMIT DROP;
                CREATE TEMP TABLE fr_commission_handover(company_id bigint,commission_id bigint,version int,status text,
                  source_mode text,payment_plan_snapshot jsonb,create_time timestamptz) ON COMMIT DROP;
                """);
        var today=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        long contract=contractsActiveId(),roof=IDS.incrementAndGet(),stage=stageRowOf(contract,"CAP_DONE");
        var financeTodos=new cn.iocoder.yudao.module.franchise.finance.todo.ContractReceivableTodoProvider(jdbc,
                cn.iocoder.yudao.module.franchise.test.FakeSystemDirectory.INSTANCE);
        var dates=projectDates;
        var term=new cn.iocoder.yudao.module.franchise.api.SalePaymentProjectDatesPort.Term(stage,"CAP_DONE","LEGACY_TOPPING",null,null,1,false);
        jdbc.update("UPDATE fr_sale_contract SET signed_date=? WHERE id=?",today.minusDays(12),contract);
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=?,payment_plan_version=1 WHERE id=?",today.minusDays(10),projectId);
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,milestone,status,end_date,completed_at)
                VALUES (?,?,?,9,'原封顶节点','TOPPING','DONE',?,?)
                """,roof,store.orgId(),projectId,today.plusDays(5),today.minusDays(1));
        var actual=today.minusDays(1);
        java.util.function.Supplier<cn.iocoder.yudao.module.platform.workflow.TodoItem> engineering=()->as(engineer,()->todoProvider.list(engineer)).stream()
                .filter(t->t.key().equals("eng-collect:"+projectId+":CAP_DONE")).findFirst().orElseThrow();
        java.util.function.Supplier<java.util.Map<String,Object>> original=()->as(engineer,()->collectionService.summary(engineer,projectId,true)).stream()
                .filter(t->"CAP_DONE".equals(t.get("stage"))).findFirst().orElseThrow();
        assertThat(dates.dueDates(store.orgId(),contract,java.util.List.of(term),today)).containsEntry(stage,actual);
        assertThat(original.get()).containsEntry("due",actual);
        var financeOriginal=as(finance,()->financeTodos.list(finance)).stream().filter(t->t.key().endsWith(":"+stage)).findFirst().orElseThrow();
        assertThat(financeOriginal.since().toLocalDate()).isEqualTo(actual);
        assertThat(financeOriginal.appPath()).contains("homeStage="+stage+"&homeStageVersion=1");
        assertThat(engineering.get().status()).isEqualTo("overdue");
        assertThat(engineering.get().appPath()).contains("&contractId="+contract+"&","&installmentId="+stage+"&","&installmentVersion=1");
        var total=engineering.get().amountCents();
        long half=total/2;
        long receiptBefore=jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,store.orgId());
        var first=new EngCollectionService.CollectCommand("CAP_DONE",BigDecimal.valueOf(half,2),null,today,9002L,stage,1L,"cash");
        var declaration=((Number)as(engineer,()->collectionService.register(engineer,projectId,first,idem())).get("declarationId")).longValue();
        assertThat(engineering.get().amountCents()).isEqualTo(total-half);
        assertThat(engineering.get().actionable()).isTrue();
        assertThat(original.get()).containsEntry("confirmedCents",0L).containsEntry("pendingCents",half);
        var second=new EngCollectionService.CollectCommand("CAP_DONE",BigDecimal.valueOf(total-half,2),null,today,9003L,stage,1L,"cash");
        as(engineer,()->collectionService.register(engineer,projectId,second,idem()));
        assertThat(engineering.get().actionable()).isFalse();
        assertThat(engineering.get().appPath()).contains("&installmentId="+stage+"&").endsWith("&todoReadOnly=1");
        assertThat(engineering.get().title()).contains("待财务核实");
        assertThat(original.get()).containsEntry("confirmedCents",0L).containsEntry("remainingCents",total).containsEntry("pendingCents",total);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,store.orgId())).isEqualTo(receiptBefore);
        as(finance,()->contracts.confirmDeclaration(finance,declaration,new SaleContractService.DeclarationConfirmation("现金","cash"),idem()));
        assertThat(unifiedStages.stageCollectedCents(engineer,contract,"CAP_DONE")).isEqualTo(half);
        assertThat(original.get()).containsEntry("confirmedCents",half).containsEntry("remainingCents",total-half).containsEntry("pendingCents",total-half);
    }

    @Test @org.springframework.transaction.annotation.Transactional
    void engineSalesAndFinanceTraceTheSameLegacyRoofOriginalNotItsPlannedEnd() {
        // This engineering module does not install the optional commissioning module.
        // No handover is involved: the original below is the existing signed contract.
        jdbc.execute("""
                CREATE TEMP TABLE fr_customer_engineering_handover(tenant_id bigint,company_id bigint,customer_id bigint,
                  frozen jsonb,status text,project_id bigint,created_at timestamptz) ON COMMIT DROP;
                CREATE TEMP TABLE fr_commission(id bigint,company_id bigint,customer_id bigint,handover_version int,status text) ON COMMIT DROP;
                CREATE TEMP TABLE fr_commission_handover(company_id bigint,commission_id bigint,version int,status text,
                  source_mode text,payment_plan_snapshot jsonb,create_time timestamptz) ON COMMIT DROP;
                """);
        var today=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        long contract=contractsActiveId(),roof=IDS.incrementAndGet(),stage=stageRowOf(contract,"CAP_DONE");
        var financeTodos=new cn.iocoder.yudao.module.franchise.finance.todo.ContractReceivableTodoProvider(jdbc,
                cn.iocoder.yudao.module.franchise.test.FakeSystemDirectory.INSTANCE);
        var dates=projectDates;
        var term=new cn.iocoder.yudao.module.franchise.api.SalePaymentProjectDatesPort.Term(stage,"CAP_DONE","LEGACY_TOPPING",null,null,1,false);
        jdbc.update("UPDATE fr_sale_contract SET signed_date=? WHERE id=?",today.minusDays(12),contract);
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=?,payment_plan_version=1 WHERE id=?",today.minusDays(10),projectId);
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,milestone,status,end_date,completed_at)
                VALUES (?,?,?,9,'原封顶节点','TOPPING','DONE',?,?)
                """,roof,store.orgId(),projectId,today.plusDays(5),today.minusDays(1));
        assertThat(dates.dueDates(store.orgId(),contract,java.util.List.of(term),today)).containsEntry(stage,today.minusDays(1));
        assertThat(as(engineer,()->todoProvider.list(engineer))).filteredOn(t->t.key().equals("eng-collect:"+projectId+":CAP_DONE"))
                .singleElement().satisfies(t->assertThat(t.status()).isEqualTo("overdue"));
        assertThat(as(finance,()->financeTodos.list(finance))).filteredOn(t->t.key().endsWith(":"+stage))
                .singleElement().satisfies(t->assertThat(t.appPath()).contains("homeStage="+stage+"&homeStageVersion=1"));
        Runnable noDue=()->{
            roofSession.clearCache();
            assertThat(dates.dueDates(store.orgId(),contract,java.util.List.of(term),today)).doesNotContainKey(stage);
            assertThat(as(engineer,()->todoProvider.list(engineer))).noneMatch(t->t.key().equals("eng-collect:"+projectId+":CAP_DONE"));
            assertThat(as(finance,()->financeTodos.list(finance))).noneMatch(t->t.key().endsWith(":"+stage));
        };
        jdbc.update("UPDATE fr_eng_plan_node SET completed_at=? WHERE id=?",today.minusDays(11),roof); noDue.run();
        jdbc.update("UPDATE fr_eng_plan_node SET completed_at=? WHERE id=?",today.minusDays(1),roof);
        jdbc.update("UPDATE fr_eng_project SET payment_plan_version=2 WHERE id=?",projectId); noDue.run();
        jdbc.update("UPDATE fr_eng_project SET payment_plan_version=1 WHERE id=?",projectId);
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,milestone,status,end_date)
                VALUES (?,?,?,10,'并存封顶节点','TOPPING','PENDING',?)
                """,IDS.incrementAndGet(),store.orgId(),projectId,today.plusDays(6));
        roofSession.clearCache();
        assertThat(dates.dueDates(store.orgId(),contract,java.util.List.of(term),today)).doesNotContainKey(stage);
        assertThat(as(engineer,()->todoProvider.list(engineer))).noneMatch(t->t.key().equals("eng-collect:"+projectId+":CAP_DONE"));
        assertThat(as(finance,()->financeTodos.list(finance))).noneMatch(t->t.key().endsWith(":"+stage));
    }

    @Test
    void legacyCollectionTodosKeepTheirOriginalInstallment() {
        assertThat(gateShortfallTodo(engineer).appPath()).isEqualTo("/pages/build/record/index?id=" + projectId + "&view=payments");
        var today=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        jdbc.update("UPDATE fr_eng_project SET actual_start_at=?,payment_plan_version=1 WHERE id=?",today,projectId);
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,milestone,status,end_date,completed_at)
                VALUES (?,?,?,9,'原封顶节点','TOPPING','DONE',?,?)
                """, IDS.incrementAndGet(), store.orgId(), projectId,today,today);
        var todos = as(engineer, () -> todoProvider.list(engineer));
        for (String stage : java.util.List.of("SIGN_AFTER", "BASE_DONE", "CAP_DONE")) {
            var original = todos.stream().filter(t -> t.key().equals("eng-collect:" + projectId + ":" + stage)).findFirst().orElseThrow();
            assertThat(original.appPath()).startsWith("/pages/build/record/index?id=" + projectId + "&view=collection&stage=" + stage+"&")
                    .contains("&installmentId="+stageRowOf(contractsActiveId(),stage)+"&","&contractId="+contractsActiveId()+"&","&installmentVersion=1");
        }
        assertThat(gateShortfallTodo(engineer)).isNull();
    }

    @Resource private org.springframework.context.ApplicationContext context;

    @Test void collectionOriginalUsesTheReadAndWritePermissionsOfTheCurrentAppointment() {
        var permission=org.mockito.Mockito.mock(cn.iocoder.yudao.module.platform.org.SystemDirectory.class);
        var provider=new EngTodoProvider(
                context.getBean(cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectMapper.class),
                context.getBean(cn.iocoder.yudao.module.franchise.engineering.dal.FrEngCollectionTermMapper.class),
                context.getBean(cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeMapper.class),
                context.getBean(cn.iocoder.yudao.module.franchise.engineering.dal.FrEngFollowupMapper.class),
                unifiedStages,jdbc,permission);
        String key="eng-collect:"+projectId+":"+SIGN_AFTER;
        assertThat(as(engineer,()->provider.list(engineer))).noneMatch(t->t.key().equals(key));
        org.mockito.Mockito.when(permission.roleHasPermission("engineer","franchise:engineering:query")).thenReturn(true);
        assertThat(as(engineer,()->provider.list(engineer))).filteredOn(t->t.key().equals(key)).singleElement().satisfies(t->{
            assertThat(t.actionable()).isFalse();
            assertThat(t.appPath()).contains("&installmentId="+signStageId+"&").endsWith("&todoReadOnly=1");
        });
    }

    @Test
    void responsibleEngineerOpensExactCollectionButCashConfirmationStaysWithFinance() {
        var initial=engCollectTodo(engineer);
        assertThat(initial.actionable()).isTrue();
        assertThat(initial.appPath()).contains("&installmentId="+signStageId+"&","&metricPostId="+engineer.postId());
        // A real engineering declaration is not cash. When it covers the balance, only
        // finance may confirm; the engineer still needs the original to learn its status.
        long half=initial.amountCents()/2;
        var day=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        as(engineer,()->followupService.dunning(engineer,projectId,
                new EngFollowupService.DunningCommand(SIGN_AFTER,day.plusDays(1),"提醒业主核实原期款"),idem()));
        var first=new EngCollectionService.CollectCommand(SIGN_AFTER,BigDecimal.valueOf(half,2),null,day,9002L,signStageId,1L,"cash");
        long declaration=((Number)as(engineer,()->collectionService.register(engineer,projectId,first,idem())).get("declarationId")).longValue();
        var partial=engCollectTodo(engineer);
        assertThat(partial.actionable()).isTrue();
        assertThat(partial.amountCents()).isEqualTo(half);
        assertThat(partial.title()).contains("部分款已申报");
        var second=new EngCollectionService.CollectCommand(SIGN_AFTER,BigDecimal.valueOf(half,2),null,day,9003L,signStageId,1L,"cash");
        as(engineer,()->collectionService.register(engineer,projectId,second,idem()));
        var current=as(engineer,()->collectionService.summary(engineer,projectId,true)).stream()
                .filter(row->SIGN_AFTER.equals(row.get("stage"))).findFirst().orElseThrow();
        assertThat(current).containsEntry("remainingCents",half*2).containsEntry("pendingCents",half*2).containsEntry("confirmedCents",0L);
        assertError(()->asRun(engineer,()->followupService.dunning(engineer,projectId,
                new EngFollowupService.DunningCommand(SIGN_AFTER,null,"旧表单的催收"),idem())),ENGINEERING_INPUT_INVALID);
        // Same evidence can still recover the old declaration; a genuinely new claim cannot double count it.
        as(engineer,()->collectionService.register(engineer,projectId,second,idem()));
        var fresh=new EngCollectionService.CollectCommand(SIGN_AFTER,BigDecimal.ONE,null,day,9004L,signStageId,1L,"cash");
        assertThatThrownBy(()->as(engineer,()->collectionService.register(engineer,projectId,fresh,idem())))
                .hasMessageContaining("尚未申报");
        var waiting=engCollectTodo(engineer);
        assertThat(waiting.actionable()).isFalse();
        assertThat(waiting.appPath()).contains("&installmentId="+signStageId+"&").endsWith("&todoReadOnly=1");
        assertThat(waiting.title()).contains("待财务核实");
        assertThat(unifiedStages.stageCollectedCents(engineer,contractsActiveId(),SIGN_AFTER)).isZero();
        as(finance,()->contracts.confirmDeclaration(finance,declaration,new SaleContractService.DeclarationConfirmation("现金","cash"),idem()));
        assertThat(unifiedStages.stageCollectedCents(engineer,contractsActiveId(),SIGN_AFTER)).isEqualTo(half);
        assertThat(engCollectTodo(engineer).actionable()).isFalse();
        assertThat(engCollectTodo(engineer).amountCents()).isEqualTo(half);
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now() WHERE id=?",engineer.postId());
        assertThat(engCollectTodo(engineer)).isNull();
    }

    @Test
    void futureFixedDateCanRecordAnActualEarlyArrivalButCannotBeChased() {
        var today=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        seedProjectWithSignedPlan(java.util.List.of(installment("签约款",40_000_000L,"ON_SIGN"),
                new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null,"指定日期",28_000_000L,null,today.plusDays(14),"DATE",null)),today);
        var contract=contractsActiveId();
        var stage=as(engineer,()->unifiedStages.stageBalances(engineer,contract)).stream().filter(b->"DATE".equals(b.trigger())).findFirst().orElseThrow();
        String key="eng-collect:"+projectId+":"+stage.stage();
        assertThat(as(engineer,()->todoProvider.list(engineer))).noneMatch(t->t.key().equals(key));
        assertThat(as(engineer,()->collectionService.summary(engineer,projectId,true)))
                .filteredOn(r->stage.stageId().equals(r.get("stageId"))).singleElement()
                .satisfies(r->assertThat(r).containsEntry("due",today.plusDays(14)).containsEntry("dunningNotDue",true));
        assertError(()->asRun(engineer,()->followupService.dunning(engineer,projectId,
                new EngFollowupService.DunningCommand(stage.stage(),null,"提前催收"),idem())),ENGINEERING_INPUT_INVALID);
        var early=new EngCollectionService.CollectCommand(stage.stage(),BigDecimal.ONE,null,today,9002L,stage.stageId(),1L,"cash");
        var receipt=as(engineer,()->collectionService.register(engineer,projectId,early,idem()));
        assertThat(receipt).containsEntry("stageStatus","PENDING_CONFIRMATION");
        assertThat(unifiedStages.stageCollectedCents(engineer,contract,stage.stage())).isZero();
        assertThat(as(engineer,()->todoProvider.list(engineer))).noneMatch(t->t.key().equals(key));
        var declarations=new cn.iocoder.yudao.module.franchise.sales.CollectionDeclarationTodoProvider(
                jdbc,context.getBean(cn.iocoder.yudao.module.platform.org.SystemDirectory.class));
        assertThat(as(finance,()->declarations.list(finance))).filteredOn(t->t.key().equals("fr-sale-finance:"+receipt.get("declarationId")))
                .singleElement().satisfies(t->assertThat(t.appPath()).contains("messageObject="+receipt.get("declarationId")));
        // Move only the isolated fixture's due date: the Shanghai boundary changes the projection, not the payment.
        jdbc.update("UPDATE fr_sale_payment_stage SET due_date=? WHERE company_id=? AND id=?",today,store.orgId(),stage.stageId());
        assertThat(as(engineer,()->todoProvider.list(engineer))).filteredOn(t->t.key().equals(key)).singleElement().satisfies(t->{
            assertThat(t.actionable()).isTrue();
            assertThat(t.amountCents()).isEqualTo(stage.expectedCents()-100);
            assertThat(t.appPath()).contains("&installmentId="+stage.stageId()+"&");
        });
    }

    @Test
    void customCollectionTodosKeepTheStableKeyAndAggregateGapOpensPayments() {
        seedProjectWithSignedPlan(java.util.List.of(
                installment("签约定金", 15_000_000L, "ON_SIGN"),
                installment("开工材料款", 25_000_000L, "BEFORE_START"),
                new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null,"原日期款",28_000_000L,null,LocalDate.now(),"DATE",null)));
        long contractId = contractsActiveId();
        var balances = as(engineer, () -> unifiedStages.stageBalances(engineer, contractId));
        var todos = as(engineer, () -> todoProvider.list(engineer));
        assertThat(balances).hasSize(3);
        for (var balance : balances) {
            var original = todos.stream().filter(t -> t.key().equals("eng-collect:" + projectId + ":" + balance.stage())).findFirst().orElseThrow();
            assertThat(original.appPath()).startsWith("/pages/build/record/index?id=" + projectId + "&view=collection&stage=" + balance.stage()+"&")
                    .contains("&installmentId="+balance.stageId()+"&","&contractId="+contractId+"&","&installmentVersion="+balance.planVersion());
            assertThat(original.title()).startsWith(balance.label());
            assertThat(original.amountCents()).isEqualTo(balance.expectedCents() - balance.collectedCents());
        }
        assertThat(gateShortfallTodo(engineer).amountCents()).isEqualTo(40_000_000L);
        assertThat(gateShortfallTodo(engineer).appPath()).isEqualTo("/pages/build/record/index?id=" + projectId + "&view=payments");
        PostSnapshot other = fixture.post(store.orgId(), "engineer", store.salesTeamB());
        assertThat(as(other, () -> todoProvider.list(other)))
                .noneMatch(t -> t.key().contains(":" + projectId));
    }

    // Production closeout queries are deliberately read-only and separate from mutations.
    private String closeoutAuditQuery(String name, String companies, String tests) throws java.io.IOException {
        java.nio.file.Path cursor=java.nio.file.Path.of("").toAbsolutePath();
        java.nio.file.Path file=null;
        while(cursor!=null && file==null) {
            for(String prefix:java.util.List.of("script/platform/","平台程序/script/platform/")) {
                var candidate=cursor.resolve(prefix+name);
                if(java.nio.file.Files.isRegularFile(candidate)) {file=candidate;break;}
            }
            cursor=cursor.getParent();
        }
        if(file==null)throw new java.io.IOException("Missing closeout audit "+name);
        String source=java.nio.file.Files.readString(file);
        assertThat(source).contains("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;","ROLLBACK;","-- BEGIN AUDIT QUERY","-- END AUDIT QUERY");
        return source.split("-- BEGIN AUDIT QUERY",2)[1].split("-- END AUDIT QUERY",2)[0]
                .replace(":'tenant'",Long.toString(store.orgId()))
                .replace(":'company_ids'","'"+companies+"'")
                .replace(":'test_org_ids'","'"+tests+"'");
    }

    @Test
    void historicalCloseoutInventoryKeepsScopeAndOriginalFacts() throws Exception {
        long org=store.orgId();
        String companies="["+org+"]";
        long unlinked=IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,customer_id,name,status,manager_user_id,
                    source_type,revision,author_user_id,create_time,update_time)
                VALUES (?,?,?,'审计未关联合同','PENDING_START',?,'MANUAL',1,?,now(),now())
                """,unlinked,org,customerId,engineer.userId(),engineer.userId());
        long book=IDS.incrementAndGet();
        jdbc.update("INSERT INTO fr_fin_book(id,company_id,name) VALUES (?,?,'历史无来源账本')",book,org);
        long oldReceiptCount=jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,org);
        var report=jdbc.queryForList(closeoutAuditQuery("historical-finance-linkage-audit.sql",companies,companies));
        assertThat(report.get(0)).containsEntry("review_code","SCOPE_OK");
        assertThat(report).anySatisfy(row->assertThat(row).containsEntry("kind","FINANCE_TOTALS").containsEntry("company_id",Long.toString(org)).containsEntry("test_org",true));
        var totals=report.stream().filter(row->"FINANCE_TOTALS".equals(row.get("kind"))).findFirst().orElseThrow();
        String totalsDetails=String.valueOf(totals.get("details"));
        assertThat(totalsDetails).contains("payableCount","abnormalFundCount","pendingAbnormalFundGrossCents",
                "transactionIdentityByOwnerType","receiptRevisionCount","receiptSourceFacts","payableSourceFacts");
        assertThat(report).anySatisfy(row->assertThat(row).containsEntry("kind","PROJECT_CONTRACT").containsEntry("record_id",Long.toString(unlinked)).containsEntry("review_code","REVIEW_UNLINKED_MAIN_PROJECT"));
        assertThat(report).anySatisfy(row->assertThat(row).containsEntry("kind","PRELIMINARY_BOOK").containsEntry("record_id",Long.toString(book)).containsEntry("review_code","REVIEW_MISSING_BOOK_CUSTOMER"));
        var other=fixture.store();
        jdbc.update("INSERT INTO system_dept(id,name,status,deleted,tenant_id) VALUES(?,'审计外租户门店',0,0,?) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id",other.orgId(),other.orgId());
        var rejected=jdbc.queryForList(closeoutAuditQuery("historical-finance-linkage-audit.sql","["+org+","+other.orgId()+"]","[]"));
        assertThat(rejected).hasSize(1);
        assertThat(rejected.get(0)).containsEntry("review_code","INVALID_SCOPE");
        assertThat(jdbc.queryForList(closeoutAuditQuery("historical-finance-linkage-audit.sql","["+org+","+org+"]","[]"))).hasSize(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,org)).isEqualTo(oldReceiptCount);
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",Long.class,unlinked)).isNull();
        assertThat(jdbc.queryForObject("SELECT customer_id FROM fr_fin_book WHERE id=?",Long.class,book)).isNull();
    }

    @Test
    void dateRetentionInventoryFindsCandidatesWithoutChangingContractOrDeliveryGate() throws Exception {
        LocalDate fixedDate=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")).plusDays(30);
        seedProjectWithSignedPlan(java.util.List.of(
                installment("开工款",40_000_000L,"BEFORE_START"),
                new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null,"待核固定日期款",18_000_000L,null,fixedDate,"DATE",null),
                installment("交付后款",10_000_000L,"ON_FINISH")));
        long contractId=contractsActiveId(),org=store.orgId();
        long stage=jdbc.queryForObject("SELECT id FROM fr_sale_payment_stage WHERE contract_id=? AND trigger_type='DATE'",Long.class,contractId);
        var rows=jdbc.queryForList(closeoutAuditQuery("delivery-date-retention-audit.sql","["+org+"]","[]"));
        assertThat(rows.get(0)).containsEntry("review_code","SCOPE_OK");
        var item=rows.stream().filter(row->Long.toString(stage).equals(row.get("record_id"))).findFirst().orElseThrow();
        assertThat(item).containsEntry("kind","DATE_STAGE").containsEntry("related_id",Long.toString(projectId))
                .containsEntry("review_code","REVIEW_DATE_GATE_CLAUSE");
        String details=String.valueOf(item.get("details"));
        assertThat(details).contains("gateGapCents","18000000",fixedDate.toString(),"FROZEN");
        assertThat(jdbc.queryForObject("SELECT after_delivery FROM fr_sale_payment_stage WHERE id=?",Boolean.class,stage)).isFalse();
        assertThat(jdbc.queryForObject("SELECT delivered_at FROM fr_eng_closure WHERE project_id=?",LocalDate.class,projectId)).isNull();
        var rejected=jdbc.queryForList(closeoutAuditQuery("delivery-date-retention-audit.sql","[]","[]"));
        assertThat(rejected).hasSize(1);
        assertThat(rejected.get(0)).containsEntry("review_code","INVALID_SCOPE");
    }


    @Test
    void dateRetentionInventoryMarksMultipleLegacyProjectFallbacksAsAmbiguousOnce() throws Exception {
        LocalDate fixedDate=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")).plusDays(45);
        seedProjectWithSignedPlan(java.util.List.of(
                installment("开工款",40_000_000L,"BEFORE_START"),
                new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null,"待核固定日期款",18_000_000L,null,fixedDate,"DATE",null),
                installment("交付后款",10_000_000L,"ON_FINISH")));
        long contractId=contractsActiveId(),org=store.orgId();
        long stage=jdbc.queryForObject("SELECT id FROM fr_sale_payment_stage WHERE contract_id=? AND company_id=? AND trigger_type='DATE'",
                Long.class,contractId,org);
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE company_id=? AND id=?",org,projectId);
        long second=IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,customer_id,customer_name,name,status,
                    manager_user_id,assigned_engineer_user_id,sale_contract_id,source_commission_id,source_type,
                    revision,author_user_id,create_time,update_time)
                VALUES (?,?,?,'陈先生','第二个未关联合同工程','PENDING_START',?,?,NULL,?,'HANDOVER',1,?,now(),now())
                """,second,org,customerId,engineer.userId(),engineer.userId(),IDS.incrementAndGet(),engineer.userId());
        var rows=jdbc.queryForList(closeoutAuditQuery("delivery-date-retention-audit.sql","["+org+"]","[]"));
        var dateRows=rows.stream().filter(row->"DATE_STAGE".equals(row.get("kind"))
                && Long.toString(stage).equals(row.get("record_id"))).toList();
        assertThat(dateRows).hasSize(1);
        assertThat(dateRows.get(0)).containsEntry("review_code","REVIEW_AMBIGUOUS_PROJECT_LINK");
        var details=new com.fasterxml.jackson.databind.ObjectMapper().readTree(String.valueOf(dateRows.get(0).get("details")));
        assertThat(details.path("projectLink").asText()).isEqualTo("AMBIGUOUS_FALLBACK");
        assertThat(details.path("fallbackProjectCandidates").intValue()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",Long.class,projectId)).isNull();
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",Long.class,second)).isNull();
    }

    @Test
    void dateAuditKeepsVoidedFrozenContractAndDoesNotApplyOutOfScopeRefund() throws Exception {
        LocalDate today=LocalDate.now(java.time.ZoneId.of("Asia/Shanghai"));
        LocalDate due=today.plusDays(45);
        seedProjectWithSignedPlan(java.util.List.of(
                installment("开工款",40_000_000L,"BEFORE_START"),
                new cn.iocoder.yudao.module.franchise.sales.PaymentPlanRules.Input(null,"待核固定日期款",10_000L,null,due,"DATE",null),
                installment("交付后款",27_990_000L,"ON_FINISH")));
        long contractId=contractsActiveId(),org=store.orgId();
        long stage=jdbc.queryForObject("SELECT id FROM fr_sale_payment_stage WHERE contract_id=? AND company_id=? AND trigger_type='DATE'",
                Long.class,contractId,org);
        as(finance,()->contracts.collect(finance,stage,
                new cn.iocoder.yudao.module.franchise.sales.SaleContractService.CollectCommand(
                        10000,"bank",txn(),today),idem()));
        long receipt=jdbc.queryForObject("SELECT receipt_id FROM fr_sale_stage_receipt WHERE company_id=? AND stage_id=?",
                Long.class,org,stage);
        as(engineer,()->contracts.void_(engineer,contractId,"核查作废合同尾款",revisionOf(contractId),idem()));
        long otherCompany=IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,receipt_id,company_id,amount_cents,status,reason,
                    operator_user_id,refund_direction,date,create_time)
                VALUES (?,?,?,10000,'已核实','错误跨公司退款引用',?,'client',CURRENT_DATE,now())
                """,IDS.incrementAndGet(),receipt,otherCompany,finance.userId());

        var financeRows=jdbc.queryForList(closeoutAuditQuery("historical-finance-linkage-audit.sql","["+org+"]","[]"));
        var totals=financeRows.stream().filter(row->"FINANCE_TOTALS".equals(row.get("kind"))).findFirst().orElseThrow();
        assertThat(String.valueOf(totals.get("details"))).contains("crossCompanyRefundReferenceCount");
        assertThat(financeRows).anySatisfy(row->{
            assertThat(row.get("kind")).isEqualTo("REFUND_CROSS_COMPANY_RECEIPT");
            assertThat(row.get("review_code")).isEqualTo("REVIEW_CROSS_COMPANY_REFUND_REFERENCE");
            assertThat(row.get("record_id")).isNull();
            assertThat(row.get("related_id")).isEqualTo(Long.toString(receipt));
        });

        var dateRows=jdbc.queryForList(closeoutAuditQuery("delivery-date-retention-audit.sql","["+org+"]","[]"));
        var item=dateRows.stream().filter(row->Long.toString(stage).equals(row.get("record_id"))).findFirst().orElseThrow();
        assertThat(item.get("review_code")).isEqualTo("REVIEW_CROSS_COMPANY_REFUND_REFERENCE");
        var details=new com.fasterxml.jackson.databind.ObjectMapper().readTree(String.valueOf(item.get("details")));
        assertThat(details.path("contractStatus").asText()).isEqualTo("VOIDED");
        assertThat(details.path("projectLink").asText()).isEqualTo("FROZEN");
        assertThat(details.path("crossCompanyRefundCount").intValue()).isEqualTo(1);
        assertThat(details.path("gateNetCents").asText()).isEqualTo("10000");
        assertThat(details.path("gateGapCents").asText()).isEqualTo("0");
        assertThat(jdbc.queryForObject("SELECT deleted FROM fr_sale_payment_stage WHERE id=?",Boolean.class,stage)).isFalse();
        assertThat(jdbc.queryForObject("SELECT status FROM fr_sale_contract WHERE id=?",String.class,contractId)).isEqualTo("VOIDED");
    }

    // ========== helpers ==========

    private static org.postgresql.util.PSQLException findPg(Throwable e) {
        Throwable t = e;
        while (t != null) {
            if (t instanceof org.postgresql.util.PSQLException) {
                return (org.postgresql.util.PSQLException) t;
            }
            t = t.getCause();
        }
        return null;
    }

    private long contractsActiveId() {
        return jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id = ?", Long.class, projectId);
    }

    private TodoItem engCollectTodo(PostSnapshot post) {
        return as(post, () -> todoProvider.list(post)).stream()
                .filter(t -> t.key().equals("fr-eng:eng-collect:" + projectId + ":SIGN_AFTER")
                        || t.key().equals("eng-collect:" + projectId + ":SIGN_AFTER"))
                .findFirst().orElse(null);
    }

    private TodoItem gateShortfallTodo(PostSnapshot post) {
        return as(post, () -> todoProvider.list(post)).stream()
                .filter(t -> t.key().equals("fr-eng:gate-shortfall:" + projectId))
                .findFirst().orElse(null);
    }

    private long stageRowOf(long contractId, String stage) {
        SalePaymentStageDO row = stageRows.selectByContract(contractId).stream()
                .filter(t -> stage.equals(t.getStage())).findFirst().orElseThrow();
        return row.getId();
    }

    @Test
    void signedStagesHaveTheSameProjectionForBothReadFormats() {
        var old=as(engineer,()->collectionService.summary(engineer,projectId));
        var modern=as(engineer,()->collectionService.summary(engineer,projectId,true));
        assertThat(old).isNotEmpty().isEqualTo(modern);
    }

    /** Keep the old preparation input and the new receipt review state independent. */
    @Test
    @org.springframework.transaction.annotation.Transactional
    void legacyPrepareKeepsFaceAmountsWhenReceiptReviewIsOptIn() throws Exception {
        long project=IDS.incrementAndGet(),company=store.orgId(),missing=IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,customer_name,name,status,manager_user_id,assigned_engineer_user_id,
                    source_type,revision,author_user_id,create_time,update_time)
                VALUES(?,?,'合成客户','旧版说明测试','PENDING_START',?,?,'MANUAL',1,?,now(),now())
                """,project,company,engineer.userId(),engineer.userId(),engineer.userId());
        for(var term:Map.of("SIGN_AFTER",12345L,"BASE_DONE",100000L,"CAP_DONE",0L).entrySet())
            jdbc.update("INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents) VALUES(?,?,?,?,?)",
                    IDS.incrementAndGet(),company,project,term.getKey(),term.getValue());
        jdbc.update("""
                INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,transaction_no,occurred_at,
                  file_asset_id,receipt_id,purpose,registrar_user_id)
                VALUES(?,?,?,'BASE_DONE',70000,?,?,9002,?,'基础完成款',?)
                """,IDS.incrementAndGet(),company,project,txn(),LocalDate.now().minusDays(2),missing,engineer.userId());
        var collections=new cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngCollectionController();
        var plan=new cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngPlanController();
        org.springframework.test.util.ReflectionTestUtils.setField(collections,"currentPost",currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(collections,"collections",collectionService);
        org.springframework.test.util.ReflectionTestUtils.setField(plan,"currentPost",currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(plan,"plans",planService);
        var mvc=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(collections,plan).build();
        var mapper=new com.fasterxml.jackson.databind.ObjectMapper().findAndRegisterModules();
        var url="/franchise/engineering/"+project;
        try {
            currentPost.use(engineer);
            var stages=mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(url+"/collections"))
                    .andReturn().getResponse();
            assertThat(stages.getStatus()).isEqualTo(200);
            var compatible=mapper.readTree(stages.getContentAsString()).path("data");
            assertThat(compatible.has("receivableView")).isFalse();
            var byStage=new java.util.LinkedHashMap<String,Integer>();
            compatible.path("stages").forEach(row->byStage.put(row.path("stage").asText(),row.path("expectedCents").asInt(-1)));
            assertThat(byStage).containsExactlyInAnyOrderEntriesOf(Map.of("SIGN_AFTER",12345,"BASE_DONE",100000,"CAP_DONE",0));
            var negotiated=mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(url+"/collections")
                    .param("receivableView","verified-v1")).andReturn().getResponse();
            assertThat(negotiated.getStatus()).isEqualTo(200);
            var verified=mapper.readTree(negotiated.getContentAsString()).path("data");
            assertThat(verified.path("receivableView").asText()).isEqualTo("verified-v1");
            var base=java.util.stream.StreamSupport.stream(verified.path("stages").spliterator(),false)
                    .filter(row->"BASE_DONE".equals(row.path("stage").asText())).findFirst().orElseThrow();
            assertThat(base.path("engineeringAgreementNeedsReview").asBoolean()).isTrue();
            assertThat(base.path("expectedCents").asInt()).isEqualTo(100000);
            assertThat(base.has("confirmedCents") || base.has("remainingCents")).isFalse();

            // A note-only save sends the exact face amounts the retained legacy GET exposed.
            var posted=mapper.createArrayNode().add(mapper.createObjectNode()
                    .put("total",java.math.BigDecimal.valueOf(byStage.values().stream().mapToLong(Integer::longValue).sum(),2))
                    .put("signAfter",java.math.BigDecimal.valueOf(byStage.get("SIGN_AFTER"),2))
                    .put("baseDone",java.math.BigDecimal.valueOf(byStage.get("BASE_DONE"),2))
                    .put("capDone",java.math.BigDecimal.valueOf(byStage.get("CAP_DONE"),2))
                    .put("contractAssetId",9002L).put("note","只更新原说明"));
            var save=mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(url+"/prepare")
                   .header("Idempotency-Key",idem()).contentType("application/json").content(posted.get(0).toString()))
                   .andReturn().getResponse();
            assertThat(save.getStatus()).isEqualTo(200);
            assertThat(mapper.readTree(save.getContentAsString()).path("code").asInt(-1)).isZero();
            long baseCents = jdbc.queryForObject("SELECT amount_cents FROM fr_eng_collection_term WHERE company_id=? AND project_id=? AND stage='BASE_DONE'",Long.class,company,project);
            long total = jdbc.queryForObject("SELECT contract_total_cents FROM fr_eng_project WHERE id=?",Long.class,project);
            assertThat(baseCents).isEqualTo(100000L);
            assertThat(total).isEqualTo(112345L);
        } finally { currentPost.clear(); }
    }

    private long revisionOf(long contractId) {
        return jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id = ?", Long.class, contractId);
    }

    private void asRun(PostSnapshot post, Runnable action) {
        currentPost.use(post);
        try {
            action.run();
        } finally {
            currentPost.clear();
        }
    }

    private <T> T as(PostSnapshot post, java.util.function.Supplier<T> action) {
        currentPost.use(post);
        try {
            return action.get();
        } finally {
            currentPost.clear();
        }
    }

    private static String idem() {
        return "idem-" + IDS.incrementAndGet();
    }

    private static String txn() {
        return "TXN" + IDS.incrementAndGet();
    }
}
