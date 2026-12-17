package cn.iocoder.yudao.module.franchise.engineering;

import cn.iocoder.yudao.framework.common.enums.UserTypeEnum;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.framework.web.core.handler.GlobalExceptionHandler;
import cn.iocoder.yudao.module.franchise.engineering.content.SalePaymentProjectDatesAdapter;
import cn.iocoder.yudao.module.franchise.sales.CollectionDeclarationTodoProvider;
import cn.iocoder.yudao.module.franchise.sales.SalesOrgScope;
import cn.iocoder.yudao.module.franchise.sales.todo.SalesTodoProvider;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.authz.RequestCurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import cn.iocoder.yudao.module.platform.workflow.TodoServiceImpl;
import cn.iocoder.yudao.module.platform.workflow.controller.admin.PlatformTodoController;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Locale;
import java.util.stream.StreamSupport;

import static cn.iocoder.yudao.module.platform.authz.enums.PlatformAuthzErrorCodes.POST_NOT_USABLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@Import({SalesTodoProvider.class, CollectionDeclarationTodoProvider.class, TodoServiceImpl.class,
        PlatformTodoController.class, SalePaymentProjectDatesAdapter.class, SalesOrgScope.class, EngineeringOrgScope.class})
class SalesTodayTodoPgIntegrationTest extends FranchisePgIntegrationTest {

    @Resource private JdbcTemplate jdbc;
    @Resource private PlatformTodoController controller;
    @Resource private StaffPostService staffPosts;
    private final ObjectMapper json = new ObjectMapper();
    private final LocalDate today = LocalDate.now(ZoneId.of("Asia/Shanghai"));
    private MockMvc http;
    private PostSnapshot sales;

    @BeforeEach
    void store() {
        var store = fixture.store();
        sales = fixture.post(store.orgId(), "sales", store.salesTeamA());
        ReflectionTestUtils.setField(controller, "currentPost", new RequestCurrentPost(staffPosts));
        http = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler("sales-todo-test", null)).build();
    }

    @Test
    void onlyTodayIsActionableOnASignedContractWithThreeDates() throws Exception {
        long contract = contract(sales, "WAIT_SIGN", today);
        long first = stage(contract, sales.orgId(), "STAGE_1", 1, "DATE", today, null, 10_000);
        long second = stage(contract, sales.orgId(), "STAGE_2", 2, "DATE", today.plusDays(30), null, 10_000);
        long third = stage(contract, sales.orgId(), "STAGE_3", 3, "DATE", today.plusDays(60), null, 10_000);
        jdbc.update("UPDATE fr_sale_contract SET status='SIGNED' WHERE id=?", contract);

        var signed = todos(sales);
        var signedKeys = paymentKeys(signed);
        jdbc.update("UPDATE fr_sale_contract SET status='WAIT_SIGN' WHERE id=?", contract);
        var unsigned = todos(sales);
        assertThat(paymentKeys(unsigned)).isEmpty();
        var agreementOrder = List.of(paymentKey(first), paymentKey(second), paymentKey(third));
        System.out.printf("GET /platform/todos SIGNED stageSequences=%s actionableCount=%s WAIT_SIGN stageCount=%d%n",
                signedKeys.stream().map(k -> agreementOrder.indexOf(k) + 1).sorted().toList(),
                signed.path("actionableCount"), paymentKeys(unsigned).size());
        assertThat(signedKeys).containsExactly(paymentKey(first));
    }

    @Test
    void picksBySequenceThenIdAndRereadsNetPaymentsAcrossContracts() throws Exception {
        long org = sales.orgId();
        long contract = contract(sales, "SIGNED", today);
        long laterSequence = stage(contract, org, "STAGE_3", 3, "DATE", today, null, 10_000);
        long first = stage(contract, org, "STAGE_1", 2, "DATE", today, null, 10_000);
        long second = stage(contract, org, "STAGE_2", 2, "DATE", today, null, 10_000);
        stage(contract, org, "BASE_DONE", 1, "DATE", today, null, 0);
        long otherContract = contract(sales, "SIGNED", today);
        long other = stage(otherContract, org, "STAGE_1", 2, "DATE", today, null, 10_000);
        stage(otherContract, org, "STAGE_2", 1, "DATE", today.minusDays(1), null, 10_000);
        stage(otherContract, org, "STAGE_3", 3, "MANUAL", null, null, 10_000);

        assertThat(paymentKeys(todos(sales))).containsExactlyInAnyOrder(paymentKey(first), paymentKey(other));
        postReceipt(contract, first, 4_000);
        jdbc.update("UPDATE fr_sale_payment_stage SET status='OPEN' WHERE id=?", first);
        var partial = todos(sales);
        assertThat(paymentKeys(partial)).containsExactlyInAnyOrder(paymentKey(first), paymentKey(other));
        assertThat(amount(partial, first)).isEqualTo(6_000);
        long finalReceipt = postReceipt(contract, first, 6_000);
        // Simulate a historical status that is still OPEN. Net full payment already hides this stage.
        var settled = todos(sales);
        assertThat(paymentKeys(settled)).containsExactlyInAnyOrder(paymentKey(second), paymentKey(other));
        assertThat(paymentKeys(settled)).doesNotContain(paymentKey(laterSequence));
        jdbc.update("UPDATE fr_sale_payment_stage SET status='SETTLED' WHERE id=?", first);
        jdbc.update("""
                INSERT INTO fr_fin_refund(id, receipt_id, company_id, amount_cents, reason, operator_user_id, date)
                VALUES (?, ?, ?, 2500, '合成退款夹具', ?, ?)
                """, IdWorker.getId(), finalReceipt, org, sales.userId(), today);
        var refunded = todos(sales);
        assertThat(paymentKeys(refunded)).containsExactlyInAnyOrder(paymentKey(first), paymentKey(other));
        assertThat(amount(refunded, first)).isEqualTo(2_500);
        System.out.printf("WORKBENCH_PARTIAL %s%nWORKBENCH_NEXT %s%n", partial, settled);
    }

    @Test
    void resolvesOnSignAndManualDatesWithoutInventingMissingFacts() throws Exception {
        long org = sales.orgId();
        long signed = contract(sales, "SIGNED", today);
        long signing = stage(signed, org, "STAGE_1", 1, "ON_SIGN", today.plusDays(30), null, 10_000);
        long unsignedDate = contract(sales, "SIGNED", null);
        stage(unsignedDate, org, "STAGE_1", 1, "ON_SIGN", today, null, 10_000);
        long backdated = contract(sales, "SIGNED", today.minusDays(1));
        stage(backdated, org, "STAGE_1", 1, "ON_SIGN", today, null, 10_000);
        long manuallyDated = contract(sales, "SIGNED", today);
        long manual = stage(manuallyDated, org, "STAGE_1", 1, "MANUAL", today, null, 10_000);
        long beforeStart = contract(sales, "SIGNED", today);
        stage(beforeStart, org, "STAGE_1", 1, "BEFORE_START", today, null, 10_000);
        stage(beforeStart, org, "STAGE_2", 2, "NODE_COMPLETED", today, 1, 10_000);

        assertThat(paymentKeys(todos(sales))).containsExactlyInAnyOrder(paymentKey(signing), paymentKey(manual));
    }

    @Test
    void usesCompletedEngineeringDatesAndThePlannedStartForCustomTerms() throws Exception {
        long org = sales.orgId();
        long contract = contract(sales, "SIGNED", today.minusDays(1));
        long beforeStart = stage(contract, org, "STAGE_1", 1, "BEFORE_START", null, null, 10_000);
        long milestone = stage(contract, org, "STAGE_2", 2, "NODE_COMPLETED", null, 1, 10_000);
        long finish = stage(contract, org, "STAGE_3", 3, "ON_FINISH", null, null, 10_000);
        long project = project(contract);
        node(project, 0, "START", today, today, "PENDING", null);
        long base = node(project, 1, null, today, today, "PENDING", null);
        long cap = node(project, 2, "TOPPING", today, today, "PENDING", null);

        assertThat(paymentKeys(todos(sales))).containsExactly(paymentKey(beforeStart));
        postReceipt(contract, beforeStart, 10_000);
        assertThat(paymentKeys(todos(sales))).isEmpty();
        jdbc.update("UPDATE fr_eng_plan_node SET status='DONE' WHERE id=?", base);
        assertThat(paymentKeys(todos(sales))).isEmpty();
        complete(base, today);
        assertThat(paymentKeys(todos(sales))).containsExactly(paymentKey(milestone));
        postReceipt(contract, milestone, 10_000);
        assertThat(paymentKeys(todos(sales))).isEmpty();
        jdbc.update("UPDATE fr_eng_plan_node SET status='DONE', completed_at=? WHERE project_id=? AND milestone='START'",
                today.minusDays(1), project);
        complete(cap, today);
        assertThat(paymentKeys(todos(sales))).containsExactly(paymentKey(finish));
    }

    @Test
    void completedWorkAndAnUnlinkedOrUnprovenDeliveryDoNotTriggerATailTodo() throws Exception {
        long org = sales.orgId();
        long contract = contract(sales, "SIGNED", today.minusDays(5));
        long tail = stage(contract, org, "STAGE_1", 1, "ON_FINISH", null, null, 10_000);
        long project = project(contract);
        long closure = IdWorker.getId();
        jdbc.update("UPDATE fr_sale_payment_stage SET after_delivery=true WHERE id=?", tail);
        jdbc.update("UPDATE fr_eng_project SET payment_plan_version=1,actual_start_at=? WHERE id=?", today.minusDays(3), project);
        node(project, 1, "TOPPING", today, today, "DONE", today);

        // Completion on this same business day used to make this tail clickable in the sales workbench.
        assertThat(paymentKeys(todos(sales))).isEmpty();
        jdbc.update("""
                INSERT INTO fr_eng_closure (id,company_id,project_id,delivered_at,recipient,file_asset_id)
                VALUES (?,?,?,?,'合成签收人',901)
                """, closure, org, project, today);
        assertThat(paymentKeys(todos(sales))).isEmpty(); // A legacy row without its recorder is not proof.
        jdbc.update("UPDATE fr_eng_closure SET delivered_by=? WHERE id=?", sales.userId(), closure);
        assertThat(paymentKeys(todos(sales))).containsExactly(paymentKey(tail));

        long another = project(contract);
        assertThat(paymentKeys(todos(sales))).isEmpty(); // Whole-store ambiguity, not selected by engineer or title.
        jdbc.update("DELETE FROM fr_eng_project WHERE id=?", another);
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?", project);
        assertThat(paymentKeys(todos(sales))).isEmpty(); // The legacy customer fallback cannot prove this tail.
    }

    @Test
    void legacyMilestonesUseRecordedCompletionAndTheUnlinkedHandoverFallbackRequiresOneProject() throws Exception {
        long org = sales.orgId();
        long contract = contract(sales, "SIGNED", today.minusDays(1));
        long first = stage(contract, org, "SIGN_AFTER", 1, "BEFORE_START", null, null, 10_000);
        long foundation = stage(contract, org, "BASE_DONE", 2, "LEGACY_BASE_DONE", null, null, 10_000);
        long topping = stage(contract, org, "CAP_DONE", 3, "LEGACY_TOPPING", null, null, 10_000);
        jdbc.update("UPDATE fr_sale_contract SET payment_plan_mode='LEGACY' WHERE id=?", contract);
        snapshotOriginalPlan(contract);
        long project = project(contract);
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?", project);
        long start = node(project, 0, "START", today, today, "PENDING", null);
        long base = node(project, 1, null, today.minusDays(1), today.minusDays(1), "DONE", null);
        long cap = node(project, 2, "TOPPING", today, today, "PENDING", null);
        assertThat(paymentKeys(todos(sales))).isEmpty();
        complete(start, today.minusDays(1));
        complete(base, today);
        assertThat(paymentKeys(todos(sales))).containsExactly(paymentKey(foundation)).doesNotContain(paymentKey(first));
        postReceipt(contract, foundation, 10_000);
        assertThat(paymentKeys(todos(sales))).isEmpty();
        complete(cap, today);
        assertThat(paymentKeys(todos(sales))).containsExactly(paymentKey(topping));
        long otherProject = project(contract);
        jdbc.update("UPDATE fr_eng_project SET sale_contract_id=NULL WHERE id=?", otherProject);
        assertThat(paymentKeys(todos(sales))).isEmpty();
    }

    @Test
    void legacyStageKeyWithoutCompletePlanHistoryDoesNotInferASigningDate() throws Exception {
        long org = sales.orgId();
        long contract = contract(sales, "SIGNED", today);
        long first = stage(contract, org, "SIGN_AFTER", 1, "BEFORE_START", null, null, 10_000);
        jdbc.update("UPDATE fr_sale_contract SET payment_plan_mode='LEGACY' WHERE id=?", contract);
        assertThat(paymentKeys(todos(sales))).isEmpty();
        snapshotOriginalPlan(contract);
        assertThat(paymentKeys(todos(sales))).containsExactly(paymentKey(first));
        jdbc.update("UPDATE fr_sale_contract SET payment_plan_mode='CUSTOM', payment_plan_version=2 WHERE id=?", contract);
        jdbc.update("UPDATE fr_sale_payment_stage SET plan_version=2 WHERE id=?", first);
        assertThat(paymentKeys(todos(sales))).isEmpty();
    }

    @Test
    void preservesCompanyAndActivePostScopeAndFinanceVerification() throws Exception {
        long org = sales.orgId();
        long contract = contract(sales, "SIGNED", today);
        long first = stage(contract, org, "STAGE_1", 1, "DATE", today, null, 10_000);
        var anotherStore = fixture.store();
        var otherSales = fixture.postFor(sales.userId(), anotherStore.orgId(), "sales", anotherStore.salesTeamA());
        var finance = fixture.postFor(sales.userId(), org, "finance", null);
        var engineer = fixture.post(org, "engineer", null);
        long declaration = IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_sale_collection_declaration
                    (id, company_id, stage_id, amount_cents, method, received_date, applicant_user_id)
                VALUES (?, ?, ?, 4000, 'cash', ?, ?)
                """, declaration, org, first, today, sales.userId());

        assertThat(paymentKeys(todos(sales))).containsExactly(paymentKey(first));
        assertThat(paymentKeys(todos(otherSales))).isEmpty();
        assertThat(paymentKeys(todos(engineer))).isEmpty();
        var verification = todos(finance);
        assertThat(paymentKeys(verification)).isEmpty();
        assertThat(verification.path("items")).singleElement().satisfies(row -> {
            assertThat(row.path("key").asText()).isEqualTo("fr-sale-finance:" + declaration);
            assertThat(row.path("actionable").asBoolean()).isTrue();
        });
        staffPosts.revokePost(sales.postId(), sales.userId());
        assertThat(todoResponse(sales).path("code").asInt()).isEqualTo(POST_NOT_USABLE.getCode());
    }

    private long contract(PostSnapshot post, String status, LocalDate signedDate) {
        long customer = IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_customer(id, company_id, owner_user_id, name, phone, source, status)
                VALUES (?, ?, ?, '合成回款夹具', ?, '到店', 'REGISTERED')
                """, customer, post.orgId(), post.userId(), String.format(Locale.ROOT, "190%08d", customer % 100_000_000));
        long contract = IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_sale_contract(id, company_id, customer_id, total_cents, first_cents,
                                             signed_date, status, author_user_id, payment_plan_mode)
                VALUES (?, ?, ?, 30000, 10000, ?, ?, ?, 'CUSTOM')
                """, contract, post.orgId(), customer, signedDate, status, post.userId());
        return contract;
    }

    private long stage(long contract, long org, String key, int sequence, String trigger, LocalDate due,
                       Integer node, long amount) {
        long id = IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_sale_payment_stage(id, company_id, customer_id, contract_id, stage, sequence,
                                                  trigger_type, due_date, trigger_node_index, amount_cents)
                SELECT ?, ?, customer_id, id, ?, ?, ?, ?, ?, ? FROM fr_sale_contract WHERE id=?
                """, id, org, key, sequence, trigger, due, node, amount, contract);
        return id;
    }

    private JsonNode todos(PostSnapshot post) throws Exception {
        var body = todoResponse(post);
        assertThat(body.path("code").asInt()).isZero();
        assertThat(body.path("data").path("failedDomains")).isEmpty();
        return body.path("data");
    }

    private JsonNode todoResponse(PostSnapshot post) throws Exception {
        currentPost.use(post);
        var user = new LoginUser().setId(post.userId()).setUserType(UserTypeEnum.ADMIN.getValue());
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(user, null, List.of()));
        try {
            var response = http.perform(get("/platform/todos").header(CurrentPost.HEADER, post.postId()))
                    .andExpect(status().isOk()).andReturn();
            return json.readTree(response.getResponse().getContentAsByteArray());
        } finally {
            SecurityContextHolder.clearContext();
            currentPost.clear();
        }
    }

    private long project(long contract) {
        long id = IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_eng_project(id, company_id, customer_id, sale_contract_id, source_type,
                                           manager_user_id, name, author_user_id)
                SELECT ?, company_id, customer_id, id, 'HANDOVER', author_user_id, ?, author_user_id
                FROM fr_sale_contract WHERE id=?
                """, id, "合成工程" + id, contract);
        return id;
    }

    private void snapshotOriginalPlan(long contract) {
        jdbc.update("""
                INSERT INTO fr_sale_payment_plan_version(contract_id, company_id, version, contract_revision,
                                                         total_cents, stages, reason, actor_user_id)
                SELECT c.id, c.company_id, 1, c.revision, c.total_cents,
                       (SELECT jsonb_agg(to_jsonb(s)) FROM fr_sale_payment_stage s
                        WHERE s.contract_id=c.id AND s.company_id=c.company_id),
                       '合成历史快照', c.author_user_id
                FROM fr_sale_contract c WHERE c.id=?
                """, contract);
    }

    private long node(long project, int index, String milestone, LocalDate start, LocalDate end, String status,
                      LocalDate completion) {
        long id = IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id, company_id, project_id, node_index, name, milestone, start_date,
                                             end_date, status, completed_at)
                VALUES (?, ?, ?, ?, '合成节点', ?, ?, ?, ?, ?)
                """, id, sales.orgId(), project, index, milestone, start, end, status, completion);
        return id;
    }

    private void complete(long node, LocalDate completed) {
        jdbc.update("UPDATE fr_eng_plan_node SET status='DONE', completed_at=? WHERE id=?", completed, node);
    }

    private long postReceipt(long contract, long stage, long amount) {
        long receipt = IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_fin_receipt(id, company_id, customer_id, source_type, name, amount_cents,
                                           received_date, registrar_user_id)
                SELECT ?, company_id, customer_id, 'business', '合成到账夹具', ?, ?, author_user_id
                FROM fr_sale_contract WHERE id=?
                """, receipt, amount, today, contract);
        jdbc.update("""
                INSERT INTO fr_sale_stage_receipt(id, company_id, contract_id, stage_id, receipt_id, amount_cents)
                VALUES (?, ?, ?, ?, ?, ?)
                """, IdWorker.getId(), sales.orgId(), contract, stage, receipt, amount);
        return receipt;
    }

    private static long amount(JsonNode data, long stageId) {
        return StreamSupport.stream(data.path("items").spliterator(), false)
                .filter(row -> paymentKey(stageId).equals(row.path("key").asText()))
                .findFirst().orElseThrow().path("amountCents").asLong();
    }

    private static List<String> paymentKeys(JsonNode data) {
        return StreamSupport.stream(data.path("items").spliterator(), false)
                .filter(row -> row.path("key").asText().startsWith("fr-sale:stage-pending:"))
                .peek(row -> assertThat(row.path("actionable").asBoolean()).isTrue())
                .map(row -> row.path("key").asText()).toList();
    }

    private static String paymentKey(long id) {
        return "fr-sale:stage-pending:" + id;
    }
}
