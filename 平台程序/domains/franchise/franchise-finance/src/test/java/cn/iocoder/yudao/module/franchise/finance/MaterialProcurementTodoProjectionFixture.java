package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.finance.todo.MaterialProcurementTodoProvider;
import cn.iocoder.yudao.module.franchise.finance.todo.WorkbenchTodoProvider;
import cn.iocoder.yudao.module.franchise.test.FakeSystemDirectory;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Real-PG procurement facts used by the FinWorkbenchIntegrationTest CI gate. */
final class MaterialProcurementTodoProjectionFixture {
    // Snowflake-form IDs deliberately exceed the safe JavaScript integer range.
    private static final long ORG = 100, OTHER = 200;
    private static final long PROJECT = 9_101_000_000_000_000_001L;
    private static final long PLAN = PROJECT + 1, MATERIAL = PROJECT + 2, SUPPLY = PROJECT + 3;
    private static final long PAYABLE = PROJECT + 4, CANCEL = PROJECT + 5, REVIEW = PROJECT + 6;
    private final PostSnapshot finance = new PostSnapshot(1, 2, ORG, "store", "finance", null, false, Set.of());

    private final JdbcTemplate jdbc;
    private final MaterialProcurementTodoProvider procurement;
    private final WorkbenchTodoProvider workbench;

    private final FinWorkbenchService desk;

    MaterialProcurementTodoProjectionFixture(JdbcTemplate jdbc, FinWorkbenchService desk) {
        this.desk = desk;
        this.jdbc = jdbc;
        this.procurement = new MaterialProcurementTodoProvider(jdbc, FakeSystemDirectory.INSTANCE);

        // Finance module does not own these engineering tables. The transaction-local tables mirror its read contract.
        jdbc.execute("CREATE TEMP TABLE fr_eng_project(id bigint PRIMARY KEY, company_id bigint, name text, status text)");
        jdbc.execute("""
            CREATE TEMP TABLE fr_eng_material(id bigint PRIMARY KEY, company_id bigint, project_id bigint,
                material_plan_id bigint, name text, quantity numeric, status text)
            """);
        jdbc.execute("""
            CREATE TEMP TABLE fr_eng_supply(id bigint PRIMARY KEY, company_id bigint, project_id bigint,
                material_id bigint, payable_id bigint, supplier varchar(100), payer text, status text, quantity numeric,
                update_time timestamptz DEFAULT now())
            """);
        jdbc.execute("""
            CREATE TEMP TABLE fr_eng_material_movement(id bigint PRIMARY KEY,company_id bigint,project_id bigint,
                material_id bigint,kind text,settlement_status text)
            """);
        // 池化连接上已有的查询可能仍指向同名常规表，建好临时表后重新解析。
        jdbc.execute("DISCARD PLANS");
        jdbc.update("INSERT INTO fr_eng_project VALUES (?,?,'南山项目','IN_PROGRESS')", PROJECT, ORG);
        jdbc.update("INSERT INTO fr_eng_material VALUES (?,?,?,?,'水泥',1000,'SUBMITTED')", MATERIAL, ORG, PROJECT, PLAN);
        jdbc.update("""
            INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,supplier,payer,status,quantity)
            VALUES (?,?,?,?,'供应商','STORE','PENDING_TERMS',1000)
            """, SUPPLY, ORG, PROJECT, MATERIAL);

        // This provider test concerns the SQL payment projection, not unrelated reimbursements.
        var financeService = mock(FinWorkbenchService.class);
        when(financeService.reimbursements(ORG)).thenReturn(List.of());
        workbench = new WorkbenchTodoProvider(financeService, jdbc);
    }

    void firstSubmissionAndRequoteReplacePayableUntilTermsConfirmed() {
        var key = "fr-fin-material:terms:" + SUPPLY;
        var originalPath = "/pages/build/record/index?view=material&id=" + PROJECT + "&planId=" + PLAN
                + "&homeSupply=" + SUPPLY + "&materialId=" + MATERIAL;
        assertOnlyReview(key, "待确认采购金额", originalPath);
        assertThat(workbench.list(finance)).isEmpty();
        assertThat(procurement.list(new PostSnapshot(2, 2, OTHER, "store", "finance", null, false, Set.of()))).isEmpty();
        assertThat(procurement.list(new PostSnapshot(3, 2, ORG, "store", "engineer", null, false, Set.of()))).isEmpty();
        assertThat(procurement.list(new PostSnapshot(4, 2, ORG, "headquarters", "finance", null, false, Set.of()))).isEmpty();

        payable(2_500_000);
        assertThat(procurement.list(finance)).isEmpty();
        assertOrdinaryBalance(2_500_000);

        jdbc.update("UPDATE fr_eng_material SET quantity=1200 WHERE id=?", MATERIAL);
        jdbc.update("UPDATE fr_eng_supply SET quantity=1200,status='PENDING_TERMS' WHERE id=?", SUPPLY);
        assertOnlyReview(key, "待重新确认采购金额", originalPath);
        assertThat(workbench.list(finance)).isEmpty();
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable WHERE id=?", Long.class, PAYABLE))
                .isEqualTo(2_500_000L);

        jdbc.update("UPDATE fr_eng_supply SET status='READY_FINANCE' WHERE id=?", SUPPLY);
        jdbc.update("UPDATE fr_fin_payable SET total_cents=3000000 WHERE id=?", PAYABLE);
        assertThat(procurement.list(finance)).isEmpty();
        assertOrdinaryBalance(3_000_000);
        jdbc.update("INSERT INTO fr_eng_material_movement VALUES (?,?,?,?,'RETURN','PENDING_SETTLE')",
                PROJECT + 7, ORG, PROJECT, MATERIAL);
        assertThat(desk.desk(finance).payables()).isEmpty();
    }

    void cancellationIsNotOrdinaryPaymentUntilExactEventReviewed() {
        payable(2_500_000);
        jdbc.update("UPDATE fr_eng_material SET quantity=0,status='CANCELLED' WHERE id=?", MATERIAL);
        jdbc.update("UPDATE fr_eng_supply SET quantity=0,status='CANCELLED' WHERE id=?", SUPPLY);
        event(CANCEL, ORG, "fr-eng-project", PROJECT, "eng-material-adjust", 1,
                "{\"materialId\":\"" + MATERIAL + "\",\"quantity\":\"0.000\"}");
        event(REVIEW + 1, OTHER, "fin-material-review", CANCEL, "fin-payable-material-review", 2, "{}");

        var path = "/pages/admin/finance-desk/index?view=flows&tab=payables&homePayable=" + PAYABLE
                + "&projectId=" + PROJECT + "&materialReviewId=" + CANCEL;
        String key = "fr-fin-material:cancel:" + PAYABLE + ":" + CANCEL;
        assertOnlyReview(key, "材料已取消，原应付待核实", path);
        assertThat(desk.desk(finance).payables()).isEmpty();
        assertThat(workbench.list(finance)).isEmpty();
        assertThat(procurement.list(finance)).extracting(TodoItem::key).containsExactly(key);

        // Review of this event is the only fact that returns an outstanding balance to the payment queue.
        event(REVIEW, ORG, "fin-material-review", CANCEL, "fin-payable-material-review", 1, "{}");
        jdbc.update("UPDATE fr_fin_payable SET total_cents=1800000 WHERE id=?", PAYABLE);
        assertThat(procurement.list(finance)).isEmpty();
        assertOrdinaryBalance(1_800_000);

        // Finance confirms no remaining debt: there is neither a zero-amount payment nor a revived review.
        jdbc.update("UPDATE fr_fin_payable SET total_cents=0,status='已结清' WHERE id=?", PAYABLE);
        assertThat(procurement.list(finance)).isEmpty();
        assertThat(workbench.list(finance)).isEmpty();
    }

    private void assertOnlyReview(String key, String status, String path) {
        assertThat(procurement.list(finance)).singleElement().satisfies(todo -> {
            assertThat(todo.key()).isEqualTo(key);
            assertThat(todo.status()).isEqualTo(status);
            assertThat(todo.appPath()).isEqualTo(path);
            assertThat(todo.actionable()).isTrue();
            assertThat(todo.amountCents()).isNull();
            assertThat(todo.since()).isNotNull();
        });
    }

    private void assertOrdinaryBalance(long expected) {
        assertThat(desk.desk(finance).payables()).singleElement().satisfies(row ->
            assertThat(row).containsEntry("id", Long.toString(PAYABLE)).containsEntry("remainingCents", expected));
        assertThat(workbench.list(finance)).singleElement().satisfies(todo -> {
            assertThat(todo.key()).isEqualTo("fr-fin-workbench:payable:" + PAYABLE);
            assertThat(todo.amountCents()).isEqualTo(expected);
        });
    }

    private void payable(long cents) {
        jdbc.update("""
            INSERT INTO fr_fin_payable (id,company_id,project_id,stage,total_cents,recipient,status)
            VALUES (?,?,?,'engineering',?,'供应商','进行中')
            """, PAYABLE, ORG, PROJECT, cents);
        jdbc.update("UPDATE fr_eng_supply SET payable_id=?,status='READY_FINANCE' WHERE id=?", PAYABLE, SUPPLY);
    }

    private void event(long id, long org, String type, long aggregate, String command, long revision, String payload) {
        jdbc.update("""
            INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,revision,command,org_id,
                actor_user_id,payload,payload_hash)
            VALUES (?,'franchise',?,?,?,?,?,1,?,repeat('0',64))
            """, id, type, aggregate, revision, command, org, payload);
    }
}
