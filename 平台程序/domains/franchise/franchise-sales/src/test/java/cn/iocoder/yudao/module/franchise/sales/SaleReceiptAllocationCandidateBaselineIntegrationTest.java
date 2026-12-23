package cn.iocoder.yudao.module.franchise.sales;

import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinanceController;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinRefundMapper;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.sales.controller.admin.SalesController;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.module.SimpleModule;
import com.fasterxml.jackson.databind.ser.std.ToStringSerializer;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.REFERENCE_INVALID;
import static cn.iocoder.yudao.module.franchise.test.FranchiseAssertions.assertError;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.util.ReflectionTestUtils.setField;

/**
 * 定金抵扣候选完整链路基线。仅显式指定 Node oracle 时运行，避免常规测试生成大量数据。
 */
@Import({SaleContractService.class, SaleRequirementService.class, SaleQuoteService.class,
        SalesAccess.class, FranchiseCommands.class, CommandLogImpl.class,
        SaleContractThreeStageIntegrationTest.Config.class})
class SaleReceiptAllocationCandidateBaselineIntegrationTest extends FranchisePgIntegrationTest {
    private static final int DEFAULT_SIZE = 3_500;
    private static final ObjectMapper WIRE_JSON = wireJson();
    private static final Logger LOG = LoggerFactory.getLogger(SaleReceiptAllocationCandidateBaselineIntegrationTest.class);

    @Resource SaleContractService contracts;
    @Resource JdbcTemplate jdbc;
    @Resource ApplicationContext context;
    private PostSnapshot sales;
    private PostSnapshot finance;

    @BeforeEach
    void prepare() {
        var store = fixture.store();
        sales = fixture.post(store.orgId(), "sales", store.salesTeamA());
        finance = fixture.post(store.orgId(), "finance", null);
        jdbc.update("INSERT INTO system_dept(id,name,status,deleted,tenant_id) VALUES(?,'抵扣基准',0,0,?) " +
                "ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id", store.orgId(), store.orgId());
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_project(id bigint primary key,company_id bigint,customer_id bigint,"+
                "source_commission_id bigint,sale_contract_id bigint,name text)");
        jdbc.execute("ALTER TABLE fr_eng_project ADD COLUMN IF NOT EXISTS name text");
        TenantContextHolder.setTenantId(store.orgId());
    }

    @AfterEach
    void clearTenant() {
        TenantContextHolder.clear();
    }

    @Test
    void stageScopedCandidatesKeepThePublishedConservativeVisibleSet() {
        long customer=customer();
        long stage=signedStage(customer,10_000_000L);
        Seed seed=seedReceiptsAndRefunds(customer,500);

        var result=contracts.allocationReceiptCandidates(finance,stage);
        @SuppressWarnings("unchecked")
        var items=(java.util.List<Map<String,Object>>)result.get("items");
        assertThat(items).extracting(row->row.get("id")).containsExactly(
                Long.toString(seed.ordinaryCandidateId()),Long.toString(seed.ordinaryCandidateId()+100),
                Long.toString(seed.ordinaryCandidateId()+200));
        assertThat(items.get(0)).containsEntry("availableAmountCents",9000L)
                .containsEntry("refundedAmountCents",1000L)
                .containsEntry("originLabel","基准客户 · 未关联工程");
        assertThat(json(result)).contains("\"id\":\""+seed.ordinaryCandidateId()+"\"")
                .contains("\"availableAmountCents\":\"9000\"");
        assertThat(result).containsEntry("blocked",false).containsEntry("remainingCents",10_000_000L);
    }

    @Test
    void candidateReadKeepsTheOriginalQueryPermissionAndStageScope() throws Exception {
        var permission=SalesController.class.getMethod("allocationReceipts",long.class)
                .getAnnotation(org.springframework.security.access.prepost.PreAuthorize.class);
        assertThat(permission.value()).isEqualTo("@post.has('franchise:fin:query')");
        var transaction=SaleContractService.class.getMethod("allocationReceiptCandidates",PostSnapshot.class,long.class)
                .getAnnotation(Transactional.class);
        assertThat(transaction.readOnly()).isTrue();
        assertThat(transaction.isolation()).isEqualTo(Isolation.REPEATABLE_READ);
        assertError(()->contracts.allocationReceiptCandidates(finance,IdWorker.getId()),REFERENCE_INVALID);
    }

    @Test
    void stageAmountLimitIsSafeForThePublishedClient() {
        long stage=signedStage(customer(),10_000L);
        String change="UPDATE fr_sale_payment_stage SET amount_cents=? WHERE id=?";
        jdbc.update(change,1_000_000_000_000L,stage);
        assertThat(contracts.allocationReceiptCandidates(finance,stage))
                .containsEntry("blocked",false).containsEntry("remainingCents",1_000_000_000_000L);
        org.assertj.core.api.Assertions.assertThatThrownBy(()->jdbc.update(change,1_000_000_000_001L,stage))
                .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class)
                .hasMessageContaining("ck_fr_sale_stage_amount");
    }

    @Test
    void candidateProjectionKeepsProjectBookAndLegacyBookRules() {
        long customer=customer();
        long stage=signedStage(customer,1_000_000L);
        long contract=jdbc.queryForObject("SELECT contract_id FROM fr_sale_payment_stage WHERE id=?",Long.class,stage);
        long project=IdWorker.getId(),commission=IdWorker.getId();
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,customer_id,source_commission_id,sale_contract_id,name) VALUES(?,?,?,?,?,'基准工程')",
                project,finance.orgId(),customer,commission,contract);
        long projectBook=book(customer,project,commission),preBook=book(customer,null,commission);
        long legacyBook=book(null,null,null),wrongBook=book(customer,null,IdWorker.getId());
        long direct=receipt(null,project,customer),linked=receipt(projectBook,null,null);
        long preliminary=receipt(preBook,null,null),unlinked=receipt(null,null,customer),anonymous=receipt(null,null,null);
        receipt(legacyBook,null,null);receipt(wrongBook,null,customer);

        var result=contracts.allocationReceiptCandidates(finance,stage);
        @SuppressWarnings("unchecked")
        var items=(java.util.List<Map<String,Object>>)result.get("items");
        assertThat(items).extracting(row->row.get("id")).containsExactlyInAnyOrder(
                Long.toString(direct),Long.toString(linked),Long.toString(preliminary),
                Long.toString(unlinked),Long.toString(anonymous));

        jdbc.update("INSERT INTO fr_eng_project(id,company_id,customer_id,sale_contract_id,name) VALUES(?,?,?,?,'重复工程')",
                IdWorker.getId(),finance.orgId(),customer,contract);
        var blocked=contracts.allocationReceiptCandidates(finance,stage);
        assertThat(blocked).containsEntry("blocked",true);
        assertThat((java.util.List<?>)blocked.get("items")).isEmpty();
    }

    @Test
    void fullReceiptAndRefundPayloadFeedsCurrentClientCandidateOracle() throws Exception {
        String script = System.getProperty("allocation.benchmark.script");
        Assumptions.assumeTrue(script != null && !script.isBlank(),
                "使用 -Dallocation.benchmark.script=<oracle 绝对路径> 运行抵扣链路基线");
        int size = Integer.getInteger("allocation.benchmark.size", DEFAULT_SIZE);
        assertThat(size).isGreaterThanOrEqualTo(300);

        long customer = customer();
        long stage = signedStage(customer, size * 20_000L);
        Seed seed = seedReceiptsAndRefunds(customer, size);

        FinanceController controller = financeController();
        currentPost.use(finance);
        try {
            String client = System.getProperty("sales.read.client");
            if (client != null) {
                var salesApi = new SalesController(
                        null, null, contracts, null, null, null, currentPost, null);
                var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(controller, salesApi).build();
                cn.iocoder.yudao.module.franchise.test.PageReadBenchmark.run(client, mvc,
                        "allocation:" + stage + ":" + (size / 100 - 2));
            }
            var receiptsResponse = controller.receipts(null);
            var refundsResponse = controller.refunds(null);
            String receiptsJson = json(receiptsResponse);
            String refundsJson = json(refundsResponse);
            String fullPayload = json(java.util.List.of(receiptsResponse, refundsResponse));
            checkRead(jdbc, "allocation-candidate-full-receipts-refunds", fullPayload,
                    () -> json(java.util.List.of(controller.receipts(null), controller.refunds(null))));
            var serverResult=contracts.allocationReceiptCandidates(finance,stage);
            String serverJson=json(serverResult);
            checkRead(jdbc,"allocation-candidate-stage-projection",serverJson,
                    ()->json(contracts.allocationReceiptCandidates(finance,stage)));

            Map<String, Object> fixture = new LinkedHashMap<>();
            fixture.put("stageId", Long.toString(stage));
            fixture.put("stages", contracts.financialStages(finance));
            fixture.put("receipts", receiptsResponse.getData());
            fixture.put("refunds", refundsResponse.getData());
            fixture.put("books", java.util.List.of());
            fixture.put("receiptResponseBytes", receiptsJson.getBytes(StandardCharsets.UTF_8).length);
            fixture.put("refundResponseBytes", refundsJson.getBytes(StandardCharsets.UTF_8).length);
            fixture.put("ordinaryCandidateId", Long.toString(seed.ordinaryCandidateId()));
            fixture.put("replacedRefundCandidateId", Long.toString(seed.replacedRefundCandidateId()));
            fixture.put("deletedRefundCandidateId", Long.toString(seed.deletedRefundCandidateId()));
            fixture.put("serverResult",serverResult);
            fixture.put("serverResponseBytes",serverJson.getBytes(StandardCharsets.UTF_8).length);

            var input = Files.createTempFile("allocation-candidate-baseline-", ".json");
            try {
                Files.writeString(input, json(fixture), StandardCharsets.UTF_8);
                Process process = new ProcessBuilder("node", script, input.toString())
                        .redirectError(ProcessBuilder.Redirect.INHERIT).start();
                assertThat(process.waitFor(3, TimeUnit.MINUTES)).isTrue();
                assertThat(process.exitValue()).isZero();
                String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim();
                var metrics = WIRE_JSON.readTree(output);
                assertThat(metrics.path("receiptRows").asInt()).isEqualTo(size);
                assertThat(metrics.path("refundRows").asInt()).isEqualTo(size + 1);
                assertThat(metrics.path("clientCandidateRows").asInt()).isEqualTo(size / 100 - 2);
                assertThat(metrics.path("ordinaryCandidatePresent").asBoolean()).isTrue();
                // 基线如实记录旧端口的保守漏选：前端未排除被替代/已删除退款。
                assertThat(metrics.path("replacedRefundCandidatePresent").asBoolean()).isFalse();
                assertThat(metrics.path("deletedRefundCandidatePresent").asBoolean()).isFalse();
                assertThat(metrics.path("serverCandidateRows").asInt()).isEqualTo(size / 100 - 2);
                assertThat(metrics.path("candidateSetsEqual").asBoolean()).isTrue();
                LOG.info("ALLOCATION_BENCHMARK {}",output);
            } finally {
                Files.deleteIfExists(input);
            }
        } finally {
            currentPost.clear();
        }
    }

    private FinanceController financeController() {
        var controller = new FinanceController();
        setField(controller, "currentPost", currentPost);
        setField(controller, "receiptMapper", context.getBean(FinReceiptMapper.class));
        setField(controller, "refundMapper", context.getBean(FinRefundMapper.class));
        return controller;
    }

    private static ObjectMapper wireJson() {
        var longsAsStrings = new SimpleModule();
        longsAsStrings.addSerializer(Long.class, ToStringSerializer.instance);
        longsAsStrings.addSerializer(Long.TYPE, ToStringSerializer.instance);
        return new ObjectMapper().findAndRegisterModules()
                .disable(com.fasterxml.jackson.databind.SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
                .registerModule(longsAsStrings);
    }

    private static String json(Object value) {
        try {
            return WIRE_JSON.writeValueAsString(value);
        } catch (com.fasterxml.jackson.core.JsonProcessingException error) {
            throw new IllegalStateException("cannot serialize allocation benchmark payload", error);
        }
    }

    private long customer() {
        long id = IdWorker.getId();
        jdbc.update("INSERT INTO fr_customer(id,company_id,owner_user_id,name,phone,source,status) " +
                        "VALUES(?,?,?,'基准客户',?,'其他','REGISTERED')",
                id, finance.orgId(), sales.userId(), "18" + Long.toString(id).substring(9));
        return id;
    }

    private long signedStage(long customer, long amountCents) {
        long requirement = IdWorker.getId();
        jdbc.update("INSERT INTO fr_sale_requirement(id,company_id,customer_id,author_user_id,version,note) " +
                        "VALUES(?,?,?,?,1,'抵扣基准')",
                requirement, finance.orgId(), customer, sales.userId());
        currentPost.use(sales);
        try {
            var contract = contracts.create(sales,
                    new SaleContractService.ContractCommand(customer, amountCents, amountCents,
                            0, 0, LocalDate.now(), null, requirement), "allocation-baseline-create-" + IdWorker.getId());
            long revision = jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id=?", Long.class, contract.getId());
            contracts.sign(sales, contract.getId(),
                    new SaleContractService.SignCommand(LocalDate.now(), 9001L), revision,
                    "allocation-baseline-sign-" + IdWorker.getId());
            return jdbc.queryForObject("SELECT id FROM fr_sale_payment_stage WHERE contract_id=? AND stage='SIGN_AFTER'",
                    Long.class, contract.getId());
        } finally {
            currentPost.clear();
        }
    }

    private Seed seedReceiptsAndRefunds(long customer, int size) {
        long base = IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,status,received_date,
                                           revision_version,registrar_user_id,customer_id)
                SELECT ?::bigint+n,?,'manual','前期定金',10000,'已登记',CURRENT_DATE-(n%30),1,?,
                       CASE WHEN n%100=0 THEN ? ELSE ?::bigint+n END
                FROM generate_series(1,?) n
                """, base, finance.orgId(), finance.userId(), customer, customer, size);
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,company_id,receipt_id,refund_direction,amount_cents,status,reason,operator_user_id,date)
                SELECT ?::bigint+?+n,?,?::bigint+n,'client',1000,'已核实','基准退款',?,CURRENT_DATE
                FROM generate_series(1,?) n
                """, base, size, finance.orgId(), base, finance.userId(), size);

        long replacedReceipt = base + 100;
        long replacedRefund = base + size + 100;
        long replacement = base + size * 2L + 1;
        jdbc.update("UPDATE fr_fin_refund SET amount_cents=9000,replaced_by_id=? WHERE id=?", replacement, replacedRefund);
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,company_id,receipt_id,refund_direction,amount_cents,status,reason,
                                          operator_user_id,date,replaces_id)
                VALUES(?,?,?,'client',1000,'已核实','更正后退款',?,CURRENT_DATE,?)
                """, replacement, finance.orgId(), replacedReceipt, finance.userId(), replacedRefund);

        long deletedReceipt = base + 200;
        jdbc.update("UPDATE fr_fin_refund SET amount_cents=10000,deleted=TRUE WHERE receipt_id=?", deletedReceipt);
        return new Seed(base + 300, replacedReceipt, deletedReceipt);
    }

    private long book(Long customer,Long project,Long commission) {
        long id=IdWorker.getId();
        jdbc.update("INSERT INTO fr_fin_book(id,company_id,name,customer_id,project_id,commission_id) VALUES(?,?,'前期账本',?,?,?)",
                id,finance.orgId(),customer,project,commission);
        return id;
    }

    private long receipt(Long book,Long project,Long customer) {
        long id=IdWorker.getId();
        jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,status,received_date,"+
                        "revision_version,registrar_user_id,book_id,project_id,customer_id) " +
                        "VALUES(?,?,'manual','前期定金',10000,'已登记',CURRENT_DATE,1,?,?,?,?)",
                id,finance.orgId(),finance.userId(),book,project,customer);
        return id;
    }

    private record Seed(long ordinaryCandidateId, long replacedRefundCandidateId, long deletedRefundCandidateId) {}
}
