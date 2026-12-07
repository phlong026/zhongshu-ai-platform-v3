package cn.iocoder.yudao.module.franchise.engineering;

import cn.iocoder.yudao.module.franchise.sales.CollectionDeclarationTodoProvider;
import cn.iocoder.yudao.module.franchise.sales.todo.SalesTodoProvider;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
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
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.stream.StreamSupport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@Import({SalesTodoProvider.class, CollectionDeclarationTodoProvider.class, TodoServiceImpl.class,
        PlatformTodoController.class})
class SalesTodayTodoPgIntegrationTest extends FranchisePgIntegrationTest {

    @Resource private JdbcTemplate jdbc;
    @Resource private PlatformTodoController controller;
    private final ObjectMapper json = new ObjectMapper();
    private final LocalDate today = LocalDate.now(ZoneId.of("Asia/Shanghai"));
    private MockMvc http;
    private PostSnapshot sales;

    @BeforeEach
    void store() {
        var store = fixture.store();
        sales = fixture.post(store.orgId(), "sales", store.salesTeamA());
        http = MockMvcBuilders.standaloneSetup(controller).build();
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

    private long contract(PostSnapshot post, String status, LocalDate signedDate) {
        long customer = IdWorker.getId();
        jdbc.update("""
                INSERT INTO fr_customer(id, company_id, owner_user_id, name, phone, source, status)
                VALUES (?, ?, ?, '合成回款夹具', '19000000000', '到店', 'REGISTERED')
                """, customer, post.orgId(), post.userId());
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
        currentPost.use(post);
        var response = http.perform(get("/platform/todos")).andExpect(status().isOk()).andReturn();
        var body = json.readTree(response.getResponse().getContentAsByteArray());
        assertThat(body.path("code").asInt()).isZero();
        assertThat(body.path("data").path("failedDomains")).isEmpty();
        return body.path("data");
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
