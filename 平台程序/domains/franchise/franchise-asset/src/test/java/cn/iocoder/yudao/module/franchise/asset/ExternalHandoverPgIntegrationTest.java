package cn.iocoder.yudao.module.franchise.asset;

import cn.iocoder.yudao.framework.common.enums.UserTypeEnum;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.api.*;
import cn.iocoder.yudao.module.franchise.commission.*;
import cn.iocoder.yudao.module.franchise.commission.ExternalCommissionModel.RequestCommand;
import cn.iocoder.yudao.module.franchise.commission.ExternalCommissionModel.ResultCommand;
import cn.iocoder.yudao.module.franchise.commission.ExternalHandoverModel.*;
import cn.iocoder.yudao.module.franchise.content.content.ContentDraftService;
import cn.iocoder.yudao.module.franchise.content.content.ContentGrowthService;
import cn.iocoder.yudao.module.franchise.content.content.ContentPublicationCoverService;
import cn.iocoder.yudao.module.franchise.content.content.ContentPublicationService;
import cn.iocoder.yudao.module.franchise.content.content.ContentPublisherAccountService;
import cn.iocoder.yudao.module.franchise.content.content.ContentTaskService;
import cn.iocoder.yudao.module.franchise.content.dal.FrContentTaskDO;
import cn.iocoder.yudao.module.franchise.crm.*;
import cn.iocoder.yudao.module.franchise.crm.workflow.*;
import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.Attachment;
import cn.iocoder.yudao.module.franchise.engineering.*;
import cn.iocoder.yudao.module.franchise.engineering.content.*;
import cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngClosureController;
import cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngCollectionController;
import cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngMaterialController;
import cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngPlanController;
import cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngProjectController;
import cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngRectificationController;
import cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes;
import cn.iocoder.yudao.module.franchise.finance.EngineeringLedgerQueryAdapter;
import cn.iocoder.yudao.module.franchise.finance.EngineeringPayableAdapter;
import cn.iocoder.yudao.module.franchise.finance.FinPermissions;
import cn.iocoder.yudao.module.franchise.finance.FinProjectLedgerService;
import cn.iocoder.yudao.module.franchise.finance.FinRefundService;
import cn.iocoder.yudao.module.franchise.finance.todo.ContractReceivableTodoProvider;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinanceController;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.sales.*;
import cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO;
import cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageDO;
import cn.iocoder.yudao.module.franchise.sales.controller.admin.SalesController;
import cn.iocoder.yudao.module.franchise.sales.todo.SalesTodoProvider;
import cn.iocoder.yudao.module.franchise.test.FakeSystemDirectory;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.authz.PostPermissionEvaluator;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.org.controller.admin.StaffProfileController;
import cn.iocoder.yudao.module.platform.org.profile.StaffProfileService;
import cn.iocoder.yudao.module.platform.org.profile.StaffProfileStore.UserProfile;
import cn.iocoder.yudao.module.platform.workflow.ApprovalServiceImpl;
import cn.iocoder.yudao.module.platform.workflow.TodoServiceImpl;
import cn.iocoder.yudao.module.platform.workflow.controller.admin.PlatformTodoController;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.*;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.context.support.StaticApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.access.expression.method.DefaultMethodSecurityExpressionHandler;
import org.springframework.security.authorization.method.AuthorizationManagerBeforeMethodInterceptor;
import org.springframework.security.authorization.method.PreAuthorizeAuthorizationManager;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import java.io.ByteArrayInputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Supplier;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Actual PostgreSQL business services with a supplied content-provider result, storage and external identity fixtures. */
@Import({cn.iocoder.yudao.module.franchise.engineering.content.EngineeringDocumentAccess.class, ExternalCommissionService.class, ExternalCommissionDocumentReferences.class, DirectCustomerHandoverService.class,
        ExternalHandoverService.class, ExternalHandoverAccess.class, CommissionDeliverableAccessAdapter.class,
        CommissionSimulatedPayments.class, CommissionService.class, CommissionAccess.class, FranchiseTodoProvider.class,
        DesignPricingService.class, CommissionManifestService.class, CommissionQueryAdapter.class,
        CommissionOrgScope.class, HandoverService.class, CustomerWorkflowAssetPolicy.class,
        CustomerService.class, CrmOrgScope.class, CustomerSchemeAdapter.class, LeadService.class,
        ContentPublicationService.class, ContentPublisherAccountService.class, ContentPublicationCoverService.class,
        ContentDraftService.class, ContentGrowthService.class,
        CustomerWorkflowService.class, CustomerWorkflowReadService.class, CustomerWorkflowSupplementService.class,
        SalesAccess.class, SalesOrgScope.class, SaleContractService.class, SaleRequirementService.class, SaleQuoteService.class,
        SaleContractQueryAdapter.class, SaleWorkflowFactsAdapter.class, ContractDocumentAccessPolicy.class,
        UnifiedStageAccountAdapter.class, CustomerPaymentPlanDraftService.class,
        EngProjectService.class, EngPlanService.class, EngMaterialService.class, EngMaterialBudgetService.class,
        cn.iocoder.yudao.module.franchise.finance.MaterialBudgetCostReader.class, EngineeringPortImpl.class,
        EngineeringProjectContextAdapter.class, EngineeringOrgScope.class, EngWorkflowFactsAdapter.class, EngCollectionService.class,
        EngClosureService.class, EngRectificationService.class, EngSiteRecordService.class, EngFollowupService.class,
        cn.iocoder.yudao.module.franchise.finance.FinReceiptService.class,
        cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService.class,
        cn.iocoder.yudao.module.franchise.finance.FinPaymentService.class,
        FinRefundService.class, FinProjectLedgerService.class, EngineeringLedgerQueryAdapter.class,
        EngineeringPayableAdapter.class, EngExpenseService.class,
        cn.iocoder.yudao.module.franchise.finance.FinProjectAccountingAccess.class,
        cn.iocoder.yudao.module.franchise.finance.FinProjectAccountingService.class,
        cn.iocoder.yudao.module.franchise.finance.FinPayrollService.class,
        cn.iocoder.yudao.module.franchise.performance.content.HomeMetricsService.class,
        cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService.class,
        SalesTodoProvider.class, CollectionDeclarationTodoProvider.class,
        SalePaymentProjectDatesAdapter.class, TodoServiceImpl.class, PlatformTodoController.class,
        FranchiseCommands.class, CommandLogImpl.class, ApprovalServiceImpl.class,
        SaleContractEvidencePgIntegrationTest.Config.class, ExternalHandoverPgIntegrationTest.Config.class})
@TestPropertySource(properties = "platform.test.extra-flyway-locations=,classpath:db/migration/franchise,classpath:db/migration/franchise-asset")
class ExternalHandoverPgIntegrationTest extends FranchisePgIntegrationTest {
    @TestConfiguration static class Config {
        @Bean @Primary BusinessReceiptPort actualBusinessReceipts(cn.iocoder.yudao.module.franchise.finance.FinReceiptService receipts) {
            return new cn.iocoder.yudao.module.franchise.finance.BusinessReceiptAdapter(receipts);
        }
        @Bean ContentTaskService completedContentTasks() { return mock(ContentTaskService.class); }
        @Bean DesignFeeSettlementPort settlement() { return mock(DesignFeeSettlementPort.class); }
        @Bean @Primary StoreServiceAccountPort scopedAccounts(JdbcTemplate jdbc) {
            return new StoreServiceAccountPort() {
                public long requireServiceAccount(long org) { return org + 1_000_000L; }
                public long requireExistingServiceAccountForTask(long tenant, long org) {
                    Boolean active = jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM system_dept WHERE id=? AND tenant_id=? AND status=0 AND deleted=0)",Boolean.class,org,tenant);
                    if (!Boolean.TRUE.equals(active)) throw new ServiceAccountInactiveException(org);
                    return requireServiceAccount(org);
                }
            };
        }
    }
    private static final byte[] PDF = "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n%%EOF".getBytes(StandardCharsets.US_ASCII);
    @Resource ExternalCommissionService external;
    @Resource ExternalHandoverService handover;
    @Resource DirectCustomerHandoverService direct;
    @Resource ExternalHandoverAccess handoverAccess;
    @Resource HandoverService legacyHandover;
    @Resource CommissionService legacyCommission;
    @Resource CustomerService customers;
    @Resource CustomerPaymentPlanDraftService drafts;
    @Resource CustomerWorkflowService workflow;
    @Resource CustomerWorkflowReadService reads;
    @Resource CustomerWorkflowSupplementService supplements;
    @Resource ContentTaskService contentTasks;
    @Resource StoreServiceAccountPort serviceAccounts;
    @Resource ContentDraftService contentDrafts;
    @Resource ContentPublisherAccountService publisherAccounts;
    @Resource ContentPublicationService publications;
    @Resource ContentGrowthService growth;
    @Resource LeadService leads;
    @Resource SaleContractService contracts;
    @Resource SaleRequirementService requirements;
    @Resource SaleQuoteService quotes;
    @Resource EngProjectService projects;
    @Resource EngCollectionService collections;
    @Resource cn.iocoder.yudao.module.franchise.finance.FinReceiptService financeReceipts;
    @Resource FinRefundService financeRefunds;
    @Resource PlatformTodoController todoApi;
    @Resource cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService financeBooks;
    @Resource SalesAccess salesAccess;
    @Resource cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageMapper saleStages;
    @Resource EngPlanService plans;
    @Resource EngMaterialService materialPlans;
    @Resource EngMaterialBudgetService materialBudgets;
    @Resource EngClosureService engClosure;
    @Resource EngRectificationService engRectification;
    @Resource EngSiteRecordService engSiteRecords;
    @Resource EngFollowupService engFollowups;
    @Resource LocalAssetService assets;
    @Resource FranchiseCommands commands;
    @Resource DesignFeeSettlementPort settlement;
    @Resource CommissionQueryPort commissionQuery;
    @Resource JdbcTemplate jdbc;
    @Resource PlatformTransactionManager transactions;
    @Resource SaleContractEvidencePgIntegrationTest.MemoryStorage storage;
    @Resource cn.iocoder.yudao.module.platform.org.OrgService acceptanceOrgs;
    @Resource EngExpenseService acceptanceExpenses;
    @Resource cn.iocoder.yudao.module.franchise.finance.FinPaymentService acceptancePayments;
    @Resource cn.iocoder.yudao.module.franchise.finance.FinProjectAccountingService acceptanceAccounting;
    @Resource cn.iocoder.yudao.module.franchise.finance.FinPayrollService acceptancePayroll;
    @Resource cn.iocoder.yudao.module.franchise.performance.content.HomeMetricsService acceptanceHome;
    @Resource cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService operatingReport;
    @Resource cn.iocoder.yudao.module.franchise.performance.dal.FrPerfOperatingSnapshotMapper operatingSnapshots;
    @Resource cn.iocoder.yudao.module.franchise.performance.dal.FrPerfReconciliationMapper operatingReconciliations;
    @Resource cn.iocoder.yudao.module.franchise.finance.dal.FinPayableMapper acceptancePayables;
    private PostSnapshot sales, colleague, lead, boss, engineer, secondEngineer, finance, other;
    private long tenant;
    private PostSnapshot projectManager;

    @BeforeEach void organization() {
        reset(settlement);
        var store=fixture.store(); tenant=store.orgId();
        sales=fixture.post(store.orgId(),"sales",store.salesTeamA());
        colleague=fixture.post(store.orgId(),"sales",store.salesTeamA());
        lead=fixture.post(store.orgId(),"sales-lead",store.salesTeamA());
        boss=fixture.post(store.orgId(),"boss",null);
        engineer=fixture.post(store.orgId(),"engineer",store.engineeringTeam());
        secondEngineer=fixture.post(store.orgId(),"engineer",store.engineeringTeam());
        projectManager=fixture.post(store.orgId(),"project-manager",store.engineeringTeam());
        finance=fixture.post(store.orgId(),"finance",null);
        var second=fixture.store(); other=fixture.post(second.orgId(),"engineer",second.engineeringTeam());
        for(long company:List.of(store.orgId(),second.orgId())) jdbc.update(
                "INSERT INTO system_dept(id,name,status,deleted,tenant_id) VALUES(?,'外部移交测试',0,0,?) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id,status=0,deleted=0",company,tenant);
        TenantContextHolder.setTenantId(tenant); storage.beforeRead=null; currentPost.use(sales);
    }
    @AfterEach void clear() { storage.beforeRead=null; TenantContextHolder.clear(); }


    /**
     * One continuous new-build customer journey, not a collection of unrelated projects.
     * All people/business identities and source documents are synthetic; there is no real
     * SMS, bank transfer, or production account. Actual organization, customer, sales,
     * engineering and finance services persist to the disposable PostgreSQL database.
     * Directory/identity and document storage use the test-support fixtures; real login,
     * device UX, external providers and wall-clock construction duration are out of scope.
     */
    @Test void liuyangVillaLifecycleReconcilesOneCustomerOneProjectAndFinance() throws Exception { acceptedLiuyangProject(); }
    private record AcceptedProject(long contract,long project){}
    private AcceptedProject acceptedLiuyangProject() throws Exception {
        final String companyName = "浏阳市湘筑乡墅建设有限公司";
        final String customerName = "李国平";
        final long contractCents = 68_000_000L, openingCents = 27_200_000L;
        final long materialCents = 3_000_000L, otherCostCents = 45_000_000L;
        final long commissionCents = 1_360_000L;
        long org = acceptanceOrgs.createOrg("store", companyName, null);
        tenant = org;
        TenantContextHolder.setTenantId(tenant);
        jdbc.update("INSERT INTO system_dept(id,name,status,deleted,tenant_id) VALUES(?,?,0,0,?) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,tenant_id=EXCLUDED.tenant_id,status=0,deleted=0",org,companyName,tenant);
        // The test-support system directory is in-memory; mirror its named users into the
        // system directory projection required by finance's real authenticated access guard.
        jdbc.execute("CREATE TABLE IF NOT EXISTS system_users(id bigint primary key,tenant_id bigint,username varchar(64),nickname varchar(64),password varchar(100),mobile varchar(32),status int default 0,deleted int2 default 0)");
        long businessTeam = acceptanceOrgs.createTeam(org,null,"业务部","sales");
        long engineeringTeam = acceptanceOrgs.createTeam(org,null,"工程部","engineering");
        boss = namedAcceptancePost(org,"boss",null,"周建华");
        sales = namedAcceptancePost(org,"sales",businessTeam,"刘思敏");
        engineer = namedAcceptancePost(org,"engineer",engineeringTeam,"陈志强");
        finance = namedAcceptancePost(org,"finance-lead",null,"彭丽娟");
        currentPost.use(sales);
        System.out.printf("LIUYANG_E2E START org=%d company=%s boss=%d sales=%d engineer=%d finance=%d%n",
                org,companyName,boss.userId(),sales.userId(),engineer.userId(),finance.userId());

        // Choose the actual offline address hierarchy, never invent a customer's exact address.
        var province = acceptanceRegion("","湖南省");
        var city = acceptanceRegion(province.code(),"长沙市");
        var district = acceptanceRegion(city.code(),"浏阳市");
        var town = acceptanceRegion(district.code(),"永安镇");
        var villages = CrmRegions.children(town.code());
        String village = villages.isEmpty() ? "村级地址待实地核验" : villages.get(0).name();
        String region = villages.isEmpty() ? town.code() : villages.get(0).code();
        String address = String.join("",province.name(),city.name(),district.name(),town.name(),village);
        // The application accepts 1 + ten digits. 100-prefix fixture numbers are not
        // intended to be dialable subscriber numbers; do not send messages to them.
        String phone = "100"+String.format(Locale.ROOT,"%08d",Math.floorMod(IdWorker.getId(),100_000_000L));
        var leadInput = new LeadService.CaptureCommand(customerName,phone,"两层四室自建别墅，建筑面积约240平方米",
                "朋友介绍",province.name(),city.name(),district.name(),town.name(),village,region,"");
        String captureKey = key();
        var lead = as(sales,()->leads.capture(sales,leadInput,captureKey));
        assertThat(lead.outcome()).isEqualTo(LeadService.CaptureOutcome.CREATED);
        assertThat(as(sales,()->leads.capture(sales,leadInput,captureKey))).isEqualTo(lead);
        long customer = lead.customerId();
        assertThat(jdbc.queryForMap("SELECT name,town,city,district,company_id FROM fr_customer WHERE id=?",customer))
                .containsEntry("name",customerName).containsEntry("town",town.name())
                .containsEntry("city",city.name()).containsEntry("district",district.name()).containsEntry("company_id",org);
        long design = upload(sales,"BUSINESS_DOCUMENT");
        byte[] quoteBytes = new String(PDF,StandardCharsets.US_ASCII).replace("%%EOF","% Liuyang formal quotation 680000 CNY\\n%%EOF").getBytes(StandardCharsets.US_ASCII);
        long quote = uploadBytes(sales,"BUSINESS_DOCUMENT","application/pdf",quoteBytes);
        assertThat(quote).isNotEqualTo(design);
        List<Map<String,Object>> inputs = List.of(
                Map.of("contactMethod","微信","invitationResult","CONFIRMED","appointmentAt",today()+"T10:00:00"),
                Map.of("receptionist","刘思敏","requirements","两层四室，约240平方米，主体及外装","feedback","业主认可预算范围"),
                Map.of("selectionResult","两层四室乡墅","versionLabel","V1","confirmed",true),
                Map.of("siteName","永安镇在建两层乡墅","address",address,"feedback","业主认可工艺"),
                Map.of("address",address,"measurer","陈志强","width","10","depth","12","area","240","floors","2","checked",true),
                Map.of("amountCents",Long.toString(contractCents),"scope","主体施工及外装","versionLabel","V1","communicated",true,
                        "result","业主确认68万元正式报价","quoteFileAssetId",Long.toString(quote),"quoteFileName","李国平乡墅正式报价.pdf"));
        long revision = as(sales,()->workflow.get(sales,customer).revision());
        for (int n=0;n<6;n++) {
            String step = CustomerWorkflowModel.Step.values()[n].name();
            var attachment = new Attachment(Long.toString(n==5?quote:design),n==5?"正式报价.pdf":"业务原件.pdf");
            var form = new CustomerWorkflowModel.SaveCommand(revision,today(),"已核对本次办理资料",inputs.get(n),List.of(attachment));
            var saved = as(sales,()->workflow.save(sales,customer,step,form,key()));
            revision = as(sales,()->workflow.complete(sales,customer,step,saved.revision(),key())).revision();
            assertProgress(customer,n+1);
        }
        var draft = as(sales,()->contracts.create(sales,new SaleContractService.ContractCommand(customer,contractCents,0,0,0,null,null,null,List.of(
                new PaymentPlanRules.Input(null,"开工款",openingCents,null,null,"BEFORE_START",null),
                new PaymentPlanRules.Input(null,"完工尾款",contractCents-openingCents,null,null,"ON_FINISH",null))),key()));
        long contract = draft.getId(), contractFile = upload(sales,"CONTRACT_ATTACHMENT");
        long contractRevision = jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id=?",Long.class,contract);
        as(sales,()->contracts.sign(sales,contract,new SaleContractService.SignCommand(today(),contractFile),contractRevision,key()));
        assertProgress(customer,7);
        var preview = as(sales,()->direct.get(sales,customer));
        assertThat(preview.canSubmit()).isTrue();
        var packet = new DirectCustomerHandoverModel.Submit(preview.revision(),preview.businessMaterials().versionToken(),
                Long.toString(engineer.userId()),"图纸、报价、合同已核对，移交陈志强");
        var submitted = as(sales,()->direct.submit(sales,customer,packet,key()));
        var decision = new DirectCustomerHandoverModel.Decision(submitted.revision(),1,true,"接收原件并核对开工约定");
        String receiveKey = key();
        var accepted = as(engineer,()->direct.decide(engineer,customer,decision,receiveKey,true));
        long project = Long.parseLong(accepted.projectId());
        assertThat(as(engineer,()->direct.decide(engineer,customer,decision,receiveKey,true)).projectId()).isEqualTo(accepted.projectId());
        assertThat(count("fr_eng_project","customer_id",customer)).isOne();
        assertThat(count("fr_commission","customer_id",customer)).isZero();
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",Long.class,project)).isEqualTo(contract);
        System.out.printf("LIUYANG_E2E HANDOVER customer=%d contract=%d project=%d progress=7/8 contractCents=%d%n",customer,contract,project,contractCents);
        // A customer-facing PDF and the contract total are not structured procurement costs.
        assertThat(as(engineer,()->materialBudgets.quote(engineer,project))).isEmpty();
        liuyangPageCheckpoint("handover",customer,contract,project,null,null);

        prepare(project,engineer);
        var stages = as(sales,()->saleStages.selectByContract(contract));
        assertThat(stages).hasSize(2);
        var opening = stages.get(0);
        var tail = stages.get(1);
        assertThat(opening.getAmountCents()).isEqualTo(openingCents);
        assertThat(tail.getAmountCents()).isEqualTo(contractCents-openingCents);
        long drawing = upload(engineer,"ENG_DRAWING"), photo = upload(engineer,"ENG_SITE_PHOTO");
        var start = new EngPlanService.NodeRecordCommand(today(),"施工交底，现场核对完成",drawing,true);
        assertThatThrownBy(()->as(engineer,()->plans.start(engineer,project,start,key()))).isInstanceOf(ServiceException.class);
        long openingReceipt = acceptanceCollection(project,opening,openingCents,"bank",upload(engineer,"FIN_VOUCHER"));
        as(engineer,()->plans.start(engineer,project,start,key()));
        assertProgress(customer,8);
        System.out.printf("LIUYANG_E2E OPENING project=%d receipt=%d progress=8/8 receivedCents=%d%n",project,openingReceipt,openingCents);
        var nodes = jdbc.queryForList("SELECT id FROM fr_eng_plan_node WHERE project_id=? AND milestone IS DISTINCT FROM 'START' ORDER BY node_index",Long.class,project);
        assertThat(nodes).isNotEmpty();
        long firstNode = nodes.get(0);
        as(engineer,()->plans.startNode(engineer,project,firstNode,today(),key()));
        as(engineer,()->engSiteRecords.create(engineer,project,new EngSiteRecordService.SiteRecordCommand(firstNode,today(),"基础施工现场检查",List.of(photo)),key()));
        as(engineer,()->materialBudgets.save(engineer,project,new EngMaterialBudgetService.Command(0L,"CONFIRM",
                List.of(new EngMaterialBudgetService.Line("水泥","P.O 42.5","袋","1000","25")),""),key()));
        var planned = as(engineer,()->materialPlans.submitPlan(engineer,project,new EngMaterialService.PlanCommand(
                firstNode,today(),List.of(new EngMaterialService.PlanLine("水泥","P.O 42.5","袋",new BigDecimal("1000"))),
                "基础及主体计划用量",List.of("基础")),key()));
        long planId = ((Number)planned.get("materialPlanId")).longValue();
        long material = jdbc.queryForObject("SELECT id FROM fr_eng_material WHERE material_plan_id=? AND project_id=?",Long.class,planId,project);
        long supply = jdbc.queryForObject("SELECT id FROM fr_eng_supply WHERE material_id=? AND project_id=?",Long.class,material,project);
        var terms = new EngMaterialService.TermsCommand("浏阳当地建材供应商",new BigDecimal("25"),BigDecimal.ZERO,null,today(),"采购报价和送货约定");
        as(finance,()->materialPlans.terms(finance,supply,terms,key()));
        long materialPayable = jdbc.queryForObject("SELECT payable_id FROM fr_eng_supply WHERE id=?",Long.class,supply);
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable WHERE id=?",Long.class,materialPayable)).isEqualTo(2_500_000L);
        as(engineer,()->materialPlans.adjust(engineer,material,new EngMaterialService.AdjustCommand(new BigDecimal("1200"),"复核施工用量，增加200袋"),key()));
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_supply WHERE id=?",String.class,supply)).isEqualTo("PENDING_TERMS");
        for (var role : List.of(engineer,finance,boss)) {
            var queue=as(role,()->materialPlans.materialPage(role,"confirm",1,20,null,"水泥"));
            assertThat((List<?>)queue.get("items")).hasSize(1);
            var item=(Map<?,?>)((List<?>)queue.get("items")).get(0);
            assertThat(item.get("supplyId")).isEqualTo(Long.toString(supply));
            assertThat(item.get("termsReviewPending")).isEqualTo(true);
            var summary=as(role,()->materialPlans.summary(role,project,planId));
            var plan=(Map<?,?>)((List<?>)summary.get("plans")).get(0);
            var line=(Map<?,?>)((List<?>)plan.get("lines")).get(0);
            assertThat(line.get("materialState")).isEqualTo("confirm");
            assertThat(line.get("termsReviewPending")).isEqualTo(true);
        }
        liuyangPageCheckpoint("material-review",customer,contract,project,planId,supply);
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable WHERE id=?",Long.class,materialPayable)).isEqualTo(2_500_000L);
        long payProof = upload(finance,"FIN_VOUCHER");
        var prematurePayment = new cn.iocoder.yudao.module.franchise.finance.FinPaymentService.PaymentCommand(materialPayable,2_500_000L,today(),key(),payProof);
        assertThatThrownBy(()->as(finance,()->acceptancePayments.register(finance,key(),prematurePayment))).hasMessageContaining("待财务重新确认");
        as(finance,()->materialPlans.terms(finance,supply,terms,key()));
        assertThat(jdbc.queryForObject("SELECT payable_id FROM fr_eng_supply WHERE id=?",Long.class,supply)).isEqualTo(materialPayable);
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable WHERE id=?",Long.class,materialPayable)).isEqualTo(materialCents);
        as(engineer,()->materialPlans.arrival(engineer,supply,new EngMaterialService.ArrivalCommand(null,new BigDecimal("1200"),new BigDecimal("1200"),
                "OK",key(),photo,today(),"验收数量和质量均合格",null),key()));
        var materialPayment = new cn.iocoder.yudao.module.franchise.finance.FinPaymentService.PaymentCommand(materialPayable,materialCents,today(),key(),payProof);
        String materialPayKey = key();
        long materialPaid = as(finance,()->acceptancePayments.register(finance,materialPayKey,materialPayment));
        assertThat(as(finance,()->acceptancePayments.register(finance,materialPayKey,materialPayment))).isEqualTo(materialPaid);

        var expense = as(finance,()->acceptanceExpenses.register(finance,project,new EngExpenseService.RegisterCommand(
                "主体及外装综合施工承包费","OTHER",new BigDecimal("450000"),"除单列水泥采购外的承包范围"),key()));
        long expenseId = Long.parseLong(expense.get("expenseId").toString());
        var expenseTerms = as(finance,()->acceptanceExpenses.terms(finance,expenseId,new EngExpenseService.TermsCommand("当地施工班组","已核对承包协议及完工费用清单"),key()));
        long expensePayable = Long.parseLong(expenseTerms.get("payableId").toString());
        var expensePayment = new cn.iocoder.yudao.module.franchise.finance.FinPaymentService.PaymentCommand(expensePayable,otherCostCents,today(),key(),payProof);
        long expensePaid = as(finance,()->acceptancePayments.register(finance,key(),expensePayment));
        assertThatThrownBy(()->as(finance,()->{acceptanceExpenses.cancel(finance,expenseId,"不得覆盖已付事实",key());return true;}))
                .isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_expense WHERE id=?",String.class,expenseId)).isEqualTo("REGISTERED");
        System.out.printf("LIUYANG_E2E COST project=%d material=%d materialPayable=%d materialPayment=%d expense=%d expensePayable=%d expensePayment=%d costCents=%d%n",
                project,material,materialPayable,materialPaid,expenseId,expensePayable,expensePaid,materialCents+otherCostCents);
        for (Long node : nodes) {
            if (node!=firstNode) as(engineer,()->plans.startNode(engineer,project,node,today(),key()));
            as(engineer,()->plans.completeNode(engineer,project,node,new EngPlanService.NodeRecordCommand(
                    today(),"节点施工检查合格",photo,node!=firstNode),key()));
        }
        as(engineer,()->engClosure.deliver(engineer,project,new EngClosureService.DeliverCommand(today(),customerName,null,drawing,"业主交付签收"),key()));
        as(engineer,()->engClosure.settle(engineer,project,new EngClosureService.SettleCommand(today(),"工程已交付，尾款由财务按原期次收取",drawing),key()));
        as(engineer,()->engClosure.archive(engineer,project,key()));
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_project WHERE id=?",String.class,project)).isEqualTo("ARCHIVED");
        assertThat(as(finance,()->contracts.stageCollected(finance,tail.getId()))).isZero();
        liuyangPageCheckpoint("archived-unpaid",customer,contract,project,planId,supply);
        // Archive is not financial clearance. Register a small cash balance and bank remainder
        // against the same tail stage, with separate owned evidence.
        byte[] cashProof = new String(PDF,StandardCharsets.US_ASCII).replace("%%EOF","% Liuyang cash tail receipt\\n%%EOF").getBytes(StandardCharsets.US_ASCII);
        byte[] bankProof = new String(PDF,StandardCharsets.US_ASCII).replace("%%EOF","% Liuyang bank tail receipt\\n%%EOF").getBytes(StandardCharsets.US_ASCII);
        long cashReceipt = acceptanceCollection(project,tail,800_000L,"cash",uploadBytes(engineer,"FIN_VOUCHER","application/pdf",cashProof));
        long bankReceipt = acceptanceCollection(project,tail,40_000_000L,"bank",uploadBytes(engineer,"FIN_VOUCHER","application/pdf",bankProof));
        assertThat(as(finance,()->contracts.stageCollected(finance,tail.getId()))).isEqualTo(contractCents-openingCents);
        assertThat(count("fr_sale_stage_receipt","contract_id",contract)).isEqualTo(3);
        assertThat(count("fr_fin_receipt","customer_id",customer)).isEqualTo(3);
        assertProgress(customer,8);
        System.out.printf("LIUYANG_E2E ARCHIVED project=%d cashReceipt=%d bankReceipt=%d nodes=%d contractCents=%d%n",
                project,cashReceipt,bankReceipt,nodes.size(),contractCents);

        // Payroll and accounting must use the same real project and employee, not SQL-inserted
        // financial facts. Recalculate using a newer payroll version, then pay the salary once.
        String month = today().toString().substring(0,7);
        var oldPayroll = new cn.iocoder.yudao.module.franchise.finance.FinPayrollService.RecordCommand(sales.userId(),"BUSINESS",month,0L,null,500_000L,0,
                List.of(new cn.iocoder.yudao.module.franchise.finance.FinPayrollService.CommissionLine(project,null,1_200_000L,"初核项目提成")),"财务初核",true);
        asAcceptanceUser(finance,()->acceptancePayroll.saveRecord(finance,key(),oldPayroll));
        var prior = asAcceptanceUser(finance,()->acceptanceAccounting.get(finance,project));
        assertThat(prior).containsEntry("projectCommissionCents","1200000");
        asAcceptanceUser(finance,()->acceptanceAccounting.confirm(finance,project,key(),acceptanceConfirmation(prior)));
        var finalPayroll = new cn.iocoder.yudao.module.franchise.finance.FinPayrollService.RecordCommand(sales.userId(),"BUSINESS",month,1L,null,500_000L,0,
                List.of(new cn.iocoder.yudao.module.franchise.finance.FinPayrollService.CommissionLine(project,null,commissionCents,"合同额2%人工确认")),"老板确认最新提成",true);
        var payroll = asAcceptanceUser(finance,()->acceptancePayroll.saveRecord(finance,key(),finalPayroll));
        long payrollId = Long.parseLong(payroll.get("id").toString());
        var revised = asAcceptanceUser(finance,()->acceptanceAccounting.get(finance,project));
        assertThat(revised).containsEntry("state","STALE").containsEntry("projectCommissionCents",Long.toString(commissionCents));
        assertThat(asAcceptanceUser(finance,()->acceptanceAccounting.review(finance))).anyMatch(row->row.id().equals(Long.toString(project))&&row.ready());
        var payout = new cn.iocoder.yudao.module.franchise.finance.FinPayrollService.PayoutCommand(0L,commissionCents+500_000L,today(),"公司付款账户",key(),payProof);
        String payoutKey = key();
        var salaryPayment = asAcceptanceUser(finance,()->acceptancePayroll.registerPayment(finance,payrollId,payoutKey,payout));
        assertThat(asAcceptanceUser(finance,()->acceptancePayroll.registerPayment(finance,payrollId,payoutKey,payout))).isEqualTo(salaryPayment);
        var accounting = asAcceptanceUser(finance,()->acceptanceAccounting.get(finance,project));
        assertThat(accounting).containsEntry("contractRevenueCents","68000000")
                .containsEntry("contractNetReceiptsCents","68000000")
                .containsEntry("confirmedCostCents","48000000")
                .containsEntry("grossProfitCents","20000000")
                .containsEntry("projectCommissionCents","1360000")
                .containsEntry("projectContributionProfitCents","18640000")
                .containsEntry("receivableCents","0").containsEntry("payableOutstandingCents","0")
                .containsEntry("companyNetPaidCents","48000000").containsEntry("engineeringSettled",true);
        asAcceptanceUser(finance,()->acceptanceAccounting.confirm(finance,project,key(),acceptanceConfirmation(accounting)));
        assertThat(asAcceptanceUser(finance,()->acceptanceAccounting.review(finance))).noneMatch(row->row.id().equals(Long.toString(project)));
        var ownerView = asAcceptanceUser(boss,()->acceptanceAccounting.get(boss,project));
        assertThat(ownerView).containsEntry("state","CURRENT").containsEntry("canConfirm",false)
                .containsEntry("projectContributionProfitCents","18640000");
        assertThatThrownBy(()->asAcceptanceUser(boss,()->acceptanceAccounting.confirm(boss,project,key(),acceptanceConfirmation(ownerView))))
                .hasMessageContaining("仅本公司财务");
        assertThatThrownBy(()->asAcceptanceUser(sales,()->acceptanceAccounting.get(sales,project))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(other,()->projects.detail(other,project))).isInstanceOf(ServiceException.class);
        liuyangPageCheckpoint("finished",customer,contract,project,planId,supply);
        verifyCancelledMaterialHomeReview();
        System.out.printf("LIUYANG_E2E PASS org=%d customer=%d contract=%d project=%d payroll=%d salaryPayment=%s revenueCents=68000000 costCents=48000000 grossCents=20000000 commissionCents=1360000 contributionCents=18640000 receivable=0 payable=0%n",
                org,customer,contract,project,payrollId,salaryPayment.get("id"));
        return new AcceptedProject(contract,project);
    }

    @Test void formallyVoidingASettledProjectLeavesOnlyAReadOnlyWarningAndItsFinancialHistory() throws Exception {
        var original=acceptedLiuyangProject();
        long project=original.project(),contract=original.contract(),org=finance.orgId();
        var historical=asAcceptanceUser(finance,()->acceptanceAccounting.get(finance,project)).get("latestSnapshot");
        long signedRevision=jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id=? AND company_id=?",Long.class,contract,org);
        String voidKey=key();
        as(sales,()->contracts.void_(sales,contract,"双方正式终止已签合同，保留原流水",signedRevision,voidKey));
        as(sales,()->contracts.void_(sales,contract,"双方正式终止已签合同，保留原流水",signedRevision,voidKey));
        var voided=asAcceptanceUser(finance,()->acceptanceAccounting.get(finance,project));
        assertThat(voided).containsEntry("state","STALE").containsEntry("canConfirm",false).containsEntry("latestSnapshot",historical);
        assertThatThrownBy(()->asAcceptanceUser(finance,()->acceptanceAccounting.confirm(finance,project,key(),acceptanceConfirmation(voided)))).isInstanceOf(ServiceException.class);
        var reviewTasks=new cn.iocoder.yudao.module.franchise.finance.todo.ProjectAccountingReviewTodoProvider(acceptanceAccounting,
            FakeSystemDirectory.INSTANCE);
        var service=new TodoServiceImpl(List.of(reviewTasks));
        var api=new PlatformTodoController();
        ReflectionTestUtils.setField(api,"currentPost",currentPost);ReflectionTestUtils.setField(api,"todoService",service);
        var http=MockMvcBuilders.standaloneSetup(api).build();
        for(String option:List.of("","?accountingNotices=0","?accountingNotices=1")) {
            var response=asAcceptanceUser(finance,()->{
                try {return httpData(http,finance,"/platform/todos"+option);}
                catch(Exception error){throw new AssertionError(error);}
            });
            assertThat(response.path("failedDomains")).isEmpty();
            assertThat(response.path("actionableCount").intValue()).isZero();
            if(option.endsWith("=1")) assertThat(response.path("items")).singleElement().satisfies(task->{
                assertThat(task.path("actionable").booleanValue()).isFalse();
                assertThat(task.path("key").textValue()).isEqualTo("fr-project-accounting-review:hold:"+project);
                assertThat(task.path("title").textValue()).contains("合同已作废");
            });else assertThat(response.path("items")).isEmpty();
        }
    }



    // Additional project in the same isolated acceptance company; keep the original
    // 680k contract and its accounting assertions unchanged. All payments, refunds
    // and review events here come from the real domain services.
    private void verifyCancelledMaterialHomeReview() throws Exception {
        long customer=customer(sales);
        long contract=signed(customer).getId();
        var created=as(engineer,()->projects.create(engineer,new EngProjectService.CreateCommand(
                "取消材料专项"+customer,"实际八步客户","武汉市",null,new BigDecimal("260.50"),2,null,false,contract),key()));
        long project=Long.parseLong(created.get("id").toString());
        long node=jdbc.queryForObject("SELECT id FROM fr_eng_plan_node WHERE project_id=? AND milestone IS DISTINCT FROM 'START' ORDER BY node_index LIMIT 1",Long.class,project);
        as(engineer,()->materialBudgets.save(engineer,project,new EngMaterialBudgetService.Command(0L,"CONFIRM",
                List.of(new EngMaterialBudgetService.Line("取消采购测试材料","验收规格","袋","4","25")),""),key()));
        var plan=as(engineer,()->materialPlans.submitPlan(engineer,project,new EngMaterialService.PlanCommand(
                node,today(),List.of(new EngMaterialService.PlanLine("取消采购测试材料","验收规格","袋",new BigDecimal("4"))),
                "仅用于隔离验收",List.of("基础")),key()));
        long planId=Long.parseLong(plan.get("materialPlanId").toString());
        long material=jdbc.queryForObject("SELECT id FROM fr_eng_material WHERE material_plan_id=? AND project_id=?",Long.class,planId,project);
        long supply=jdbc.queryForObject("SELECT id FROM fr_eng_supply WHERE material_id=? AND project_id=?",Long.class,material,project);
        var terms=new EngMaterialService.TermsCommand("验收材料供应方",new BigDecimal("25"),BigDecimal.ZERO,null,today(),"验收采购依据");
        as(finance,()->materialPlans.terms(finance,supply,terms,key()));
        long payable=jdbc.queryForObject("SELECT payable_id FROM fr_eng_supply WHERE id=?",Long.class,supply);
        long proof=upload(finance,"FIN_VOUCHER");
        confirmCancelledMaterialTerms(payable,10000L,null,proof);
        o03Checkpoint("ordinary",project,payable,10000L,10000L,false);
        as(engineer,()->materialPlans.adjust(engineer,material,new EngMaterialService.AdjustCommand(BigDecimal.ZERO,"取消采购，待财务核实"),key()));
        String first=as(finance,()->financeBooks.payableTerms(finance,payable)).get("materialReviewId").toString();
        o03Checkpoint("cancelled",project,payable,10000L,10000L,true);
        confirmCancelledMaterialTerms(payable,8000L,first,proof);
        o03Checkpoint("reviewed-balance",project,payable,8000L,8000L,false);
        as(engineer,()->materialPlans.adjust(engineer,material,new EngMaterialService.AdjustCommand(new BigDecimal("4"),"恢复未付款材料"),key()));
        as(finance,()->materialPlans.terms(finance,supply,terms,key()));
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable WHERE id=?",Long.class,payable)).isEqualTo(10000L);
        o03Checkpoint("restored",project,payable,10000L,10000L,false);
        as(engineer,()->materialPlans.adjust(engineer,material,new EngMaterialService.AdjustCommand(BigDecimal.ZERO,"再次取消采购"),key()));
        String second=as(finance,()->financeBooks.payableTerms(finance,payable)).get("materialReviewId").toString();
        assertThat(second).isNotEqualTo(first);
        assertThatThrownBy(()->confirmCancelledMaterialTerms(payable,10000L,first,proof)).isInstanceOf(ServiceException.class);
        o03Checkpoint("cancelled-again",project,payable,10000L,10000L,true);
        long firstPayment,secondPayment;
        try (var security=new StaticApplicationContext()) {
            var paymentApi=securedCancelledMaterialPaymentController(security);
            String firstTxn=key(), firstPaymentKey=key();
            var ordinary=cancelledMaterialPayment(payable,4000L,firstTxn,proof,null);
            var paidOffline=cancelledMaterialPayment(payable,4000L,firstTxn,proof,second);
            assertThatThrownBy(()->asAcceptanceUser(finance,()->paymentApi.registerPayment(key(),ordinary)))
                    .isInstanceOf(ServiceException.class).hasMessageContaining("材料已取消");
            assertThatThrownBy(()->asAcceptanceUser(finance,()->paymentApi.registerPayment(key(),paidOffline)))
                    .isInstanceOf(ServiceException.class);
            assertThatThrownBy(()->asAcceptanceUser(engineer,()->paymentApi.registerCancelledMaterialSupplement(key(),paidOffline)))
                    .isInstanceOf(AccessDeniedException.class);
            var stale=cancelledMaterialPayment(payable,4000L,firstTxn,proof,first);
            assertThatThrownBy(()->asAcceptanceUser(finance,()->paymentApi.registerCancelledMaterialSupplement(key(),stale)))
                    .isInstanceOf(ServiceException.class);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,payable)).isZero();

            firstPayment=assertCancelledMaterialOfflinePayment(paymentApi,firstPaymentKey,paidOffline);
            o03Checkpoint("part-paid",project,payable,10000L,6000L,true);
            assertThatThrownBy(()->as(engineer,()->materialPlans.adjust(engineer,material,
                    new EngMaterialService.AdjustCommand(new BigDecimal("4"),"已有付款不得恢复"),key()))).isInstanceOf(ServiceException.class);
            secondPayment=assertCancelledMaterialOfflinePayment(paymentApi,key(),cancelledMaterialPayment(payable,6000L,key(),proof,second));
        }
        o03Checkpoint("fully-paid",project,payable,10000L,0L,true);
        long refund=as(finance,()->financeRefunds.registerExpense(finance,key(),
                new FinRefundService.ExpenseRefundCommand(secondPayment,2000L,"供应方退回多付款",today(),key(),proof,null)));
        o03Checkpoint("refunded",project,payable,10000L,2000L,true);
        confirmCancelledMaterialTerms(payable,8000L,second,proof);
        o03Checkpoint("settled",project,payable,8000L,0L,false);
        assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_fin_payment WHERE id=?",Long.class,firstPayment)).isEqualTo(4000L);
        assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_fin_payment WHERE id=?",Long.class,secondPayment)).isEqualTo(6000L);
        assertThat(jdbc.queryForObject("SELECT amount_cents FROM fr_fin_refund WHERE id=?",Long.class,refund)).isEqualTo(2000L);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=? AND status='已核实'",Long.class,payable)).isEqualTo(2L);
        System.out.printf("O03_MATERIAL_REVIEW PASS project=%d payable=%d paid=10000 refunded=2000 confirmed=8000 outstanding=0%n",project,payable);
    }

    private FinanceController securedCancelledMaterialPaymentController(StaticApplicationContext security) {
        // The standalone fixture keeps normal production method authorization and real PostgreSQL services.
        // Only the test directory's permission seed is scoped to the acceptance finance post.
        var directory=mock(SystemDirectory.class);
        when(directory.roleHasPermission(finance.roleCode(),FinPermissions.REGISTER)).thenReturn(true);
        security.getBeanFactory().registerSingleton("post",new PostPermissionEvaluator(currentPost,directory));
        security.refresh();
        var controller=new FinanceController();
        ReflectionTestUtils.setField(controller,"currentPost",currentPost);
        ReflectionTestUtils.setField(controller,"paymentService",acceptancePayments);
        var expression=new DefaultMethodSecurityExpressionHandler();
        expression.setApplicationContext(security);
        var manager=new PreAuthorizeAuthorizationManager();
        manager.setExpressionHandler(expression);
        var proxy=new ProxyFactory(controller);
        proxy.setProxyTargetClass(true);
        proxy.addAdvisor(AuthorizationManagerBeforeMethodInterceptor.preAuthorize(manager));
        return (FinanceController)proxy.getProxy();
    }

    private FinanceController.PaymentCommand cancelledMaterialPayment(long payable,long cents,String txn,long proof,String review) {
        return new FinanceController.PaymentCommand(payable,cents,today(),txn,proof,"COMPANY",null,null,"验收公司付款账户",review);
    }

    private long assertCancelledMaterialOfflinePayment(FinanceController controller,String idempotencyKey,
                                                       FinanceController.PaymentCommand command) {
        var result=asAcceptanceUser(finance,()->controller.registerCancelledMaterialSupplement(idempotencyKey,command)).getData();
        long payment=((Number)result.get("paymentId")).longValue();
        assertThat(asAcceptanceUser(finance,()->controller.registerCancelledMaterialSupplement(idempotencyKey,command)).getData())
                .containsEntry("paymentId",payment);
        assertThat(jdbc.queryForMap("""
            SELECT company_id,payable_id,amount_cents,account_name,transaction_no,voucher_file_id,status
            FROM fr_fin_payment WHERE id=?
            """,payment)).containsEntry("company_id",finance.orgId()).containsEntry("payable_id",command.payableId())
                .containsEntry("amount_cents",command.amountCents()).containsEntry("account_name",command.accountName())
                .containsEntry("transaction_no",command.transactionNo()).containsEntry("voucher_file_id",command.voucherFileId())
                .containsEntry("status","已核实");
        assertThat(jdbc.queryForMap("""
            SELECT actor_user_id,actor_post_id,payload::jsonb->>'materialReviewId' AS review_id
            FROM pf_command_event WHERE domain='franchise' AND org_id=? AND aggregate_type='fin-payment'
              AND aggregate_id=? AND command='fin-payment-register'
            """,finance.orgId(),payment)).containsEntry("actor_user_id",finance.userId())
                .containsEntry("actor_post_id",finance.postId()).containsEntry("review_id",command.materialReviewId());
        return payment;
    }

    private void confirmCancelledMaterialTerms(long payable,long total,String reviewId,long proof) {
        var existing=as(finance,()->financeBooks.payableTerms(finance,payable));
        long version=Long.parseLong(existing.get("version").toString());
        var adjustment=new cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService.PayableAdjustment(
                total,"核对实际结算金额",today(),
                cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService.PayableChange.ADJUST,today(),proof,version,reviewId);
        as(finance,()->{financeBooks.adjustPayable(finance,payable,key(),adjustment);return true;});
    }

    private void o03Checkpoint(String phase,long project,long payable,long total,long remaining,boolean review) throws Exception {
        String month=today().toString().substring(0,7), id=Long.toString(payable);
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable WHERE id=?",Long.class,payable)).isEqualTo(total);
        var terms=as(finance,()->financeBooks.payableTerms(finance,payable));
        assertThat(terms.get("materialReviewId")!=null).as("O03 phase %s review event",phase).isEqualTo(review);
        String persistedStatus=jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=? AND company_id=?",String.class,payable,finance.orgId());
        assertThat(persistedStatus).isEqualTo(remaining==0?"已结清":"进行中");
        // The actual finance payables workbench must retain fully paid but unreviewed
        // cancellations without changing the database's financial settlement status.
        var source=as(finance,()->financeBooks.annotatePayableReviews(finance.orgId(),
                acceptancePayables.selectByCompany(finance.orgId(),null))).stream()
                .filter(row->row.getId()==payable).findFirst().orElseThrow();
        assertThat(source.getStatus()).isEqualTo(review?"待核实":persistedStatus);
        assertThat(source.getMaterialReviewId()).isEqualTo(terms.get("materialReviewId"));
        assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_payable WHERE id=?",String.class,payable)).isEqualTo(persistedStatus);
        for(var actor:List.of(boss,finance)){
            String role=actor==boss?"owner":"finance";
            var metric=as(actor,()->acceptanceHome.detail(actor,role,month,"materialPayableReview",1));
            var rows=(List<?>)metric.get("rows");
            assertThat(((Number)metric.get("total")).longValue()).isEqualTo(review?1L:0L);
            assertThat(metric.get("centsExact")).isEqualTo(Long.toString(review?remaining:0L));
            if(review){
                assertThat(rows).hasSize(1);
                assertThat(((Map<?,?>)rows.get(0)).get("source_id")).isEqualTo(id);
                var record=as(actor,()->acceptanceHome.financialRecord(actor,role,month,"materialPayableReview","payable",payable));
                assertThat(record).containsEntry("status","待核实").containsEntry("amount",remaining).containsEntry("original_cents",total);
            }else{
                assertThat(rows).isEmpty();
                assertThatThrownBy(()->as(actor,()->acceptanceHome.financialRecord(actor,role,month,"materialPayableReview","payable",payable))).isInstanceOf(ServiceException.class);
            }
            for(String key:List.of("payable","soonPayable","undatedPayable")){
                var result=as(actor,()->acceptanceHome.detail(actor,role,month,key,1));
                var matched=((List<?>)result.get("rows")).stream().map(row->(Map<?,?>)row).filter(row->id.equals(row.get("source_id"))).toList();
                boolean expected=remaining>0 && ("payable".equals(key)||("soonPayable".equals(key)&&!review));
                assertThat(matched).hasSize(expected?1:0);
                if(expected)assertThat(((Number)matched.get(0).get("amount")).longValue()).isEqualTo(remaining);
            }
        }
        var foreignBoss=fixture.post(other.orgId(),"boss",null);
        assertThatThrownBy(()->as(foreignBoss,()->acceptanceHome.financialRecord(foreignBoss,"owner",month,"materialPayableReview","payable",payable))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(sales,()->acceptanceHome.detail(sales,"owner",month,"materialPayableReview",1))).isInstanceOf(ServiceException.class);

        String entry=System.getProperty("franchise.external-handover.client");
        if(entry==null||entry.isBlank())return;
        var client=java.nio.file.Path.of(entry).toAbsolutePath().resolveSibling("paired-material-payable-review.cjs");
        // Backward pairing against the previous frontend is allowed but cannot claim O03 page evidence.
        if(!java.nio.file.Files.isRegularFile(client))return;
        var input=new LinkedHashMap<String,Object>();
        input.put("liuyangPageAudit",true);
        input.put("materialBudget",true);input.put("phase",phase);
        input.put("projectId",Long.toString(project));input.put("payableId",id);
        input.put("month",month);input.put("totalCents",Long.toString(total));input.put("remainingCents",Long.toString(remaining));input.put("review",review);
        for(var item:Map.of("boss",boss,"finance",finance).entrySet()){
            var actor=new LinkedHashMap<>(miniActor(item.getValue()));actor.put("tenantId",Long.toString(tenant));input.put(item.getKey(),actor);
        }
        var result=runMini(client.toString(),input,
                new cn.iocoder.yudao.module.franchise.performance.controller.admin.HomeMetricsController(currentPost,acceptanceHome));
        assertThat(result.path("phase").asText()).isEqualTo(phase);
        assertThat(result.path("payableId").asText()).isEqualTo(id);
        assertThat(result.path("checks").size()).isEqualTo(2);
        System.out.printf("O03_PAGE_AUDIT phase=%s project=%d payable=%d remaining=%d review=%s checks=%s%n",phase,project,payable,remaining,review,result.path("checks"));
    }

    private java.nio.file.Path liuyangPageClient() {
        String entry=System.getProperty("franchise.external-handover.client");
        if(entry==null || entry.isBlank())return null;
        var client=java.nio.file.Path.of(entry).toAbsolutePath().resolveSibling("paired-liuyang-pages.cjs");
        return java.nio.file.Files.isRegularFile(client)?client:null;
    }

    private void liuyangPageCheckpoint(String phase,long customer,long contract,long project,Long materialPlan,Long supply) throws Exception {
        var client=liuyangPageClient();
        if(client==null)return;
        var input=new LinkedHashMap<String,Object>();
        input.put("liuyangPageAudit",true);
        input.put("materialBudget",true);
        input.put("phase",phase);
        input.put("companyId",Long.toString(sales.orgId()));
        input.put("customerId",Long.toString(customer));
        input.put("contractId",Long.toString(contract));
        input.put("projectId",Long.toString(project));
        input.put("today",today().toString());
        input.put("materialPlanId",materialPlan==null?"":materialPlan.toString());
        input.put("supplyId",supply==null?"":supply.toString());
        for(var entry:Map.of("sales",sales,"engineer",engineer,"finance",finance,"boss",boss).entrySet()){
            var actor=new LinkedHashMap<>(miniActor(entry.getValue()));
            actor.put("tenantId",Long.toString(tenant));
            actor.put("orgName","浏阳市湘筑乡墅建设有限公司");
            input.put(entry.getKey(),actor);
        }
        var steps=new cn.iocoder.yudao.module.franchise.crm.controller.admin.CustomerWorkflowController(workflow,currentPost);
        var projectApi=engineeringController(new EngProjectController(),"projects",projects);
        org.springframework.test.util.ReflectionTestUtils.setField(projectApi,"siteRecords",engSiteRecords);
        var collectionApi=engineeringController(new EngCollectionController(),"collections",collections);
        org.springframework.test.util.ReflectionTestUtils.setField(collectionApi,"followups",engFollowups);
        var materialApi=engineeringController(new EngMaterialController(),"materials",materialPlans);
        org.springframework.test.util.ReflectionTestUtils.setField(materialApi,"followups",engFollowups);
        var profiles=new StaffProfileController();
        var profileService=mock(StaffProfileService.class);
        when(profileService.profile(sales.userId())).thenReturn(new UserProfile(sales.userId(),"刘思敏",null,null));
        org.springframework.test.util.ReflectionTestUtils.setField(profiles,"staffProfileService",profileService);
        var result=runMini(client.toString(),input,steps,profiles,
                new cn.iocoder.yudao.module.franchise.crm.controller.admin.CustomerController(customers,currentPost,FakeSystemDirectory.INSTANCE),
                new SalesController(requirements,quotes,contracts,null,salesAccess,null,currentPost,saleStages),
                projectApi,collectionApi,materialApi,
                engineeringController(new EngPlanController(),"plans",plans),
                engineeringController(new EngClosureController(),"closures",engClosure),
                new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinProjectAccountingController(acceptanceAccounting,currentPost),
                new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController(financeBooks,currentPost));
        assertThat(result.path("phase").asText()).isEqualTo(phase);
        assertThat(result.path("projectId").asText()).isEqualTo(Long.toString(project));
        assertThat(result.path("checks").isArray()).isTrue();
        assertThat(result.path("checks").size()).isPositive();
        System.out.printf("LIUYANG_PAGE_AUDIT phase=%s project=%d checks=%s%n",phase,project,result.path("checks"));
    }

    private static CrmRegions.Option acceptanceRegion(String parent,String name) {
        return CrmRegions.children(parent).stream().filter(option->name.equals(option.name())).findFirst()
                .orElseThrow(()->new IllegalStateException("验收地区目录未找到："+name));
    }

    private PostSnapshot namedAcceptancePost(long org,String role,Long team,String name) {
        String phone = "100"+String.format(Locale.ROOT,"%08d",Math.floorMod(IdWorker.getId(),100_000_000L));
        long user = FakeSystemDirectory.INSTANCE.createUser(name,phone,org);
        var post = fixture.postFor(user,org,role,team);
        jdbc.update("INSERT INTO system_users(id,tenant_id,username,nickname,password,mobile,status,deleted) VALUES(?,?,?,?,?,NULL,0,0) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id,nickname=EXCLUDED.nickname,status=0,deleted=0",
                user,tenant,"liuyang-acceptance-"+user,name,"unusable-test-password");
        return post;
    }

    private <T>T asAcceptanceUser(PostSnapshot post,Supplier<T> work) {
        currentPost.use(post);
        TenantContextHolder.setTenantId(tenant);
        SecurityContextHolder.getContext().setAuthentication(new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                new LoginUser().setId(post.userId()).setUserType(UserTypeEnum.ADMIN.getValue()).setTenantId(tenant),null,List.of()));
        try { return work.get(); } finally { currentPost.clear(); SecurityContextHolder.clearContext(); }
    }

    private long acceptanceCollection(long project,SalePaymentStageDO stage,long cents,String method,long proof) {
        return acceptanceCollection(project,stage,cents,method,proof,today());
    }

    private long acceptanceCollection(long project,SalePaymentStageDO stage,long cents,String method,long proof,LocalDate receiptDate) {
        var command = new EngCollectionService.CollectCommand(stage.getStage(),BigDecimal.valueOf(cents,2),
                "cash".equals(method)?null:key(),receiptDate,proof,stage.getId(),stage.getPlanVersion().longValue(),method);
        String declarationKey = key();
        var submitted = as(engineer,()->collections.register(engineer,project,command,declarationKey));
        long declaration = ((Number)submitted.get("declarationId")).longValue();
        assertThat(as(engineer,()->collections.register(engineer,project,command,declarationKey))).containsEntry("declarationId",submitted.get("declarationId"));
        assertThat(jdbc.queryForMap("SELECT status,receipt_id FROM fr_sale_collection_declaration WHERE id=?",declaration))
                .containsEntry("status","PENDING").containsEntry("receipt_id",null);
        var confirmation = new SaleContractService.DeclarationConfirmation("cash".equals(method)?"门店现金":"公司转账账户",method);
        assertThatThrownBy(()->as(engineer,()->contracts.confirmDeclaration(engineer,declaration,confirmation,key()))).isInstanceOf(ServiceException.class);
        String confirmKey = key();
        var confirmed = as(finance,()->contracts.confirmDeclaration(finance,declaration,confirmation,confirmKey));
        long receipt = ((Number)confirmed.get("receiptId")).longValue();
        assertThat(as(finance,()->contracts.confirmDeclaration(finance,declaration,confirmation,confirmKey)))
                .containsEntry("receiptId",confirmed.get("receiptId")).containsEntry("replayed",true);
        var persisted = jdbc.queryForMap("SELECT amount_cents,method,transaction_no,voucher_file_id FROM fr_fin_receipt WHERE id=?",receipt);
        assertThat(persisted).containsEntry("amount_cents",cents).containsEntry("method",method).containsEntry("voucher_file_id",proof);
        if ("cash".equals(method)) assertThat(persisted).containsEntry("transaction_no",null);
        return receipt;
    }

    private static cn.iocoder.yudao.module.franchise.finance.FinProjectAccountingService.Confirm acceptanceConfirmation(Map<String,Object> row) {
        return new cn.iocoder.yudao.module.franchise.finance.FinProjectAccountingService.Confirm(
                (String)row.get("sourceHash"),Long.parseLong(row.get("version").toString()),true,"核对同一项目的合同、收款、应付、付款和提成");
    }

    @Test void projectDocumentTicketOpensFiledContractAndRechecksAssignment() throws Exception {
        long customer = customer(sales);
        var contract = signed(customer);
        long project = manualProject(customer, engineer);
        long original = contract.getAssetId();
        var access = new AssetAccessService(assets, serviceAccounts, commands, currentPost);
        var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(
                new cn.iocoder.yudao.module.franchise.asset.controller.admin.HandoverMaterialFileController(access, assets),
                new cn.iocoder.yudao.module.franchise.asset.controller.admin.AssetContentController(access, assets)).build();
        currentPost.use(engineer);
        var issued = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(
                "/franchise/engineering/{project}/documents/{asset}/download-tickets", project, original))
                .andReturn().getResponse();
        assertThat(issued.getStatus()).isEqualTo(200);
        var url = JsonUtils.parseTree(issued.getContentAsString()).path("data").path("downloadUrl").asText();
        assertThat(url).startsWith("/admin-api/franchise/assets/" + original + "/content?");
        var downloaded = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
                "/franchise/assets/{asset}/content", original).param("token", token(url))).andReturn().getResponse();
        assertThat(downloaded.getStatus()).isEqualTo(200);
        assertThat(downloaded.getContentAsByteArray()).isEqualTo(PDF);
        assertError(1099000002, () -> as(engineer, () -> assets.createDownloadUrl(actor(engineer), original)));
        var beforeTransfer = as(engineer, () -> assets.createProjectDownloadUrl(actor(engineer), project, original));
        as(engineer, () -> projects.changeManager(engineer, project, new EngProjectService.ManagerCommand(projectManager.userId(), "移交资料管理"), key()));
        assertError(1099000002, () -> as(engineer, () -> assets.readDownload(actor(engineer), original, token(beforeTransfer.downloadUrl()))));
        var managerTicket = as(projectManager, () -> assets.createProjectDownloadUrl(actor(projectManager), project, original));
        assertThat(as(projectManager, () -> assets.readDownload(actor(projectManager), original, token(managerTicket.downloadUrl()))).bytes()).isEqualTo(PDF);
    }

    @Test void financeSettlementTicketOnlyOpensTheRecordedProjectProof() throws Exception {
        long project = manualProject(signedCustomer(), engineer);
        long another = manualProject(signedCustomer(), secondEngineer);
        long proof = upload(engineer, "ENG_DRAWING");
        long otherDrawing = upload(secondEngineer, "ENG_DRAWING");
        assertThat(jdbc.update("""
                UPDATE fr_eng_closure SET delivered_at=CURRENT_DATE,recipient='测试签收人',file_asset_id=?,
                    settled_at=CURRENT_DATE,settled_by=?,settle_asset_id=?,archived_at=CURRENT_TIMESTAMP
                WHERE company_id=? AND project_id=?
                """, proof, engineer.userId(), proof, engineer.orgId(), project)).isEqualTo(1);
        jdbc.update("INSERT INTO fr_eng_document(id,company_id,project_id,name,file_ref,kind,version) VALUES(?,?,?,?,?,?,?)",
                IdWorker.getId(), engineer.orgId(), project, "普通图纸", "{\"assetId\":\"" + otherDrawing + "\"}", "DRAWING", "V1");
        var ticket = as(finance, () -> assets.createProjectDownloadUrl(actor(finance), project, proof));
        assertThat(as(finance, () -> assets.readDownload(actor(finance), proof, token(ticket.downloadUrl()))).bytes()).isEqualTo(PDF);
        assertError(1099000002, () -> as(finance, () -> assets.createDownloadUrl(actor(finance), proof)));
        assertError(1099000002, () -> as(finance, () -> assets.createProjectDownloadUrl(actor(finance), project, otherDrawing)));
        assertError(1099000002, () -> as(finance, () -> assets.createProjectDownloadUrl(actor(finance), another, proof)));
        assertError(1099000002, () -> as(other, () -> assets.createProjectDownloadUrl(actor(other), project, proof)));
        assertError(1099000002, () -> as(secondEngineer, () -> assets.createProjectDownloadUrl(actor(secondEngineer), project, proof)));
        var old = as(finance, () -> assets.createProjectDownloadUrl(actor(finance), project, proof));
        jdbc.update("UPDATE fr_eng_closure SET settle_asset_id=? WHERE project_id=?", otherDrawing, project);
        assertError(1099000002, () -> as(finance, () -> assets.readDownload(actor(finance), proof, token(old.downloadUrl()))));
        assertError(1099000002, () -> as(finance, () -> assets.createProjectDownloadUrl(actor(finance), project, otherDrawing)));
    }

    @Test void ordinaryDrawingTicketsRespectAssignedProjectAndHistoricalReference() throws Exception {
        long first = manualProject(signedCustomer(), engineer), second = manualProject(signedCustomer(), secondEngineer);
        long drawing = upload(engineer, "ENG_DRAWING");
        jdbc.update("INSERT INTO fr_eng_document(id,company_id,project_id,name,file_ref,kind,version) VALUES(?,?,?,?,?,?,?)",
                IdWorker.getId(), engineer.orgId(), first, "原工程图纸", "{\"assetId\":\"" + drawing + "\"}", "DRAWING", "V1");
        var ticket = as(engineer, () -> assets.createProjectDownloadUrl(actor(engineer), first, drawing));
        assertThat(as(engineer, () -> assets.readDownload(actor(engineer), drawing, token(ticket.downloadUrl()))).bytes()).isEqualTo(PDF);
        assertError(1099000002, () -> as(secondEngineer, () -> assets.createDownloadUrl(actor(secondEngineer), drawing)));
        assertError(1099000002, () -> as(secondEngineer, () -> assets.createProjectDownloadUrl(actor(secondEngineer), second, drawing)));
        assertError(1099000002, () -> as(secondEngineer, () -> assets.createProjectDownloadUrl(actor(secondEngineer), first, drawing)));
        var beforeRemoval = as(engineer, () -> assets.createProjectDownloadUrl(actor(engineer), first, drawing));
        storage.beforeRead = () -> jdbc.update("DELETE FROM fr_eng_document WHERE project_id=? AND name=?", first, "原工程图纸");
        assertError(1099000002, () -> as(engineer, () -> assets.readDownload(actor(engineer), drawing, token(beforeRemoval.downloadUrl()))));
    }

    @Test void acceptedLegacyCommissionUsesCurrentContractGrantForDisplayAndProjectTicket() throws Exception {
        long customer=customer(sales), commission=IdWorker.getId();
        var contract=signed(customer);
        long project=manualProject(customer,engineer), asset=contract.getAssetId();
        jdbc.update("INSERT INTO fr_commission(id,company_id,design_org_id,customer_id,customer_name,status,submission_version,handover_version) VALUES(?,?,?,?,'历史委托','ACCEPTED',1,1)",
                commission,sales.orgId(),sales.orgId(),customer);
        jdbc.update("""
                INSERT INTO fr_commission_handover(id,company_id,commission_id,version,dispatch_seq,result_file,drawing_file,review_file,confirmation_file,
                    drawing_version,confirmation_date,note,manager_user_id,status,submitted_by_user_id)
                VALUES(?,?,?,1,1,'r','d','v','c','V1',CURRENT_DATE,'旧委托',?,'ACCEPTED',?)
                """,IdWorker.getId(),sales.orgId(),commission,engineer.userId(),sales.userId());
        jdbc.update("UPDATE fr_eng_project SET source_commission_id=?,contract_asset_id=? WHERE id=?",commission,asset,project);
        var visible=as(engineer,()->plans.documentPaymentPlanView(engineer,project));
        assertThat(visible.get("signedDocumentAssetId")).isEqualTo(Long.toString(asset));
        assertThat(visible.get("projectContractAssetId")).isEqualTo(Long.toString(asset));
        assertThatThrownBy(()->as(secondEngineer,()->plans.documentPaymentPlanView(secondEngineer,project))).isInstanceOf(ServiceException.class);
        var first=as(engineer,()->assets.createProjectDownloadUrl(actor(engineer),project,asset));
        var revised=as(sales,()->contracts.supplementEvidence(sales,contract.getId(),new SaleContractService.EvidenceCommand(today().minusDays(1),asset,"更正日期，保留原件",contract.getRevision()),key()));
        assertThat(as(engineer,()->assets.readDownload(actor(engineer),asset,token(first.downloadUrl()))).bytes()).isEqualTo(PDF);
        var old=as(engineer,()->assets.createProjectDownloadUrl(actor(engineer),project,asset));
        var replacement=upload(sales,"CONTRACT_ATTACHMENT");
        as(sales,()->contracts.supplementEvidence(sales,contract.getId(),new SaleContractService.EvidenceCommand(today(),replacement,"更正扫描件",revised.getRevision()),key()));
        assertError(1099000002,()->as(engineer,()->assets.readDownload(actor(engineer),asset,token(old.downloadUrl()))));
        assertThat(as(engineer,()->plans.documentPaymentPlanView(engineer,project)).get("signedDocumentAssetId")).isEqualTo(Long.toString(replacement));
        assertError(1099000002,()->as(secondEngineer,()->assets.createProjectDownloadUrl(actor(secondEngineer),project,replacement)));
        jdbc.update("UPDATE fr_eng_project SET contract_asset_id=? WHERE id=?",replacement,project);
        jdbc.update("UPDATE fr_commission_handover SET status='RETURNED' WHERE commission_id=?",commission);
        assertThat(as(engineer,()->plans.documentPaymentPlanView(engineer,project)).get("signedDocumentAssetId")).isNull();
        assertError(1099000002,()->as(engineer,()->assets.createProjectDownloadUrl(actor(engineer),project,replacement)));
    }

    @Test void genericTicketRemembersLastProjectReference() throws Exception {
        long project=manualProject(signedCustomer(),engineer), drawing=upload(engineer,"ENG_DRAWING");
        var ref=IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_document(id,company_id,project_id,name,file_ref,kind) VALUES(?,?,?,?,?,'DRAWING')",
                ref,engineer.orgId(),project,"旧施工图","{\"assetId\":\""+drawing+"\"}");
        var granted=as(engineer,()->assets.createDownloadUrl(actor(engineer),drawing));
        assertThat(jdbc.queryForObject("SELECT scope_project_refs_hash FROM fr_asset_download_ticket WHERE asset_id=?",String.class,drawing)).isNotBlank();
        jdbc.update("DELETE FROM fr_eng_document WHERE id=?",ref);
        assertError(1099000002,()->as(engineer,()->assets.readDownload(actor(engineer),drawing,token(granted.downloadUrl()))));
    }

    @Test void preliminaryBookFollowsActualEngineeringFilingAndRollsBackWithTheProject() throws Exception {
        long customer=signedCustomer();
        long book=as(finance,()->financeBooks.createBook(finance,key(),new cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService.BookCommand("建档前测量费",customer,null)));
        long cash=as(finance,()->financeBooks.register(finance,key(),new cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService.EntryCommand("book:"+book,"expense","测量费","测量",8600,today(),"测量方","公司银行",null,null)));
        assertThatThrownBy(()->new TransactionTemplate(transactions).execute(status->{
            long project=manualProject(customer,engineer);
            assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,book)).isEqualTo(project);
            throw new IllegalStateException("rehearse filing rollback");
        })).isInstanceOf(IllegalStateException.class);
        assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,book)).isNull();
        assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payment WHERE id=?",Long.class,cash)).isNull();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_project WHERE customer_id=?",Long.class,customer)).isZero();
        long project=manualProject(customer,engineer);
        assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,book)).isEqualTo(project);
        assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_payment WHERE id=?",Long.class,cash)).isEqualTo(project);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE company_id=?",Long.class,finance.orgId())).isEqualTo(1);
    }

    @Test void commissionSourceBookContinuesThroughActualExternalHandoverReception() throws Exception {
        long customer=signedCustomer();var ready=ready(customer);long commission=Long.parseLong(ready.commissionId());
        long book=as(finance,()->financeBooks.createBook(finance,key(),new cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService.BookCommand("设计委托前期账",customer,commission)));
        long receipt=as(finance,()->financeBooks.register(finance,key(),new cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService.EntryCommand("book:"+book,"receipt","前期预付款","预付款",5000,today(),"客户","公司银行",null,null)));
        var pending=submit(ready,upload(sales,"BUSINESS_DOCUMENT"),engineer);String receiveKey=key();
        var received=receive(pending,engineer,receiveKey);long project=Long.parseLong(received.projectId());
        receive(pending,engineer,receiveKey);
        assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_book WHERE id=?",Long.class,book)).isEqualTo(project);
        assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_receipt WHERE id=?",Long.class,receipt)).isEqualTo(project);
        assertThat(jdbc.queryForObject("SELECT customer_id FROM fr_fin_receipt WHERE id=?",Long.class,receipt)).isEqualTo(customer);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE aggregate_id=? AND command='fin-book-auto-link'",Long.class,book)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,finance.orgId())).isEqualTo(1);
    }

    @Test void designServiceContractStaysInCommissionAndOnlySignedConstructionContractCompletesStepSeven() throws Exception {
        long id = customer(sales);
        long designFile = upload(sales, "BUSINESS_DOCUMENT");
        var designAgreement = new Attachment(Long.toString(designFile), "已签设计服务合同.pdf");
        var initial = as(sales, () -> external.get(sales, id));
        var request = new RequestCommand(initial.revision(), today(), "外部建筑设计服务方", "SJ-07",
                "客户与设计方已签订设计服务合同", "建筑方案与设计服务", new BigDecimal("180"), 2,
                List.of(designAgreement), initial.currentPaymentPlanRef(), "归档已签设计服务合同");
        var design = as(sales, () -> external.register(sales, id, request, key()));
        var beforeSigning = as(sales, () -> workflow.get(sales, id));
        var pending = beforeSigning.steps().get(6);
        assertThat(pending.code()).isEqualTo("CONTRACT");
        assertThat(pending.name()).isEqualTo("合同签约");
        assertThat(pending.status()).isEqualTo("TODO");
        assertThat(pending.fields()).doesNotContainKey("contractId");
        assertThat(beforeSigning.completedCount()).isZero();
        assertThat(count("fr_sale_contract", "customer_id", id)).isZero();

        var construction = signed(id);
        var afterSigning = as(sales, () -> workflow.get(sales, id));
        var completed = afterSigning.steps().get(6);
        assertThat(completed.status()).isEqualTo("COMPLETED");
        assertThat(completed.source()).isEqualTo("CONTRACT");
        assertThat(completed.fields()).containsEntry("contractId", construction.getId().toString())
                .containsEntry("assetId", construction.getAssetId().toString());
        assertThat(afterSigning.completedCount()).isEqualTo(1);
        assertThat(afterSigning.steps().get(7).status()).isEqualTo("TODO");
        assertThat(as(sales, () -> external.get(sales, id)).currentRequest().data().attachments()).containsExactly(designAgreement);
        var ticket = as(sales, () -> external.download(sales, id, "requests", design.currentRequest().version(), designFile));
        assertThat(as(sales, () -> assets.readDownload(actor(sales), designFile, token(ticket.downloadUrl()))).bytes()).isEqualTo(PDF);
    }

    @Test void existingCustomerCanListSavedMeasurementVersionsBeforeAnyCommission() throws Exception {
        long customerId = customer(sales);
        var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(
                new cn.iocoder.yudao.module.franchise.commission.controller.admin.ExternalCommissionController(external,currentPost)).build();
        var reply = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
                "/franchise/customers/" + customerId + "/external-entrust/measurements")).andReturn().getResponse();
        assertThat(reply.getStatus()).isEqualTo(200);
        var data = JsonUtils.parseTree(reply.getContentAsString()).path("data");
        assertThat(data.path("customerId").asText()).isEqualTo(Long.toString(customerId));
        assertThat(data.path("list").isArray()).isTrue();
        assertThat(data.path("list").isEmpty()).isTrue();
        assertThat(count("fr_commission","customer_id",customerId)).isZero();
    }

    @Test void commissionFreezesTheSelectedCheckedMeasurementAndReusesItsOriginalCustomerFiles() throws Exception {
        long id = customer(sales), another = customer(sales);
        long oldFile = upload(sales, "BUSINESS_DOCUMENT"), newFile = upload(sales, "BUSINESS_DOCUMENT"), manual = upload(sales, "BUSINESS_DOCUMENT");
        var firstFile = new Attachment(Long.toString(oldFile), "首测图纸.pdf");
        var secondFile = new Attachment(Long.toString(newFile), "复测图纸.pdf");
        var manualFile = new Attachment(Long.toString(manual), "委托说明.pdf");
        var fields = Map.<String,Object>of("address","实测地址","measurer","现场人员","width","10","depth","12","area","120","checked",true);
        var first = as(sales, () -> workflow.save(sales, id, "MEASUREMENT",
                new CustomerWorkflowModel.SaveCommand(0,today(),"首次核对",fields,List.of(firstFile)), key()));
        var done = as(sales, () -> workflow.complete(sales,id,"MEASUREMENT",first.revision(),key()));
        var reopened = as(sales, () -> workflow.reopen(sales,id,"MEASUREMENT",new CustomerWorkflowModel.ReopenCommand(done.revision(),"重新测量"),key()));
        var newer = as(sales, () -> workflow.save(sales,id,"MEASUREMENT",
                new CustomerWorkflowModel.SaveCommand(reopened.revision(),today(),"复测",fields,List.of(secondFile)),key()));
        var unverified = as(sales, () -> workflow.save(sales,id,"MEASUREMENT",
                new CustomerWorkflowModel.SaveCommand(newer.revision(),today(),"未核对",Map.of("address","新地址"),List.of(secondFile)),key()));
        var latest = as(sales, () -> external.measurements(sales,id,null,1));
        assertThat(latest.list()).singleElement().satisfies(row -> assertThat(row.attachments()).containsExactly(secondFile));
        var earlier = as(sales, () -> external.measurements(sales,id,Long.valueOf(latest.nextBeforeId()),1)).list().get(0);
        assertThat(earlier.revision()).isEqualTo(first.revision());
        assertThat(earlier.attachments()).containsExactly(firstFile);
        assertThat(as(boss, () -> external.measurements(boss,id,null,20)).list()).hasSize(2);
        assertThatThrownBy(() -> as(colleague, () -> external.measurements(colleague,id,null,20))).isInstanceOf(ServiceException.class);
        var identity = new ExternalCommissionModel.MeasurementRef(earlier.eventId(),earlier.revision(),"123",today(),Map.of("address","不可采信"),List.of(secondFile));
        var initial = as(sales, () -> external.get(sales,id));
        var command = measuredRequest(initial,identity,List.of(manualFile),null);
        var originalKey = key();
        var registered = as(sales, () -> external.register(sales,id,command,originalKey));
        assertThat(registered.currentRequest().data().measurementRef()).isEqualTo(earlier);
        assertThat(registered.currentRequest().data().attachments()).containsExactly(manualFile,firstFile);
        assertThat(as(sales, () -> external.register(sales,id,command,originalKey)).revision()).isEqualTo(registered.revision());
        var wrongRevision = new ExternalCommissionModel.MeasurementRef(earlier.eventId(),newer.revision(),null,null,null,null);
        assertThatThrownBy(() -> as(sales, () -> external.register(sales,id,measuredRequest(registered,wrongRevision,List.of(),null),key()))).isInstanceOf(ServiceException.class);
        var unrelated = as(sales, () -> external.get(sales,another));
        assertThatThrownBy(() -> as(sales, () -> external.register(sales,another,measuredRequest(unrelated,identity,List.of(),null),key()))).isInstanceOf(ServiceException.class);
        // A pre-feature client omits the optional source while changing the ordinary request fields.
        var oldClient = as(sales, () -> external.register(sales,id,measuredRequest(registered,null,List.of(manualFile),null),key()));
        assertThat(oldClient.currentRequest().data().measurementRef()).isEqualTo(earlier);
        var changed = as(sales, () -> external.register(sales,id,measuredRequest(oldClient,latest.list().get(0),List.of(),null),key()));
        assertThat(changed.currentRequest().data().attachments()).containsExactly(secondFile);
        var removed = as(sales, () -> external.register(sales,id,measuredRequest(changed,null,List.of(manualFile),true),key()));
        assertThat(removed.currentRequest().data().measurementRef()).isNull();
        assertThat(removed.currentRequest().data().attachments()).containsExactly(manualFile);
        var historical = as(boss, () -> external.download(boss,id,"requests",1,oldFile));
        var measured = as(boss, () -> workflow.download(boss,id,"MEASUREMENT",oldFile));
        assertThat(as(boss, () -> assets.readDownload(actor(boss),oldFile,token(historical.downloadUrl()))).bytes())
                .isEqualTo(as(boss, () -> assets.readDownload(actor(boss),oldFile,token(measured.downloadUrl()))).bytes());
        assertThatThrownBy(() -> as(boss, () -> external.download(boss,id,"requests",1,newFile))).isInstanceOf(ServiceException.class);
        assertThat(as(sales, () -> workflow.get(sales,id)).revision()).isEqualTo(unverified.revision());
    }

    @Test void legacyClientCanResubmitMeasurementFilesWithEmptyAndLongOriginalTitles() throws Exception {
        long customer = customer(sales), first = upload(sales,"BUSINESS_DOCUMENT"), second = upload(sales,"BUSINESS_DOCUMENT");
        long whitespace = upload(sales,"BUSINESS_DOCUMENT");
        String longTitle = "测".repeat(175) + "🏡" + "量".repeat(19) + ".PDF";
        assertThat(longTitle).hasSize(200);
        var originals = List.of(new Attachment(Long.toString(first), ""), new Attachment(Long.toString(second), longTitle),
                new Attachment(Long.toString(whitespace), "\u00A0\u3000\uFEFF"));
        var fields = Map.<String,Object>of("address","老址","measurer","测量员","width","9","depth","10","area","90","checked",true);
        as(sales, () -> workflow.save(sales,customer,"MEASUREMENT",new CustomerWorkflowModel.SaveCommand(0,today(),"",fields,originals),key()));
        var measurement = as(sales, () -> external.measurements(sales,customer,null,20)).list().get(0);
        var empty = as(sales, () -> external.get(sales,customer));
        var firstVersion = as(sales, () -> external.register(sales,customer,measuredRequest(empty,measurement,List.of(),null),key()));
        var copiedFiles = firstVersion.currentRequest().data().attachments();
        var oldCommand = measuredRequest(firstVersion,null,copiedFiles,null);
        var next = as(sales, () -> external.register(sales,customer,oldCommand,key()));
        assertThat(next.requests()).hasSize(2).allSatisfy(version -> {
            assertThat(version.data().measurementRef().attachments()).isEqualTo(originals);
            assertThat(version.data().attachments()).isEqualTo(copiedFiles);
        });
        assertThat(copiedFiles.get(0).title()).isNotBlank();
        assertThat(copiedFiles.get(1).title()).isEqualTo("测".repeat(175) + ".PDF");
        assertThat(copiedFiles.get(2).title()).isEqualTo(copiedFiles.get(0).title());
        var download = as(sales, () -> external.download(sales,customer,"requests",1,second));
        assertThat(as(sales, () -> assets.readDownload(actor(sales),second,token(download.downloadUrl()))).bytes()).isEqualTo(PDF);
    }

    @Test void withdrawnMeasurementFileCannotBeRegisteredAndPreFeatureRequestShapeIsUnchanged() throws Exception {
        long id = customer(sales), file = upload(sales, "BUSINESS_DOCUMENT");
        var sourceFields = Map.<String,Object>of("address","宅基地","measurer","现场人员","width","9","depth","9","area","81","checked",true);
        as(sales, () -> workflow.save(sales,id,"MEASUREMENT",new CustomerWorkflowModel.SaveCommand(0,today(),"",sourceFields,
                List.of(new Attachment(Long.toString(file),"现场资料.pdf"))),key()));
        var source = as(sales, () -> external.measurements(sales,id,null,20)).list().get(0);
        var initial = as(sales, () -> external.get(sales,id));
        var ordinary = request(initial,"委托说明");
        record OldBody(Long revision, LocalDate entrustedOn, String providerName, String providerReference, String text, String scope,
                       BigDecimal area, Integer floors, List<Attachment> attachments, ExternalCommissionModel.PlanRef paymentPlanRef, String reason) {}
        var legacy = new OldBody(ordinary.revision(),ordinary.entrustedOn(),ordinary.providerName(),ordinary.providerReference(),ordinary.text(),
                ordinary.scope(),ordinary.area(),ordinary.floors(),ordinary.attachments(),ordinary.paymentPlanRef(),ordinary.reason());
        assertThat(JsonUtils.toJsonString(ordinary)).isEqualTo(JsonUtils.toJsonString(legacy));
        jdbc.update("UPDATE fr_asset SET deleted=true WHERE id=?",file);
        assertThat(as(sales, () -> external.measurements(sales,id,null,20)).list()).isEmpty();
        assertThatThrownBy(() -> as(sales, () -> external.register(sales,id,measuredRequest(initial,source,List.of(),null),key())))
                .isInstanceOf(ServiceException.class);
        assertThat(count("fr_commission","customer_id",id)).isZero();
        var historical = as(sales, () -> external.register(sales,id,ordinary,key()));
        assertThat(historical.currentRequest().data().measurementRef()).isNull();
    }

    @Test void onlyAnExplicitReselectionAddsTheOriginalNoteToAPreNoteCommission() throws Exception {
        long id = customer(sales);
        var file = new Attachment(Long.toString(upload(sales,"BUSINESS_DOCUMENT")),"旧测量单.pdf");
        var fields = Map.<String,Object>of("address","实测地址","measurer","现场人员","width","10","depth","12","area","120","checked",true);
        String note = "旧宅西北角有台阶。\n未记录具体落差。";
        as(sales, () -> workflow.save(sales,id,"MEASUREMENT",
                new CustomerWorkflowModel.SaveCommand(0,today(),note,fields,List.of(file)),key()));
        jdbc.update("""
                INSERT INTO fr_customer_step_supplement(id,tenant_id,company_id,customer_id,step_code,note,actor_user_id,actor_post_id,actor_name)
                VALUES(?,?,?,?, 'MEASUREMENT','另存的附加资料，不属于测量原单',?,?,?)
                """,com.baomidou.mybatisplus.core.toolkit.IdWorker.getId(),tenant,sales.orgId(),id,sales.userId(),sales.postId(),"陈工");
        var measured = as(sales, () -> external.measurements(sales,id,null,20)).list().get(0);
        var initial = as(sales, () -> external.get(sales,id));
        assertThat(measured.note()).isEqualTo(note);
        // Seed the immutable version exactly as it was written before the note member existed.
        var legacyRef = new ExternalCommissionModel.MeasurementRef(measured.eventId(),measured.revision(),measured.customerId(),
                measured.occurredOn(),measured.fields(),measured.attachments());
        var legacyData = measuredRequest(initial,legacyRef,List.of(file),null);
        long commission = com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_commission(id,company_id,design_org_id,customer_id,customer_name,status,submission_version,
                        workflow_mode,revision)
                VALUES(?,?,?,?,'旧测量委托','EXTERNAL_PENDING',1,'EXTERNAL',1)
                """,commission,sales.orgId(),sales.orgId(),id);
        jdbc.update("""
                INSERT INTO fr_commission_external_version(commission_id,version,tenant_id,company_id,customer_id,action,data,actor_user_id,actor_post_id)
                VALUES(?,1,?,?,?,'REGISTER',CAST(? AS jsonb),?,?)
                """,commission,tenant,sales.orgId(),id,cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(legacyData),sales.userId(),sales.postId());
        jdbc.update("UPDATE fr_commission SET external_request_version=1 WHERE id=?",commission);
        var old = as(sales, () -> external.get(sales,id));
        assertThat(old.currentRequest().data().measurementRef().note()).isNull();
        var omitted = as(sales, () -> external.register(sales,id,measuredRequest(old,null,List.of(),null),key()));
        var identity = new ExternalCommissionModel.MeasurementRef(measured.eventId(),measured.revision(),null,null,null,null);
        var echoed = as(sales, () -> external.register(sales,id,measuredRequest(omitted,identity,List.of(),null),key()));
        var reselect = new ExternalCommissionModel.MeasurementRef(measured.eventId(),measured.revision(),null,null,null,null,"客户端内容不可采信",true);
        var selected = as(sales, () -> external.register(sales,id,measuredRequest(echoed,reselect,List.of(),null),key()));
        assertThat(selected.currentRequest().data().measurementRef()).isEqualTo(measured);
        assertThat(selected.currentRequest().data().measurementRef().note()).isEqualTo(note);
        assertThat(selected.requests()).extracting(item -> item.data().measurementRef().note())
                .containsExactly(note,null,null,null);
        assertThat(selected.currentRequest().data().measurementRef().fields()).doesNotContainKeys("orientation","siteElevationNote");
    }

    private RequestCommand measuredRequest(ExternalCommissionModel.View view, ExternalCommissionModel.MeasurementRef source,
                                            List<Attachment> files, Boolean remove) {
        var base = request(view, "按已核对的测量资料办理");
        return new RequestCommand(base.revision(),base.entrustedOn(),base.providerName(),base.providerReference(),base.text(),base.scope(),
                base.area(),base.floors(),files,base.paymentPlanRef(),base.reason(),source,remove);
    }

    @Test void crossRoleDirectHandoverRequiresEngineeringPostAndRecordsBothPosts() throws Exception {
        long customer=customer(sales);
        completeManualSix(customer,upload(sales,"BUSINESS_DOCUMENT"),upload(sales,"BUSINESS_DOCUMENT"));
        signed(customer);
        String self=Long.toString(lead.userId());
        var preview=as(lead,()->direct.get(lead,customer));
        var submit=new DirectCustomerHandoverModel.Submit(preview.revision(),preview.businessMaterials().versionToken(),self,"兼岗移交");
        assertThatThrownBy(()->as(lead,()->direct.submit(lead,customer,submit,key()))).isInstanceOf(ServiceException.class);
        var manager=fixture.postFor(lead.userId(),lead.orgId(),"project-manager",engineer.teamId());
        assertThat(as(lead,()->direct.receivers(lead,customer))).extracting(DirectCustomerHandoverModel.Receiver::userId)
                .containsOnlyOnce(self).contains(Long.toString(engineer.userId())).doesNotContain(Long.toString(other.userId()));
        var pending=as(lead,()->direct.submit(lead,customer,submit,key()));
        assertThat(pending.status()).isEqualTo("PENDING");
        assertThat(pending.canDecide()).isFalse();
        String todo="franchise:customer-handover:"+customer+":1";
        for (var wrong:List.of(lead,sales,engineer,other)) {
            var todos=as(wrong,()->todoApi.list(null)).getData();
            assertThat(todos.failedDomains()).isEmpty();
            assertThat(todos.items()).noneMatch(item->item.key().equals(todo));
        }
        var decision=new DirectCustomerHandoverModel.Decision(pending.revision(),1,true,"已核对");
        for (var wrong:List.of(lead,engineer,other)) {
            assertThatThrownBy(()->as(wrong,()->direct.decide(wrong,customer,decision,key(),true)))
                    .isInstanceOf(ServiceException.class);
        }
        assertThat(count("fr_eng_project","customer_id",customer)).isZero();
        assertThat(as(manager,()->todoApi.list(null)).getData().items())
                .anyMatch(item->item.key().equals(todo) && item.actionable());
        assertThat(as(manager,()->direct.get(manager,customer)).canDecide()).isTrue();
        String receiveKey=key();
        var received=as(manager,()->direct.decide(manager,customer,decision,receiveKey,true));
        assertThat(received.status()).isEqualTo("ACCEPTED");
        assertThatThrownBy(()->as(lead,()->direct.decide(lead,customer,decision,receiveKey,true)))
                .isInstanceOf(ServiceException.class);
        assertThat(as(manager,()->direct.decide(manager,customer,decision,receiveKey,true)).projectId()).isEqualTo(received.projectId());
        assertThat(count("fr_eng_project","customer_id",customer)).isOne();
        assertThat(as(manager,()->todoApi.list(null)).getData().items()).noneMatch(item->item.key().equals(todo));
        assertThat(jdbc.queryForList("""
                SELECT actor_post_id FROM pf_command_event WHERE aggregate_id=? AND actor_user_id=?
                  AND command IN ('direct-handover-submit','direct-handover-receive') ORDER BY revision
                """,Long.class,customer,lead.userId())).containsExactly(lead.postId(),manager.postId());
    }

    @Test void crossRoleExternalHandoverRejectsSalesDecisionEvenOnReplay() throws Exception {
        var manager=fixture.postFor(sales.userId(),sales.orgId(),"engineer",engineer.teamId());
        var ready=ready(signedCustomer());
        var pending=submit(ready,upload(sales,"BUSINESS_DOCUMENT"),manager);
        assertThat(pending.canDecide()).isFalse();
        String receiveKey=key();
        assertThatThrownBy(()->receive(pending,sales,receiveKey)).isInstanceOf(ServiceException.class);
        assertThat(receive(pending,manager,receiveKey).projectId()).isNotBlank();
        assertThatThrownBy(()->receive(pending,sales,receiveKey)).isInstanceOf(ServiceException.class);
    }

    @Test void directCustomerHandoverUsesSeparateVerifiedFilesWithoutAnyCommissionAndKeepsReturnedVersions() throws Exception {
        long customer=customer(sales), design=upload(sales,"BUSINESS_DOCUMENT"), quotation=upload(sales,"BUSINESS_DOCUMENT");
        completeManualSix(customer,design,quotation);
        var unsigned=as(sales,()->direct.get(sales,customer));
        assertThat(unsigned.canSubmit()).isFalse();
        assertThat(unsigned.missingItems()).extracting(DirectCustomerHandoverModel.MissingItem::code).contains("CONTRACT");
        assertThat(as(sales,()->direct.receivers(sales,customer))).extracting(DirectCustomerHandoverModel.Receiver::userId).contains(Long.toString(engineer.userId()));
        assertThat(unsigned.designFiles()).extracting(DirectCustomerHandoverModel.SourceFile::assetId).containsExactly(Long.toString(design));
        assertThat(unsigned.quoteFiles()).extracting(DirectCustomerHandoverModel.SourceFile::assetId).containsExactly(Long.toString(quotation));
        assertThat(unsigned.missing()).anyMatch(message->message.contains("合同"));

        var quoteForm=as(sales,()->workflow.correctionForm(sales,customer,"QUOTATION"));
        var formal=new LinkedHashMap<>(quoteForm.fields());
        formal.put("quoteFileAssetId",Long.toString(quotation));
        formal.put("quoteFileName","正式报价.pdf");
        var screenshot=List.of(new Attachment(Long.toString(upload(sales,"DESIGN_REFERENCE")),"沟通截图.png"));
        var withOriginal=new CustomerWorkflowModel.SaveCommand(quoteForm.revision(),quoteForm.occurredOn(),
                quoteForm.note(),formal,screenshot,quoteForm.nextFollowOn());
        var withSlot=as(sales,()->workflow.correct(sales,customer,"QUOTATION",
                new CustomerWorkflowModel.CorrectCommand("单独指定报价文件",withOriginal,true),key()));
        var cleared=new LinkedHashMap<>(formal);
        cleared.put("quoteFileAssetId","");
        var removeQuote=new CustomerWorkflowModel.SaveCommand(withSlot.revision(),today(),"",cleared,screenshot);
        var quoteDraft=as(sales,()->workflow.correct(sales,customer,"QUOTATION",
                new CustomerWorkflowModel.CorrectCommand("移除作废报价",removeQuote,false),key()));
        assertThatThrownBy(()->as(sales,()->workflow.complete(sales,customer,"QUOTATION",quoteDraft.revision(),key())))
                .isInstanceOf(ServiceException.class).hasMessageContaining("正式报价");
        var withoutQuote=as(sales,()->direct.get(sales,customer));
        assertThat(withoutQuote.quoteFiles()).isEmpty();
        assertThat(withoutQuote.missingItems()).extracting(DirectCustomerHandoverModel.MissingItem::code).contains("QUOTE_FILE");
        var restoredQuote=as(sales,()->workflow.save(sales,customer,"QUOTATION",
                new CustomerWorkflowModel.SaveCommand(quoteDraft.revision(),today(),"",formal,screenshot),key()));
        as(sales,()->workflow.complete(sales,customer,"QUOTATION",restoredQuote.revision(),key()));
        assertThat(as(sales,()->direct.get(sales,customer)).quoteFiles())
                .extracting(DirectCustomerHandoverModel.SourceFile::assetId).containsExactly(Long.toString(quotation));
        signed(customer);
        var survey=as(sales,()->workflow.correctionForm(sales,customer,"MEASUREMENT"));
        var draft=as(sales,()->workflow.correct(sales,customer,"MEASUREMENT",
                new CustomerWorkflowModel.CorrectCommand("复核现场尺寸",survey,false),key()));
        var missingSurvey=as(sales,()->direct.get(sales,customer));
        assertThat(missingSurvey.canSubmit()).isFalse();
        assertThat(missingSurvey.missing()).anyMatch(reason->reason.contains("现场测量"));
        assertThatThrownBy(()->as(sales,()->direct.submit(sales,customer,new DirectCustomerHandoverModel.Submit(
                0L,missingSurvey.businessMaterials().versionToken(),Long.toString(engineer.userId()),""),key()))).isInstanceOf(ServiceException.class);
        as(sales,()->workflow.complete(sales,customer,"MEASUREMENT",draft.revision(),key()));
        var preview=as(sales,()->direct.get(sales,customer));
        var v1=new DirectCustomerHandoverModel.Submit(preview.revision(),preview.businessMaterials().versionToken(),Long.toString(engineer.userId()),"");
        String sendKey=key();
        var sent=as(sales,()->direct.submit(sales,customer,v1,sendKey));
        assertThat(sent.status()).isEqualTo("PENDING");
        assertThat(as(sales,()->direct.submit(sales,customer,v1,sendKey)).packets()).hasSize(1);
        assertThat(sent.currentPacket().businessMaterials().sections()).extracting(BusinessSection::code).doesNotContain("ENTRUST");
        assertThat(as(engineer,()->direct.inbox(engineer))).extracting(DirectCustomerHandoverModel.InboxItem::customerId).contains(Long.toString(customer));
        as(engineer,()->{direct.requireBusinessMaterial(engineer,customer,1,"HOUSE_SELECTION",design);return true;});
        assertThatThrownBy(()->as(secondEngineer,()->direct.get(secondEngineer,customer))).isInstanceOf(ServiceException.class);
        var back=new DirectCustomerHandoverModel.Decision(sent.revision(),1,false,"请核对报价");
        as(engineer,()->direct.decide(engineer,customer,back,key(),false));
        var returned=as(sales,()->direct.get(sales,customer));
        var v2=new DirectCustomerHandoverModel.Submit(returned.revision(),returned.businessMaterials().versionToken(),Long.toString(secondEngineer.userId()),"已核对");
        var second=as(sales,()->direct.submit(sales,customer,v2,key()));
        assertThat(second.packets()).extracting(DirectCustomerHandoverModel.Packet::status).containsExactly("PENDING","RETURNED");
        assertThatThrownBy(()->as(engineer,()->direct.get(engineer,customer))).isInstanceOf(ServiceException.class);
        var decision=new DirectCustomerHandoverModel.Decision(second.revision(),2,true,"核对原件");
        String receiveKey=key();
        var received=as(secondEngineer,()->direct.decide(secondEngineer,customer,decision,receiveKey,true));
        assertThat(received.projectId()).isNotBlank();
        assertThat(as(secondEngineer,()->direct.decide(secondEngineer,customer,decision,receiveKey,true)).projectId()).isEqualTo(received.projectId());
        assertThat(count("fr_commission","customer_id",customer)).isZero();
        assertThat(count("fr_eng_project","customer_id",customer)).isOne();
        assertThatThrownBy(()->as(finance,()->direct.get(finance,customer))).isInstanceOf(ServiceException.class);
    }

    @Test
    void reSavingTheLegacyContractPlanBeforeSigningPreservesTheFirstSalesTodo() throws Exception {
        long customer = customer(sales);
        completeManualSix(customer, upload(sales, "BUSINESS_DOCUMENT"), upload(sales, "BUSINESS_DOCUMENT"));
        var draft = as(sales, () -> contracts.create(sales,
                new SaleContractService.ContractCommand(customer, 100_000, 40_000, 30_000, 30_000, null, null, null), key()));
        long contract = draft.getId();
        var original = as(sales, () -> saleStages.selectByContract(contract));
        var saved = as(sales, () -> contracts.replacePaymentPlan(sales, contract,
                new SaleContractService.PaymentPlanCommand(100_000, paymentInputs(original), 1L, "签前原样核对"), key()));
        assertThat(saved.getPaymentPlanMode()).isEqualTo("CUSTOM");
        var retained = as(sales, () -> saleStages.selectByContract(contract));
        assertThat(retained).extracting(SalePaymentStageDO::getId)
                .containsExactlyElementsOf(original.stream().map(SalePaymentStageDO::getId).toList());
        assertThat(retained.get(0).getStage()).isEqualTo("SIGN_AFTER");
        assertThat(retained.get(0).getTriggerType()).isEqualTo("BEFORE_START");

        long scan = upload(sales, "CONTRACT_ATTACHMENT");
        as(sales, () -> contracts.sign(sales, contract, new SaleContractService.SignCommand(today(), scan),
                saved.getRevision(), key()));
        assertThat(count("fr_eng_project", "customer_id", customer)).isZero();
        var http = MockMvcBuilders.standaloneSetup(todoApi).build();
        long first = retained.get(0).getId();
        assertPayment(http, first, 40_000);

        var preview = as(sales, () -> direct.get(sales, customer));
        var sent = as(sales, () -> direct.submit(sales, customer, new DirectCustomerHandoverModel.Submit(
                preview.revision(), preview.businessMaterials().versionToken(), Long.toString(engineer.userId()), ""), key()));
        var received = as(engineer, () -> direct.decide(engineer, customer,
                new DirectCustomerHandoverModel.Decision(sent.revision(), 1, true, "接收合成项目资料"), key(), true));
        assertThat(received.projectId()).isNotBlank();
        assertPayment(http, first, 40_000);
        System.out.println("Original legacy plan re-saved as CUSTOM: SIGN_AFTER/BEFORE_START=40000 before and after handover");
    }

    @Test
    void explicitlyReconfiguredLegacyStageUsesThePlannedStartDate() throws Exception {
        long customer = customer(sales);
        completeManualSix(customer, upload(sales, "BUSINESS_DOCUMENT"), upload(sales, "BUSINESS_DOCUMENT"));
        var draft = as(sales, () -> contracts.create(sales,
                new SaleContractService.ContractCommand(customer, 100_000, 40_000, 30_000, 30_000, null, null, null), key()));
        long contract = draft.getId();
        var original = as(sales, () -> saleStages.selectByContract(contract));
        long first = original.get(0).getId();
        var dated = new ArrayList<>(paymentInputs(original));
        dated.set(0, new PaymentPlanRules.Input(first, "指定日首期", 40_000L, null, today().plusDays(30), "DATE", null));
        var savedDate = as(sales, () -> contracts.replacePaymentPlan(sales, contract,
                new SaleContractService.PaymentPlanCommand(100_000, dated, draft.getRevision(), "首期改为指定日"), key()));
        assertThat(as(sales, () -> saleStages.selectByContract(contract)).get(0).getTriggerType()).isEqualTo("DATE");

        var beforeStart = new ArrayList<>(dated);
        beforeStart.set(0, new PaymentPlanRules.Input(first, "开工前收款", 40_000L, null, null, "BEFORE_START", null));
        var updated = as(sales, () -> contracts.replacePaymentPlan(sales, contract,
                new SaleContractService.PaymentPlanCommand(100_000, beforeStart, savedDate.getRevision(), "首期改为开工前"), key()));
        var retained = as(sales, () -> saleStages.selectByContract(contract)).get(0);
        assertThat(retained.getId()).isEqualTo(first);
        assertThat(retained.getStage()).isEqualTo("SIGN_AFTER");
        assertThat(retained.getTriggerType()).isEqualTo("BEFORE_START");

        long scan = upload(sales, "CONTRACT_ATTACHMENT");
        as(sales, () -> contracts.sign(sales, contract,
                new SaleContractService.SignCommand(today(), scan), updated.getRevision(), key()));
        assertThat(count("fr_eng_project", "customer_id", customer)).isZero();
        var http = MockMvcBuilders.standaloneSetup(todoApi).build();
        var beforeHandover = httpData(http, sales, "/platform/todos");
        System.out.printf("Explicit DATE then BEFORE_START, signed today without project: actionableCount=%s%n",
                beforeHandover.path("actionableCount"));
        assertThat(beforeHandover.path("items")).isEmpty();

        var financeTodos = new ContractReceivableTodoProvider(jdbc, FakeSystemDirectory.INSTANCE);
        String firstPath = "/pages/admin/finance-desk/index?view=flows&tab=receivables&homeStage=" + first
                + "&homeStageVersion=" + updated.getPaymentPlanVersion();
        String firstKey = "fr-fin-workbench:receivable:" + first;
        assertThat(as(finance, () -> financeTodos.list(finance))).noneMatch(row -> row.key().equals(firstKey));
        var preview = as(sales, () -> direct.get(sales, customer));
        var sent = as(sales, () -> direct.submit(sales, customer, new DirectCustomerHandoverModel.Submit(
                preview.revision(), preview.businessMaterials().versionToken(), Long.toString(engineer.userId()), ""), key()));
        assertThat(as(finance, () -> financeTodos.list(finance))).filteredOn(row -> row.key().equals(firstKey))
                .singleElement().satisfies(row -> {
                    assertThat(row.amountCents()).isEqualTo(40_000L);
                    assertThat(row.appPath()).isEqualTo(firstPath);
                });
        var received = as(engineer, () -> direct.decide(engineer, customer,
                new DirectCustomerHandoverModel.Decision(sent.revision(), 1, true, "接收合成工程"), key(), true));
        long project = Long.parseLong(received.projectId());
        assertThat(httpData(http, sales, "/platform/todos").path("items")).isEmpty();
        // 接收后仍用同一合同期次的版本化原单链接，工程归属由服务端解析。
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE company_id=? AND id=?",
                Long.class, finance.orgId(), project)).isEqualTo(contract);
        assertThat(as(finance, () -> financeTodos.list(finance))).filteredOn(row -> row.key().equals(firstKey))
                .singleElement().satisfies(row -> assertThat(row.appPath()).isEqualTo(firstPath));
        prepare(project, engineer, updated.getPaymentPlanVersion());
        assertThat(jdbc.queryForObject("""
                SELECT start_date FROM fr_eng_plan_node WHERE company_id=? AND project_id=? AND milestone='START'
                """, LocalDate.class, sales.orgId(), project)).isEqualTo(today());
        assertPayment(http, first, 40_000);
        System.out.println("Explicit BEFORE_START becomes actionable at 40000 cents after planning START for today");

        var collected = as(finance, () -> contracts.collect(finance, first,
                new SaleContractService.CollectCommand(40_000, "cash", null, today(), null, "合成账户"), key()));
        long receipt = ((Number) collected.get("receiptId")).longValue();
        assertThat(as(finance, () -> financeTodos.list(finance))).noneMatch(row -> row.key().equals(firstKey));
        long startProof = upload(engineer, "ENG_SITE_PHOTO");
        as(engineer, () -> plans.start(engineer, project,
                new EngPlanService.NodeRecordCommand(today(), "正式开工合成验收", startProof, true), key()));
        assertThat(jdbc.queryForObject("SELECT actual_start_at FROM fr_eng_project WHERE id=?",
                LocalDate.class, project)).isEqualTo(today());
        as(finance, () -> financeRefunds.register(finance, key(),
                new FinRefundService.RegisterCommand(receipt, 2_500, "开工日补收核验", today(), null, null, null)));
        assertPayment(http, first, 2_500);
        assertThat(as(finance, () -> financeTodos.list(finance))).filteredOn(row -> row.key().equals(firstKey))
                .singleElement().satisfies(row -> assertThat(row.amountCents()).isEqualTo(2_500L));
        System.out.println("Actual start today with verified refund: explicit BEFORE_START remainder=2500");
    }

    private static List<PaymentPlanRules.Input> paymentInputs(List<SalePaymentStageDO> stages) {
        return stages.stream().map(stage -> new PaymentPlanRules.Input(stage.getId(), stage.getLabel(),
                stage.getAmountCents(), stage.getRatioBps(), stage.getDueDate(), stage.getTriggerType(),
                stage.getTriggerNodeIndex())).toList();
    }

    @Test
    void todaySalesTodoFollowsSignedLegacyHandoverAndActualEngineering() throws Exception {
        long customer = customer(sales);
        completeManualSix(customer, upload(sales, "BUSINESS_DOCUMENT"), upload(sales, "BUSINESS_DOCUMENT"));
        var salesApi = new SalesController(null, null, contracts, null, salesAccess, null, currentPost, saleStages);
        var http = MockMvcBuilders.standaloneSetup(todoApi, salesApi).build();
        var draft = as(sales, () -> contracts.create(sales,
                new SaleContractService.ContractCommand(customer, 100_000, 40_000, 30_000, 30_000, null, null, null), key()));
        long contract = draft.getId();
        var stages = as(sales, () -> saleStages.selectByContract(contract));
        assertThat(stages).extracting(SalePaymentStageDO::getStage).containsExactly("SIGN_AFTER", "BASE_DONE", "CAP_DONE");
        assertThat(httpData(http, sales, "/platform/todos").path("items")).singleElement()
                .satisfies(row -> assertThat(row.path("key").asText()).isEqualTo("fr-sale:contract-sign:" + contract));

        long scan = upload(sales, "CONTRACT_ATTACHMENT");
        var signed = as(sales, () -> contracts.sign(sales, contract,
                new SaleContractService.SignCommand(today(), scan), 1L, key()));
        assertThat(signed.getSignedDate()).isEqualTo(today());
        long first = stages.get(0).getId();
        assertPayment(http, first, 40_000);
        var preview = as(sales, () -> direct.get(sales, customer));
        var sent = as(sales, () -> direct.submit(sales, customer, new DirectCustomerHandoverModel.Submit(
                preview.revision(), preview.businessMaterials().versionToken(), Long.toString(engineer.userId()), ""), key()));
        assertThat(sent.status()).isEqualTo("PENDING");
        var accepted = as(engineer, () -> direct.decide(engineer, customer,
                new DirectCustomerHandoverModel.Decision(sent.revision(), 1, true, "核对合成移交资料"), key(), true));
        long project = Long.parseLong(accepted.projectId());
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?", Long.class, project))
                .isEqualTo(contract);
        assertPayment(http, first, 40_000);

        // Sales only declares a lead here; the authorized finance role confirms the actual receipt.
        var advance = as(sales, () -> contracts.collect(sales, first,
                new SaleContractService.CollectCommand(15_000, "cash", null, today(), null, "合成账户"), key()));
        long declaration = ((Number) advance.get("declarationId")).longValue();
        assertThat(httpData(http, finance, "/platform/todos").path("items")).singleElement()
                .satisfies(row -> assertThat(row.path("key").asText()).isEqualTo("fr-sale-finance:" + declaration));
        assertPayment(http, first, 40_000);
        var partial = as(finance, () -> contracts.confirmDeclaration(finance, declaration,
                new SaleContractService.DeclarationConfirmation("合成账户", "cash"), key()));
        assertThat(partial).containsEntry("collectedCents", 15_000L);
        assertPayment(http, first, 25_000);

        var last = as(finance, () -> contracts.collect(finance, first,
                new SaleContractService.CollectCommand(25_000, "cash", null, today(), null, "合成账户"), key()));
        assertThat(httpData(http, sales, "/platform/todos").path("items")).isEmpty();
        prepare(project, engineer);
        long startProof = upload(engineer, "ENG_SITE_PHOTO");
        as(engineer, () -> plans.start(engineer, project,
                new EngPlanService.NodeRecordCommand(today(), "正式开工合成验收", startProof, true), key()));
        assertThat(httpData(http, sales, "/platform/todos").path("items")).isEmpty();
        long baseNode = jdbc.queryForObject("""
                SELECT id FROM fr_eng_plan_node WHERE project_id=? AND status='IN_PROGRESS' ORDER BY node_index LIMIT 1
                """, Long.class, project);
        long baseProof = upload(engineer, "ENG_SITE_PHOTO");
        as(engineer, () -> plans.completeNode(engineer, project, baseNode,
                new EngPlanService.NodeRecordCommand(today(), "基础节点合成验收", baseProof, true), key()));
        assertPayment(http, stages.get(1).getId(), 30_000);

        long receipt = ((Number) last.get("receiptId")).longValue();
        as(finance, () -> financeRefunds.register(finance, key(),
                new FinRefundService.RegisterCommand(receipt, 2_500, "合成退款核实", today(), null, null, null)));
        assertPayment(http, first, 2_500);
        var summary = httpData(http, sales, "/franchise/sales/contracts/" + contract + "/stage-summary");
        assertThat(summary).hasSize(3);
        assertThat(summary.get(0).path("balanceCents").asLong()).isEqualTo(2_500);
        assertThat(summary.get(0).path("refundedCents").asLong()).isEqualTo(2_500);
        System.out.println("Signed/accepted legacy handover: first=40000, partial=25000, settled=0, "
                + "actual foundation=30000, refunded first=2500, contract stage-summary=3");
    }

    private void assertPayment(MockMvc http, long stage, long amount) throws Exception {
        assertThat(httpData(http, sales, "/platform/todos").path("items")).singleElement().satisfies(row -> {
            assertThat(row.path("key").asText()).isEqualTo("fr-sale:stage-pending:" + stage);
            assertThat(row.path("amountCents").asLong()).isEqualTo(amount);
            assertThat(row.path("actionable").asBoolean()).isTrue();
        });
    }

    private JsonNode httpData(MockMvc http, PostSnapshot post, String path) throws Exception {
        currentPost.use(post);
        try {
            var exchange = http.perform(get(path)).andExpect(status().isOk()).andReturn();
            var body = new ObjectMapper().readTree(exchange.getResponse().getContentAsByteArray());
            assertThat(body.path("code").asInt()).isZero();
            var data = body.path("data");
            if (path.equals("/platform/todos")) {
                assertThat(data.path("failedDomains")).isEmpty();
            }
            return data;
        } finally {
            currentPost.clear();
        }
    }

    @Test void salesCanReplaceOnlyAnIneligiblePendingDirectReceiverAndKeepsTheOldVersion() throws Exception {
        long customer=customer(sales), design=upload(sales,"BUSINESS_DOCUMENT"), quotation=upload(sales,"BUSINESS_DOCUMENT");
        completeManualSix(customer,design,quotation);
        signed(customer);
        var ready=as(sales,()->direct.get(sales,customer));
        var first=as(sales,()->direct.submit(sales,customer,new DirectCustomerHandoverModel.Submit(
                ready.revision(),ready.businessMaterials().versionToken(),Long.toString(engineer.userId()),"首次移交"),key()));

        assertThat(first.canReplaceReceiver()).isFalse();
        assertThatThrownBy(()->as(sales,()->direct.submit(sales,customer,new DirectCustomerHandoverModel.Submit(
                first.revision(),first.currentPacket().businessMaterials().versionToken(),
                Long.toString(secondEngineer.userId()),"不允许改派在岗接收人"),key())))
                .isInstanceOf(ServiceException.class).hasMessageContaining("已有工程移交");

        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now(),revoked_by=? WHERE id=?",
                sales.userId(),engineer.postId());
        assertThatThrownBy(()->as(engineer,()->direct.get(engineer,customer))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(engineer,()->direct.decide(engineer,customer,
                new DirectCustomerHandoverModel.Decision(first.revision(),1,true,"离岗后抢先接收"),key(),true)))
                .isInstanceOf(ServiceException.class);
        var replaceable=as(sales,()->direct.get(sales,customer));
        assertThat(replaceable.canReplaceReceiver()).isTrue();
        assertThat(replaceable.canSubmit()).isTrue();
        assertThat(replaceable.businessMaterials()).isNotNull();
        assertThat(as(sales,()->direct.receivers(sales,customer)))
                .extracting(DirectCustomerHandoverModel.Receiver::userId)
                .contains(Long.toString(secondEngineer.userId())).doesNotContain(Long.toString(engineer.userId()));

        var replacement=new DirectCustomerHandoverModel.Submit(replaceable.revision(),
                replaceable.businessMaterials().versionToken(),Long.toString(secondEngineer.userId()),"接收人离岗后改派");
        String replacementKey=key();
        var retries=concurrently(sales,
                ()->direct.submit(sales,customer,replacement,replacementKey),
                ()->direct.submit(sales,customer,replacement,replacementKey));
        assertThat(retries).allSatisfy(result->{
            assertThat(result.status()).isEqualTo("PENDING");
            assertThat(result.canReplaceReceiver()).isFalse();
            assertThat(result.packets()).extracting(DirectCustomerHandoverModel.Packet::status)
                    .containsExactly("PENDING","RETURNED");
        });
        var reassigned=retries.get(0);
        assertThat(jdbc.queryForMap("SELECT status,revision,decision_note FROM fr_customer_engineering_handover "
                + "WHERE customer_id=? AND version=1",customer)).containsAllEntriesOf(Map.of(
                        "status","RETURNED","revision",2L,"decision_note","原工程接收人已失效，业务重新指定"));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_customer_engineering_handover WHERE customer_id=? "
                + "AND manager_user_id=? AND status='PENDING'",Long.class,customer,engineer.userId())).isZero();
        assertThatThrownBy(()->as(engineer,()->direct.get(engineer,customer))).isInstanceOf(ServiceException.class);
        assertThat(as(secondEngineer,()->direct.get(secondEngineer,customer)).canDecide()).isTrue();

        var received=as(secondEngineer,()->direct.decide(secondEngineer,customer,
                new DirectCustomerHandoverModel.Decision(reassigned.revision(),2,true,"核对原件"),key(),true));
        assertThat(received.status()).isEqualTo("ACCEPTED");
        assertThat(jdbc.queryForObject("SELECT manager_user_id FROM fr_eng_project WHERE id=?",Long.class,
                Long.parseLong(received.projectId()))).isEqualTo(secondEngineer.userId());
    }

    @Test void directHandoverRefusesSameFileAsBothDesignAndQuoteAndRejectsStalePreview() throws Exception {
        long customer=customer(sales), shared=upload(sales,"BUSINESS_DOCUMENT");
        completeManualSix(customer,shared,upload(sales,"BUSINESS_DOCUMENT")); signed(customer);
        // Model an archived pre-upgrade quote in which the same PDF was used as both originals.
        jdbc.update("""
                UPDATE fr_customer_workflow_event e SET attachments=jsonb_build_array(jsonb_build_object('assetId',CAST(? AS text),'title','历史报价'))
                FROM fr_customer_workflow w WHERE e.workflow_id=w.id AND w.customer_id=? AND e.step_code='QUOTATION'
                """,Long.toString(shared),customer);
        var incomplete=as(sales,()->direct.get(sales,customer));
        assertThat(incomplete.canSubmit()).isFalse(); assertThat(incomplete.quoteFiles()).isEmpty();
        long quote=upload(sales,"BUSINESS_DOCUMENT");
        var form=as(sales,()->workflow.correctionForm(sales,customer,"QUOTATION"));
        var update=new CustomerWorkflowModel.SaveCommand(form.revision(),form.occurredOn(),form.note(),form.fields(),
                List.of(new Attachment(Long.toString(quote),"正式报价")),form.nextFollowOn());
        as(sales,()->workflow.correct(sales,customer,"QUOTATION",new CustomerWorkflowModel.CorrectCommand("更换正式报价",update,true),key()));
        var stale=new DirectCustomerHandoverModel.Submit(0L,incomplete.businessMaterials().versionToken(),Long.toString(engineer.userId()),"");
        assertThatThrownBy(()->as(sales,()->direct.submit(sales,customer,stale,key()))).isInstanceOf(ServiceException.class);
        assertThat(count("fr_customer_engineering_handover","customer_id",customer)).isZero();
        var ready=ready(customer);
        var current=as(sales,()->direct.get(sales,customer));
        var now=new DirectCustomerHandoverModel.Submit(0L,current.businessMaterials().versionToken(),Long.toString(engineer.userId()),"");
        as(sales,()->direct.submit(sales,customer,now,key()));
        long commissionId=Long.parseLong(ready.commissionId()), confirm=upload(sales,"BUSINESS_DOCUMENT");
        var legacy=as(sales,()->handover.get(sales,commissionId));
        assertThatThrownBy(()->as(sales,()->handover.submit(sales,commissionId,submitCommand(legacy,confirm,engineer),key())))
                .isInstanceOf(ServiceException.class).hasMessageContaining("直接工程移交");
    }

    @Test void frozenContractTicketRechecksAllCustomersAndUsesVerifiedCorrectionHistory() throws Exception {
        long customer = customer(sales);
        completeManualSix(customer,upload(sales,"BUSINESS_DOCUMENT"),upload(sales,"BUSINESS_DOCUMENT"));
        var first = signed(customer);
        long frozenFile = first.getAssetId();
        var preview = as(sales,() -> direct.get(sales,customer));
        var command = new DirectCustomerHandoverModel.Submit(preview.revision(),preview.businessMaterials().versionToken(),
                Long.toString(engineer.userId()),"");
        as(sales,() -> direct.submit(sales,customer,command,key()));
        var original = as(engineer,() -> assets.createCustomerHandoverMaterialDownloadUrl(actor(engineer),customer,1,"CONTRACT",frozenFile));
        long replacement = upload(sales,"CONTRACT_ATTACHMENT");
        as(sales,() -> contracts.supplementEvidence(sales,first.getId(),
                new SaleContractService.EvidenceCommand(today(),replacement,"更正扫描件",first.getRevision()),key()));
        assertThat(as(engineer,() -> assets.readDownload(actor(engineer),frozenFile,token(original.downloadUrl()))).bytes()).isNotEmpty();
        assertError(1099000002,() -> as(engineer,() -> assets.createCustomerHandoverMaterialDownloadUrl(actor(engineer),customer,1,"CONTRACT",replacement)));

        long otherCustomer = customer(sales);
        var second = signed(otherCustomer);
        long secondFile = second.getAssetId();
        var shared = as(sales,() -> contracts.supplementEvidence(sales,second.getId(),
                new SaleContractService.EvidenceCommand(today(),frozenFile,"补录双方合同附件",second.getRevision()),key()));
        as(sales,() -> contracts.supplementEvidence(sales,second.getId(),
                new SaleContractService.EvidenceCommand(today(),secondFile,"更正附件",shared.getRevision()),key()));
        assertError(1099000002,() -> as(engineer,() -> assets.createCustomerHandoverMaterialDownloadUrl(actor(engineer),customer,1,"CONTRACT",frozenFile)));
        var authorized = as(sales,() -> assets.createCustomerHandoverMaterialDownloadUrl(actor(sales),customer,1,"CONTRACT",frozenFile));
        storage.beforeRead = () -> jdbc.update("UPDATE fr_customer SET owner_user_id=? WHERE id=?",colleague.userId(),otherCustomer);
        assertError(1099000002,() -> as(sales,() -> assets.readDownload(actor(sales),frozenFile,token(authorized.downloadUrl()))));
        assertError(1099000002,() -> as(sales,() -> assets.createCustomerHandoverMaterialDownloadUrl(actor(sales),customer,1,"CONTRACT",frozenFile)));
        // A legacy packet without a verifiable reference in its own contract cannot use another contract's history.
        jdbc.update("UPDATE fr_sale_contract_evidence_event SET before_evidence='{}'::jsonb WHERE contract_id=?",first.getId());
        assertError(1099000002,() -> as(boss,() -> assets.createCustomerHandoverMaterialDownloadUrl(actor(boss),customer,1,"CONTRACT",frozenFile)));
    }

    @Test void submittedBusinessDirectoryIsFrozenAndOnlyItsAssignedEngineerCanOpenTheQuotedOriginal() throws Exception {
        long customer=customer(sales), document=upload(sales,"BUSINESS_DOCUMENT"), quotation=upload(sales,"BUSINESS_DOCUMENT");
        completeManualSix(customer,document,quotation);
        signed(customer);
        long commission=Long.parseLong(ready(customer).commissionId());
        long confirmation=upload(sales,"BUSINESS_DOCUMENT");
        var preview=as(sales,()->handover.get(sales,commission));
        var oldCommand=reviewedSubmit(preview,confirmation);
        long addendum=upload(sales,"BUSINESS_DOCUMENT");
        var note=as(sales,()->supplements.append(sales,customer,"QUOTATION",new CustomerWorkflowSupplementService.Input(
                "工程需核对的补充说明",List.of(new Attachment(Long.toString(addendum),"补充明细"))),key()));
        assertThatThrownBy(()->as(sales,()->handover.submit(sales,commission,oldCommand,key())))
                .isInstanceOf(ServiceException.class).hasMessageContaining("业务资料已更新");
        assertThat(count("fr_commission_handover","commission_id",commission)).isZero();
        var checked=as(sales,()->handover.get(sales,commission));
        var command=reviewedSubmit(checked,confirmation);
        String sameKey=key();
        var first=as(sales,()->handover.submit(sales,commission,command,sameKey));
        var materials=first.currentPacket().businessMaterials();
        assertThat(materials).isEqualTo(checked.submissionTerms().businessMaterials());
        assertThat(first.currentPacket().files()).hasSize(4);
        var quote=materials.sections().stream().filter(s->s.code().equals("QUOTATION")).findFirst().orElseThrow();
        assertThat(quote.recordId()).isNotBlank();
        assertThat(quote.entries()).contains(new BusinessEntry("报价来源","外部正式报价"));
        assertThat(quote.files()).extracting(BusinessFile::assetId).containsExactly(Long.toString(quotation));
        assertThat(materials.sections()).filteredOn(s->s.code().equals("SUPPLEMENT")).singleElement().satisfies(s->{
            assertThat(s.recordId()).isEqualTo(note.id());
            assertThat(s.entries()).contains(new BusinessEntry("补充说明","工程需核对的补充说明"));
            assertThat(s.files()).containsExactly(new BusinessFile(Long.toString(addendum),"补充明细"));
        });
        assertThat(as(engineer,()->handover.get(engineer,commission)).currentPacket().businessMaterials()).isEqualTo(materials);
        as(engineer,()->{handoverAccess.requireBusinessMaterial(engineer,commission,1,"QUOTATION",quotation);return true;});
        as(engineer,()->{handoverAccess.requireBusinessMaterial(engineer,commission,1,"SUPPLEMENT",addendum);return true;});
        assertThatThrownBy(()->as(engineer,()->{handoverAccess.requireBusinessMaterial(engineer,commission,1,"MEASUREMENT",quotation);return true;}))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(secondEngineer,()->{handoverAccess.requireBusinessMaterial(secondEngineer,commission,1,"QUOTATION",quotation);return true;}))
                .isInstanceOf(ServiceException.class);
        jdbc.update("UPDATE fr_customer SET summary='接收前再次修改',revision=revision+1 WHERE id=?",customer);
        assertThat(as(sales,()->handover.submit(sales,commission,command,sameKey)).currentPacket().businessMaterials()).isEqualTo(materials);
        var returned=as(engineer,()->handover.returnPacket(engineer,commission,new Decision(first.revision(),1,"请补充新需求",false),key()));
        assertThat(returned.currentPacket().status()).isEqualTo("RETURNED");
        var recheck=as(sales,()->handover.get(sales,commission)); var revised=reviewedSubmit(recheck,confirmation);
        var second=as(sales,()->handover.submit(sales,commission,revised,key()));
        assertThat(second.currentPacket().version()).isEqualTo(2);
        assertThat(second.currentPacket().businessMaterials().versionToken()).isNotEqualTo(materials.versionToken());
        assertThat(second.packets()).filteredOn(p->p.version()==1).extracting(Packet::businessMaterials).containsExactly(materials);
        receive(second,engineer,key());
        assertThat(as(finance,()->handover.get(finance,commission)).currentPacket().businessMaterials()).isNull();
        assertThatThrownBy(()->as(finance,()->{handoverAccess.requireBusinessMaterial(finance,commission,2,"QUOTATION",quotation);return true;}))
                .isInstanceOf(ServiceException.class);
    }

    private Submit reviewedSubmit(View view,long file) {
        var base=submitCommand(view,file,engineer);
        return new Submit(base.revision(),base.resultVersion(),base.confirmationAssetId(),base.confirmationDate(),base.note(),
                base.managerUserId(),base.confirmed(),base.checkedContract(),view.submissionTerms().businessMaterials().versionToken());
    }

    @Test void allEightStepsUseActualExternalEvidenceSignedContractNetCollectionAndEngineeringStart() throws Exception {
        long customer=customerFromPublishedWork(), document=upload(sales,"BUSINESS_DOCUMENT");
        var publishedSources = growth.customerSources(sales, customer);
        completeManualSix(customer,document,upload(sales,"BUSINESS_DOCUMENT"));
        assertProgress(customer,6);
        saveDraft(customer,0,100000);
        var ready=ready(customer);
        assertThat(ready.currentRequest().paymentPlan().source()).isEqualTo("DRAFT");
        assertHandoverProjection(customer,"EXTERNAL_READY",null,null);
        assertThat(reads.readAuthorized(tenant,sales.orgId(),customer).steps().get(7).fields()).containsEntry("contractSigned",false);
        assertThat(count("fr_sale_contract","customer_id",customer)).isZero();
        var contract=signed(customer);
        assertProgress(customer,7);
        long confirmation=upload(sales,"BUSINESS_DOCUMENT");
        var pending=submit(ready,confirmation,engineer);
        assertThat(pending.projectId()).isNull(); assertThat(pending.currentPacket().paymentPlan().source()).isEqualTo("CONTRACT");
        assertThat(assertHandoverProjection(customer,"HANDOVER_SUBMITTED","PENDING",1).status()).isEqualTo("TODO");
        var lastPending=reads.readAuthorized(tenant,sales.orgId(),customer);
        assertThat(lastPending.currentStepCode()).isEqualTo("START"); assertThat(lastPending.nextStepCode()).isNull();
        assertProgress(customer,7);
        var accepted=receive(pending,engineer,key()); long project=Long.parseLong(accepted.projectId());
        assertThat(accepted.status()).isEqualTo("ACCEPTED"); assertProgress(customer,7);
        assertThat(assertHandoverProjection(customer,"ACCEPTED","ACCEPTED",1).status()).isEqualTo("DRAFT");
        jdbc.update("UPDATE fr_eng_project SET customer_id=NULL WHERE id=?",project);
        var missingMain=assertHandoverProjection(customer,"ACCEPTED","ACCEPTED",1);
        assertThat(missingMain.fields()).doesNotContainKey("projectId");
        assertThat(missingMain.completionErrors()).containsExactly("工程已接收，但缺少关联主工程，请核对原移交单");
        assertProgress(customer,7);
        assertThat(count("fr_eng_project","source_commission_id",Long.parseLong(ready.commissionId()))).isEqualTo(1);
        jdbc.update("UPDATE fr_eng_project SET customer_id=? WHERE id=?",customer,project);
        assertThat(jdbc.queryForObject("SELECT actual_start_at FROM fr_eng_project WHERE id=?",LocalDate.class,project)).isNull();
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",Long.class,project)).isEqualTo(contract.getId());
        var detail=as(engineer,()->projects.detail(engineer,project));
        assertThat(detail).containsEntry("handoverMode","EXTERNAL").containsEntry("externalHandoverVersion",1).containsEntry("canReadHandover",true);
        assertThat(((CustomerPaymentPlanDraftPort.Snapshot)detail.get("handoverPaymentPlan")).source()).isEqualTo("CONTRACT");
        assertThat(jdbc.queryForList("SELECT file_ref FROM fr_eng_document WHERE project_id=?",String.class,project))
                .containsExactlyInAnyOrderElementsOf(accepted.currentPacket().files().stream().map(File::assetId).toList());
        prepare(project,engineer);
        assertThat(jdbc.queryForObject("SELECT payment_plan_snapshot->>'contractId' FROM fr_eng_project WHERE id=?",String.class,project)).isEqualTo(contract.getId().toString());
        assertThat(jdbc.queryForObject("SELECT jsonb_array_length(payment_plan_snapshot->'stages') FROM fr_eng_project WHERE id=?",Integer.class,project)).isEqualTo(2);
        assertThat(count("fr_sale_payment_stage","contract_id",contract.getId())).isEqualTo(2);
        long proof=upload(engineer,"ENG_DRAWING"); var start=new EngPlanService.NodeRecordCommand(today(),"真实开工交底",proof,true);
        assertThatThrownBy(()->as(engineer,()->plans.start(engineer,project,start,key()))).isInstanceOf(ServiceException.class);
        assertProgress(customer,7);
        collectBeforeStart(contract.getId()); String startKey=key();
        as(engineer,()->plans.start(engineer,project,start,startKey));
        as(engineer,()->plans.start(engineer,project,start," "+startKey+" "));
        var completed=reads.readAuthorized(tenant,sales.orgId(),customer);
        assertThat(completed.completedCount()).isEqualTo(8); assertThat(completed.progressPercent()).isEqualByComparingTo("100");
        assertThat(assertHandoverProjection(customer,"ACCEPTED","ACCEPTED",1).status()).isEqualTo("COMPLETED");
        assertThat(completed.steps().get(6).canComplete()).isFalse(); assertThat(completed.steps().get(7).canComplete()).isFalse();
        assertThat(completed.steps().get(7).fields()).containsEntry("projectId",Long.toString(project)).containsEntry("actualStartAt",today().toString());
        assertThat(growth.customerSources(sales, customer)).containsExactlyInAnyOrderElementsOf(publishedSources);
        assertThat(count("fr_eng_site_record","project_id",project)).isEqualTo(1);
        assertThat(audit(project,"eng-start")).isEqualTo(1);
        long commission=Long.parseLong(ready.commissionId());
        assertThat(count("fr_commission_submission","commission_id",commission)).isZero();
        assertThat(count("fr_commission_dispatch_manifest","commission_id",commission)).isZero();
        assertThat(count("fr_commission_simulated_order","commission_id",commission)).isZero();
        assertThat(count("pf_approval","subject_id",commission)).isZero();
        assertThat(as(sales,()->commissionQuery.customerDesignStatuses(sales.orgId(),List.of(customer))))
                .containsEntry(customer,"ACCEPTED");
        verify(settlement,never()).ensureInitialPayable(anyLong(),anyInt(),any());
        verify(settlement,never()).ensureTailPayable(anyLong(),anyInt(),any());

        // 工程归档只是生命周期状态，不得撤销已经发生且凭据有效的实际开工事实。
        jdbc.update("UPDATE fr_eng_project SET status='ARCHIVED' WHERE id=?",project);
        var archived=reads.readAuthorized(tenant,sales.orgId(),customer);
        assertThat(archived.completedCount()).isEqualTo(8);
        assertThat(archived.steps().get(7).status()).isEqualTo("COMPLETED");
        assertThat(archived.steps().get(7).fields()).containsEntry("actualStartAt",today().toString());
    }

    @Test void pairedMiniProgramRegistersExternalResultsAndReceivesOneEngineeringProject() throws Exception {
        String client=System.getProperty("franchise.external-handover.client");
        Assumptions.assumeTrue(client!=null && !client.isBlank(),"Run with the pinned mini program in paired-release");
        assertThat(java.nio.file.Files.isRegularFile(java.nio.file.Path.of(client))).isTrue();
        long customer=customer(sales);
        long workflowEvidence=upload(sales,"BUSINESS_DOCUMENT");
        completeManualSix(customer,workflowEvidence,upload(sales,"BUSINESS_DOCUMENT"));
        saveDraft(customer,0,100000);
        var contract=signed(customer);
        assertProgress(customer,7);
        var input=new LinkedHashMap<String,Object>();
        input.put("customerId",Long.toString(customer)); input.put("companyId",Long.toString(sales.orgId()));
        input.put("today",today().toString()); input.put("sales",miniActor(sales)); input.put("engineer",miniActor(engineer));
        boolean measurementClient = java.nio.file.Files.isRegularFile(java.nio.file.Path.of(client).toAbsolutePath()
                .resolveSibling("paired-measurement-request.cjs"));
        boolean siteClient = java.nio.file.Files.isRegularFile(java.nio.file.Path.of(client).toAbsolutePath()
                .resolveSibling("paired-measurement-site.cjs"));
        var site = Map.of("orientation","南偏东 15°","siteElevationNote","北侧 T 形路口高出宅基地 0.45 米，入口需放坡");
        var measurement = as(sales, () -> external.measurements(sales,customer,null,20)).list().get(0);
        String siteNote = "复测原文：门前入口留坡。\n西侧电杆已现场定位。";
        if (siteClient) {
            input.put("measurementSite",site);
            input.put("legacyMeasurementNote",measurement.note());
            input.put("newMeasurementNote",siteNote);
        }
        if (measurementClient) {
            input.put("measurementEventId", measurement.eventId());
            input.put("measurementAssetId", measurement.attachments().get(0).assetId());
            input.put("transfer", Map.of("targetId",Long.toString(colleague.userId()),
                    "revision",as(boss, () -> customers.get(boss,customer)).customer().getRevision()));
        }
        for(String key:List.of("resultAssetId","drawingAssetId","reviewAssetId","confirmationAssetId"))
            input.put(key,Long.toString(upload(sales,"BUSINESS_DOCUMENT")));

        var completed=runMini(client,input,
                new cn.iocoder.yudao.module.franchise.commission.controller.admin.ExternalCommissionController(external,currentPost),
                new cn.iocoder.yudao.module.franchise.crm.controller.admin.CustomerWorkflowController(workflow,currentPost),
                new cn.iocoder.yudao.module.franchise.crm.controller.admin.CustomerController(customers,currentPost,FakeSystemDirectory.INSTANCE),
                new cn.iocoder.yudao.module.franchise.commission.controller.admin.ExternalHandoverController(handover,currentPost));

        long commission=Long.parseLong(completed.path("commissionId").asText());
        long project=Long.parseLong(completed.path("projectId").asText());
        if (measurementClient) {
            var selected = siteClient ? as(sales, () -> external.measurements(sales,customer,null,20)).list().get(0) : measurement;
            if (siteClient) {
                assertThat(selected.eventId()).isNotEqualTo(measurement.eventId());
                assertThat(selected.fields()).containsEntry("orientation",site.get("orientation")).containsEntry("siteElevationNote",site.get("siteElevationNote"));
                assertThat(measurement.fields()).doesNotContainKeys("orientation","siteElevationNote");
                if (completed.path("checkedSourceNotes").asBoolean()) {
                    assertThat(selected.note()).isEqualTo(siteNote);
                    assertThat(measurement.note()).isNotEqualTo(siteNote);
                }
            }
            assertThat(completed.path("measurementEventId").asText()).isEqualTo(selected.eventId());
            assertThat(completed.path("verifiedCustomerTransfer").asBoolean()).isTrue();
            var versions = as(sales, () -> external.get(sales,customer)).requests();
            assertThat(versions).hasSize(1);
            var original = versions.get(0);
            assertThat(original.data().measurementRef()).isEqualTo(selected);
            assertThat(original.data().attachments()).containsExactlyElementsOf(measurement.attachments());
            long file = Long.parseLong(measurement.attachments().get(0).assetId());
            var ticket = as(sales, () -> external.download(sales,customer,"requests",original.version(),file));
            var workflowTicket = as(sales, () -> workflow.download(sales,customer,"MEASUREMENT",file));
            assertThat(as(sales, () -> assets.readDownload(actor(sales),file,token(ticket.downloadUrl()))).bytes())
                    .isEqualTo(as(sales, () -> assets.readDownload(actor(sales),file,token(workflowTicket.downloadUrl()))).bytes());
        }
        assertThat(count("fr_commission","customer_id",customer)).isEqualTo(1);
        assertThat(count("fr_eng_project","source_commission_id",commission)).isEqualTo(1);
        assertThat(audit(commission,"external-packet-receive")).isEqualTo(1);
        var accepted=as(engineer,()->handover.get(engineer,commission));
        assertThat(accepted.projectId()).isEqualTo(Long.toString(project));
        assertThat(accepted.currentPacket().status()).isEqualTo("ACCEPTED");
        assertThat(accepted.currentPacket().paymentPlan().source()).isEqualTo("CONTRACT");
        assertThat(accepted.currentPacket().paymentPlan().contractId()).isEqualTo(contract.getId());
        assertThat(accepted.currentPacket().files()).extracting(File::assetId).containsExactlyInAnyOrder(
                (String)input.get("resultAssetId"),(String)input.get("drawingAssetId"),
                (String)input.get("reviewAssetId"),(String)input.get("confirmationAssetId"));
        var materialClient = java.nio.file.Path.of(client).toAbsolutePath().resolveSibling("paired-material-plan.cjs");
        if (java.nio.file.Files.isRegularFile(materialClient)) {
            Long materialNode = jdbc.queryForObject("""
                    SELECT id FROM fr_eng_plan_node
                    WHERE project_id=? AND milestone IS DISTINCT FROM 'START' AND status='PENDING'
                    ORDER BY node_index LIMIT 1
                    """, Long.class, project);
            var materialApi = new EngMaterialController();
            org.springframework.test.util.ReflectionTestUtils.setField(materialApi, "materials", materialPlans);
            org.springframework.test.util.ReflectionTestUtils.setField(materialApi, "currentPost", currentPost);
            var materialCheck = runMini(materialClient.toString(), Map.of("projectId", Long.toString(project),
                    "nodeId", materialNode.toString(), "today", today().toString(), "materialBudget", true), materialApi);
            assertThat(materialCheck.path("materialPlanId").asText()).isNotBlank();
            assertThat(count("fr_eng_material", "project_id", project)).isEqualTo(2);
        }
        assertProgress(customer,7); // Receiving files alone must not invent an actual start.
        prepare(project,engineer); collectBeforeStart(contract.getId());
        long proof=upload(engineer,"ENG_DRAWING");
        as(engineer,()->plans.start(engineer,project,new EngPlanService.NodeRecordCommand(today(),"配对验收实际开工",proof,true),key()));
        assertProgress(customer,8);
        assertThat(reads.readAuthorized(tenant,sales.orgId(),customer).progressPercent()).isEqualByComparingTo("100");
        assertThat(count("fr_commission_submission","commission_id",commission)).isZero();
        assertThat(count("fr_commission_simulated_order","commission_id",commission)).isZero();
        assertThat(count("pf_approval","subject_id",commission)).isZero();
        verify(settlement,never()).ensureInitialPayable(anyLong(),anyInt(),any());
        verify(settlement,never()).ensureTailPayable(anyLong(),anyInt(),any());
        var directClient=java.nio.file.Path.of(client).toAbsolutePath().resolveSibling("paired-customer-direct-handover.cjs");
        if (java.nio.file.Files.isRegularFile(directClient)) verifyDirectCustomerPair(directClient.toString());
        // Only the new pinned frontend contains this client; old pairs never claim this audit.
        if(liuyangPageClient()!=null) liuyangVillaLifecycleReconcilesOneCustomerOneProjectAndFinance();
    }

    private void verifyDirectCustomerPair(String client) throws Exception {
        long caseId=IdWorker.getId();
        byte[] quotedPdf=new String(PDF,StandardCharsets.US_ASCII).replace("%%EOF","% quotation original\n%%EOF").getBytes(StandardCharsets.US_ASCII);
        long designFile=upload(sales,"BUSINESS_DOCUMENT"), quoteFile=uploadBytes(sales,"BUSINESS_DOCUMENT","application/pdf",quotedPdf);
        var directSales=new LinkedHashMap<>(miniActor(sales));
        directSales.put("permissions",List.of("franchise:customer:query","franchise:customer:write",
                "franchise:lead:capture","franchise:sale:write","franchise:sale:query"));
        var fixture=new LinkedHashMap<String,Object>();
        fixture.put("companyId",Long.toString(sales.orgId())); fixture.put("caseId",Long.toString(caseId));
        fixture.put("sales",directSales); fixture.put("engineer",miniActor(engineer)); fixture.put("today",today().toString());
        fixture.put("phone","139"+String.format("%08d",Math.floorMod(caseId,100000000)));
        fixture.put("designAssetId",Long.toString(designFile)); fixture.put("quoteAssetId",Long.toString(quoteFile));
        fixture.put("communicationAssetId",Long.toString(upload(sales,"DESIGN_REFERENCE")));
        fixture.put("siteAssetId",Long.toString(upload(sales,"BUSINESS_DOCUMENT")));
        fixture.put("contractAssetId",Long.toString(upload(sales,"CONTRACT_ATTACHMENT")));
        var fileAccess=new AssetAccessService(assets,serviceAccounts,commands,currentPost);
        var steps=new cn.iocoder.yudao.module.franchise.crm.controller.admin.CustomerWorkflowController(workflow,currentPost);
        var result=runMini(client,fixture,
                new cn.iocoder.yudao.module.franchise.crm.controller.admin.CrmRegionController(),
                new cn.iocoder.yudao.module.franchise.crm.controller.admin.LeadController(leads,currentPost),
                new cn.iocoder.yudao.module.franchise.crm.controller.admin.CustomerController(customers,currentPost,FakeSystemDirectory.INSTANCE),steps,
                new cn.iocoder.yudao.module.franchise.commission.controller.admin.ExternalCommissionController(external,currentPost),
                new cn.iocoder.yudao.module.franchise.sales.controller.admin.SalesController(requirements,quotes,contracts,null,salesAccess,null,currentPost,saleStages),
                new cn.iocoder.yudao.module.franchise.sales.controller.admin.CustomerPaymentPlanDraftController(currentPost,drafts),
                new cn.iocoder.yudao.module.franchise.asset.controller.admin.HandoverMaterialFileController(fileAccess,assets));
        long customer=Long.parseLong(result.path("customerId").asText()), contract=Long.parseLong(result.path("contractId").asText());
        long project=Long.parseLong(result.path("projectId").asText());
        assertThat(count("fr_commission","customer_id",customer)).isZero();
        assertThat(count("fr_eng_project","customer_id",customer)).isOne();
        assertThat(jdbc.queryForObject("SELECT source_customer_handover_id FROM fr_eng_project WHERE id=? AND source_commission_id IS NULL",Long.class,project)).isPositive();
        assertThat(as(engineer,()->assets.readDownload(actor(engineer),designFile,token(result.path("designTicket").asText()))).bytes()).isEqualTo(PDF);
        assertThat(as(engineer,()->assets.readDownload(actor(engineer),quoteFile,token(result.path("quoteTicket").asText()))).bytes()).isEqualTo(quotedPdf);
        assertProgress(customer,7);
        prepare(project,engineer);
        var stages=jdbc.queryForList("""
                SELECT trigger_type || ':' || amount_cents FROM fr_sale_payment_stage
                WHERE contract_id=? AND NOT deleted ORDER BY sequence
                """,String.class,contract);
        // 后端先合入时，主线小程序仍按开工前四成和完工六成办理。
        if (stages.contains("BEFORE_START:40000")) {
            assertThat(stages).containsExactly("BEFORE_START:40000","ON_FINISH:60000");
            collectBeforeStart(contract);
        } else {
            assertThat(stages).containsExactly("ON_SIGN:30000","ON_TOPPING:40000","ON_FINISH:30000");
            long signingStage=jdbc.queryForObject("SELECT id FROM fr_sale_payment_stage WHERE contract_id=? AND trigger_type='ON_SIGN' AND NOT deleted",Long.class,contract);
            as(finance,()->contracts.collect(finance,signingStage,new SaleContractService.CollectCommand(30000,"bank",key(),today()),key()));
        }
        var eng=new cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngPlanController();
        org.springframework.test.util.ReflectionTestUtils.setField(eng,"plans",plans);
        org.springframework.test.util.ReflectionTestUtils.setField(eng,"currentPost",currentPost);
        fixture.put("phase","start"); fixture.put("customerId",Long.toString(customer)); fixture.put("projectId",Long.toString(project));
        fixture.put("startAssetId",Long.toString(upload(engineer,"ENG_DRAWING")));
        var started=runMini(client,fixture,eng,steps);
        assertThat(started.path("completed").asInt()).isEqualTo(8);
        assertProgress(customer,8);
        System.out.printf("CUSTOMER_DIRECT_PAIR customer=%d 八步验收模拟客户：已登记乡镇和村，01邀约进店 02店面讲解 03户型选择 04带看工地 "+
                "05现场测量 06别墅报价 07合同签约 移交退回并重新接收 08实际开工；8/8，原设计与报价均核验字节，委托数0，工程=%d%n",customer,project);
    }

    @Test void pairedEngineeringJourneyUsesOneProjectFromFilingToArchive() throws Exception {
        String entry=System.getProperty("franchise.external-handover.client");
        Assumptions.assumeTrue(entry!=null && !entry.isBlank(),"Run with the paired mini program");
        var client=java.nio.file.Path.of(entry).toAbsolutePath().resolveSibling("paired-engineering-journey.cjs");
        Assumptions.assumeTrue(java.nio.file.Files.isRegularFile(client),"Client precedes the engineering journey");
        long customer=customer(sales);
        var contract=signed(customer);
        var engineerPost=new LinkedHashMap<>(miniActor(engineer));
        engineerPost.put("permissions",List.of("franchise:engineering:query","franchise:engineering:write"));
        var input=Map.<String,Object>of(
                "contractId",contract.getId().toString(), "engineer",engineerPost, "finance",miniActor(finance),
                "secondEngineer",miniActor(secondEngineer),
                "today",today().toString(), "drawing",Long.toString(upload(engineer,"ENG_DRAWING")),
                "photo",Long.toString(upload(engineer,"ENG_SITE_PHOTO")));
        var projectApi = engineeringController(new EngProjectController(), "projects", projects);
        org.springframework.test.util.ReflectionTestUtils.setField(projectApi,"siteRecords",engSiteRecords);
        var collectionApi = engineeringController(new EngCollectionController(), "collections", collections);
        org.springframework.test.util.ReflectionTestUtils.setField(collectionApi,"followups",engFollowups);
        var profiles = new StaffProfileController();
        var profileService = mock(StaffProfileService.class);
        when(profileService.profile(engineer.userId()))
                .thenReturn(new UserProfile(engineer.userId(), "配对验收工程人员", null, null));
        org.springframework.test.util.ReflectionTestUtils.setField(profiles,"staffProfileService",profileService);
        var workReportApi = new cn.iocoder.yudao.module.franchise.performance.controller.admin.WorkReportController();
        org.springframework.test.util.ReflectionTestUtils.setField(workReportApi, "currentPost", currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(workReportApi, "reports",
                new cn.iocoder.yudao.module.franchise.performance.report.WorkReportSnapshotService(jdbc,
                        new cn.iocoder.yudao.module.franchise.performance.report.WorkReportAggregator(jdbc, operatingReport)));
        var result=runMini(client.toString(),input,projectApi,collectionApi,profiles,todoApi,workReportApi,
                engineeringController(new EngPlanController(),"plans",plans),
                engineeringController(new EngMaterialController(),"materials",materialPlans),
                engineeringController(new EngClosureController(),"closures",engClosure),
                new EngRectificationController(engRectification,currentPost),
                new SalesController(null,null,contracts,null,salesAccess,null,currentPost,saleStages));
        long project=Long.parseLong(result.path("projectId").asText());
        assertThat(count("fr_eng_project","sale_contract_id",contract.getId())).isOne();
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_project WHERE id=? AND sale_contract_id=?",
                String.class,project,contract.getId())).isEqualTo("ARCHIVED");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_eng_rectification WHERE project_id=? AND state='CLOSED'",
                Integer.class,project)).isOne();
        assertThat(count("fr_sale_stage_receipt","contract_id",contract.getId())).isEqualTo(2);
        System.out.printf("ENGINEERING_JOURNEY_PAIR project=%d contract=%d nodes=%d checks=filing,opening,site,materials,quality,inspection,delivery,settlement,rectification,archive,retention%n",
                project,contract.getId(),result.path("nodes").asInt());
    }

    private <T> T engineeringController(T controller,String field,Object service) {
        org.springframework.test.util.ReflectionTestUtils.setField(controller,"currentPost",currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(controller,field,service);
        return controller;
    }

    @Test void pairedNativeInstallmentsUseTheSamePrepaidReceiptDeclarationAndFinanceConfirmation() throws Exception {
        String entry=System.getProperty("franchise.external-handover.client");
        Assumptions.assumeTrue(entry!=null && !entry.isBlank(),"Run with the paired mini program");
        var client=java.nio.file.Path.of(entry).toAbsolutePath().resolveSibling("paired-contract-installments.cjs");
        Assumptions.assumeTrue(java.nio.file.Files.isRegularFile(client),"Older applications lack the engineering declaration action");
        long customer=customerFromPublishedWork();
        var sources=growth.customerSources(sales, customer);
        long quotationFile=upload(sales,"BUSINESS_DOCUMENT");
        completeManualSix(customer,upload(sales,"BUSINESS_DOCUMENT"),quotationFile);
        var quoted=reads.readAuthorized(tenant,sales.orgId(),customer);
        assertThat(quoted.completedCount()).isEqualTo(6);
        var quotation=quoted.steps().get(5);
        assertThat(quotation.code()).isEqualTo("QUOTATION");
        assertThat(quotation.fields()).containsEntry("communicated",true).containsEntry("versionLabel","V1");
        assertThat(String.valueOf(quotation.fields().get("amountCents"))).isEqualTo("100000");
        assertThat(quotation.attachments()).extracting(Attachment::assetId).containsExactly(Long.toString(quotationFile));
        saveDraft(customer,0,150000);
        var request=ready(customer);
        assertThat(request.currentRequest().paymentPlan().source()).isEqualTo("DRAFT");
        long commission=Long.parseLong(request.commissionId());
        long proof=upload(engineer,"FIN_VOUCHER");
        long corrected=upload(engineer,"FIN_VOUCHER");
        long otherProof=upload(finance,"FIN_VOUCHER");
        assertThatThrownBy(()->as(engineer,()->assets.createDownloadUrl(actor(engineer),otherProof))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(secondEngineer,()->assets.completeUpload(actor(secondEngineer),proof))).isInstanceOf(ServiceException.class);
        var input=new LinkedHashMap<String,Object>();
        input.put("customer",Long.toString(customer)); input.put("commission",Long.toString(commission));
        input.put("sales",miniActor(sales)); input.put("engineer",miniActor(engineer)); input.put("today",today().toString());
        input.put("contractFile",Long.toString(upload(sales,"CONTRACT_ATTACHMENT")));
        input.put("confirmationFile",Long.toString(upload(sales,"BUSINESS_DOCUMENT")));
        input.put("requireExactEngineeringResubmit",true);
        input.put("engineeringProof",Long.toString(proof)); input.put("correctedProof",Long.toString(corrected)); input.put("prepaymentProof",Long.toString(otherProof));
        var eng=new cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngCollectionController();
        org.springframework.test.util.ReflectionTestUtils.setField(eng,"currentPost",currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(eng,"collections",collections);
        var fin=new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinanceController();
        org.springframework.test.util.ReflectionTestUtils.setField(fin,"currentPost",currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(fin,"receiptService",financeReceipts);
        var checked=runMini(client.toString(),input,
                new cn.iocoder.yudao.module.franchise.commission.controller.admin.ExternalHandoverController(handover,currentPost),
                new cn.iocoder.yudao.module.franchise.sales.controller.admin.SalesController(null,null,contracts,null,salesAccess,null,currentPost,saleStages),eng,fin);
        long contract=Long.parseLong(checked.path("contract").asText());
        long project=Long.parseLong(checked.path("project").asText());
        long receipt=Long.parseLong(checked.path("receipt").asText());
        long declaration=Long.parseLong(checked.path("declaration").asText());
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",Long.class,project)).isEqualTo(contract);
        assertThat(checked.path("resubmissionMode").asText()).isEqualTo("exact-v1");
        long original=Long.parseLong(checked.path("originalDeclaration").asText());
        long unaffected=Long.parseLong(checked.path("unaffectedDeclaration").asText());
        assertThat(jdbc.queryForMap("SELECT status,receipt_id,voucher_file_id FROM fr_sale_collection_declaration WHERE id=?",original))
                .containsEntry("status","SUPERSEDED").containsEntry("receipt_id",null).containsEntry("voucher_file_id",proof);
        assertThat(jdbc.queryForMap("SELECT status,receipt_id,voucher_file_id FROM fr_sale_collection_declaration WHERE id=?",unaffected))
                .containsEntry("status","RETURNED").containsEntry("receipt_id",null).containsEntry("voucher_file_id",corrected);
        assertThat(jdbc.queryForObject("""
                SELECT payload::jsonb->>'replacementDeclarationId' FROM pf_command_event
                WHERE domain='franchise' AND aggregate_type='fr-eng-project' AND org_id=? AND aggregate_id=?
                  AND command='eng-collection-declare'
                """,String.class,engineer.orgId(),declaration)).isEqualTo(Long.toString(original));
        assertThat(jdbc.queryForObject("SELECT receipt_id FROM fr_sale_collection_declaration WHERE id=? AND status='CONFIRMED' AND voucher_file_id=?",Long.class,declaration,corrected)).isEqualTo(receipt);
        assertThat(jdbc.queryForMap("SELECT account_name,method FROM fr_sale_collection_declaration WHERE id=?",declaration))
                .containsEntry("account_name","公司银行尾号2468").containsEntry("method","bank");
        assertThat(jdbc.queryForMap("SELECT account_name,method FROM fr_fin_receipt WHERE id=?",receipt))
                .containsEntry("account_name","公司银行尾号2468").containsEntry("method","bank");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE customer_id=?",Long.class,customer)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT sum(amount_cents) FROM fr_fin_receipt WHERE customer_id=?",Long.class,customer)).isEqualTo(25000);
        assertThat(count("fr_sale_stage_receipt","contract_id",contract)).isEqualTo(2);
        assertThat(count("fr_eng_collection","project_id",project)).isZero();
        assertThat(audit(declaration,"eng-collection-declare")).isEqualTo(1);
        var ticket=as(finance,()->assets.createDownloadUrl(actor(finance),corrected));
        assertThat(as(finance,()->assets.readDownload(actor(finance),corrected,token(ticket.downloadUrl()))).bytes()).isEqualTo(PDF);

        assertProgress(customer,7);
        prepare(project,engineer);
        long startEvidence=upload(engineer,"ENG_SITE_PHOTO");
        var start=new EngPlanService.NodeRecordCommand(today(),"现场四通一平已核对，业主和项目经理确认开工",startEvidence,true);
        assertError(FranchiseEngineeringErrorCodes.GATE_NOT_MET.getCode(),
                ()->as(engineer,()->plans.start(engineer,project,start,key())));
        assertProgress(customer,7);
        var stages=as(sales,()->saleStages.selectByContract(contract));
        assertThat(stages).hasSize(2);
        var first=stages.get(0);
        long startReceipt=declareAndConfirm(project,first,"150.00");
        String startKey=key();
        as(engineer,()->plans.start(engineer,project,start,startKey));
        as(engineer,()->plans.start(engineer,project,start,startKey));
        var started=reads.readAuthorized(tenant,sales.orgId(),customer);
        assertThat(started.completedCount()).isEqualTo(8);
        assertThat(started.steps().get(7).fields()).containsEntry("projectId",Long.toString(project))
                .containsEntry("actualStartAt",today().toString());
        assertThat(audit(project,"eng-start")).isOne();

        var second=stages.get(1);
        assertThat(second.getTriggerType()).isEqualTo("NODE_COMPLETED");
        long node=jdbc.queryForObject("SELECT id FROM fr_eng_plan_node WHERE project_id=? AND node_index=?",
                Long.class,project,second.getTriggerNodeIndex());
        var milestone=new EngPlanService.NodeRecordCommand(today(),"核对本期工程节点的现场验收资料",upload(engineer,"ENG_SITE_PHOTO"),true);
        as(engineer,()->plans.completeNode(engineer,project,node,milestone,key()));
        long nextReceipt=declareAndConfirm(project,second,"200.00");
        var salesBalance=as(sales,()->contracts.stageSummary(sales,contract));
        assertThat(salesBalance).extracting(row->row.get("collectedCents"),row->row.get("balanceCents"))
                .containsExactly(tuple(40000L,0L),tuple(20000L,40000L));
        assertThat(as(engineer,()->collections.summary(engineer,project)))
                .extracting(row->row.get("confirmedCents"),row->row.get("remainingCents"))
                .containsExactly(tuple(40000L,0L),tuple(20000L,40000L));
        var receipts=jdbc.queryForList("""
                SELECT r.id FROM fr_fin_receipt r JOIN fr_sale_stage_receipt a ON a.receipt_id=r.id
                WHERE r.customer_id=? AND a.contract_id=? ORDER BY r.id
                """,Long.class,customer,contract);
        assertThat(receipts).hasSize(4).doesNotHaveDuplicates().contains(receipt,startReceipt,nextReceipt);
        assertThat(jdbc.queryForObject("SELECT sum(amount_cents) FROM fr_fin_receipt WHERE customer_id=?",Long.class,customer)).isEqualTo(60000);
        assertThat(growth.customerSources(sales,customer)).containsExactlyInAnyOrderElementsOf(sources);
        assertThat(count("fr_sale_contract","customer_id",customer)).isOne();
        assertThat(count("fr_eng_project","sale_contract_id",contract)).isOne();
        System.out.printf("CUSTOMER_JOURNEY work=%s publication=%s leads=%s customer=%d quoteFile=%d commission=%d contract=%d "
                        +"project=%d start=%s steps=%d/%d node=%d correctedDeclaration=%d receipts=%s "
                        +"amountPaidRemainingCents=%s%n",
                sources.get(0).get("workId"),sources.get(0).get("publicationId"),sources.stream().map(row->row.get("leadId")).toList(),
                customer,quotationFile,commission,contract,project,today(),started.completedCount(),started.totalSteps(),node,declaration,receipts,
                salesBalance.stream().map(row->List.of(row.get("amountCents"),row.get("collectedCents"),row.get("balanceCents"))).toList());
    }

    @Test void monthlyReviewFollowsActualBackdatedCashAndRefundWithoutWritingAnotherLedgerEntry() {
        LocalDate prior=java.time.YearMonth.from(today()).minusMonths(2).atEndOfMonth();
        String month=java.time.YearMonth.from(prior).toString();
        var store=finance.orgId();
        java.util.function.LongFunction<Long> record=amount->as(finance,()->financeReceipts.register(finance,key(),
                new cn.iocoder.yudao.module.franchise.finance.FinReceiptService.RegisterCommand(
                        "manual",null,"隔离测试收款",amount,prior,"cash",null,null,null,null,null,null)));
        long first=record.apply(50_000L);
        var initial=(Map<?,?>)as(finance,()->operatingReport.monthReconciliation(finance,month)).get("current");
        String old=(String)initial.get("sourceSignature"),originalKey=key();
        as(finance,()->operatingReport.reconcile(finance,month,old,originalKey));
        assertThat(as(finance,()->operatingReport.list(finance))).isEmpty();
        record.apply(10_000L);
        as(finance,()->financeRefunds.register(finance,key(),new FinRefundService.RegisterCommand(
                first,5_000L,"隔离验证原收款退款",prior,key(),null,null)));
        assertThat(as(finance,()->operatingReport.list(finance))).singleElement().satisfies(item->
                assertThat(item.appPath()).endsWith("tab=reconcile&month="+month));
        assertThat(as(sales,()->operatingReport.list(sales))).isEmpty();
        as(finance,()->operatingReport.reconcile(finance,month,old,originalKey));
        var changed=as(finance,()->operatingReport.monthReconciliation(finance,month));
        var current=(Map<?,?>)changed.get("current");var confirmed=(Map<?,?>)changed.get("confirmed");
        assertThat(current.get("netCents")).isEqualTo(55_000L);
        assertThat(confirmed.get("netCents")).isEqualTo(50_000L);
        as(finance,()->operatingReport.reconcile(finance,month,(String)current.get("sourceSignature"),key()));
        assertThat(as(finance,()->operatingReport.list(finance))).isEmpty();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,store)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_refund WHERE company_id=?",Long.class,store)).isOne();
    }

    @Test void a03SingleAllocatedReceiptBalancesAgreeAcrossReadSurfacesWithoutOpeningTheWriteLimit() throws Exception {
        LocalDate businessDay=today();
        LocalDate priorEnd=java.time.YearMonth.from(businessDay).minusMonths(1).atEndOfMonth();
        String month=java.time.YearMonth.from(businessDay).toString(), prior=java.time.YearMonth.from(priorEnd).toString();
        long org=finance.orgId(), customer=customer(sales);
        var draft=as(sales,()->contracts.create(sales,new SaleContractService.ContractCommand(customer,100000,0,0,0,null,null,null,List.of(
                new PaymentPlanRules.Input(null,"第一期",100000L,null,null,"ON_SIGN",null))),key()));
        long file=upload(sales,"CONTRACT_ATTACHMENT");
        long revision=jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id=?",Long.class,draft.getId());
        long contract=as(sales,()->contracts.sign(sales,draft.getId(),new SaleContractService.SignCommand(priorEnd,file),revision,key())).getId();
        long stage=as(sales,()->saleStages.selectByContract(contract)).get(0).getId();
        long project=manualProject(customer,engineer);
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=? WHERE company_id=? AND id=?",contract,org,project);
        long first=((Number)as(finance,()->contracts.collect(finance,stage,
                new SaleContractService.CollectCommand(50000,"bank",key(),priorEnd),key())).get("receiptId")).longValue();
        long later=((Number)as(finance,()->contracts.collect(finance,stage,
                new SaleContractService.CollectCommand(30000,"bank",key(),businessDay),key())).get("receiptId")).longValue();
        // Isolated historic/legacy imports: the original has an unallocated ¥200 remainder;
        // import a future-dated row even though normal collection forbids future business dates.
        jdbc.update("UPDATE fr_fin_receipt SET amount_cents=70000 WHERE company_id=? AND id=?",org,first);
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE company_id=? AND id=?",businessDay.plusDays(1),org,later);
        long refunded=as(finance,()->financeRefunds.register(finance,key(),
                new FinRefundService.RegisterCommand(first,10000L,"退款原单",priorEnd,key(),null,null)));
        jdbc.update("""
            INSERT INTO fr_fin_refund(id,receipt_id,company_id,amount_cents,status,reason,operator_user_id,refund_direction,date)
            VALUES (?,?,?,9000,'已核实','导入的未来日期退款',?,'client',?)
            """,IdWorker.getId(),first,org,finance.userId(),businessDay.plusDays(1));

        long pendingProject=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_eng_project(id,company_id,customer_id,source_type,manager_user_id,name,author_user_id,create_time)
            VALUES (?,?,?,'MANUAL',?,'存量工程待核',?,?::date::timestamp AT TIME ZONE 'Asia/Shanghai')
            """,pendingProject,org,customer(sales),engineer.userId(),engineer.userId(),priorEnd);
        for (String term:List.of("START","TOPPING")) {
            jdbc.update("""
                INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents,create_time)
                VALUES (?,?,?,?,10000,?::date::timestamp AT TIME ZONE 'Asia/Shanghai')
                """,IdWorker.getId(),org,pendingProject,term,priorEnd);
            jdbc.update("""
                INSERT INTO fr_eng_collection(id,company_id,project_id,stage,amount_cents,transaction_no,occurred_at,file_asset_id,receipt_id,purpose,registrar_user_id)
                VALUES (?,?,?,?,2000,?,?,?,?,?,?)
                """,IdWorker.getId(),org,pendingProject,term,key(),priorEnd,file,IdWorker.getId(),
                    "START".equals(term)?"工程预收款":"工程尾款",engineer.userId());
        }

        var home=acceptanceHome.detail(boss,"owner",month,"receivable",1,true);
        var ledger=financeBooks.ledger(org,"project:"+project);
        var brief=operatingReport.analytics(boss,month);
        assertThat(home).containsEntry("verifiedCentsExact","60000").doesNotContainKey("centsExact");
        assertThat(((Number)home.get("agreementReviewCount")).longValue()).isEqualTo(2L);
        assertThat(((Number)((Map<?,?>)ledger.get("summary")).get("receivable_cents")).longValue()).isEqualTo(60000L);
        assertThat((Map<String,Object>)ledger.get("accounting")).containsEntry("receivableCents","60000");
        var totals=(Map<String,Object>)brief.get("totals");
        assertThat(totals).containsEntry("verifiedReceivableCents",60000L).containsEntry("agreementReviewCount",2L)
                .doesNotContainKey("receivableCents");
        assertThat(totals.get("collectionRate")).isNull();
        assertThat(((Map<String,Object>)brief.get("verifiedReceivableAging")).values().stream()
                .mapToLong(x->((Number)x).longValue()).sum()).isEqualTo(60000L);
        // Supply a JDBC sync point immediately after the trend query, with a committed
        // correction on a second PG connection. No sleeps or timing-based assumptions.
        var interleaved = new java.util.concurrent.atomic.AtomicBoolean();
        var monitored = new JdbcTemplate(jdbc.getDataSource()) {
            @Override public List<Map<String,Object>> queryForList(String sql,Object... args) {
                if (sql.contains("GROUP BY source_type ORDER BY cents DESC") && interleaved.compareAndSet(false,true)) {
                    var writer = new TransactionTemplate(transactions);
                    writer.setPropagationBehaviorName("PROPAGATION_REQUIRES_NEW");
                    writer.executeWithoutResult(tx->jdbc.update("UPDATE fr_fin_receipt SET amount_cents=35000 WHERE company_id=? AND id=?",org,first));
                }
                return super.queryForList(sql,args);
            }
        };
        var archiveTarget = new cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService(
                operatingReconciliations,operatingSnapshots,commands,monitored);
        var proxy = new org.springframework.aop.framework.ProxyFactory(archiveTarget);
        proxy.setProxyTargetClass(true);
        proxy.addAdvice(new org.springframework.transaction.interceptor.TransactionInterceptor(
                transactions,new org.springframework.transaction.annotation.AnnotationTransactionAttributeSource()));
        var archiveService = (cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService)proxy.getProxy();
        var archived=(Map<String,Object>)((List<?>)as(boss,()->archiveService.snapshot(boss,prior,"原单核对",key())).get("snapshots")).get(0);
        assertThat(interleaved.get()).isTrue();
        String original=(String)archived.get("report");
        var snapshot=cn.iocoder.yudao.framework.common.util.json.JsonUtils.parseObject(original,Map.class);
        assertThat(((Number)((Map<?,?>)snapshot.get("totals")).get("verifiedReceivableCents")).longValue()).isEqualTo(60000L);
        assertThat(archived.get("asOf")).isEqualTo(priorEnd);
        assertThat(((Number)((Map<?,?>)((List<?>)snapshot.get("incomeComposition")).get(0)).get("cents")).longValue())
                .isEqualTo(70000L);
        assertThat((Map<String,Object>)operatingReport.analytics(boss,prior).get("totals"))
                .containsEntry("verifiedReceivableCents",75000L);
        // Restore the synthetic source row for comparison with the already captured live views.
        jdbc.update("UPDATE fr_fin_receipt SET amount_cents=70000 WHERE company_id=? AND id=?",org,first);
        // Only command gates see the live registration balance. Formatting a read must not
        // accidentally make another ¥210.00 legally registerable against this stage.
        var financial=as(finance,()->contracts.financialStages(finance)).stream()
                .filter(row->Long.toString(stage).equals(row.get("id"))).findFirst().orElseThrow();
        assertThat(financial).containsEntry("verified_collected_cents",40000L).containsEntry("verified_balance_cents",60000L)
                .containsEntry("verified_as_of",businessDay.toString()).containsEntry("registration_collected_cents",61000L);
        assertThat(((Number)financial.get("collected_cents")).longValue()).isEqualTo(81000L);
        var summary=(List<Map<String,Object>>)as(finance,()->contracts.paymentPlanDetail(finance,contract)).get("stages");
        assertThat(summary).singleElement().satisfies(row->assertThat(row)
                .containsEntry("verifiedCollectedCents",40000L).containsEntry("verifiedBalanceCents",60000L)
                .containsEntry("verifiedGrossCents",50000L).containsEntry("verifiedRefundedCents",10000L)
                .containsEntry("verifiedAsOf",businessDay.toString()).containsEntry("balanceCents",39000L));
        var otherFinance=fixture.post(other.orgId(),"finance",null);
        assertThat(as(otherFinance,()->contracts.financialStages(otherFinance))).noneMatch(row->Long.toString(stage).equals(row.get("id")));
        assertThatThrownBy(()->as(finance,()->contracts.collect(finance,stage,
                new SaleContractService.CollectCommand(39001,"bank",key(),businessDay),key())))
                .isInstanceOfSatisfying(ServiceException.class,err->assertThat(err.getCode()).isEqualTo(
                        cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.STAGE_AMOUNT_EXCEED.getCode()));
        assertThat(as(finance,()->contracts.stageCollected(finance,stage))).isEqualTo(61000L);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM fr_fin_refund WHERE id=?",Long.class,refunded)).isOne();
        assertThat(((Map<?,?>)((List<?>)operatingReport.snapshotView(boss,prior).get("snapshots")).get(0)).get("report")).isEqualTo(original);
        String artifact=System.getProperty("ledger.fixture.a03Path");
        if (artifact!=null) java.nio.file.Files.writeString(java.nio.file.Path.of(artifact),
                cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(Map.of(
                    "analytics",brief,"snapshot",snapshot,"financial",financial,"summary",summary,"projectLedger",ledger,
                    "contractId",Long.toString(contract),"companyId",Long.toString(org),"customerId",Long.toString(customer))));
    }

    private long declareAndConfirm(long project,SalePaymentStageDO stage,String yuan) throws Exception {
        var command=new EngCollectionService.CollectCommand(stage.getStage(),new BigDecimal(yuan),key(),today(),
                upload(engineer,"FIN_VOUCHER"),stage.getId(),stage.getPlanVersion().longValue());
        var submitted=as(engineer,()->collections.register(engineer,project,command,key()));
        long declaration=((Number)submitted.get("declarationId")).longValue();
        var confirmed=as(finance,()->contracts.confirmDeclaration(finance,declaration,
                new SaleContractService.DeclarationConfirmation("公司银行尾号2468","bank"),key()));
        return ((Number)confirmed.get("receiptId")).longValue();
    }

    @Test void financeExplicitlyConfirmsCashForAnEngineeringDeclaration() throws Exception {
        long customer=customer(sales); var contract=signed(customer);
        long project=Long.parseLong(receive(submit(ready(customer),upload(sales,"BUSINESS_DOCUMENT"),engineer),engineer,key()).projectId());
        var stage=as(sales,()->saleStages.selectByContract(contract.getId())).get(0);
        long proof=upload(engineer,"FIN_VOUCHER");
        var declared=as(engineer,()->collections.register(engineer,project,new EngCollectionService.CollectCommand(
                stage.getStage(),new BigDecimal("350.00"),key(),today(),proof,stage.getId(),stage.getPlanVersion().longValue()),key()));
        long id=((Number)declared.get("declarationId")).longValue();
        var cash=new SaleContractService.DeclarationConfirmation("门店现金","cash");
        String confirmKey=key();
        var first=as(finance,()->contracts.confirmDeclaration(finance,id,cash,confirmKey));
        assertThat(as(finance,()->contracts.confirmDeclaration(finance,id,cash,confirmKey)))
                .containsEntry("receiptId",first.get("receiptId")).containsEntry("replayed",true);
        assertThat(jdbc.queryForMap("SELECT method,account_name,amount_cents,voucher_file_id FROM fr_fin_receipt WHERE id=?",first.get("receiptId")))
                .containsEntry("method","cash").containsEntry("account_name","门店现金")
                .containsEntry("amount_cents",35000L).containsEntry("voucher_file_id",proof);
        assertThat(count("fr_fin_receipt","customer_id",customer)).isOne();
    }

    /**
     * Two real service-backed customers in the same store, each with its own contract,
     * handover, construction project, installment and receipt evidence. A pending
     * declaration must not unlock construction or borrow the other project's money.
     * This first O08 checkpoint uses synthetic identity/storage fixtures and PostgreSQL;
     * the combined Page/WXML and multi-month scenarios are separate acceptance gates.
     */
    @Test void o08TwoCustomersKeepConfirmedAndPendingReceiptsOnTheirOwnProjects() throws Exception {
        long first=customer(sales), second=customer(sales);
        assertThat(first).isNotEqualTo(second);
        for(long customer:List.of(first,second)){
            completeManualSix(customer,upload(sales,"BUSINESS_DOCUMENT"),upload(sales,"BUSINESS_DOCUMENT"));
            assertProgress(customer,6);
        }
        // Record two explicit business dates across a month boundary, not two wall-clock months.
        // B's older signed document and receipt are backdated business evidence in this disposable fixture.
        LocalDate currentReceiptDate=today();
        LocalDate previousReceiptDate=currentReceiptDate.withDayOfMonth(1).minusDays(1);
        var a=signed(first,currentReceiptDate); var b=signed(second,previousReceiptDate);
        long projectA=Long.parseLong(receive(submit(ready(first),upload(sales,"BUSINESS_DOCUMENT"),engineer),engineer,key()).projectId());
        long projectB=Long.parseLong(receive(submit(ready(second),upload(sales,"BUSINESS_DOCUMENT"),secondEngineer),secondEngineer,key()).projectId());
        assertThat(projectA).isNotEqualTo(projectB);
        // The existing fixture deliberately has the same customer name and city on both distinct contracts.
        String originalName=jdbc.queryForObject("SELECT name FROM fr_eng_project WHERE id=?",String.class,projectA);
        String secondName=jdbc.queryForObject("SELECT name FROM fr_eng_project WHERE id=?",String.class,projectB);
        assertThat(originalName).isEqualTo("实际八步客户 · 武汉乡墅");
        assertThat(secondName).isEqualTo(originalName+" · "+Long.toUnsignedString(b.getId(),36));
        assertThat(count("fr_eng_project","customer_id",first)).isOne();
        assertThat(count("fr_eng_project","customer_id",second)).isOne();
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",Long.class,projectA)).isEqualTo(a.getId());
        assertThat(jdbc.queryForObject("SELECT sale_contract_id FROM fr_eng_project WHERE id=?",Long.class,projectB)).isEqualTo(b.getId());
        prepare(projectA,engineer); prepare(projectB,secondEngineer);
        var stageA=as(sales,()->saleStages.selectByContract(a.getId())).get(0);
        var stageB=as(sales,()->saleStages.selectByContract(b.getId())).get(0);
        long proofA=upload(engineer,"FIN_VOUCHER"), proofB=upload(secondEngineer,"FIN_VOUCHER");
        var claimA=new EngCollectionService.CollectCommand(stageA.getStage(),new BigDecimal("400.00"),key(),currentReceiptDate,proofA,stageA.getId(),stageA.getPlanVersion().longValue());
        var claimB=new EngCollectionService.CollectCommand(stageB.getStage(),new BigDecimal("400.00"),key(),previousReceiptDate,proofB,stageB.getId(),stageB.getPlanVersion().longValue());
        long declarationA=((Number)as(engineer,()->collections.register(engineer,projectA,claimA,key())).get("declarationId")).longValue();
        long declarationB=((Number)as(secondEngineer,()->collections.register(secondEngineer,projectB,claimB,key())).get("declarationId")).longValue();
        assertThat(declarationA).isNotEqualTo(declarationB);
        var confirmation=new SaleContractService.DeclarationConfirmation("验收公司账户","bank");
        assertThatThrownBy(()->as(secondEngineer,()->contracts.confirmDeclaration(secondEngineer,declarationB,confirmation,key()))).isInstanceOf(ServiceException.class);
        var foreignFinance=fixture.post(other.orgId(),"finance",null);
        assertThatThrownBy(()->as(foreignFinance,()->contracts.confirmDeclaration(foreignFinance,declarationB,confirmation,key()))).isInstanceOf(ServiceException.class);
        String confirmKey=key();
        var confirmed=as(finance,()->contracts.confirmDeclaration(finance,declarationA,confirmation,confirmKey));
        long receipt=((Number)confirmed.get("receiptId")).longValue();
        assertThat(as(finance,()->contracts.confirmDeclaration(finance,declarationA,confirmation,confirmKey))).containsEntry("receiptId",confirmed.get("receiptId"));
        assertThat(count("fr_fin_receipt","customer_id",first)).isOne();
        assertThat(count("fr_fin_receipt","customer_id",second)).isZero();
        assertThat(jdbc.queryForMap("SELECT status,receipt_id FROM fr_sale_collection_declaration WHERE id=?",declarationB)).containsEntry("status","PENDING").containsEntry("receipt_id",null);
        assertThat(as(finance,()->contracts.stageCollected(finance,stageA.getId()))).isEqualTo(40000L);
        assertThat(as(finance,()->contracts.stageCollected(finance,stageB.getId()))).isZero();
        for(var actor:List.of(finance,boss)){
            assertThat(as(actor,()->collections.summary(actor,projectA)).get(0)).containsEntry("confirmedCents",40000L).containsEntry("remainingCents",0L);
            assertThat(as(actor,()->collections.summary(actor,projectB)).get(0)).containsEntry("confirmedCents",0L).containsEntry("remainingCents",40000L);
        }
        assertThat(as(engineer,()->collections.summary(engineer,projectA)).get(0)).containsEntry("remainingCents",0L);
        assertThat(as(secondEngineer,()->collections.summary(secondEngineer,projectB)).get(0)).containsEntry("remainingCents",40000L);
        assertThatThrownBy(()->as(other,()->projects.detail(other,projectA))).isInstanceOf(ServiceException.class);
        var startA=new EngPlanService.NodeRecordCommand(today(),"A开工资料",upload(engineer,"ENG_DRAWING"),true);
        var startB=new EngPlanService.NodeRecordCommand(today(),"B开工资料",upload(secondEngineer,"ENG_DRAWING"),true);
        as(engineer,()->plans.start(engineer,projectA,startA,key()));
        assertThatThrownBy(()->as(secondEngineer,()->plans.start(secondEngineer,projectB,startB,key()))).isInstanceOf(ServiceException.class);
        assertProgress(first,8); assertProgress(second,7);
        var ledgerA=financeBooks.ledger(finance.orgId(),"project:"+projectA);
        var ledgerB=financeBooks.ledger(finance.orgId(),"project:"+projectB);
        assertThat(((Number)((Map<?,?>)ledgerA.get("summary")).get("received_cents")).longValue()).isEqualTo(40000L);
        assertThat(((Number)((Map<?,?>)ledgerB.get("summary")).get("received_cents")).longValue()).isZero();
        assertThat((List<Map<String,Object>>)ledgerA.get("entries")).anySatisfy(row->assertThat(row).containsEntry("id",Long.toString(receipt)));
        // Complete B only after observing its pending state and blocked start above.
        String confirmBKey=key();
        var confirmedB=as(finance,()->contracts.confirmDeclaration(finance,declarationB,confirmation,confirmBKey));
        long receiptB=((Number)confirmedB.get("receiptId")).longValue();
        assertThat(receiptB).isNotEqualTo(receipt);
        assertThat(as(finance,()->contracts.confirmDeclaration(finance,declarationB,confirmation,confirmBKey)))
                .containsEntry("receiptId",confirmedB.get("receiptId"));
        assertThat(count("fr_fin_receipt","customer_id",first)).isOne();
        assertThat(count("fr_fin_receipt","customer_id",second)).isOne();
        assertThat(as(finance,()->contracts.stageCollected(finance,stageA.getId()))).isEqualTo(40000L);
        assertThat(as(finance,()->contracts.stageCollected(finance,stageB.getId()))).isEqualTo(40000L);
        for(var actor:List.of(finance,boss)){
            assertThat(as(actor,()->collections.summary(actor,projectA)).get(0)).containsEntry("confirmedCents",40000L).containsEntry("remainingCents",0L);
            assertThat(as(actor,()->collections.summary(actor,projectB)).get(0)).containsEntry("confirmedCents",40000L).containsEntry("remainingCents",0L);
        }
        // Both projects belong to this company, but each engineer must see only
        // their own collection declarations and never obtain the other's voucher.
        assertThat(as(engineer,()->collections.declarations(engineer,projectA))).singleElement()
                .satisfies(row->assertThat(row).containsEntry("id",Long.toString(declarationA))
                        .containsEntry("receiptId",Long.toString(receipt)));
        assertThat(as(secondEngineer,()->collections.declarations(secondEngineer,projectB))).singleElement()
                .satisfies(row->assertThat(row).containsEntry("id",Long.toString(declarationB))
                        .containsEntry("receiptId",Long.toString(receiptB)));
        assertThat(as(engineer,()->collections.declarations(engineer,projectB))).isEmpty();
        assertThat(as(secondEngineer,()->collections.declarations(secondEngineer,projectA))).isEmpty();
        assertThat(as(engineer,()->collections.summary(engineer,projectB)).get(0))
                .doesNotContainKeys("confirmedCents","remainingCents");
        assertThat(as(secondEngineer,()->collections.summary(secondEngineer,projectA)).get(0))
                .doesNotContainKeys("confirmedCents","remainingCents");
        assertThatThrownBy(()->as(engineer,()->assets.createDownloadUrl(actor(engineer),proofB)))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(secondEngineer,()->assets.createDownloadUrl(actor(secondEngineer),proofA)))
                .isInstanceOf(ServiceException.class);
        // The owning finance post can read both confirmed vouchers; a finance post in
        // another company cannot mint a download ticket or replay the owner's ticket.
        for(long proof:List.of(proofA,proofB)){
            var ticket=as(finance,()->assets.createDownloadUrl(actor(finance),proof));
            String downloadToken=token(ticket.downloadUrl());
            assertThatThrownBy(()->as(foreignFinance,()->assets.createDownloadUrl(actor(foreignFinance),proof)))
                    .isInstanceOf(ServiceException.class);
            assertThatThrownBy(()->as(foreignFinance,()->assets.readDownload(actor(foreignFinance),proof,downloadToken)))
                    .isInstanceOf(ServiceException.class);
            // A rejected cross-company request must not consume a valid owner ticket.
            assertThat(as(finance,()->assets.readDownload(actor(finance),proof,downloadToken)).bytes()).isEqualTo(PDF);
        }
        System.out.println("O08_CROSS_COMPANY_VOUCHER_DB PASS");
        as(secondEngineer,()->plans.start(secondEngineer,projectB,startB,key()));
        assertProgress(first,8); assertProgress(second,8);
        var finalLedgerA=financeBooks.ledger(finance.orgId(),"project:"+projectA);
        var finalLedgerB=financeBooks.ledger(finance.orgId(),"project:"+projectB);
        assertThat(((Number)((Map<?,?>)finalLedgerA.get("summary")).get("received_cents")).longValue()).isEqualTo(40000L);
        assertThat(((Number)((Map<?,?>)finalLedgerB.get("summary")).get("received_cents")).longValue()).isEqualTo(40000L);
        assertThat((List<Map<String,Object>>)finalLedgerA.get("entries"))
                .anySatisfy(row->assertThat(row).containsEntry("id",Long.toString(receipt)))
                .noneSatisfy(row->assertThat(row).containsEntry("id",Long.toString(receiptB)));
        assertThat((List<Map<String,Object>>)finalLedgerB.get("entries"))
                .anySatisfy(row->assertThat(row).containsEntry("id",Long.toString(receiptB)))
                .noneSatisfy(row->assertThat(row).containsEntry("id",Long.toString(receipt)));
        System.out.printf("O08_SECOND_CUSTOMER_CONFIRMED_DB PASS projectA=%d projectB=%d receiptA=%d receiptB=%d%n",
                projectA,projectB,receipt,receiptB);
        System.out.printf("O08_MULTI_CUSTOMER_DB PASS first=%d second=%d projectA=%d projectB=%d confirmed=%d pending=%d receipt=%d%n",
                first,second,projectA,projectB,declarationA,declarationB,receipt);

        // Finish and archive A while B continues construction. Its outstanding
        // installment and ledger must not be settled by another customer's closure.
        String bStatus=jdbc.queryForObject("SELECT status FROM fr_eng_project WHERE id=?",String.class,projectB);
        assertThat(bStatus).isNotNull().isNotEqualTo("ARCHIVED");
        var tailA=as(sales,()->saleStages.selectByContract(a.getId())).get(1);
        var tailB=as(sales,()->saleStages.selectByContract(b.getId())).get(1);
        assertThat(tailA.getId()).isNotEqualTo(tailB.getId());
        assertThat(tailA.getAmountCents()).isEqualTo(60000L);
        assertThat(tailB.getAmountCents()).isEqualTo(60000L);
        var nodesA=jdbc.queryForList("SELECT id FROM fr_eng_plan_node WHERE project_id=? AND milestone IS DISTINCT FROM 'START' ORDER BY node_index",Long.class,projectA);
        assertThat(nodesA).isNotEmpty();
        long photoA=upload(engineer,"ENG_SITE_PHOTO"), drawingA=upload(engineer,"ENG_DRAWING");
        for(long node:nodesA){
            as(engineer,()->plans.startNode(engineer,projectA,node,today(),key()));
            as(engineer,()->plans.completeNode(engineer,projectA,node,new EngPlanService.NodeRecordCommand(
                    today(),"客户A节点施工检查合格",photoA,true),key()));
        }
        byte[] tailBytes=new String(PDF,StandardCharsets.US_ASCII).replace("%%EOF","% O08 A tail receipt\n%%EOF").getBytes(StandardCharsets.US_ASCII);
        long tailReceipt=acceptanceCollection(projectA,tailA,60000L,"bank",uploadBytes(engineer,"FIN_VOUCHER","application/pdf",tailBytes),currentReceiptDate);
        as(engineer,()->engClosure.deliver(engineer,projectA,new EngClosureService.DeliverCommand(today(),"客户A",null,drawingA,"客户A交付签收"),key()));
        as(engineer,()->engClosure.settle(engineer,projectA,new EngClosureService.SettleCommand(today(),"客户A工程结算",drawingA),key()));
        as(engineer,()->engClosure.archive(engineer,projectA,key()));
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_project WHERE id=?",String.class,projectA)).isEqualTo("ARCHIVED");
        assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_project WHERE id=?",String.class,projectB)).isEqualTo(bStatus);
        assertThat(as(finance,()->contracts.stageCollected(finance,tailA.getId()))).isEqualTo(60000L);
        assertThat(as(finance,()->contracts.stageCollected(finance,tailB.getId()))).isZero();
        assertThat(count("fr_fin_receipt","customer_id",first)).isEqualTo(2);
        assertThat(count("fr_fin_receipt","customer_id",second)).isOne();
        for(var role:List.of(finance,boss)){
            assertThat(as(role,()->collections.summary(role,projectA)).get(1)).containsEntry("confirmedCents",60000L).containsEntry("remainingCents",0L);
            assertThat(as(role,()->collections.summary(role,projectB)).get(1)).containsEntry("confirmedCents",0L).containsEntry("remainingCents",60000L);
        }
        var archivedLedger=financeBooks.ledger(finance.orgId(),"project:"+projectA);
        var ongoingLedger=financeBooks.ledger(finance.orgId(),"project:"+projectB);
        assertThat(((Number)((Map<?,?>)archivedLedger.get("summary")).get("received_cents")).longValue()).isEqualTo(100000L);
        assertThat(((Number)((Map<?,?>)ongoingLedger.get("summary")).get("received_cents")).longValue()).isEqualTo(40000L);
        assertThat((List<Map<String,Object>>)archivedLedger.get("entries"))
                .anySatisfy(row->assertThat(row).containsEntry("id",Long.toString(tailReceipt)))
                .noneSatisfy(row->assertThat(row).containsEntry("id",Long.toString(receiptB)));
        assertThat((List<Map<String,Object>>)ongoingLedger.get("entries"))
                .anySatisfy(row->assertThat(row).containsEntry("id",Long.toString(receiptB)))
                .noneSatisfy(row->assertThat(row).containsEntry("id",Long.toString(tailReceipt)));
        System.out.printf("O08_ARCHIVE_ISOLATION_DB PASS archived=%d ongoing=%d receivedA=100000 receivedB=40000 tailB=60000%n",projectA,projectB);

        // Reconcile the same original documents, not unrelated month fixtures.
        assertThat(jdbc.queryForObject("SELECT received_date FROM fr_fin_receipt WHERE id=?",java.sql.Date.class,receipt))
                .isEqualTo(java.sql.Date.valueOf(currentReceiptDate));
        assertThat(jdbc.queryForObject("SELECT received_date FROM fr_fin_receipt WHERE id=?",java.sql.Date.class,tailReceipt))
                .isEqualTo(java.sql.Date.valueOf(currentReceiptDate));
        assertThat(jdbc.queryForObject("SELECT received_date FROM fr_fin_receipt WHERE id=?",java.sql.Date.class,receiptB))
                .isEqualTo(java.sql.Date.valueOf(previousReceiptDate));
        assertThat(as(sales,()->contracts.stageSummary(sales,a.getId())).get(1))
                .containsEntry("collectedCents",60000L).containsEntry("balanceCents",0L);
        assertThat(as(sales,()->contracts.stageSummary(sales,b.getId())).get(1))
                .containsEntry("collectedCents",0L).containsEntry("balanceCents",60000L);
        assertThat(as(secondEngineer,()->collections.summary(secondEngineer,projectB)).get(1))
                .containsEntry("confirmedCents",0L).containsEntry("remainingCents",60000L);

        String monthA=java.time.YearMonth.from(currentReceiptDate).toString();
        String monthB=java.time.YearMonth.from(previousReceiptDate).toString();
        assertThat(monthA).isNotEqualTo(monthB);
        var ledgerHttp=MockMvcBuilders.standaloneSetup(
                new cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController(financeBooks,currentPost),
                new cn.iocoder.yudao.module.franchise.performance.controller.admin.HomeMetricsController(currentPost,acceptanceHome)).build();
        // Standalone controllers exercise actual HTTP serialization with synthetic posts;
        // this is not a real login, security filter chain, or device acceptance.
        for(var role:List.of(boss,finance)){
            currentPost.use(role);
            try {
                var current=JsonUtils.parseTree(ledgerHttp.perform(get("/franchise/finance/workbench/ledger")
                        .param("scope","company").param("month",monthA)).andExpect(status().isOk())
                        .andReturn().getResponse().getContentAsString());
                var prior=JsonUtils.parseTree(ledgerHttp.perform(get("/franchise/finance/workbench/ledger")
                        .param("scope","company").param("month",monthB)).andExpect(status().isOk())
                        .andReturn().getResponse().getContentAsString());
                assertThat(current.path("code").asInt()).isZero();
                assertThat(prior.path("code").asInt()).isZero();
                var currentLedger=current.path("data");
                var priorLedger=prior.path("data");
                // "company" is 公司日常账, not the company-wide operating totals:
                // project receipts belong in their project books, not daily cash again.
                assertThat(currentLedger.path("monthSummary").path("incomingCents").asText()).isEqualTo("0");
                assertThat(priorLedger.path("monthSummary").path("incomingCents").asText()).isEqualTo("0");
                assertThat(currentLedger.path("monthSummary").path("outgoingCents").asText()).isEqualTo("0");
                assertThat(priorLedger.path("monthSummary").path("outgoingCents").asText()).isEqualTo("0");
                for(var daily:List.of(currentLedger,priorLedger)){
                    assertThat(daily.path("entries").isArray()).isTrue();
                    List<String> ids=new ArrayList<>();
                    daily.path("entries").forEach(row->ids.add(row.path("id").asText()));
                    assertThat(ids).doesNotContain(Long.toString(receipt),Long.toString(tailReceipt),Long.toString(receiptB));
                }

                // The operating metrics, unlike the daily book, include every
                // project's actual receipt once and keep the original business month.
                String roleName=role==boss?"owner":"finance";
                var currentOperating=JsonUtils.parseTree(ledgerHttp.perform(get("/franchise/home/metrics/received")
                        .param("role",roleName).param("period",monthA)).andExpect(status().isOk())
                        .andReturn().getResponse().getContentAsString());
                var priorOperating=JsonUtils.parseTree(ledgerHttp.perform(get("/franchise/home/metrics/received")
                        .param("role",roleName).param("period",monthB)).andExpect(status().isOk())
                        .andReturn().getResponse().getContentAsString());
                assertThat(currentOperating.path("code").asInt(-1)).isZero();
                assertThat(priorOperating.path("code").asInt(-1)).isZero();
                var currentMetric=currentOperating.path("data");
                var priorMetric=priorOperating.path("data");
                assertThat(currentMetric.path("centsExact").asText()).isEqualTo("100000");
                assertThat(priorMetric.path("centsExact").asText()).isEqualTo("40000");
                assertThat(currentMetric.path("rows").isArray()).isTrue();
                assertThat(priorMetric.path("rows").isArray()).isTrue();
                List<String> currentIds=new ArrayList<>(), priorIds=new ArrayList<>();
                currentMetric.path("rows").forEach(row->currentIds.add(row.path("source_id").asText()));
                priorMetric.path("rows").forEach(row->priorIds.add(row.path("source_id").asText()));
                assertThat(currentIds).containsExactlyInAnyOrder(Long.toString(receipt),Long.toString(tailReceipt));
                assertThat(priorIds).containsExactly(Long.toString(receiptB));
                for(long original:List.of(receipt,tailReceipt,receiptB)){
                    String period=original==receiptB?monthB:monthA;
                    var record=JsonUtils.parseTree(ledgerHttp.perform(get("/franchise/home/metrics/received/record")
                            .param("role",roleName).param("period",period).param("type","receipt")
                            .param("id",Long.toString(original))).andExpect(status().isOk())
                            .andReturn().getResponse().getContentAsString());
                    assertThat(record.path("code").asInt(-1)).isZero();
                    assertThat(record.path("data").path("id").asText()).isEqualTo(Long.toString(original));
                    assertThat(record.path("data").path("original_cents").asLong(-1)).isEqualTo(original==tailReceipt?60000L:40000L);
                }
            } finally { currentPost.clear(); }
        }
        System.out.printf("O08_TWO_MONTH_LEDGER_DB PASS current=%s prior=%s incomingCurrent=100000 incomingPrior=40000%n",monthA,monthB);

        // The second contract explicitly makes its last installment payable after
        // delivery. Archive its engineering records without fabricating a receipt.
        assertThat(tailB.getAfterDelivery()).isTrue();
        var nodesB=jdbc.queryForList("SELECT id FROM fr_eng_plan_node WHERE project_id=? AND milestone IS DISTINCT FROM 'START' ORDER BY node_index",Long.class,projectB);
        assertThat(nodesB).isNotEmpty();
        long photoB=upload(secondEngineer,"ENG_SITE_PHOTO"), drawingB=upload(secondEngineer,"ENG_DRAWING");
        for(long node:nodesB){
            as(secondEngineer,()->plans.startNode(secondEngineer,projectB,node,today(),key()));
            as(secondEngineer,()->plans.completeNode(secondEngineer,projectB,node,new EngPlanService.NodeRecordCommand(
                    today(),"客户B节点施工检查合格",photoB,true),key()));
        }
        as(secondEngineer,()->engClosure.deliver(secondEngineer,projectB,new EngClosureService.DeliverCommand(today(),"客户B",null,drawingB,"客户B交付签收"),key()));
        as(secondEngineer,()->engClosure.settle(secondEngineer,projectB,new EngClosureService.SettleCommand(today(),"客户B工程结算，尾款尚未收齐",drawingB),key()));
        as(secondEngineer,()->engClosure.archive(secondEngineer,projectB,key()));
        for(long archived:List.of(projectA,projectB)){
            assertThat(jdbc.queryForObject("SELECT status FROM fr_eng_project WHERE id=?",String.class,archived)).isEqualTo("ARCHIVED");
        }
        assertThat(count("fr_fin_receipt","customer_id",first)).isEqualTo(2);
        assertThat(count("fr_fin_receipt","customer_id",second)).isOne();
        assertThat(as(finance,()->contracts.stageCollected(finance,tailA.getId()))).isEqualTo(60000L);
        assertThat(as(finance,()->contracts.stageCollected(finance,tailB.getId()))).isZero();
        assertThat(as(sales,()->contracts.stageSummary(sales,b.getId())).get(1))
                .containsEntry("collectedCents",0L).containsEntry("balanceCents",60000L);
        assertThat(as(secondEngineer,()->collections.summary(secondEngineer,projectB)).get(1))
                .containsEntry("confirmedCents",0L).containsEntry("remainingCents",60000L);
        for(var role:List.of(finance,boss)){
            assertThat(as(role,()->collections.summary(role,projectA)).get(1)).containsEntry("confirmedCents",60000L).containsEntry("remainingCents",0L);
            assertThat(as(role,()->collections.summary(role,projectB)).get(1)).containsEntry("confirmedCents",0L).containsEntry("remainingCents",60000L);
        }
        var unpaidArchiveLedger=financeBooks.ledger(finance.orgId(),"project:"+projectB);
        assertThat(((Number)((Map<?,?>)unpaidArchiveLedger.get("summary")).get("received_cents")).longValue()).isEqualTo(40000L);
        assertThat((List<Map<String,Object>>)unpaidArchiveLedger.get("entries"))
                .anySatisfy(row->assertThat(row).containsEntry("id",Long.toString(receiptB)))
                .noneSatisfy(row->assertThat(row).containsEntry("id",Long.toString(tailReceipt)));
        System.out.printf("O08_ARCHIVED_UNPAID_DB PASS projectA=%d projectB=%d tailA=0 tailB=60000 receivedB=40000%n",projectA,projectB);
    }

    @Test void engineeringDeclarationConfirmationPreservesOneAccountReceiptAndAllRoleBalances() throws Exception {
        long customer=customer(sales); var contract=signed(customer);
        long project=Long.parseLong(receive(submit(ready(customer),upload(sales,"BUSINESS_DOCUMENT"),engineer),engineer,key()).projectId());
        var stage=as(sales,()->saleStages.selectByContract(contract.getId())).get(0);
        long proof=upload(engineer,"FIN_VOUCHER"); String transaction=key();
        var declaration=as(engineer,()->collections.register(engineer,project,new EngCollectionService.CollectCommand(
                stage.getStage(),new BigDecimal("350.00"),transaction,today(),proof,stage.getId(),stage.getPlanVersion().longValue()),key()));
        long id=((Number)declaration.get("declarationId")).longValue();
        assertThat(contracts.collectionDeclarations(finance)).anySatisfy(row->assertThat(row)
                .containsEntry("id",Long.toString(id)).containsEntry("account_name",null).containsEntry("method","bank")
                .containsEntry("requires_method_confirmation",true));
        assertThatThrownBy(()->as(finance,()->contracts.confirmDeclaration(finance,id,key()))).hasMessageContaining("实际收款账户");
        String missingMethodKey=key();
        assertThatThrownBy(()->as(finance,()->contracts.confirmDeclaration(finance,id,
                new SaleContractService.DeclarationConfirmation("钱包或公司账户",null),missingMethodKey)))
                .hasMessageContaining("选择收款方式");
        assertThat(count("fr_fin_receipt","customer_id",customer)).isZero();
        assertThat(jdbc.queryForMap("SELECT status,receipt_id FROM fr_sale_collection_declaration WHERE id=?",id))
                .containsEntry("status","PENDING").containsEntry("receipt_id",null);
        var details=new SaleContractService.DeclarationConfirmation("公司银行尾号2468","bank");
        for (var forbidden:List.of(engineer,boss,fixture.post(other.orgId(),"finance",null))) {
            assertThatThrownBy(()->as(forbidden,()->contracts.confirmDeclaration(forbidden,id,details,key()))).isInstanceOf(ServiceException.class);
        }
        assertThat(as(finance,()->contracts.stageCollected(finance,stage.getId()))).isZero();
        String confirmKey=key();
        var results=concurrently(finance,()->contracts.confirmDeclaration(finance,id,details,confirmKey),
                ()->contracts.confirmDeclaration(finance,id,details," "+confirmKey+" "));
        long receipt=((Number)results.get(0).get("receiptId")).longValue();
        assertThat(results.get(1).get("receiptId")).isEqualTo(receipt);
        for(var changed:List.of(new SaleContractService.DeclarationConfirmation("另一个账户","bank"),
                new SaleContractService.DeclarationConfirmation("公司银行尾号2468","cash"))) {
            assertError(1099000000,()->as(finance,()->contracts.confirmDeclaration(finance,id,changed,confirmKey)));
            assertError(1099000000,()->as(finance,()->contracts.confirmDeclaration(finance,id,changed,key())));
        }
        assertThat(jdbc.queryForMap("SELECT receipt_id,account_name,method,voucher_file_id,transaction_no FROM fr_sale_collection_declaration WHERE id=?",id))
                .containsEntry("receipt_id",receipt).containsEntry("account_name",details.accountName()).containsEntry("method","bank")
                .containsEntry("voucher_file_id",proof).containsEntry("transaction_no",transaction);
        assertThat(jdbc.queryForMap("SELECT project_id,account_name,method,voucher_file_id,transaction_no,received_date,amount_cents FROM fr_fin_receipt WHERE id=?",receipt))
                .containsEntry("project_id",project).containsEntry("account_name",details.accountName())
                .containsEntry("method","bank").containsEntry("voucher_file_id",proof)
                .containsEntry("transaction_no",transaction).containsEntry("received_date",java.sql.Date.valueOf(today())).containsEntry("amount_cents",35000L);
        for(var actor:List.of(engineer,finance,boss)) assertThat(as(actor,()->collections.summary(actor,project)).get(0))
                .containsEntry("confirmedCents",35000L).containsEntry("remainingCents",5000L);
        var ledger=new cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService(jdbc,null,null,commands).ledger(finance.orgId(),"project:"+project);
        assertThat(((Number)((Map<?,?>)ledger.get("summary")).get("received_cents")).longValue()).isEqualTo(35000L);
        assertThat((List<Map<String,Object>>)ledger.get("entries")).singleElement().satisfies(row->assertThat(row)
                .containsEntry("id",Long.toString(receipt)).containsEntry("account_name",details.accountName()).containsEntry("voucher_file_id",Long.toString(proof)));
        assertThat(audit(receipt,"sale-stage-collect")).isOne();
        assertThat(jdbc.queryForObject("SELECT payload::jsonb->>'declarationId' FROM pf_command_event WHERE aggregate_id=? AND command='sale-stage-collect'",String.class,receipt)).isEqualTo(Long.toString(id));
        assertThat(count("fr_fin_receipt","customer_id",customer)).isOne();
        assertThat(count("fr_sale_stage_receipt","stage_id",stage.getId())).isOne();
    }

    @Test void activeCashDeclarationsCannotReuseEvidenceWithDifferentOptionalReferences() throws Exception {
        long customer=customer(sales); var contract=signed(customer);
        var stage=as(sales,()->saleStages.selectByContract(contract.getId())).get(0);
        long proof=upload(engineer,"FIN_VOUCHER");
        var firstClaim=new SaleContractService.CollectCommand(10000,"cash","cash-slip-a",today(),proof,null);
        long first=((Number)as(engineer,()->contracts.declareCollection(engineer,stage.getId(),firstClaim,key()))
                .get("declarationId")).longValue();

        var sameEvidenceDifferentReference=new SaleContractService.CollectCommand(
                10000,"cash","cash-slip-b",today(),proof,null);
        assertThatThrownBy(()->as(engineer,()->contracts.declareCollection(
                engineer,stage.getId(),sameEvidenceDifferentReference,key())))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);

        long secondProof=upload(engineer,"FIN_VOUCHER");
        var sameReferenceDifferentEvidence=new SaleContractService.CollectCommand(
                10000,"cash","cash-slip-a",today(),secondProof,null);
        assertThatThrownBy(()->as(engineer,()->contracts.declareCollection(
                engineer,stage.getId(),sameReferenceDifferentEvidence,key())))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_collection_declaration "
                        + "WHERE company_id=? AND status IN ('PENDING','CONFIRMED')",
                Integer.class,sales.orgId())).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT id FROM fr_sale_collection_declaration WHERE id=?",
                Long.class,first)).isEqualTo(first);

        assertThatThrownBy(()->jdbc.update("""
                INSERT INTO fr_sale_collection_declaration
                    (id,company_id,stage_id,amount_cents,method,transaction_no,received_date,
                     applicant_user_id,voucher_file_id,status)
                VALUES (?,?,?,?,?,?,?,?,?,'PENDING')
                """,IdWorker.getId(),sales.orgId(),stage.getId(),10000L,"cash","cash-slip-db",
                today(),engineer.userId(),proof))
                .isInstanceOf(org.springframework.dao.DuplicateKeyException.class)
                .hasMessageContaining("uk_fr_sale_collection_declaration_active_voucher");
        assertThatThrownBy(()->jdbc.update("""
                INSERT INTO fr_sale_collection_declaration
                    (id,company_id,stage_id,amount_cents,method,transaction_no,received_date,
                     applicant_user_id,voucher_file_id,status)
                VALUES (?,?,?,?,?,?,?,?,?,'PENDING')
                """,IdWorker.getId(),sales.orgId(),stage.getId(),10000L,"cash","cash-slip-a",
                today(),engineer.userId(),secondProof))
                .isInstanceOf(org.springframework.dao.DuplicateKeyException.class)
                .hasMessageContaining("uk_fr_sale_collection_declaration_active_txn");
    }

    /** Real business services + PostgreSQL: refunds reopen the original installment,
     * preserve receipt evidence and cash history, and never duplicate a confirmed claim. */
    @Test void o04ActualRefundsReopenTheOriginalInstallmentWithoutDuplicatingCash() throws Exception {
        long customer=customer(sales);
        completeManualSix(customer,upload(sales,"BUSINESS_DOCUMENT"),upload(sales,"BUSINESS_DOCUMENT"));
        assertProgress(customer,6);
        var contract=signed(customer);
        assertProgress(customer,7);
        long project=Long.parseLong(receive(submit(ready(customer),upload(sales,"BUSINESS_DOCUMENT"),engineer),engineer,key()).projectId());
        prepare(project,engineer);
        assertProgress(customer,7);
        var stage=as(sales,()->saleStages.selectByContract(contract.getId())).get(0);
        long receipt=declareAndConfirm(project,stage,"400.00");
        long declaration=jdbc.queryForObject("SELECT id FROM fr_sale_collection_declaration WHERE receipt_id=?",Long.class,receipt);
        var original=jdbc.queryForMap("SELECT company_id,customer_id,amount_cents,method,status,voucher_file_id,transaction_no FROM fr_fin_receipt WHERE id=?",receipt);
        assertThat(original).containsEntry("customer_id",customer).containsEntry("amount_cents",40000L).containsEntry("status","已登记");
        assertThat(as(finance,()->contracts.stageCollected(finance,stage.getId()))).isEqualTo(40000L);
        assertProgress(customer,7);

        var partial=new FinRefundService.RegisterCommand(receipt,10000L,"第一笔退款",today(),key(),upload(finance,"FIN_VOUCHER"),null);
        String refundKey=key();
        long firstRefund=as(finance,()->financeRefunds.register(finance,refundKey,partial));
        assertThat(as(finance,()->financeRefunds.register(finance,refundKey,partial))).isEqualTo(firstRefund);
        assertThat(as(sales,()->contracts.stageSummary(sales,contract.getId())).get(0))
                .containsEntry("grossCents",40000L).containsEntry("refundedCents",10000L)
                .containsEntry("collectedCents",30000L).containsEntry("balanceCents",10000L);
        for(var role:List.of(engineer,finance,boss)) assertThat(as(role,()->collections.summary(role,project)).get(0))
                .containsEntry("confirmedCents",30000L).containsEntry("remainingCents",10000L);

        assertProgress(customer,7);
        var tooMuch=new FinRefundService.RegisterCommand(receipt,30001L,"超过剩余退款",today(),null,null,null);
        assertThatThrownBy(()->as(finance,()->financeRefunds.register(finance,key(),tooMuch))).isInstanceOf(ServiceException.class);
        var foreignFinance=fixture.post(other.orgId(),"finance",null);
        assertThatThrownBy(()->as(foreignFinance,()->financeRefunds.register(foreignFinance,key(),
                new FinRefundService.RegisterCommand(receipt,1L,"非本公司原单",today(),null,null,null)))).isInstanceOf(ServiceException.class);
        long secondRefund=as(finance,()->financeRefunds.register(finance,key(),
                new FinRefundService.RegisterCommand(receipt,30000L,"剩余全额退款",today(),key(),null,null)));
        assertThat(secondRefund).isNotEqualTo(firstRefund);
        assertThat(as(sales,()->contracts.stageSummary(sales,contract.getId())).get(0))
                .containsEntry("grossCents",40000L).containsEntry("refundedCents",40000L)
                .containsEntry("collectedCents",0L).containsEntry("balanceCents",40000L);
        for(var role:List.of(engineer,finance,boss)) assertThat(as(role,()->collections.summary(role,project)).get(0))
                .containsEntry("confirmedCents",0L).containsEntry("remainingCents",40000L);
        assertProgress(customer,7);
        var start=new EngPlanService.NodeRecordCommand(today(),"开工资金门槛复验",upload(engineer,"ENG_SITE_PHOTO"),true);
        assertError(FranchiseEngineeringErrorCodes.GATE_NOT_MET.getCode(),()->as(engineer,()->plans.start(engineer,project,start,key())));

        assertThat(as(finance,()->contracts.confirmDeclaration(finance,declaration,
                new SaleContractService.DeclarationConfirmation("公司银行尾号2468","bank"),key())))
                .containsEntry("receiptId",receipt).containsEntry("replayed",true);
        assertThat(count("fr_fin_receipt","customer_id",customer)).isOne();
        long repayment=declareAndConfirm(project,stage,"400.00");
        assertThat(repayment).isNotEqualTo(receipt);
        assertThat(as(sales,()->contracts.stageSummary(sales,contract.getId())).get(0))
                .containsEntry("grossCents",80000L).containsEntry("refundedCents",40000L)
                .containsEntry("collectedCents",40000L).containsEntry("balanceCents",0L);
        for(var role:List.of(engineer,finance,boss)) assertThat(as(role,()->collections.summary(role,project)).get(0))
                .containsEntry("confirmedCents",40000L).containsEntry("remainingCents",0L);
        assertThat(jdbc.queryForMap("SELECT company_id,customer_id,amount_cents,method,status,voucher_file_id,transaction_no FROM fr_fin_receipt WHERE id=?",receipt)).isEqualTo(original);
        assertThat(count("fr_fin_refund","receipt_id",receipt)).isEqualTo(2);
        assertThat(count("fr_fin_receipt","customer_id",customer)).isEqualTo(2);
        assertThat(count("fr_sale_stage_receipt","stage_id",stage.getId())).isEqualTo(2);
        var ledger=financeBooks.ledger(finance.orgId(),"project:"+project);
        var summary=(Map<?,?>)ledger.get("summary");
        assertThat(((Number)summary.get("received_cents")).longValue()).isEqualTo(80000L);
        assertThat(((Number)summary.get("refunded_cents")).longValue()).isEqualTo(40000L);
        assertThat((List<Map<String,Object>>)ledger.get("entries"))
                .extracting(row->row.get("id")).contains(Long.toString(receipt),Long.toString(repayment),Long.toString(firstRefund),Long.toString(secondRefund));
        assertProgress(customer,7);
        as(engineer,()->plans.start(engineer,project,start,key()));
        assertProgress(customer,8);
        System.out.printf("O04_REFUND_ORIGINAL_DB PASS contract=%d project=%d receipt=%d refund1=%d refund2=%d repayment=%d gross=80000 refunded=40000 net=40000 balance=0%n",
                contract.getId(),project,receipt,firstRefund,secondRefund,repayment);
    }

    @Test void cashConfirmationBindsTheOriginalDeclarationAndDoesNotInventBankTransactions() throws Exception {
        long customer=customer(sales); var contract=signed(customer);
        var stage=as(sales,()->saleStages.selectByContract(contract.getId())).get(0);
        var firstClaim=new SaleContractService.CollectCommand(10000,"other",null,today(),null,null);
        var secondClaim=new SaleContractService.CollectCommand(10000,"other",null,today(),null,null);
        long first=((Number)as(sales,()->contracts.declareCollection(sales,stage.getId(),firstClaim,key())).get("declarationId")).longValue();
        long second=((Number)as(sales,()->contracts.declareCollection(sales,stage.getId(),secondClaim,key())).get("declarationId")).longValue();
        var cash=new SaleContractService.DeclarationConfirmation("门店现金","cash"); String confirmKey=key();
        long receipt=((Number)as(finance,()->contracts.confirmDeclaration(finance,first,cash,confirmKey)).get("receiptId")).longValue();
        assertError(1099000000,()->as(finance,()->contracts.confirmDeclaration(finance,second,cash,confirmKey)));
        assertError(1099000000,()->as(finance,()->contracts.collect(finance,stage.getId(),
                new SaleContractService.CollectCommand(10000,"cash",null,today(),null,"门店现金"),confirmKey)));
        assertThat(jdbc.queryForMap("SELECT status,account_name,method FROM fr_sale_collection_declaration WHERE id=?",second))
                .containsEntry("status","PENDING").containsEntry("account_name",null).containsEntry("method","other");
        assertThat(jdbc.queryForMap("SELECT transaction_no,account_name,method FROM fr_fin_receipt WHERE id=?",receipt))
                .containsEntry("transaction_no",null).containsEntry("account_name","门店现金").containsEntry("method","cash");
        assertThat(count("fr_fin_txn_no","owner_id",receipt)).isZero();
        assertThat(count("fr_fin_receipt","customer_id",customer)).isOne();
    }

    @Test void legacyConfirmedDeclarationAllowsEmptyBodyReplayButNeverChangesHistoricAccount() throws Exception {
        long customer=customer(sales); var contract=signed(customer);
        var stage=as(sales,()->saleStages.selectByContract(contract.getId())).get(0);
        var original=new SaleContractService.CollectCommand(10000,"bank",key(),today(),null,null);
        long declaration=((Number)as(sales,()->contracts.declareCollection(sales,stage.getId(),original,key())).get("declarationId")).longValue();
        String legacyKey=key(); long receipt=((Number)as(finance,()->contracts.collect(finance,stage.getId(),original,legacyKey)).get("receiptId")).longValue();
        jdbc.update("UPDATE fr_sale_collection_declaration SET status='CONFIRMED',receipt_id=? WHERE id=?",receipt,declaration);
        var controller=new cn.iocoder.yudao.module.franchise.sales.controller.admin.SalesController(null,null,contracts,null,salesAccess,null,currentPost,saleStages);
        var mvc=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(controller).build();
        currentPost.use(finance);
        try {
            for(var body:List.of("","{}")) {
                var request=org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post("/franchise/sales/collection-declarations/"+declaration+"/confirm")
                        .header("Idempotency-Key",legacyKey);
                if(!body.isEmpty())request.contentType("application/json").content(body);
                var response=mvc.perform(request).andReturn().getResponse();
                assertThat(response.getStatus()).isEqualTo(200);
                assertThat(JsonUtils.parseTree(response.getContentAsString()).path("data").path("receiptId").asText()).isEqualTo(Long.toString(receipt));
            }
        } finally {currentPost.clear();}
        assertError(1099000000,()->as(finance,()->contracts.confirmDeclaration(finance,declaration,
                new SaleContractService.DeclarationConfirmation("不能补写历史","bank"),legacyKey)));
        assertThat(jdbc.queryForObject("SELECT account_name FROM fr_sale_collection_declaration WHERE id=?",String.class,declaration)).isNull();
        assertThat(jdbc.queryForObject("SELECT account_name FROM fr_fin_receipt WHERE id=?",String.class,receipt)).isNull();
        assertThat(count("fr_fin_receipt","customer_id",customer)).isOne();
        assertThat(audit(receipt,"sale-stage-collect")).isOne();
    }

    @Test void invalidConfirmationDetailsOrEvidenceLeaveTheOriginalClaimPending() throws Exception {
        long customer=customer(sales); var contract=signed(customer);
        var stage=as(sales,()->saleStages.selectByContract(contract.getId())).get(0);
        long evidence=upload(engineer,"FIN_VOUCHER");
        var source=new SaleContractService.CollectCommand(10000,"bank",key(),today(),evidence,null);
        long id=((Number)as(sales,()->contracts.declareCollection(sales,stage.getId(),source,key())).get("declarationId")).longValue();
        for(var invalid:List.of(new SaleContractService.DeclarationConfirmation(" ","bank"),
                new SaleContractService.DeclarationConfirmation("a".repeat(101),"bank"),new SaleContractService.DeclarationConfirmation("公司银行","invented"))) {
            assertThatThrownBy(()->as(finance,()->contracts.confirmDeclaration(finance,id,invalid,key()))).hasMessageContaining("实际收款账户");
        }
        jdbc.update("UPDATE fr_sale_collection_declaration SET voucher_file_id=1 WHERE id=?",id);
        assertThatThrownBy(()->as(finance,()->contracts.confirmDeclaration(finance,id,
                new SaleContractService.DeclarationConfirmation("真实账户","bank"),key()))).isInstanceOf(ServiceException.class);
        assertThat(jdbc.queryForMap("SELECT status,receipt_id,account_name,method FROM fr_sale_collection_declaration WHERE id=?",id))
                .containsEntry("status","PENDING").containsEntry("receipt_id",null).containsEntry("account_name",null).containsEntry("method","bank");
        assertThat(count("fr_fin_receipt","customer_id",customer)).isZero();
        assertThat(count("fr_sale_stage_receipt","stage_id",stage.getId())).isZero();
        assertThat(as(finance,()->contracts.stageCollected(finance,stage.getId()))).isZero();
    }

    @Test void oneInstallmentRequiresAnAgreedDateOrEventAtSigningAndKeepsTheWholeContractTotal() throws Exception {
        long customer=customer(sales);
        var provisional=new PaymentPlanRules.Input(null,"一次付清",100000L,null,null,"MANUAL",null);
        var contract=as(sales,()->contracts.create(sales,new SaleContractService.ContractCommand(customer,100000,0,0,0,null,null,null,List.of(provisional)),key()));
        long evidence=upload(sales,"CONTRACT_ATTACHMENT");
        long revision=jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id=?",Long.class,contract.getId());
        var signature=new SaleContractService.SignCommand(today(),evidence);
        assertError(400,()->as(sales,()->contracts.sign(sales,contract.getId(),signature,revision,key())));
        var stage=as(sales,()->saleStages.selectByContract(contract.getId())).get(0);
        var dated=new PaymentPlanRules.Input(stage.getId(),"一次付清",100000L,null,today().plusDays(3),"DATE",null);
        var fixed=as(sales,()->contracts.replacePaymentPlan(sales,contract.getId(),
                new SaleContractService.PaymentPlanCommand(100000,List.of(dated),revision,"客户确定一次付清日期"),key()));
        assertThat(as(sales,()->contracts.sign(sales,contract.getId(),signature,fixed.getRevision(),key())).getStatus()).isEqualTo("SIGNED");
        assertThat(as(sales,()->contracts.stageSummary(sales,contract.getId()))).singleElement()
                .satisfies(s -> { assertThat(s.get("amountCents")).isEqualTo(100000L); assertThat(s.get("dueDate")).isEqualTo(dated.dueDate()); });
    }

    @Test void onlyTheAssignedSiteEngineerOrManagerCanSeeAndDeclareTheProjectsInstallment() throws Exception {
        long customer=customer(sales); var contract=signed(customer);
        long project=Long.parseLong(receive(submit(ready(customer),upload(sales,"BUSINESS_DOCUMENT"),engineer),engineer,key()).projectId());
        var first=as(sales,()->contracts.stageSummary(sales,contract.getId())).get(0);
        String confirmedTransaction=key(); long registeredProof=upload(finance,"FIN_VOUCHER");
        as(finance,()->collections.register(finance,project,new EngCollectionService.CollectCommand((String)first.get("stage"),
                new BigDecimal("1.00"),confirmedTransaction,today(),registeredProof),key()));
        long evidence=upload(secondEngineer,"FIN_VOUCHER");
        var claim=new EngCollectionService.CollectCommand((String)first.get("stage"),new BigDecimal("35.00"),
                key(),today(),evidence,(Long)first.get("stageId"),1L);
        assertThat(as(secondEngineer,()->collections.summary(secondEngineer,project)).get(0)).doesNotContainKey("remainingCents");
        assertThat(as(secondEngineer,()->collections.list(secondEngineer,project))).singleElement()
                .satisfies(row->assertThat(row).doesNotContainKeys("transactionNo","amountCents","receiptId","fileAssetId"));
        assertThatThrownBy(()->as(secondEngineer,()->collections.register(secondEngineer,project,claim,key()))).isInstanceOf(ServiceException.class);
        jdbc.update("UPDATE fr_eng_project SET assigned_engineer_user_id=?,sale_contract_id=NULL WHERE id=?",secondEngineer.userId(),project);
        assertThat(as(secondEngineer,()->collections.summary(secondEngineer,project)).get(0)).containsEntry("remainingCents",39900L);
        assertThat(as(secondEngineer,()->collections.list(secondEngineer,project))).singleElement()
                .satisfies(row->assertThat(row).containsEntry("transactionNo",confirmedTransaction).containsEntry("fileAssetId",registeredProof));
        long sitePhoto=upload(secondEngineer,"ENG_SITE_PHOTO");
        var wrongEvidence=new EngCollectionService.CollectCommand(claim.stage(),claim.amount(),claim.transactionNo(),today(),
                sitePhoto,claim.stageId(),claim.planVersion());
        assertThatThrownBy(()->as(secondEngineer,()->collections.register(secondEngineer,project,wrongEvidence,key())))
                .isInstanceOf(ServiceException.class).hasMessageContaining("请上传本人经办的本笔收款凭据");
        long declaration=(long)as(secondEngineer,()->collections.register(secondEngineer,project,claim,key())).get("declarationId");
        assertThat(as(engineer,()->collections.declarations(engineer,project))).singleElement()
                .satisfies(row->assertThat(row).containsEntry("id",Long.toString(declaration)).containsEntry("status","PENDING"));
        long secondProject=manualProject(customer,engineer);
        assertThat(secondProject).isNotEqualTo(project);
        assertThat(as(engineer,()->collections.declarations(engineer,secondProject))).isEmpty();
        jdbc.update("UPDATE fr_eng_project SET assigned_engineer_user_id=? WHERE id=?",engineer.userId(),project);
        assertThat(as(secondEngineer,()->collections.declarations(secondEngineer,project))).isEmpty();
    }

    @Test void signingRetriesRemainBoundToThePaymentTermsActuallyConfirmedOnTheForm() throws Exception {
        long customer=customer(sales);
        var api=new cn.iocoder.yudao.module.franchise.sales.controller.admin.SalesController(
                null,null,contracts,null,salesAccess,null,currentPost,saleStages);
        var request=new cn.iocoder.yudao.module.franchise.sales.controller.admin.SalesController.ContractReq(customer,100000L,
                null,null,null,null,null,null,List.of(new PaymentPlanRules.Input(null,"开工前",100000L,null,null,"BEFORE_START",null)));
        String createKey=key(),editKey=key();
        var created=as(sales,()->api.createContract(request,createKey).getData());
        long id=((Number)created.get("contractId")).longValue();
        assertThat(created).containsEntry("confirmedRevision",1L).containsEntry("revision",1L);
        var terms=new SaleContractService.PaymentPlanCommand(100000,List.of(new PaymentPlanRules.Input(null,"完工",100000L,null,null,"ON_FINISH",null)),1L,"客户重新确认");
        var edited=(Map<?,?>)as(sales,()->api.paymentPlan(id,editKey,terms).getData());
        assertThat(edited.get("confirmedRevision")).isEqualTo(2L);
        assertThat(as(sales,()->api.createContract(request,createKey).getData())).containsEntry("confirmedRevision",1L).containsEntry("revision",2L);
        long file=upload(sales,"CONTRACT_ATTACHMENT");
        assertThatThrownBy(()->as(sales,()->contracts.sign(sales,id,new SaleContractService.SignCommand(today(),file),1L,key())))
                .isInstanceOf(ServiceException.class);
        String signKey=key();
        var signed=as(sales,()->contracts.sign(sales,id,new SaleContractService.SignCommand(today(),file),2L,signKey));
        assertThat(signed.getStatus()).isEqualTo("SIGNED");
        assertThat(((Map<?,?>)as(sales,()->api.paymentPlan(id,editKey,terms).getData())).get("confirmedRevision")).isEqualTo(2L);
        assertThat(as(sales,()->contracts.sign(sales,id,new SaleContractService.SignCommand(today(),file),2L,signKey)).getRevision())
                .isEqualTo(signed.getRevision());
        assertThat(count("fr_sale_contract","customer_id",customer)).isOne();
    }

    @Test void signingWinsAgainstAnEditThatIsWaitingOnTheSameContract() throws Exception {
        long customer=customer(sales);
        var draft=as(sales,()->contracts.create(sales,new SaleContractService.ContractCommand(customer,100000,0,0,0,null,null,null,List.of(
                new PaymentPlanRules.Input(null,"开工前付清",100000L,null,null,"BEFORE_START",null))),key()));
        long file=upload(sales,"CONTRACT_ATTACHMENT");
        long revision=jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id=?",Long.class,draft.getId());
        var change=new SaleContractService.PaymentPlanCommand(100000,List.of(
                new PaymentPlanRules.Input(null,"工程节点",100000L,null,null,"NODE_COMPLETED",2)),revision,"调整约定");
        var signing=new CountDownLatch(1); var release=new CountDownLatch(1); var pool=Executors.newFixedThreadPool(2);
        try {
            var signed=pool.submit(()->{TenantContextHolder.setTenantId(tenant);try {
                return new TransactionTemplate(transactions).execute(tx -> {
                    var frozen=as(sales,()->contracts.sign(sales,draft.getId(),new SaleContractService.SignCommand(today(),file),revision,key()));
                    signing.countDown(); await(release); return frozen;
                });
            } finally {TenantContextHolder.clear();}});
            assertThat(signing.await(8,TimeUnit.SECONDS)).isTrue();
            var edit=pool.submit(()->{TenantContextHolder.setTenantId(tenant);try {
                return as(finance,()->contracts.replacePaymentPlan(finance,draft.getId(),change,key()));
            } finally {TenantContextHolder.clear();}});
            assertThatThrownBy(()->edit.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            release.countDown(); assertThat(signed.get(8,TimeUnit.SECONDS).getPaymentPlanVersion()).isEqualTo(1);
            assertThatThrownBy(()->edit.get(8,TimeUnit.SECONDS)).rootCause().isInstanceOf(ServiceException.class)
                    .hasMessageContaining("付款计划已锁定");
            assertThat(as(finance,()->contracts.stageSummary(finance,draft.getId()))).singleElement()
                    .satisfies(row->assertThat(row).containsEntry("trigger","BEFORE_START").containsEntry("amountCents",100000L));
        } finally {release.countDown();pool.shutdownNow();}
    }

    @Test void signingCannotFreezeAnOlderVersionWhileADraftEditCommits() throws Exception {
        long customer=customer(sales);
        var draft=as(sales,()->contracts.create(sales,new SaleContractService.ContractCommand(customer,100000,0,0,0,null,null,null,List.of(
                new PaymentPlanRules.Input(null,"一次付清",100000L,null,null,"ON_SIGN",null))),key()));
        long file=upload(sales,"CONTRACT_ATTACHMENT");
        long revision=jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id=?",Long.class,draft.getId());
        var change=new SaleContractService.PaymentPlanCommand(100000,List.of(
                new PaymentPlanRules.Input(null,"签约时",40000L,null,null,"ON_SIGN",null),
                new PaymentPlanRules.Input(null,"节点二",60000L,null,null,"NODE_COMPLETED",2)),revision,"签前核对");
        var editing=new CountDownLatch(1); var release=new CountDownLatch(1); var pool=Executors.newFixedThreadPool(2);
        try {
            var edit=pool.submit(()->{TenantContextHolder.setTenantId(tenant);try {
                return new TransactionTemplate(transactions).execute(tx -> {
                    var updated=as(finance,()->contracts.replacePaymentPlan(finance,draft.getId(),change,key()));
                    editing.countDown(); await(release); return updated;
                });
            } finally {TenantContextHolder.clear();}});
            assertThat(editing.await(8,TimeUnit.SECONDS)).isTrue();
            var sign=pool.submit(()->{TenantContextHolder.setTenantId(tenant);try {
                return as(sales,()->contracts.sign(sales,draft.getId(),new SaleContractService.SignCommand(today(),file),revision,key()));
            } finally {TenantContextHolder.clear();}});
            assertThatThrownBy(()->sign.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            release.countDown(); var updated=edit.get(8,TimeUnit.SECONDS);
            assertThatThrownBy(()->sign.get(8,TimeUnit.SECONDS)).rootCause().isInstanceOf(ServiceException.class);
            assertThat(updated.getStatus()).isEqualTo("WAIT_SIGN");
            var frozen=as(sales,()->contracts.sign(sales,draft.getId(),new SaleContractService.SignCommand(today(),file),updated.getRevision(),key()));
            assertThat(frozen.getPaymentPlanVersion()).isEqualTo(2); assertThat(frozen.getStatus()).isEqualTo("SIGNED");
            assertThat(as(sales,()->contracts.stageSummary(sales,draft.getId()))).extracting(row->row.get("amountCents")).containsExactly(40000L,60000L);
        } finally {release.countDown();pool.shutdownNow();}
    }

    @Test void unsignedDesignMaterialsCanBeSentAndReturnedButOnlyAFreshSignedPacketCanCreateAProject() throws Exception {
        long customer=customer(sales); saveDraft(customer,0,100000);
        long designFile=upload(sales,"BUSINESS_DOCUMENT");
        var initial=as(sales,()->external.get(sales,customer));
        var design=new RequestCommand(initial.revision(),today(),"外部设计公司","SJ-PAY","已签设计服务合同",
                "方案及施工图",new BigDecimal("180"),2,List.of(new Attachment(Long.toString(designFile),"已签设计服务合同.pdf")),
                initial.currentPaymentPlanRef(),"留存设计合同原件");
        var commissioned=as(sales,()->external.register(sales,customer,design,key()));
        var ready=deliver(customer,commissioned); long commission=Long.parseLong(ready.commissionId()),evidence=upload(sales,"BUSINESS_DOCUMENT");
        var pending=submit(ready,evidence,engineer);
        var engineerView=as(engineer,()->handover.get(engineer,commission));
        assertThat(engineerView.allowedActions()).contains("external-packet-return").doesNotContain("external-packet-receive");
        assertError(409,()->receive(pending,engineer,key()));
        assertThat(count("fr_eng_project","source_commission_id",commission)).isZero();
        var contract=signed(customer);
        assertError(409,()->receive(pending,engineer,key()));
        as(engineer,()->handover.returnPacket(engineer,commission,new Decision(pending.revision(),1,"请按已签合同重新交接",false),key()));
        var submitted=submit(ready,evidence,engineer);
        assertThat(submitted.currentPacket().paymentPlan().contractId()).isEqualTo(contract.getId());
        var accepted=receive(submitted,engineer,key());
        assertThat(accepted.projectId()).isNotNull();
        assertThat(accepted.packets()).extracting(Packet::version).containsExactly(2);
        var history=as(sales,()->handover.get(sales,commission)).packets();
        assertThat(history).extracting(Packet::version).containsExactly(2,1);
        assertThat(history).anySatisfy(p->{assertThat(p.status()).isEqualTo("RETURNED");assertThat(p.paymentPlan().source()).isEqualTo("DRAFT");});
        var ticket=as(sales,()->external.download(sales,customer,"requests",commissioned.currentRequest().version(),designFile));
        assertThat(as(sales,()->assets.readDownload(actor(sales),designFile,token(ticket.downloadUrl()))).bytes()).isEqualTo(PDF);
    }

    @Test void changedContractPlanRequiresReturningTheOriginalPacketBeforeAcceptance() throws Exception {
        long customer=customer(sales); var contract=signed(customer); var ready=ready(customer);
        var pending=submit(ready,upload(sales,"BUSINESS_DOCUMENT"),engineer);
        // 历史上已有跨版本移交包，接收前仍需退回并核对当前合同。
        jdbc.update("UPDATE fr_sale_contract SET payment_plan_version=payment_plan_version+1 WHERE id=?",contract.getId());
        assertError(409,()->receive(pending,engineer,key()));
        assertThat(count("fr_eng_project","source_commission_id",Long.parseLong(ready.commissionId()))).isZero();
        assertThat(as(engineer,()->handover.get(engineer,Long.parseLong(ready.commissionId()))).currentPacket().status()).isEqualTo("PENDING");
    }

    private com.fasterxml.jackson.databind.JsonNode runMini(String client,Map<String,Object> input,Object... controllers) throws Exception {
        // Use the production date and safe-integer serializers, not an invented JSON contract.
        var builder=org.springframework.http.converter.json.Jackson2ObjectMapperBuilder.json()
                .featuresToDisable(com.fasterxml.jackson.databind.SerializationFeature.WRITE_DATES_AS_TIMESTAMPS);
        new cn.iocoder.yudao.framework.jackson.config.YudaoJacksonAutoConfiguration().ldtEpochMillisCustomizer().customize(builder);
        var json=builder.build();
        // Any mounted customer step can refresh its current engineering handover.
        List<Object> routes=new ArrayList<>(Arrays.asList(controllers));
        routes.add(new cn.iocoder.yudao.module.franchise.engineering.controller.admin.EngMaterialBudgetController(currentPost,materialBudgets));
        routes.add(new cn.iocoder.yudao.module.franchise.commission.controller.admin.DirectCustomerHandoverController(direct,currentPost));
        var mvc=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(routes.toArray())
                .setMessageConverters(new org.springframework.http.converter.json.MappingJackson2HttpMessageConverter(json)).build();
        // The pinned client expects JSON in argv[2]. Passing it through the environment preserves
        // embedded quotes on Windows as well as Linux, including for previously released clients.
        String runClient = "process.argv.push(process.env.FRANCHISE_HANDOVER_FIXTURE);require(process.argv[1])";
        var clientProcess = new ProcessBuilder("node", "-e", runClient,
                java.nio.file.Path.of(client).toAbsolutePath().toString()).redirectError(ProcessBuilder.Redirect.INHERIT);
        clientProcess.environment().put("FRANCHISE_HANDOVER_FIXTURE", json.writeValueAsString(input));
        var process = clientProcess.start();
        var io=Executors.newSingleThreadExecutor();
        com.fasterxml.jackson.databind.JsonNode completed=null;
        try(var requests=process.inputReader(StandardCharsets.UTF_8); var replies=process.outputWriter(StandardCharsets.UTF_8)) {
            try {
                long deadline=System.nanoTime()+TimeUnit.MINUTES.toNanos(3);
                int handled=0;
                while(System.nanoTime()<deadline) {
                    String line=io.submit((Callable<String>)requests::readLine).get(15,TimeUnit.SECONDS);
                    var request=json.readTree(Objects.requireNonNull(line,"配对小程序提前退出"));
                    if(request.path("done").asBoolean()) { completed=request; break; }
                    String role=request.path("actor").asText(), method=request.path("method").asText(), path=request.path("path").asText();
                    handled++;
                    assertThat(role).isIn("sales","engineer","secondEngineer","finance","boss"); assertThat(method).isIn("GET","POST","PUT");
                    currentPost.use(switch (role) { case "sales" -> sales; case "boss" -> boss; case "finance" -> finance; case "secondEngineer" -> secondEngineer; default -> engineer; });
                    if(Boolean.TRUE.equals(input.get("liuyangPageAudit"))) {
                        var active=currentPost.require();
                        SecurityContextHolder.getContext().setAuthentication(new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                                new LoginUser().setId(active.userId()).setUserType(UserTypeEnum.ADMIN.getValue()).setTenantId(tenant),null,List.of()));
                    }
                    String response;
                    try {
                        // The client passes an already-encoded URI (e.g. keyword=%E6%B0%B4%E6%B3%A5).
                        // The String/URI-template overload encodes '%' again, causing the controller
                        // to search for the literal escape sequence instead of 水泥. Preserve the
                        // wire URI in this audit, just as the mini program's HTTP client does.
                        var http=Boolean.TRUE.equals(input.get("liuyangPageAudit"))
                                ? org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                                    .request(org.springframework.http.HttpMethod.valueOf(method),java.net.URI.create(path))
                                : org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                                    .request(org.springframework.http.HttpMethod.valueOf(method),path);
                        if ("GET".equals(method) && "/platform/profile/mine".equals(path)) {
                            var login = new LoginUser().setId(currentPost.require().userId()).setUserType(UserTypeEnum.ADMIN.getValue());
                            http.with(servletRequest -> {
                                SecurityFrameworkUtils.setLoginUser(login, servletRequest);
                                return servletRequest;
                            });
                        }
                        if(request.hasNonNull("body")) http.contentType("application/json").content(request.get("body").toString());
                        if(request.hasNonNull("key")) http.header("Idempotency-Key",request.get("key").asText());
                        var result=mvc.perform(http).andReturn();
                        if(Boolean.TRUE.equals(input.get("liuyangPageAudit"))
                                && path.startsWith("/franchise/engineering/materials/page?")
                                && path.contains("keyword=%E6%B0%B4%E6%B3%A5")) {
                            assertThat(result.getRequest().getParameter("keyword"))
                                    .as("The controller receives the decoded Chinese material search term exactly once")
                                    .isEqualTo("水泥");
                        }
                        assertThat(result.getResponse().getStatus()).as("%s %s as %s",method,path,role).isEqualTo(200);
                        response=result.getResponse().getContentAsString(StandardCharsets.UTF_8);
                    } catch(jakarta.servlet.ServletException error) {
                        if(!(error.getCause() instanceof ServiceException failure)) throw error;
                        response=json.writeValueAsString(Map.of("code",failure.getCode(),"msg",failure.getMessage()));
                    } finally {
                        currentPost.clear();
                        SecurityContextHolder.clearContext();
                    }
                    replies.write(response); replies.newLine(); replies.flush();
                }
                assertThat(completed).as("client must report its checked result within three minutes (%s requests handled)",handled).isNotNull();
                assertThat(process.waitFor(10,TimeUnit.SECONDS)).isTrue();
                assertThat(process.exitValue()).as(completed.path("failure").asText("paired mini process")).isZero();
            } finally {
                // Kill before closing BufferedReader: close would otherwise wait on a blocked readLine lock.
                process.destroyForcibly(); io.shutdownNow();
            }
        } finally { process.destroyForcibly(); io.shutdownNow(); currentPost.clear(); }

        return completed;
    }

    private static Map<String,Object> miniActor(PostSnapshot post) {
        return Map.of("userId",Long.toString(post.userId()),"postId",Long.toString(post.postId()),
                "orgId",Long.toString(post.orgId()),"orgType","store","roleCode",post.roleCode());
    }

    @Test void pairedMiniProgramKeepsManualPublishingAndHistoricalCoverAfterGenerationRetirement() throws Exception {
        String entry=System.getProperty("franchise.external-handover.client");
        Assumptions.assumeTrue(entry!=null && !entry.isBlank(),"Run with the pinned mini program");
        var client=java.nio.file.Path.of(entry).toAbsolutePath().resolveSibling("paired-manual-publication.cjs");
        Assumptions.assumeTrue(java.nio.file.Files.isRegularFile(client),"Older mini program has no manual publication rehearsal");

        var image=new java.io.ByteArrayOutputStream();
        javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(32,32,java.awt.image.BufferedImage.TYPE_INT_RGB),"png",image);
        long originalCover=as(sales,()->assets.importContentImage(actor(sales),image.toByteArray(),"image/png"));
        byte[] archivedBytes=as(sales,()->assets.readContentMedia(actor(sales),originalCover)).bytes();
        long customer=as(sales,()->customerFromPublishedWork(originalCover));
        var sources=growth.customerSources(sales,customer);
        var original=sources.get(0);
        String work=String.valueOf(original.get("workId"));
        var account=publisherAccounts.create(sales,Map.of("platform","channels","displayName","手动发布验收","identifier","manual-"+work));
        var input=Map.of("sales",miniActor(sales),"workId",work,"customerId",Long.toString(customer),
                "accountId",Long.toString(account.id()),"accountName",account.displayName(),"platform",account.platform(),
                "historicalPublicationId",original.get("publicationId"),"historicalCoverAssetId",Long.toString(originalCover),
                "historicalUrl",original.get("publishedUrl"));
        var publish=new cn.iocoder.yudao.module.franchise.content.controller.admin.ContentPublicationController();
        org.springframework.test.util.ReflectionTestUtils.setField(publish,"currentPost",currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(publish,"publications",publications);
        org.springframework.test.util.ReflectionTestUtils.setField(publish,"growth",growth);
        org.springframework.test.util.ReflectionTestUtils.setField(publish,"drafts",contentDrafts);
        var draft=new cn.iocoder.yudao.module.franchise.content.controller.admin.ContentDraftController();
        org.springframework.test.util.ReflectionTestUtils.setField(draft,"currentPost",currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(draft,"drafts",contentDrafts);
        var permissions=mock(cn.iocoder.yudao.module.platform.authz.PostPermissionEvaluator.class);
        org.springframework.test.util.ReflectionTestUtils.setField(draft,"postPermissions",permissions);
        var media=new cn.iocoder.yudao.module.franchise.content.controller.admin.ContentAssetController();
        org.springframework.test.util.ReflectionTestUtils.setField(media,"currentPost",currentPost);
        org.springframework.test.util.ReflectionTestUtils.setField(media,"serviceAccounts",serviceAccounts);
        org.springframework.test.util.ReflectionTestUtils.setField(media,"assets",assets);
        var result=runMini(client.toString(),input,publish,draft,media,
                new cn.iocoder.yudao.module.franchise.content.controller.admin.ContentPublisherAccountController(currentPost,publisherAccounts));
        long manualId=Long.parseLong(result.path("publicationId").asText());
        var manual=publications.requireOwned(sales.orgId(),sales.userId(),manualId);
        assertThat(manual.getWorkId().toString()).isEqualTo(work);
        assertThat(manual.getStatus()).isEqualTo("published");
        assertThat(manual.getPublishedUrl()).isEqualTo(result.path("publishedUrl").asText());
        assertThat(manual.getCoverAssetId()).isNull();
        assertThat(publications.requireOwned(sales.orgId(),sales.userId(),Long.parseLong(String.valueOf(original.get("publicationId"))))
                .getCoverAssetId()).isEqualTo(originalCover);
        assertThat(growth.customerSources(sales,customer)).containsExactlyInAnyOrderElementsOf(sources);
        var historical=as(sales,()->assets.readDownload(actor(sales),originalCover,token(result.path("historicalDownloadUrl").asText())));
        assertThat(historical.bytes()).isEqualTo(archivedBytes);
        assertThat(count("fr_content_cover_request","company_id",sales.orgId())).isZero();
        System.out.printf("MANUAL_PUBLICATION work=%s historicalPublication=%s manualPublication=%d customer=%d " +
                        "originalCover=%d originalSha256=%s newCover=null coverRequests=0%n",
                work,original.get("publicationId"),manualId,customer,originalCover,sha(historical.bytes()));
    }

    @Test void getDoesNotCreateAndSubmitRequiresCurrentResultRealConfirmationAndCurrentReceiver() throws Exception {
        var ready=ready(customer(sales)); long commission=Long.parseLong(ready.commissionId());
        var view=as(sales,()->handover.get(sales,commission));
        assertThat(view.currentPacket()).isNull(); assertThat(view.canSubmit()).isTrue();
        assertThat(count("fr_commission_handover","commission_id",commission)).isZero();
        long file=upload(sales,"BUSINESS_DOCUMENT"); var valid=submitCommand(view,file,engineer);
        assertError(400,()->as(sales,()->handover.submit(sales,commission,new Submit(view.revision(),view.resultVersion(),Long.toString(file),today().plusDays(1),"说明",Long.toString(engineer.userId()),true),key())));
        assertError(400,()->as(sales,()->handover.submit(sales,commission,new Submit(view.revision(),view.resultVersion(),Long.toString(file),today(),"说明",Long.toString(engineer.userId()),false),key())));
        assertError(1099000001,()->as(sales,()->handover.submit(sales,commission,new Submit(view.revision()-1,view.resultVersion(),Long.toString(file),today(),"说明",Long.toString(engineer.userId()),true),key())));
        assertError(1099000001,()->as(sales,()->handover.submit(sales,commission,new Submit(view.revision(),view.resultVersion()+1,Long.toString(file),today(),"说明",Long.toString(engineer.userId()),true),key())));
        for(var target:List.of(sales,other)) assertError(400,()->as(sales,()->handover.submit(sales,commission,submitCommand(view,file,target),key())));
        FakeSystemDirectory.INSTANCE.setUserActive(engineer.userId(),false);
        try { assertError(400,()->as(sales,()->handover.submit(sales,commission,valid,key()))); }
        finally { FakeSystemDirectory.INSTANCE.setUserActive(engineer.userId(),true); }
        long contractFile=upload(sales,"CONTRACT_ATTACHMENT");
        assertThatThrownBy(()->as(sales,()->handover.submit(sales,commission,submitCommand(view,contractFile,engineer),key()))).isInstanceOf(ServiceException.class);
        var unuploaded=as(sales,()->assets.createUploadTicket(actor(sales),"BUSINESS_DOCUMENT","application/pdf",PDF.length,sha(PDF)));
        assertThatThrownBy(()->as(sales,()->handover.submit(sales,commission,submitCommand(view,unuploaded.assetId(),engineer),key()))).isInstanceOf(ServiceException.class);
        assertThat(count("fr_commission_handover","commission_id",commission)).isZero();
        assertThat(audit(commission,"external-packet-submit")).isZero();
    }

    @Test void returnCreatesAnotherFrozenVersionAndHistoricalReceiverLosesVisibility() throws Exception {
        long customer=customer(sales); saveDraft(customer,0,100000); var ready=ready(customer);
        var first=submit(ready,upload(sales,"BUSINESS_DOCUMENT"),engineer); long commission=Long.parseLong(first.commissionId());
        long firstAsset=Long.parseLong(first.currentPacket().files().get(0).assetId());
        var oldTicket=as(engineer,()->handover.download(engineer,commission,1,"RESULT"));
        as(engineer,()->handover.returnPacket(engineer,commission,new Decision(first.revision(),1,"施工图缺少说明",false),key()));
        assertHandoverProjection(customer,"HANDOVER_RETURNED","RETURNED",1);
        saveDraft(customer,1,125000);
        var latest=as(sales,()->external.get(sales,customer));
        var revised=as(sales,()->external.register(sales,customer,request(latest,"客户更新委托"),key()));
        var newResult=deliver(customer,revised); var second=submit(newResult,upload(sales,"BUSINESS_DOCUMENT"),secondEngineer);
        assertThat(second.currentPacket().version()).isEqualTo(2); assertThat(second.currentPacket().resultVersion()).isEqualTo(2);
        assertHandoverProjection(customer,"HANDOVER_SUBMITTED","PENDING",2);
        assertThat(second.currentPacket().paymentPlan().totalCents()).isEqualTo(125000);
        assertThat(second.packets().get(1).paymentPlan().totalCents()).isEqualTo(100000);
        assertThat(second.packets().get(1).status()).isEqualTo("RETURNED");
        assertError(1099000002,()->as(engineer,()->handover.get(engineer,commission)));
        assertError(1099000002,()->as(engineer,()->assets.readDownload(actor(engineer),firstAsset,token(oldTicket.downloadUrl()))));
        assertThat(as(engineer,()->legacyCommission.listVisible(engineer))).noneMatch(c->c.getId()==commission);
        assertThatThrownBy(()->as(engineer,()->legacyCommission.get(engineer,commission))).isInstanceOf(ServiceException.class);
        assertThat(as(secondEngineer,()->handover.get(secondEngineer,commission)).packets()).hasSize(1);
        assertError(1099000002,()->as(secondEngineer,()->handover.download(secondEngineer,commission,1,"RESULT")));
        assertThatThrownBy(()->jdbc.update("UPDATE fr_commission_handover SET note='改写旧交底' WHERE commission_id=? AND version=1",commission)).isInstanceOf(org.springframework.dao.DataAccessException.class);
        var history=as(boss,()->handover.get(boss,commission)); assertThat(history.packets()).hasSize(2); assertThat(history.canSubmit()).isFalse();
        assertThat(as(sales,()->assets.readDownload(actor(sales),firstAsset,token(handover.download(sales,commission,1,"RESULT").downloadUrl()))).bytes()).isEqualTo(PDF);
    }

    @Test void scopedEngineerDownloadsOnlyTheFourFrozenSlotsAndTicketsAreOneUse() throws Exception {
        var pending=submit(ready(customer(sales)),upload(sales,"BUSINESS_DOCUMENT"),engineer);
        long commission=Long.parseLong(pending.commissionId());
        for(var file:pending.currentPacket().files()) {
            long id=Long.parseLong(file.assetId()); var ticket=as(engineer,()->handover.download(engineer,commission,1,file.slot()));
            assertThat(as(engineer,()->assets.readDownload(actor(engineer),id,token(ticket.downloadUrl()))).bytes()).isEqualTo(PDF);
            assertError(1099000002,()->as(engineer,()->assets.readDownload(actor(engineer),id,token(ticket.downloadUrl()))));
            assertThatThrownBy(()->as(engineer,()->assets.createDownloadUrl(actor(engineer),id))).isInstanceOf(ServiceException.class);
        }
        assertError(1099000002,()->as(secondEngineer,()->handover.get(secondEngineer,commission)));
        assertError(1099000002,()->as(other,()->handover.download(other,commission,1,"RESULT")));
        assertError(400,()->as(engineer,()->handover.download(engineer,commission,1,"ATTACHMENT")));
        long unrelated=upload(sales,"BUSINESS_DOCUMENT"); var ticket=as(engineer,()->handover.download(engineer,commission,1,"RESULT"));
        assertError(1099000002,()->as(engineer,()->assets.readDownload(actor(engineer),unrelated,token(ticket.downloadUrl()))));
    }

    @Test void transferDuringStorageReadRevokesBusinessAndEngineeringTickets() throws Exception {
        long customer=signedCustomer(); var pending=submit(ready(customer),upload(sales,"BUSINESS_DOCUMENT"),engineer);
        long commission=Long.parseLong(pending.commissionId()),asset=Long.parseLong(pending.currentPacket().files().get(0).assetId());
        var business=as(sales,()->handover.download(sales,commission,1,"RESULT"));
        storage.beforeRead=()->jdbc.update("UPDATE fr_customer SET owner_user_id=? WHERE id=?",colleague.userId(),customer);
        assertError(1099000002,()->as(sales,()->assets.readDownload(actor(sales),asset,token(business.downloadUrl()))));
        assertError(1099000002,()->as(sales,()->handover.get(sales,commission)));
        assertThat(as(colleague,()->handover.get(colleague,commission)).currentPacket()).isNotNull();
        var accepted=receive(pending,engineer,key()); long project=Long.parseLong(accepted.projectId());
        var engineering=as(engineer,()->handover.download(engineer,commission,1,"RESULT"));
        storage.beforeRead=()->projects.changeManager(engineer,project,new EngProjectService.ManagerCommand(secondEngineer.userId(),"施工负责人交接"),key());
        assertError(1099000002,()->as(engineer,()->assets.readDownload(actor(engineer),asset,token(engineering.downloadUrl()))));
        assertError(1099000002,()->as(engineer,()->handover.get(engineer,commission)));
        assertThat(as(engineer,()->legacyCommission.listVisible(engineer))).noneMatch(c->c.getId()==commission);
        assertThat(as(secondEngineer,()->handover.get(secondEngineer,commission)).currentPacket().status()).isEqualTo("ACCEPTED");
        assertThat(as(secondEngineer,()->legacyCommission.listVisible(secondEngineer))).anyMatch(c->c.getId()==commission);
        assertThat(as(finance,()->handover.get(finance,commission)).canDecide()).isFalse();
        var limited=as(engineer,()->projects.detail(engineer,project));
        assertThat(limited).containsEntry("canReadHandover",false).containsEntry("documents",List.of());
        assertThat(limited.get("handoverPaymentPlan")).isNull();
    }

    @Test void companyTenantAndRealPostAreRecheckedForReadsWritesAndDownloadConsumption() throws Exception {
        var pending=submit(ready(signedCustomer()),upload(sales,"BUSINESS_DOCUMENT"),engineer);
        long commission=Long.parseLong(pending.commissionId()),asset=Long.parseLong(pending.currentPacket().files().get(0).assetId());
        assertError(1099000002,()->as(colleague,()->handover.get(colleague,commission)));
        assertThat(as(lead,()->handover.get(lead,commission)).currentPacket()).isNotNull();
        assertError(1099000002,()->as(boss,()->handover.submit(boss,commission,submitCommand(pending,asset,engineer),key())));
        TenantContextHolder.setTenantId(tenant+1);
        try { assertError(1099000002,()->as(engineer,()->handover.get(engineer,commission))); }
        finally { TenantContextHolder.setTenantId(tenant); }
        var ticket=as(engineer,()->handover.download(engineer,commission,1,"RESULT"));
        storage.beforeRead=()->jdbc.update("UPDATE system_dept SET status=1 WHERE id=?",engineer.orgId());
        try { assertError(1099000002,()->as(engineer,()->assets.readDownload(actor(engineer),asset,token(ticket.downloadUrl())))); }
        finally { jdbc.update("UPDATE system_dept SET status=0 WHERE id=?",engineer.orgId()); }
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now(),revoked_by=? WHERE id=?",sales.userId(),engineer.postId());
        assertError(1099000002,()->as(engineer,()->handover.get(engineer,commission)));
        assertError(1099000002,()->as(engineer,()->handover.receive(engineer,commission,decision(pending),key())));
    }

    @Test void acceptedMetadataAndStoredBytesMustStillMatchAtReceiveAndDownload() throws Exception {
        var pending=submit(ready(signedCustomer()),upload(sales,"BUSINESS_DOCUMENT"),engineer);
        long commission=Long.parseLong(pending.commissionId()),asset=Long.parseLong(pending.currentPacket().files().get(0).assetId());
        jdbc.update("UPDATE fr_asset SET accepted_sha256='bad' WHERE id=?",asset);
        assertError(400,()->as(engineer,()->handover.receive(engineer,commission,decision(pending),key())));
        assertThat(count("fr_eng_project","source_commission_id",commission)).isZero();
        jdbc.update("UPDATE fr_asset SET accepted_sha256=? WHERE id=?",sha(PDF),asset);
        var ticket=as(engineer,()->handover.download(engineer,commission,1,"RESULT"));
        String object=jdbc.queryForObject("SELECT object_key FROM fr_asset WHERE id=?",String.class,asset);
        storage.values.put(object,"tampered".getBytes(StandardCharsets.US_ASCII));
        assertError(1071000001,()->as(engineer,()->assets.readDownload(actor(engineer),asset,token(ticket.downloadUrl()))));
        assertThat(as(engineer,()->handover.get(engineer,commission)).currentPacket().status()).isEqualTo("PENDING");
    }

    @Test void receiveRollbackLeavesPacketCommissionProjectAndCommandLogUnchanged() throws Exception {
        var pending=submit(ready(signedCustomer()),upload(sales,"BUSINESS_DOCUMENT"),engineer);
        long commission=Long.parseLong(pending.commissionId()); String acceptKey=key();
        as(engineer,()->new TransactionTemplate(transactions).execute(tx->{
            var accepted=handover.receive(engineer,commission,decision(pending),acceptKey);
            assertThat(accepted.projectId()).isNotNull(); tx.setRollbackOnly(); return null;
        }));
        assertThat(count("fr_eng_project","source_commission_id",commission)).isZero();
        assertThat(audit(commission,"external-packet-receive")).isZero();
        var stillPending=as(engineer,()->handover.get(engineer,commission));
        assertThat(stillPending.revision()).isEqualTo(pending.revision()); assertThat(stillPending.status()).isEqualTo("HANDOVER_SUBMITTED");
        assertThat(stillPending.currentPacket().status()).isEqualTo("PENDING");
        assertThat(receive(pending,engineer,acceptKey).projectId()).isNotNull();
    }

    @Test void concurrentSameKeySubmitAndReceiveCommitOneVersionAndOneProject() throws Exception {
        var ready=ready(signedCustomer()); long commission=Long.parseLong(ready.commissionId());
        var context=as(sales,()->handover.get(sales,commission)); var input=submitCommand(context,upload(sales,"BUSINESS_DOCUMENT"),engineer); String submitKey=key();
        var submitted=concurrently(sales,()->handover.submit(sales,commission,input,submitKey),()->handover.submit(sales,commission,input," "+submitKey+" "));
        assertThat(submitted.get(0).revision()).isEqualTo(submitted.get(1).revision());
        assertThat(count("fr_commission_handover","commission_id",commission)).isEqualTo(1);
        assertThat(audit(commission,"external-packet-submit")).isEqualTo(1);
        assertError(1099000000,()->as(sales,()->handover.submit(sales,commission,new Submit(input.revision(),input.resultVersion(),input.confirmationAssetId(),input.confirmationDate(),"改过内容",input.managerUserId(),true),submitKey)));
        var pending=submitted.get(0); String receiveKey=key();
        var received=concurrently(engineer,()->handover.receive(engineer,commission,decision(pending),receiveKey),()->handover.receive(engineer,commission,decision(pending),receiveKey));
        assertThat(received.get(0).projectId()).isEqualTo(received.get(1).projectId());
        assertThat(count("fr_eng_project","source_commission_id",commission)).isEqualTo(1);
        assertThat(audit(commission,"external-packet-receive")).isEqualTo(1);
        assertError(1099000000,()->as(engineer,()->handover.returnPacket(engineer,commission,new Decision(pending.revision(),1,"同键换动作",false),receiveKey)));
    }

    @Test void competingAcceptAndReturnHaveExactlyOneWinnerAndNoOrphanProject() throws Exception {
        var pending=submit(ready(signedCustomer()),upload(sales,"BUSINESS_DOCUMENT"),engineer); long commission=Long.parseLong(pending.commissionId());
        var outcomes=concurrently(engineer,()->outcome(()->handover.receive(engineer,commission,decision(pending),key())),
                ()->outcome(()->handover.returnPacket(engineer,commission,new Decision(pending.revision(),1,"需补图纸",false),key())));
        assertThat(outcomes).filteredOn(value->value instanceof View).hasSize(1);
        assertThat(outcomes).filteredOn(value->value instanceof ServiceException).hasSize(1);
        var result=as(sales,()->handover.get(sales,commission));
        assertThat(audit(commission,"external-packet-receive")+audit(commission,"external-packet-return")).isEqualTo(1);
        assertThat(count("fr_eng_project","source_commission_id",commission)).isEqualTo("ACCEPTED".equals(result.status())?1:0);
    }

    @Test void legacyHandoverCommandsCannotActOnExternalPackets() throws Exception {
        var ready=ready(customer(sales)); long commission=Long.parseLong(ready.commissionId()),file=upload(sales,"BUSINESS_DOCUMENT");
        var input=new HandoverService.PacketCommand(0,"a","b","c",Long.toString(file),"V1",today(),"旧入口",engineer.userId(),true,file);
        assertThatThrownBy(()->as(sales,()->legacyHandover.submit(sales,commission,input,key()))).isInstanceOf(ServiceException.class);
        var pending=submit(ready,file,engineer);
        assertThatThrownBy(()->as(engineer,()->legacyHandover.receive(engineer,commission,new HandoverService.DecisionCommand("",true),key()))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(engineer,()->legacyHandover.returnPacket(engineer,commission,new HandoverService.DecisionCommand("旧退回",false),key()))).isInstanceOf(ServiceException.class);
        assertThat(as(engineer,()->handover.get(engineer,commission)).revision()).isEqualTo(pending.revision());
        assertThat(count("fr_eng_project","source_commission_id",commission)).isZero();
    }

    @Test void ownerTransferWhileSubmitWaitsForCustomerLockCannotUseItsPreLockAuthority() throws Exception {
        long customer=customer(sales); var ready=ready(customer); long commission=Long.parseLong(ready.commissionId());
        var context=as(sales,()->handover.get(sales,commission)); var input=submitCommand(context,upload(sales,"BUSINESS_DOCUMENT"),engineer);
        var held=new CountDownLatch(1); var release=new CountDownLatch(1); var started=new CountDownLatch(1);
        var pool=Executors.newFixedThreadPool(2); currentPost.use(sales);
        try {
            var transfer=pool.submit(()->new TransactionTemplate(transactions).execute(tx->{
                jdbc.queryForObject("SELECT id FROM fr_customer WHERE id=? FOR UPDATE",Long.class,customer);
                held.countDown(); await(release);
                jdbc.update("UPDATE fr_customer SET owner_user_id=? WHERE id=?",colleague.userId(),customer); return null;
            }));
            assertThat(held.await(5,TimeUnit.SECONDS)).isTrue();
            var submit=pool.submit(()->{TenantContextHolder.setTenantId(tenant);try { started.countDown();return handover.submit(sales,commission,input,key()); }finally{TenantContextHolder.clear();}});
            assertThat(started.await(5,TimeUnit.SECONDS)).isTrue();
            assertThatThrownBy(()->submit.get(250,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            release.countDown();transfer.get(10,TimeUnit.SECONDS);
            assertThatThrownBy(()->submit.get(10,TimeUnit.SECONDS)).isInstanceOf(ExecutionException.class).hasCauseInstanceOf(ServiceException.class);
            assertThat(count("fr_commission_handover","commission_id",commission)).isZero();
            assertThat(audit(commission,"external-packet-submit")).isZero();
        } finally { release.countDown();pool.shutdownNow();currentPost.clear(); }
    }

    @Test void existingManualProjectRequiresItsActualManagerAndFailedReceiveRollsBackPacketDecision() throws Exception {
        long customer=customer(sales); signed(customer); long manual=manualProject(customer,secondEngineer);
        var pending=submit(ready(customer),upload(sales,"BUSINESS_DOCUMENT"),engineer); long commission=Long.parseLong(pending.commissionId());
        assertThatThrownBy(()->receive(pending,engineer,key())).isInstanceOf(ServiceException.class);
        assertThat(as(sales,()->handover.get(sales,commission)).currentPacket().status()).isEqualTo("PENDING");
        assertThat(count("fr_eng_project","source_commission_id",commission)).isZero();
        assertThat(audit(commission,"external-packet-receive")).isZero();
        assertThat(jdbc.queryForObject("SELECT manager_user_id FROM fr_eng_project WHERE id=?",Long.class,manual)).isEqualTo(secondEngineer.userId());
        as(secondEngineer,()->projects.changeManager(secondEngineer,manual,new EngProjectService.ManagerCommand(engineer.userId(),"明确交接后再接收"),key()));
        var accepted=receive(pending,engineer,key()); assertThat(accepted.projectId()).isEqualTo(Long.toString(manual));
        assertThat(count("fr_eng_project","customer_id",customer)).isEqualTo(1);
        assertThat(count("fr_eng_document","project_id",manual)).isEqualTo(4);
    }

    @Test void receiveUsesProjectThenContractLockOrderWhenReusingAnExistingManualProject() throws Exception {
        long customer=customer(sales); var contract=signed(customer); long project=manualProject(customer,engineer);
        var pending=submit(ready(customer),upload(sales,"BUSINESS_DOCUMENT"),engineer); long commission=Long.parseLong(pending.commissionId());
        var held=new CountDownLatch(1); var lockContract=new CountDownLatch(1); var contractHeld=new CountDownLatch(1); var release=new CountDownLatch(1);
        var pool=Executors.newFixedThreadPool(2); currentPost.use(engineer);
        try {
            var preparing=pool.submit(()->new TransactionTemplate(transactions).execute(tx->{
                jdbc.queryForObject("SELECT id FROM fr_eng_project WHERE id=? FOR UPDATE",Long.class,project);
                held.countDown(); await(lockContract);
                jdbc.queryForObject("SELECT id FROM fr_sale_contract WHERE id=? FOR UPDATE",Long.class,contract.getId());
                contractHeld.countDown(); await(release); return null;
            }));
            assertThat(held.await(5,TimeUnit.SECONDS)).isTrue();
            var receiving=pool.submit(()->{TenantContextHolder.setTenantId(tenant);try{return handover.receive(engineer,commission,decision(pending),key());}finally{TenantContextHolder.clear();}});
            assertThatThrownBy(()->receiving.get(250,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            lockContract.countDown(); assertThat(contractHeld.await(5,TimeUnit.SECONDS)).isTrue();
            release.countDown();preparing.get(10,TimeUnit.SECONDS);
            assertThat(receiving.get(10,TimeUnit.SECONDS).projectId()).isEqualTo(Long.toString(project));
            assertThat(count("fr_eng_project","customer_id",customer)).isEqualTo(1);
        } finally {lockContract.countDown();release.countDown();pool.shutdownNow();currentPost.clear();}
    }

    @Test void legacyDateOnlyStartRetryMustMatchTheActualSavedProofAndNote() throws Exception {
        long customer=customer(sales); var contract=signed(customer);
        long project=Long.parseLong(receive(submit(ready(customer),upload(sales,"BUSINESS_DOCUMENT"),engineer),engineer,key()).projectId());
        prepare(project,engineer); collectBeforeStart(contract.getId()); long file=upload(engineer,"ENG_DRAWING");
        var start=new EngPlanService.NodeRecordCommand(today(),"正式开工",file,true); as(engineer,()->plans.start(engineer,project,start,key()));
        String legacyKey=key(); as(engineer,()->{
            commands.record(engineer,"fr-eng-project",project,IdWorker.getId(),"eng-start",Map.of("date",today().toString()),legacyKey);return null;
        });
        as(engineer,()->plans.start(engineer,project,start,legacyKey));
        long replacement=upload(engineer,"ENG_DRAWING");
        assertError(1099000000,()->as(engineer,()->plans.start(engineer,project,new EngPlanService.NodeRecordCommand(today(),"正式开工",replacement,true),legacyKey)));
        assertError(1099000000,()->as(engineer,()->plans.start(engineer,project,new EngPlanService.NodeRecordCommand(today(),"更改说明",file,true),legacyKey)));
        assertThat(count("fr_eng_site_record","project_id",project)).isEqualTo(1);
    }

    @Test void startRequiresExplicitRealDateAndItsIdempotencyBindsEvidenceAndProject() throws Exception {
        long customer=customer(sales); var contract=signed(customer);
        var accepted=receive(submit(ready(customer),upload(sales,"BUSINESS_DOCUMENT"),engineer),engineer,key());
        long project=Long.parseLong(accepted.projectId()); prepare(project,engineer); collectBeforeStart(contract.getId());
        long file=upload(engineer,"ENG_DRAWING");
        assertThatThrownBy(()->as(engineer,()->plans.start(engineer,project,new EngPlanService.NodeRecordCommand(null,"实际开工",file,true),key()))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(engineer,()->plans.start(engineer,project,new EngPlanService.NodeRecordCommand(today().plusDays(1),"实际开工",file,true),key()))).isInstanceOf(ServiceException.class);
        String startKey=key(); var input=new EngPlanService.NodeRecordCommand(today(),"真实现场开工",file,true);
        as(engineer,()->plans.start(engineer,project,input,startKey));
        long replacement=upload(engineer,"ENG_DRAWING");
        assertError(1099000000,()->as(engineer,()->plans.start(engineer,project,new EngPlanService.NodeRecordCommand(today(),"真实现场开工",replacement,true),startKey)));
        assertError(1099000000,()->as(engineer,()->plans.start(engineer,project,new EngPlanService.NodeRecordCommand(today(),"改写说明",file,true),startKey)));
        assertThat(count("fr_eng_site_record","project_id",project)).isEqualTo(1); assertProgress(customer,2);
        jdbc.update("UPDATE fr_asset SET accepted_sha256='invalid' WHERE id=?",file);
        assertProgress(customer,1);
        assertThat(jdbc.queryForObject("SELECT actual_start_at FROM fr_eng_project WHERE id=?",LocalDate.class,project)).isEqualTo(today());
    }

    @Test void convertedLegacyDetailExposesOnlyFrozenPacketToReceiverAndKeepsHistoryForCustomerReader() throws Exception {
        long customer=customer(sales), commission=IdWorker.getId(), legacyAsset=upload(sales,"DESIGN_REFERENCE");
        jdbc.update("INSERT INTO fr_commission(id,company_id,design_org_id,customer_id,customer_name,status,submission_version,dispatch_seq,first_ready_at,tail_paid_at,tail_ready_at,revision) VALUES(?,?,?,?,'旧委托客户','DISPATCHED',1,1,now(),now(),now(),1)",
                commission,sales.orgId(),sales.orgId(),customer);
        jdbc.update("INSERT INTO fr_commission_submission(id,company_id,design_org_id,commission_id,version,text,scope,attachment,total_cents,first_cents,recipient,auth_kind,submitted_by_user_id,submitted_by_post_id) VALUES(?,?,?,?,1,'历史私有需求','旧合同范围',?,10000,5000,'旧收款方','STANDARD',?,?)",
                IdWorker.getId(),sales.orgId(),sales.orgId(),commission,Long.toString(legacyAsset),sales.userId(),sales.postId());
        jdbc.update("INSERT INTO fr_commission_progress(id,company_id,design_org_id,commission_id,kind,seq,note,recipient,dispatch_seq,actor_user_id,actor_post_id) VALUES(?,?,?,?,'DISPATCH',1,'历史沟通与费用事项','旧收件人',1,?,?)",
                IdWorker.getId(),sales.orgId(),sales.orgId(),commission,sales.userId(),sales.postId());
        jdbc.update("INSERT INTO fr_commission_dispatch_manifest(id,commission_id,dispatch_seq,submission_version,design_org_id,result_asset_id,drawing_asset_id,review_asset_id,drawing_version,actor_user_id,actor_post_id) VALUES(?,?,1,1,?,?,?,?,'历史V1',?,?)",
                IdWorker.getId(),commission,sales.orgId(),legacyAsset,legacyAsset,legacyAsset,sales.userId(),sales.postId());
        long approval=IdWorker.getId();
        jdbc.update("INSERT INTO pf_approval(id,domain,org_id,subject_type,subject_id,subject_version,signature,amount_cents,status,approver_role_code,submitter_user_id,submitter_post_id,create_time,decided_at) VALUES(?,'franchise',?,'commission-fee',?,1,?,10000,'APPROVED','boss',?,?,now(),now())",
                approval,sales.orgId(),commission,"legacy-"+commission,sales.userId(),sales.postId());
        var before=as(sales,()->external.get(sales,customer));
        var converted=as(sales,()->external.convertLegacy(sales,customer,request(before,"保留旧记录并明确转换外部委托"),key()));
        var pending=submit(deliver(customer,converted),upload(sales,"BUSINESS_DOCUMENT"),engineer);
        var restricted=as(engineer,()->legacyCommission.get(engineer,commission));
        assertThat(restricted.commission().getId()).isEqualTo(commission);
        assertThat(restricted.commission().getWorkflowMode()).isEqualTo("EXTERNAL");
        assertThat(restricted.commission().getSubmissionVersion()).isNull();
        assertThat(restricted.commission().getDesignOrgId()).isNull();
        assertThat(restricted.commission().getFirstReadyAt()).isNull();
        assertThat(restricted.commission().getTailPaidAt()).isNull();
        assertThat(restricted.commission().getTailReadyAt()).isNull();
        assertThat(restricted.submissions()).isEmpty(); assertThat(restricted.progress()).isEmpty();
        assertThat(restricted.dispatches()).isEmpty(); assertThat(restricted.feeApproval()).isNull();
        assertThat(restricted.settlement()).isNull(); assertThat(restricted.simulatedPayment()).isNull();
        assertThat(restricted.allowedActions()).isEmpty();
        assertThat(restricted.handovers()).hasSize(1);
        assertThat(restricted.handovers().get(0).getVersion()).isEqualTo(pending.currentPacket().version());
        assertThat(restricted.handovers().get(0).getResultFile()).isNotEqualTo(Long.toString(legacyAsset));
        var original=as(sales,()->legacyCommission.get(sales,commission));
        assertThat(original.submissions()).hasSize(1); assertThat(original.submissions().get(0).getTotalCents()).isEqualTo(10000);
        assertThat(original.progress()).hasSize(1); assertThat(original.dispatches()).hasSize(1);
        assertThat(original.dispatches().get(0).resultAssetId()).isEqualTo(legacyAsset);
        assertThat(original.feeApproval().getId()).isEqualTo(approval);
        assertThat(count("fr_commission_submission","commission_id",commission)).isEqualTo(1);
        assertThat(count("fr_commission_dispatch_manifest","commission_id",commission)).isEqualTo(1);
    }

    private long customerFromPublishedWork() {
        return customerFromPublishedWork(null);
    }

    private long customerFromPublishedWork(Long coverAssetId) {
        long taskId = IdWorker.getId();
        when(contentTasks.requireOwned(sales.orgId(), taskId)).thenReturn(new FrContentTaskDO()
                .setId(taskId).setAuthorUserId(sales.userId()).setKind("copy").setStatus("SUCCEEDED")
                .setResultState("READY").setResultSnapshot("{\"text\":\"二层庭院的现场讲解\"}"));
        var work = contentDrafts.saveWork(sales.orgId(), sales.userId(), taskId, "门店庭院讲解");
        var account = publisherAccounts.create(sales, Map.of(
                "platform", "channels", "displayName", "门店视频号", "identifier", "store-" + taskId));
        Map<String,Object> description = new LinkedHashMap<>(Map.of(
                "workId", work.getId(), "publisherAccountId", account.id(), "platform", "channels",
                "title", "庭院施工案例", "publishText", "现场讲解"));
        if (coverAssetId != null) description.put("coverAssetId",coverAssetId.toString());
        var publication = publications.createFromPost(sales, description, key());
        publications.verify(sales.orgId(), sales.userId(), publication.getId());
        String url = "https://channels.example/post/" + publication.getId();
        publications.link(sales.orgId(), sales.userId(), publication.getId(), url);

        String phone = String.format(Locale.ROOT, "139%08d", Math.floorMod(taskId, 100_000_000L));
        String source = ContentGrowthService.SOURCE_PREFIX + publication.getId();
        var first = new LeadService.CaptureCommand("案例咨询客户", phone, "庭院造价", source);
        String captureKey = key();
        var created = leads.capture(sales, first, captureKey);
        assertThat(created.outcome()).isEqualTo(LeadService.CaptureOutcome.CREATED);
        assertThat(leads.capture(sales, first, captureKey)).isEqualTo(created);
        var again = leads.capture(sales, new LeadService.CaptureCommand("案例咨询客户", phone, "预约到店", source), key());
        assertThat(again.outcome()).isEqualTo(LeadService.CaptureOutcome.LINKED);
        assertThat(again.customerId()).isEqualTo(created.customerId());
        assertThat(growth.customerSources(sales, created.customerId())).hasSize(2).allSatisfy(row ->
                assertThat(row).containsEntry("workId", work.getId().toString())
                        .containsEntry("publicationId", publication.getId().toString()).containsEntry("publishedUrl", url))
                .extracting(row -> row.get("leadId")).containsExactlyInAnyOrder(
                        Long.toString(created.leadId()), Long.toString(again.leadId()));
        return created.customerId();
    }

    private long customer(PostSnapshot owner) {
        long id=IdWorker.getId(); jdbc.update("INSERT INTO fr_customer(id,company_id,owner_user_id,team_id,name,phone,city,source,status) VALUES(?,?,?,?,'实际八步客户',?,'武汉市','到店','REGISTERED')",
                id,owner.orgId(),owner.userId(),owner.teamId(),Long.toString(10000000000L+Math.floorMod(id,10000000000L))); return id;
    }
    private ExternalCommissionModel.View ready(long customer) throws Exception {
        var initial=as(sales,()->external.get(sales,customer));
        var registered=as(sales,()->external.register(sales,customer,request(initial,"登记实际外部委托"),key()));
        return deliver(customer,registered);
    }
    private RequestCommand request(ExternalCommissionModel.View view,String note) {
        return new RequestCommand(view.revision(),today(),"周工设计服务","EXT-2026","客户两层乡墅需求","方案、施工图及专业审核",new BigDecimal("260.50"),2,List.of(),view.currentPaymentPlanRef(),note);
    }
    private ExternalCommissionModel.View deliver(long customer,ExternalCommissionModel.View view) throws Exception {
        long result=upload(sales,"BUSINESS_DOCUMENT"),drawing=upload(sales,"BUSINESS_DOCUMENT"),review=upload(sales,"BUSINESS_DOCUMENT");
        return as(sales,()->external.results(sales,customer,new ResultCommand(view.revision(),view.currentRequest().version(),today(),"图纸V"+view.currentRequest().version(),Long.toString(result),Long.toString(drawing),Long.toString(review),"收到外部正式成果"),key()));
    }
    private void saveDraft(long customer,long revision,long total) {
        as(sales,()->drafts.save(sales,customer,new CustomerPaymentPlanDraftService.Save(revision,total,List.of(new PaymentPlanRules.Input(null,"需求阶段约定",total,null,null,"MANUAL",null)),"先登记约定，正式合同另行签署"),key()));
    }
    private long signedCustomer() throws Exception {
        long customer=customer(sales); signed(customer); return customer;
    }
    private SaleContractDO signed(long customer) throws Exception {
        return signed(customer,today());
    }
    private SaleContractDO signed(long customer,LocalDate signedDate) throws Exception {
        var draft=as(sales,()->contracts.create(sales,new SaleContractService.ContractCommand(customer,100000,0,0,0,null,null,null,List.of(
                new PaymentPlanRules.Input(null,"开工前",40000L,null,null,"BEFORE_START",null),
                new PaymentPlanRules.Input(null,"完工",60000L,null,null,"ON_FINISH",null))),key()));
        long file=upload(sales,"CONTRACT_ATTACHMENT");
        // Creation uses the database default revision; read the persisted value just as the contract details page does.
        long revision=jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id=?",Long.class,draft.getId());
        return as(sales,()->contracts.sign(sales,draft.getId(),new SaleContractService.SignCommand(signedDate,file),revision,key()));
    }
    private long manualProject(long customer,PostSnapshot actor) {
        String phone=jdbc.queryForObject("SELECT phone FROM fr_customer WHERE id=?",String.class,customer);
        var project=as(actor,()->projects.create(actor,new EngProjectService.CreateCommand("手工工程"+customer,"实际八步客户","武汉市",phone,new BigDecimal("260.50"),2,null),key()));
        return ((Number)project.get("id")).longValue();
    }
    private View submit(ExternalCommissionModel.View ready,long file,PostSnapshot receiver) {
        long commission=Long.parseLong(ready.commissionId()); var view=as(sales,()->handover.get(sales,commission));
        return as(sales,()->handover.submit(sales,commission,submitCommand(view,file,receiver),key()));
    }
    private Submit submitCommand(View view,long file,PostSnapshot receiver) {
        var plan=view.submissionTerms()==null?null:view.submissionTerms().plan();
        var checked=new ContractVersion(plan==null || plan.contractId()==null?null:plan.contractId().toString(),
                plan==null?null:plan.contractPlanVersion());
        return new Submit(view.revision(),view.resultVersion(),Long.toString(file),today(),"已核对客户确认、施工图及专业审核记录",Long.toString(receiver.userId()),true,checked);
    }
    private static Decision decision(View view) { return new Decision(view.revision(),view.currentPacket().version(),"核查齐全，接收工程资料",true); }
    private View receive(View pending,PostSnapshot actor,String key) { return as(actor,()->handover.receive(actor,Long.parseLong(pending.commissionId()),decision(pending),key)); }
    private void prepare(long project,PostSnapshot actor) {
        prepare(project, actor, 1);
    }
    private void prepare(long project, PostSnapshot actor, int planVersion) {
        List<EngPlanService.NodeInput> nodes=jdbc.query("SELECT node_index,name FROM fr_eng_plan_node WHERE project_id=? ORDER BY node_index",
                (rs,n)->new EngPlanService.NodeInput(rs.getInt("node_index"),rs.getString("name"),today().plusDays(n),today().plusDays(n)),project);
        as(actor,()->plans.prepare(actor,project,new EngPlanService.PrepareCommand(null,null,null,null,null,"核对正式合同付款计划","施工班组",nodes,planVersion),key()));
    }
    private void collectBeforeStart(long contract) {
        long stage=jdbc.queryForObject("SELECT id FROM fr_sale_payment_stage WHERE contract_id=? AND trigger_type='BEFORE_START'",Long.class,contract);
        as(finance,()->contracts.collect(finance,stage,new SaleContractService.CollectCommand(40000,"bank",key(),today()),key()));
    }
    private void completeManualSix(long customer,long document,long quotationFile) {
        List<Map<String,Object>> fields=List.of(
                Map.of("contactMethod","微信","invitationResult","CONFIRMED","appointmentAt",today()+"T10:00:00"),
                Map.of("receptionist","业务经办人","requirements","两层乡墅","feedback","已确认需求"),
                Map.of("selectionResult","两层户型","confirmed",true),
                Map.of("siteName","示范工地","feedback","了解施工情况"),
                Map.of("address","实际宅基地","measurer","测量人员","width","10","depth","12","area","120","checked",true),
                Map.of("amountCents","100000","scope","土建","versionLabel","V1","communicated",true,"result","客户接受"));
        // 客资再次关联到这位老客户时，流程里会多一条“再次咨询”并推进版本；从服务端当前版本开始，而不是假定 0。
        long revision=as(sales,()->workflow.get(sales,customer).revision());
        for(int n=0;n<6;n++) {
            String code=CustomerWorkflowModel.Step.values()[n].name();
            String note = n == 4 ? "旧测量原文：东侧有台坎。\n当时未量落差。" : "已完成当次沟通与资料核对";
            var attachment=n == 5 ? new Attachment(Long.toString(quotationFile),"外部正式报价 V1")
                    : new Attachment(Long.toString(document),"外部正式资料");
            var input=new CustomerWorkflowModel.SaveCommand(revision,today(),note,fields.get(n),List.of(attachment));
            var saved=as(sales,()->workflow.save(sales,customer,code,input,key()));
            revision=as(sales,()->workflow.complete(sales,customer,code,saved.revision(),key())).revision();
        }
    }
    private CustomerWorkflowModel.StepView assertHandoverProjection(long customer,String status,String packetStatus,Integer version) {
        var view=reads.readAuthorized(tenant,sales.orgId(),customer);
        var summary=reads.summariesAuthorized(tenant,sales.orgId(),List.of(customer)).get(customer);
        var start=view.steps().get(7);
        assertThat(start.fields()).containsEntry("commissionStatus",status).containsEntry("handoverStatus",packetStatus)
                .containsEntry("handoverVersion",version);
        assertThat(summary.start().fields()).isEqualTo(start.fields());
        assertThat(summary.start().status()).isEqualTo(start.status());
        assertThat(summary.completedCount()).isEqualTo(view.completedCount());
        assertThat(summary.currentStepCode()).isEqualTo(view.currentStepCode());
        return start;
    }

    private void assertProgress(long customer,int completed) { assertThat(reads.readAuthorized(tenant,sales.orgId(),customer).completedCount()).isEqualTo(completed); }
    private long upload(PostSnapshot post,String type) throws Exception {
        var image=new java.io.ByteArrayOutputStream();
        boolean reference=Set.of("DESIGN_REFERENCE","ENG_SITE_PHOTO").contains(type);
        if (reference) javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(1,1,java.awt.image.BufferedImage.TYPE_INT_RGB),"png",image);
        byte[] bytes=reference?image.toByteArray():PDF;
        return uploadBytes(post,type,reference?"image/png":"application/pdf",bytes);
    }
    private long uploadBytes(PostSnapshot post,String type,String mime,byte[] bytes) {
        return as(post,()->{ var ticket=assets.createUploadTicket(actor(post),type,mime,bytes.length,sha(bytes));
            assets.receiveUpload(actor(post),ticket.assetId(),token(ticket.uploadUrl()),new ByteArrayInputStream(bytes));
            assertThat(assets.completeUpload(actor(post),ticket.assetId()).uploadStatus()).isEqualTo("ACCEPTED"); return ticket.assetId(); });
    }
    private AssetAccessPort.Actor actor(PostSnapshot post) { return new AssetAccessPort.Actor(post.orgId(),post.orgId()+1000000L,post.userId(),post.postId()); }
    private static String sha(byte[] data) { try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data)); } catch(Exception error) { throw new IllegalStateException(error); } }
    private static String token(String url) { return url.substring(url.indexOf("token=")+6); }
    private long count(String table,String column,long id) { return jdbc.queryForObject("SELECT count(*) FROM "+table+" WHERE "+column+"=?",Long.class,id); }
    private long audit(long aggregate,String action) { return jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE aggregate_id=? AND command=?",Long.class,aggregate,action); }
    private static LocalDate today() { return LocalDate.now(ZoneId.of("Asia/Shanghai")); }
    private static String key() { return UUID.randomUUID().toString(); }
    private <T>T as(PostSnapshot actor,Supplier<T> work) { currentPost.use(actor);try{return work.get();}finally{currentPost.clear();} }
    private static void assertError(int code,Runnable work) { assertThatThrownBy(work::run).isInstanceOf(ServiceException.class).satisfies(error->assertThat(((ServiceException)error).getCode()).isEqualTo(code)); }
    private Object outcome(Supplier<?> work) { try { return work.get(); } catch(ServiceException failure) { return failure; } }
    private <T>List<T> concurrently(PostSnapshot actor,Supplier<T> one,Supplier<T> two) throws Exception {
        currentPost.use(actor); var start=new CountDownLatch(1); var pool=Executors.newFixedThreadPool(2);
        try { var first=pool.submit(()->worker(start,one)); var second=pool.submit(()->worker(start,two)); start.countDown();
            return List.of(first.get(15,TimeUnit.SECONDS),second.get(15,TimeUnit.SECONDS));
        } finally { pool.shutdownNow(); currentPost.clear(); }
    }
    private <T>T worker(CountDownLatch start,Supplier<T> work) throws Exception {
        TenantContextHolder.setTenantId(tenant); try { if(!start.await(5,TimeUnit.SECONDS))throw new IllegalStateException("test timeout"); return work.get(); }
        finally { TenantContextHolder.clear(); }
    }
    private static void await(CountDownLatch latch) {
        try {if(!latch.await(10,TimeUnit.SECONDS))throw new IllegalStateException("test timeout");}
        catch(InterruptedException error){Thread.currentThread().interrupt();throw new IllegalStateException(error);}
    }
}
