package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.PreparedStatementSetter;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static cn.iocoder.yudao.module.franchise.org.FranchiseRoles.FINANCE_LEAD;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** 财务流水分页必须与小程序现有 journey 口径一致。 */
@Import(FinFlowReadService.class)
class FinFlowReadServiceIntegrationTest extends FranchisePgIntegrationTest {

    @Resource private FinFlowReadService flows;
    @Resource private JdbcTemplate jdbc;

    private final List<Long> companies = new ArrayList<>();
    private PostSnapshot lead;
    private long company;
    private long base;
    private LocalDate day;

    @BeforeEach
    void prepare() {
        company = fixture.store().orgId();
        companies.add(company);
        lead = fixture.post(company, FINANCE_LEAD, null);
        base = IdWorker.getId();
        day = LocalDate.now().minusDays(1);
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS fr_eng_project(
                  id bigint PRIMARY KEY, company_id bigint NOT NULL, name text, status text,
                  source_commission_id bigint, sale_contract_id bigint, customer_id bigint)
                """);
        jdbc.execute("ALTER TABLE fr_eng_project ADD COLUMN IF NOT EXISTS customer_id bigint");
        FinExpenseSourceFixture.install(jdbc);
    }

    @AfterEach
    void clean() {
        for (Long org : companies) {
            jdbc.update("DELETE FROM fr_fin_refund WHERE company_id=?", org);
            jdbc.update("DELETE FROM fr_fin_fund_movement WHERE company_id=?", org);
            jdbc.update("DELETE FROM fr_fin_payment WHERE company_id=?", org);
            jdbc.update("DELETE FROM fr_fin_payable WHERE company_id=?", org);
            jdbc.update("DELETE FROM fr_fin_receipt WHERE company_id=?", org);
            jdbc.update("DELETE FROM fr_eng_project WHERE company_id=?", org);
            jdbc.update("DELETE FROM fr_eng_material WHERE company_id=?", org);
        }
    }

    @Test
    void observesBothWritersEvenIfTheOlderTransactionCommitsLast() throws Exception {
        seedReceipt(company, base, null, "先写", 1000, day, "manual", "first", "客户", "W1");
        seedReceipt(company, base + 1, null, "后写", 2000, day, "manual", "second", "客户", "W2");
        var before = flows.summary(lead, null);
        var searches = new ArrayList<String>();
        var service = countSearches(searches);
        var tx = readTransaction();
        java.util.function.Supplier<List<String>> revised = () -> keys(tx.execute(t ->
                service.page(lead, null, "改", "all", null, null, 1, 20, null)).list());
        assertThat(revised.get()).isEmpty();
        try (var first = jdbc.getDataSource().getConnection();
             var second = jdbc.getDataSource().getConnection()) {
            first.setAutoCommit(false);
            second.setAutoCommit(false);
            String sql = "UPDATE fr_fin_receipt SET name=name || '改',amount_cents=amount_cents+100 WHERE id=?";
            try (var a = first.prepareStatement(sql); var b = second.prepareStatement(sql)) {
                a.setQueryTimeout(5);
                b.setQueryTimeout(5);
                a.setLong(1, base);
                b.setLong(1, base + 1);
                assertThat(a.executeUpdate()).isOne();
                assertThat(b.executeUpdate()).isOne();
                assertThat(flows.summary(lead, null)).isEqualTo(before);
                second.commit();
                var intermediate = flows.summary(lead, null);
                assertThat(intermediate.incomingCents()).isEqualTo(3100);
                assertThat(revised.get()).containsExactly("r-" + (base + 1));
                first.commit();
                assertThat(revised.get()).containsExactlyInAnyOrder("r-" + base, "r-" + (base + 1));
                assertThat(searches).containsExactly("全量", "全量", "全量");
                assertThatThrownBy(() -> flows.page(lead, null, null, "all", null, null, 2, 1, intermediate.revision()))
                        .isInstanceOfSatisfying(ServiceException.class, e -> assertThat(e.getCode()).isEqualTo(409));
            }
        }
        assertThat(flows.summary(lead, null).incomingCents()).isEqualTo(3200);
        assertThat(flows.summary(lead, null)).isEqualTo(new FinFlowReadService(jdbc).summary(lead, null));
    }

    @Test
    void fixedSnapshotWritersCanCollectOldMarkersEvenAfterConcurrentCleanup() throws Exception {
        seedReceipt(company, base, null, "甲", 1000, day, "manual", "first", "客户", "X1");
        seedReceipt(company, base + 1, null, "乙", 2000, day, "manual", "other", "客户", "X2");
        try (var first = jdbc.getDataSource().getConnection()) {
            first.setTransactionIsolation(java.sql.Connection.TRANSACTION_REPEATABLE_READ);
            first.setAutoCommit(false);
            try (var sql = first.prepareStatement("UPDATE fr_fin_receipt SET name='迟交' WHERE id=?")) {
                sql.setQueryTimeout(5);
                try (var snapshot = first.createStatement()) {
                    snapshot.setQueryTimeout(5);
                    snapshot.executeQuery("SELECT 1").close();
                }
                jdbc.update("UPDATE fr_fin_receipt SET name='早交' WHERE id=?", base + 1);
                sql.setLong(1, base);
                assertThat(sql.executeUpdate()).isOne();
                first.commit();
            }
        }
        assertThat(flows.page(lead, null, "交", "all", null, null, 1, 20, null).total()).isEqualTo(2);
        var tx = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        for (int i = 0; i < 20; i++) {
            tx.executeWithoutResult(status -> jdbc.update(
                    "UPDATE fr_fin_receipt SET amount_cents=amount_cents+1 WHERE id=?", base));
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_flow_version WHERE company_id=?",
                Long.class, company)).isOne();
        assertThat(flows.summary(lead, null).incomingCents()).isEqualTo(3020);
    }

    @Test
    void onlyOneStableCorrectionCanDeclareItsPredecessor() {
        seedReceipt(company, base, null, "甲", 1000, day, "manual", "first", "客户", "D1");
        seedReceipt(company, base + 1, null, "乙", 2000, day, "manual", "other", "客户", "D2");
        var previous = jdbc.queryForObject(
                "SELECT writer::text FROM fr_fin_flow_version WHERE company_id=?", String.class, company);
        jdbc.update("UPDATE fr_fin_receipt SET name='更正' WHERE id=?", base);
        String delta = "SELECT delta FROM fr_fin_flow_version WHERE company_id=?";
        assertThat(jdbc.queryForObject(delta, String.class, company)).isEqualTo(previous + ":receipt:" + base);

        var tx = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
        tx.executeWithoutResult(status -> {
            jdbc.update("UPDATE fr_fin_receipt SET name='再次更正' WHERE id=?", base);
            assertThat(jdbc.queryForObject(delta, String.class, company)).isNotNull();
            jdbc.update("DELETE FROM fr_fin_receipt WHERE id=?", base + 1);
            assertThat(jdbc.queryForObject(delta, String.class, company)).isNull();
            status.setRollbackOnly();
        });
        assertThat(jdbc.queryForObject(delta, String.class, company)).isEqualTo(previous + ":receipt:" + base);
        tx.executeWithoutResult(status -> {
            String rename = "UPDATE fr_fin_receipt SET name='多次更正' WHERE id=?";
            String marker = "SELECT ctid::text FROM fr_fin_flow_version WHERE company_id=?";
            jdbc.update(rename, base);
            jdbc.update(rename, base + 1);
            assertThat(jdbc.queryForObject(delta, String.class, company)).isNull();
            String tuple = jdbc.queryForObject(marker, String.class, company);
            jdbc.update(rename, base);
            assertThat(jdbc.queryForObject(marker, String.class, company)).isEqualTo(tuple);
            status.setRollbackOnly();
        });
        jdbc.update("UPDATE fr_fin_receipt SET name='批量' WHERE company_id=?", company);
        assertThat(jdbc.queryForObject(delta, String.class, company)).isNull();
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", day.minusMonths(1), base);
        assertThat(jdbc.queryForList(delta, String.class, company)).containsExactly(null, null);
    }

    @Test
    void oneTransactionMarksEachTouchedCompanyAndMonthOnce() {
        var tx = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
        tx.executeWithoutResult(status -> {
            seedReceipt(company, base, null, "待核", 1000, null, "manual", "dated", "客户", "D1");
            jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", day, base);
            jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", day.minusMonths(1), base);
            jdbc.update("DELETE FROM fr_fin_receipt WHERE id=?", base);
            assertThat(jdbc.queryForList("""
                    SELECT bucket FROM fr_fin_flow_version
                    WHERE company_id=? AND writer=pg_current_xact_id()
                    """, String.class, company)).containsExactlyInAnyOrder(
                    "undated", day.toString().substring(0, 7), day.minusMonths(1).toString().substring(0, 7));
            status.setRollbackOnly();
        });
        assertThat(jdbc.queryForList("SELECT bucket FROM fr_fin_flow_version WHERE company_id=?",
                String.class, company)).isEmpty();
    }

    @Test
    void reusesOnlyUnchangedCompanyDataAndInvalidatesBothSidesOfAMove() {
        long other = fixture.store().orgId();
        companies.add(other);
        var empty = flows.summary(lead, null);
        seedReceipt(other, base, null, "异店", 1000, day, "manual", "other", "客户", "O1");
        assertThat(flows.summary(lead, null)).isSameAs(empty);
        jdbc.update("UPDATE fr_fin_receipt SET company_id=? WHERE id=?", company, base);
        var received = flows.summary(lead, null);
        assertThat(received.incomingCents()).isEqualTo(1000);
        jdbc.update("UPDATE fr_fin_receipt SET name=name WHERE id=?", base);
        assertThat(flows.summary(lead, null).revision()).isNotEqualTo(received.revision());
        jdbc.update("UPDATE fr_fin_receipt SET company_id=? WHERE id=?", other, base);
        assertThat(flows.summary(lead, null)).isEqualTo(empty);
    }

    @Test
    void fallsBackWhileTrackingIsDisabledAndDiscardsThePreDisableCache() {
        seedReceipt(company, base, null, "收款", 1000, day, "manual", "safety", "客户", "F1");
        var original = flows.summary(lead, null);
        jdbc.execute("ALTER TABLE fr_fin_receipt DISABLE TRIGGER fr_flow_update");
        try {
            jdbc.update("UPDATE fr_fin_receipt SET amount_cents=1200 WHERE id=?", base);
            assertThat(flows.summary(lead, null).incomingCents()).isEqualTo(1200);
        } finally {
            jdbc.execute("ALTER TABLE fr_fin_receipt ENABLE TRIGGER fr_flow_update");
        }
        assertThat(flows.summary(lead, null).revision()).isNotEqualTo(original.revision());
        assertThat(flows.summary(lead, null)).isEqualTo(new FinFlowReadService(jdbc).summary(lead, null));
    }

    @Test
    void reusesIndependentMonthsButTracksRefundOriginsAcrossMonthsAndMissingDates() {
        String month = day.toString().substring(0, 7);
        LocalDate prior = day.minusMonths(1);
        seedReceipt(company, base, null, "前月原单", 3000, prior, "manual", "prior", "客户", "M1");
        var empty = flows.summary(lead, month);
        jdbc.update("UPDATE fr_fin_receipt SET name='独立更名' WHERE id=?", base);
        assertThat(flows.summary(lead, month)).isSameAs(empty);
        seedRefund(company, base + 1, base, null, 200, day, "client", "COMPANY", "本月退回");
        assertThat(flows.page(lead, month, "独立更名", "all", null, null, 1, 1, null).total()).isOne();
        jdbc.update("UPDATE fr_fin_receipt SET name='跨月更正',received_date=NULL WHERE id=?", base);
        assertThat(flows.page(lead, month, "跨月更正", "all", null, null, 1, 1, null).total()).isOne();
        var undated = flows.summary(lead, month);
        jdbc.update("UPDATE fr_fin_receipt SET name='补录前' WHERE id=?", base);
        assertThat(flows.summary(lead, month).revision()).isNotEqualTo(undated.revision());
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", day, base);
        assertThat(flows.summary(lead, month).incomingCents()).isEqualTo(3000);
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", prior, base);
        assertThat(flows.summary(lead, month).incomingCents()).isZero();

        long payable = seedPayable(company, base + 2, null, "工程款", "原收款人", "manual", "previous");
        seedPayment(company, base + 3, payable, 4000, prior.minusMonths(1), "COMPANY", "M2");
        seedRefund(company, base + 4, null, base + 3, 300, day, "expense", "COMPANY", "供应商退回");
        var previous = flows.summary(lead, month);
        jdbc.update("UPDATE fr_fin_payment SET transaction_no='M3' WHERE id=?", base + 3);
        assertThat(flows.summary(lead, month).revision()).isNotEqualTo(previous.revision());
        assertThat(flows.summary(lead, month)).isEqualTo(new FinFlowReadService(jdbc).summary(lead, month));
    }

    @Test
    void missingOriginMayBeAddedInAnyMonth() {
        String month = day.toString().substring(0, 7);
        seedRefund(company, base + 1, base, null, 200, day, "client", "COMPANY", "待补原单");
        var summary = flows.summary(lead, month);
        seedReceipt(company, base, null, "补录原单", 3000, day.minusMonths(3), "manual", "late", "客户", "M4");
        assertThat(flows.summary(lead, month).revision()).isNotEqualTo(summary.revision());
        assertThat(flows.page(lead, month, "补录原单", "all", null, null, 1, 5, null).total()).isOne();
        jdbc.update("DELETE FROM fr_fin_receipt WHERE id=?", base);
        assertThat(flows.summary(lead, month)).isEqualTo(summary);
    }

    @Test
    void keepsJourneySortSearchAmountDirectionAndUndatedRules() {
        long sameId = base + 30;
        long project = base + 60;
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES(?,?, '松柏项目','ACTIVE')", project, company);
        seedReceipt(company, sameId, null, "同日收款", 10_000, day, "manual", "receipt-same", "张三", "62220001");
        long payable = seedPayable(company, sameId, null, "engineering", "供应商", "manual", "payable-same");
        seedPayment(company, sameId, payable, 4_000, day, "COMPANY", "62220002");
        seedRefund(company, sameId, sameId, null, 1_500, day, "client", "COMPANY", "同日退款");
        seedReceipt(company, base + 40, project, "较新收款", 2_000, day.plusDays(1), "manual", "newer", "李四", "NEW-REF%_");
        seedReceipt(company, base + 50, null, "日期待核", 3_000, null, "manual", "undated", "王五", "NO-DATE");

        var all = flows.page(lead, null, null, "all", null, null, 1, 20, null);
        assertThat(keys(all.list())).containsExactly(
                "r-" + (base + 40), "r-" + sameId, "p-" + sameId, "f-" + sameId, "r-" + (base + 50));
        assertThat(all.total()).isEqualTo(5);
        assertThat(row(all, "p-" + sameId)).containsEntry("sign", "−").containsEntry("amountCents", 4_000L)
                .containsEntry("name", "材料采购").containsEntry("payableId", String.valueOf(sameId));
        assertThat(row(all, "f-" + sameId)).containsEntry("type", "REFUND").containsEntry("sign", "−")
                .containsEntry("name", "客户退款 · 同日收款");

        var month = flows.page(lead, day.toString().substring(0, 7), null, "all", null, null, 1, 20, null);
        assertThat(keys(month.list())).doesNotContain("r-" + (base + 50));
        String period = day.toString().substring(0, 7);
        jdbc.update("UPDATE fr_fin_receipt SET name='未定日期的更正' WHERE id=?", base + 50);
        assertThat(flows.summary(lead, period).revision()).isEqualTo(month.revision());
        seedRefund(company, base + 55, sameId, null, 100, day.minusMonths(1), "client", "COMPANY", "跨月退款");
        assertThat(flows.summary(lead, period).revision()).isNotEqualTo(month.revision());
        assertThat(flows.page(lead, null, "new-ref", "all", null, null, 1, 20, null).list())
                .extracting(row -> row.get("key")).containsExactly("r-" + (base + 40));
        assertThat(flows.page(lead, null, "%_", "all", null, null, 1, 20, null).list())
                .extracting(row -> row.get("key")).containsExactly("r-" + (base + 40));
        assertThat(flows.page(lead, null, "松柏项目", "all", null, null, 1, 20, null).list())
                .extracting(row -> row.get("key")).containsExactly("r-" + (base + 40));
        assertThat(flows.page(lead, null, "供应商", "out", null, null, 1, 20, null).list())
                .extracting(row -> row.get("key")).containsExactly("p-" + sameId);
    }

    @Test
    void summaryUsesThePageRevisionAndExcludesTransfersAndEmployeeFunding() {
        long receipt = base + 1;
        seedReceipt(company, receipt, null, "门店收款", 10_000, day, "manual", "normal", "客户", "R-1");
        long payable = seedPayable(company, base + 2, null, "材料款", "供应商", "manual", "normal");
        long payment = base + 3;
        seedPayment(company, payment, payable, 4_000, day, "COMPANY", "P-1");
        seedRefund(company, base + 4, receipt, null, 1_500, day, "client", "COMPANY", "客户退款");
        seedRefund(company, base + 5, null, payment, 700, day, "expense", "COMPANY", "支出退回");

        long transferReceipt = base + 6;
        seedReceipt(company, transferReceipt, null, "资金归集收款", 9_000, day, "manual", "fund-movement:transfer", "公司", "T-IN");
        jdbc.update("UPDATE fr_fin_receipt SET category='账户互转' WHERE id=?", transferReceipt);
        long transferPayable = seedPayable(company, base + 7, null, "资金归集付款", "公司", "manual", "fund-movement:transfer");
        jdbc.update("UPDATE fr_fin_payable SET category='账户互转' WHERE id=?", transferPayable);
        seedPayment(company, base + 8, transferPayable, 9_000, day, "COMPANY", "T-OUT");
        jdbc.update("""
                INSERT INTO fr_fin_fund_movement(id,company_id,kind,business_date,amount_cents,counterparty,
                  receipt_id,payment_id,operator_user_id)
                VALUES(?,?,'TRANSFER',?,9000,'公司',?,?,?)
                """, base + 80, company, day, transferReceipt, base + 8, lead.userId());

        long employeePayable = seedPayable(company, base + 9, null, "员工垫付", "员工", "manual", "employee");
        long employeePayment = base + 10;
        seedPayment(company, employeePayment, employeePayable, 3_000, day, "EMPLOYEE", "E-OUT");
        seedRefund(company, base + 11, null, employeePayment, 300, day, "expense", "EMPLOYEE", "退回员工");

        String month = day.toString().substring(0, 7);
        var page = flows.page(lead, month, null, "all", null, null, 1, 20, null);
        var summary = flows.summary(lead, month);
        assertThat(summary.revision()).isEqualTo(page.revision());
        assertThat(summary.incomingCents()).isEqualTo(10_700);
        assertThat(summary.outgoingCents()).isEqualTo(5_500);
        assertThat(summary.netCents()).isEqualTo(5_200);
        assertThat(keys(page.list())).contains("r-" + transferReceipt, "p-" + (base + 8))
                .doesNotContain("p-" + employeePayment, "f-" + (base + 11));
        assertThat(row(page, "p-" + (base + 8))).containsEntry("internalTransfer", true);
        assertThat(row(page, "r-" + receipt)).containsEntry("refundableCents", 8_500L)
                .containsEntry("canRevise", true);
        assertThat(row(page, "p-" + payment)).containsEntry("canVoid", true);
        assertThat(row(page, "f-" + (base + 4))).containsEntry("canCorrect", true);
    }

    @Test
    void rejectsAChangedSecondPageAndNeverLeaksAnotherStore() {
        seedReceipt(company, base + 1, null, "本店一", 1_000, day, "manual", "local-1", "客户", "L-1");
        seedReceipt(company, base + 2, null, "本店二", 2_000, day.minusDays(1), "manual", "local-2", "客户", "L-2");
        long foreignCompany = fixture.store().orgId();
        companies.add(foreignCompany);
        seedReceipt(foreignCompany, base + 3, null, "外店流水", 99_000, day.plusDays(1), "manual", "foreign", "外店", "X-1");

        var first = flows.page(lead, null, null, "all", null, null, 1, 1, null);
        assertThat(first.total()).isEqualTo(2);
        assertThat(keys(first.list())).doesNotContain("r-" + (base + 3));

        jdbc.update("INSERT INTO fr_eng_material(id,company_id,name) VALUES(?,?,'尚未产生流水')", base + 4, company);
        assertThat(flows.summary(lead, null).revision()).isEqualTo(first.revision());
        jdbc.update("UPDATE fr_fin_receipt SET amount_cents=amount_cents+1,revision_version=revision_version+1 WHERE id=?", base + 2);
        assertThatThrownBy(() -> flows.page(lead, null, null, "all", null, null, 2, 1, first.revision()))
                .isInstanceOfSatisfying(ServiceException.class, error -> assertThat(error.getCode()).isEqualTo(409));
    }

    @Test
    void locatesAnOffPageMessageTargetByKindAndId() {
        for (int i = 1; i <= 25; i++) {
            seedReceipt(company, base + i, null, "流水" + i, 1_000 + i, day.minusDays(i), "manual", "bulk-" + i, "客户", "B-" + i);
        }
        long target = base + 25;
        var first = flows.page(lead, null, null, "all", null, null, 1, 20, null);
        assertThat(keys(first.list())).doesNotContain("r-" + target);
        var byWord = flows.page(lead, null, "流水25", "all", null, null, 1, 1, null);
        assertThat(keys(byWord.list())).containsExactly("r-" + target);
        assertThat(byWord.total()).isEqualTo(1);
        var next = flows.page(lead, null, "流水", "in", null, null, 2, 20, first.revision());
        assertThat(next.total()).isEqualTo(25);
        assertThat(next.list()).hasSize(5);
        assertThat(keys(next.list())).endsWith("r-" + target);
        assertThat(flows.page(lead, null, null, "all", null, null, 3, 20, first.revision()).list()).isEmpty();
        assertThatThrownBy(() -> flows.page(lead, null, null, "all", null, null, 1, 101, null))
                .isInstanceOf(ServiceException.class);

        var exact = flows.page(lead, day.toString().substring(0, 7), "永远匹配不到", "out", "receipt", target, 1, 20, null);
        assertThat(exact.total()).isEqualTo(1);
        assertThat(keys(exact.list())).containsExactly("r-" + target);

        long foreignCompany = fixture.store().orgId();
        companies.add(foreignCompany);
        long foreign = base + 100;
        seedReceipt(foreignCompany, foreign, null, "外店原单", 8_800, day, "manual", "foreign-exact", "外店", "F-1");
        assertThat(flows.page(lead, null, null, "all", "receipt", foreign, 1, 20, null).list()).isEmpty();
    }

    @Test
    void monthlyRevisionCountsEachOriginOnceIncludingOutsideAndHiddenRows() {
        String month = day.toString().substring(0, 7);
        seedReceipt(company, base, null, "当月", 5000, day, "manual", "r", "客户", "R1");
        seedReceipt(company, base + 1, null, "上月", 6000, day.minusMonths(1), "manual", "s", "客户", "R2");
        long payable = seedPayable(company, base, null, "运费", "供应商", "manual", "p");
        seedPayment(company, base, payable, 3000, day, "COMPANY", "P1");
        seedPayment(company, base + 1, payable, 4000, null, "COMPANY", "P2");
        seedRefund(company, base, base, null, 100, day, "client", "COMPANY", "本期退款");
        seedRefund(company, base + 1, base + 1, null, 100, day, "client", "COMPANY", "跨月一次");
        seedRefund(company, base + 2, base + 1, null, 100, day, "client", "COMPANY", "跨月二次");
        seedRefund(company, base + 3, null, base + 1, 100, day, "expense", "COMPANY", "无日期原单");
        seedRefund(company, base + 4, null, base, 100, day.minusMonths(1), "expense", "COMPANY", "历史退回");
        jdbc.update("UPDATE fr_fin_receipt SET deleted=true WHERE id=?", base + 1);

        // 该公司的全部行都属于这次依赖，独立枚举，不复用服务的筛选和去重逻辑。
        String expected = jdbc.queryForObject("""
                SELECT md5(count(*)::text||':'||bit_xor(hash_record_extended(v,0))::text) FROM (
                  SELECT tableoid,id,xmin FROM fr_fin_receipt WHERE company_id=?
                  UNION ALL SELECT tableoid,id,xmin FROM fr_fin_payment WHERE company_id=?
                  UNION ALL SELECT tableoid,id,xmin FROM fr_fin_refund WHERE company_id=?
                  UNION ALL SELECT tableoid,id,xmin FROM fr_fin_payable WHERE company_id=?
                ) v
                """, String.class, company, company, company, company);
        assertThat(flows.summary(lead, month)).isEqualTo(new FinFlowReadService.FlowSummary(5100, 3300, 1800, expected));
        assertThat(new FinFlowReadService(jdbc).page(lead, month, null, "all", null, null, 1, 10, expected).total())
                .isEqualTo(6);
    }

    @Test
    void revisionOnlyTracksThisStoreAndTheSelectedMonthRelations() {
        day = day.minusMonths(1).withDayOfMonth(15);
        String month = day.toString().substring(0, 7);
        long first = base + 1;
        long second = base + 2;
        seedReceipt(company, first, null, "本月一", 1_000, day, "manual", "local-1", "客户", "L-1");
        seedReceipt(company, second, null, "本月二", 2_000, day.minusDays(1), "manual", "local-2", "客户", "L-2");
        long outside = base + 3;
        seedReceipt(company, outside, null, "上月独立流水", 3_000, day.minusMonths(1), "manual", "old", "客户", "OLD");

        var initial = flows.page(lead, month, null, "all", null, null, 1, 1, null);
        long foreignCompany = fixture.store().orgId();
        companies.add(foreignCompany);
        seedReceipt(foreignCompany, base + 4, null, "外店写入", 9_000, day, "manual", "foreign", "外店", "F-1");
        jdbc.update("UPDATE fr_fin_receipt SET name='上月独立更正' WHERE id=?", outside);
        assertThat(flows.summary(lead, month).revision()).isEqualTo(initial.revision());

        seedRefund(company, base + 5, first, null, 100, day.minusMonths(1), "client", "COMPANY", "跨月退款");
        var related = flows.page(lead, month, null, "all", null, null, 1, 1, null);
        assertThat(related.revision()).isNotEqualTo(initial.revision());

        jdbc.update("UPDATE fr_fin_receipt SET deleted=true WHERE id=?", second);
        assertThatThrownBy(() -> flows.page(lead, month, null, "all", null, null, 2, 1, related.revision()))
                .isInstanceOfSatisfying(ServiceException.class, error -> assertThat(error.getCode()).isEqualTo(409));

        long refund = base + 6;
        seedRefund(company, refund, first, null, 200, day, "client", "COMPANY", "原退款");
        var beforeReplacement = flows.page(lead, month, null, "all", null, null, 1, 1, null);
        jdbc.update("UPDATE fr_fin_refund SET replaced_by_id=? WHERE id=?", base + 7, refund);
        assertThatThrownBy(() -> flows.page(lead, month, null, "all", null, null, 2, 1, beforeReplacement.revision()))
                .isInstanceOfSatisfying(ServiceException.class, error -> assertThat(error.getCode()).isEqualTo(409));
    }

    @Test
    void searchStripsFullWidthPaddingButKeepsSpacesInsideTheName() {
        seedReceipt(company, base + 1, null, "首款", 500, day, "manual", "first", "青山\u3000门店", "A-1");
        seedReceipt(company, base + 2, null, "尾款", 800, day, "manual", "second", "青山门店", "A-2");

        String pasted = " \u3000青山\u3000门店\u3000 ";
        for (var service : List.of(flows, new FinFlowReadService(jdbc))) {
            assertThat(keys(service.page(lead, null, pasted, "in", null, null, 1, 20, null).list()))
                    .containsExactly("r-" + (base + 1));
            assertThat(keys(service.page(lead, null, " 青山门店 ", "in", null, null, 1, 20, null).list()))
                    .containsExactly("r-" + (base + 2));
        }
    }

    @Test
    void searchKeepsJoinedFieldsLiteralCharactersStablePagesAndRoleFlags() {
        long project = base + 10;
        long sameId = base + 20;
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES(?,?, 'MiX%_松柏项目','ACTIVE')", project, company);
        seedReceipt(company, sameId, project, "跨字段收款", 10_000, day, "manual", "same", "客户甲", "CASE-%_");
        long payable = seedPayable(company, sameId, project, "engineering", "MiX%_供应商", "manual", "same");
        seedPayment(company, sameId, payable, 4_000, day, "COMPANY", "CASE-%_");
        seedRefund(company, sameId, sameId, null, 1_000, day, "client", "COMPANY", "客户退款");
        seedReceipt(company, base + 30, null, "MiX%_无日期", 500, null, "manual", "undated", "客户乙", "CASE-%_2");

        assertThat(keys(flows.page(lead, null, "跨字段收款 mix%_松柏项目", "all", null, null, 1, 20, null).list()))
                .containsExactly("r-" + sameId, "f-" + sameId);
        var first = flows.page(lead, null, "CASE-%_", "all", null, null, 1, 2, null);
        var second = flows.page(lead, null, "case-%_", "all", null, null, 2, 2, first.revision());
        assertThat(keys(first.list())).containsExactly("r-" + sameId, "p-" + sameId);
        assertThat(keys(second.list())).containsExactly("r-" + (base + 30));
        assertThat(first.total()).isEqualTo(3);
        assertThat(second.total()).isEqualTo(3);
        assertThat(keys(flows.page(lead, null, "%_", "out", null, null, 1, 20, null).list()))
                .containsExactly("p-" + sameId, "f-" + sameId);

        PostSnapshot finance = fixture.post(company, "finance", null);
        var leadPage = flows.page(lead, null, null, "all", null, null, 1, 20, null);
        var financePage = flows.page(finance, null, null, "all", null, null, 1, 20, null);
        assertThat(row(leadPage, "r-" + sameId)).containsEntry("canRevise", true);
        assertThat(row(financePage, "r-" + sameId)).containsEntry("canRevise", true);
        assertThat(row(leadPage, "p-" + sameId)).containsEntry("canVoid", true);
        assertThat(row(financePage, "p-" + sameId)).containsEntry("canVoid", false);
        assertThat(row(leadPage, "f-" + sameId)).containsEntry("canCorrect", true);
        assertThat(row(financePage, "f-" + sameId)).containsEntry("canCorrect", false);
    }

    @Test
    void committedRevisionIsRepeatableAndUncommittedOrRolledBackCorrectionsStayInvisible() throws Exception {
        day = day.minusMonths(1).withDayOfMonth(15);
        String month = day.toString().substring(0, 7);
        long first = base + 1;
        seedReceipt(company, first, null, "并发更正", 10_000, day, "manual", "concurrent", "客户", "C-1");
        seedReceipt(company, base + 2, null, "续页", 1_000, day.minusDays(1), "manual", "next", "客户", "C-2");
        var page = flows.page(lead, month, null, "all", null, null, 1, 1, null);
        var stable = flows.summary(lead, month);
        assertThat(flows.summary(lead, month)).isEqualTo(stable);

        try (var writer = jdbc.getDataSource().getConnection()) {
            writer.setAutoCommit(false);
            try (var update = writer.prepareStatement(
                    "UPDATE fr_fin_receipt SET amount_cents=12000,revision_version=revision_version+1 WHERE id=?")) {
                update.setLong(1, first);
                assertThat(update.executeUpdate()).isEqualTo(1);
            }
            assertThat(flows.summary(lead, month)).isEqualTo(stable);
            writer.commit();
        }

        var committed = flows.summary(lead, month);
        assertThat(committed.incomingCents()).isEqualTo(13_000);
        assertThat(committed.revision()).isNotEqualTo(stable.revision());
        assertThatThrownBy(() -> flows.page(lead, month, null, "all", null, null, 2, 1, page.revision()))
                .isInstanceOfSatisfying(ServiceException.class, error -> assertThat(error.getCode()).isEqualTo(409));

        assertThatThrownBy(() -> {
            try (var writer = jdbc.getDataSource().getConnection()) {
                writer.setAutoCommit(false);
                try {
                    try (var update = writer.prepareStatement(
                            "UPDATE fr_fin_receipt SET amount_cents=15000,revision_version=revision_version+1 WHERE id=?")) {
                        update.setLong(1, first);
                        assertThat(update.executeUpdate()).isEqualTo(1);
                    }
                    throw new IllegalStateException("模拟更正失败");
                } catch (RuntimeException error) {
                    writer.rollback();
                    throw error;
                }
            }
        }).isInstanceOf(IllegalStateException.class).hasMessage("模拟更正失败");
        assertThat(flows.summary(lead, month)).isEqualTo(committed);
    }

    @Test
    void existingPageAndSummaryDoNotWaitForFirstSearch() throws Exception {
        seedReceipt(company, base, null, "并行读取", 800, day, "manual", "parallel", "客户", "R-1");
        var searching = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        // 暂停首次搜索的数据库读取，让另一个事务在同一快照取已就绪的汇总和普通页。
        var source = jdbc.getDataSource();
        var service = new FinFlowReadService(new JdbcTemplate(source) {
            @Override
            public <T> T query(String sql, PreparedStatementSetter setter, ResultSetExtractor<T> reader) {
                if (sql.contains("lower(concat_ws(")) {
                    searching.countDown();
                    try {
                        if (!resume.await(10, TimeUnit.SECONDS)) throw new AssertionError("搜索未恢复");
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new AssertionError(e);
                    }
                }
                return super.query(sql, setter, reader);
            }
        });
        var tx = new TransactionTemplate(new DataSourceTransactionManager(source));
        tx.setReadOnly(true);
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        var page = tx.execute(t -> service.page(lead, null, null, "all", null, null, 1, 20, null));
        var workers = Executors.newFixedThreadPool(2);
        try {
            var search = workers.submit(() -> tx.execute(t ->
                    service.page(lead, null, "并行", "all", null, null, 1, 20, page.revision())));
            assertThat(searching.await(5, TimeUnit.SECONDS)).isTrue();
            var read = workers.submit(() -> tx.execute(t -> {
                assertThat(service.summary(lead, null).incomingCents()).isEqualTo(800);
                return service.page(lead, null, null, "all", null, null, 1, 20, page.revision());
            }));
            assertThat(read.get(3, TimeUnit.SECONDS)).isEqualTo(page);
            resume.countDown();
            assertThat(search.get(5, TimeUnit.SECONDS)).isEqualTo(page);
        } finally {
            resume.countDown();
            workers.shutdown();
            assertThat(workers.awaitTermination(10, TimeUnit.SECONDS)).isTrue();
        }
    }

    @Test
    void alternatingCompaniesReuseOnlyTheirOwnKeysWithinTheBound() {
        var posts = new ArrayList<PostSnapshot>();
        for (int i = 0; i < 5; i++) {
            long org = fixture.store().orgId();
            companies.add(org);
            posts.add(fixture.post(org, FINANCE_LEAD, null));
            seedReceipt(org, base + i, null, "公司" + i, 1000 + i, day, "manual", "r" + i, "客户", "X" + i);
        }
        var searches = new ArrayList<String>();
        var service = countSearches(searches);
        var tx = readTransaction();
        java.util.function.IntConsumer query = i -> {
            var page = tx.execute(t -> service.page(posts.get(i), null, "公司", "all", null, null, 1, 20, null));
            assertThat(keys(page.list())).containsExactly("r-" + (base + i));
        };
        for (int i : new int[]{0, 1, 2, 3, 0, 1, 2, 3}) query.accept(i);
        assertThat(searches).hasSize(4);
        query.accept(4);
        query.accept(0);
        assertThat(searches).hasSize(6);
    }

    private FinFlowReadService countSearches(List<String> searches) {
        return new FinFlowReadService(new JdbcTemplate(jdbc.getDataSource()) {
            @Override
            public <T> T query(String sql, PreparedStatementSetter setter, ResultSetExtractor<T> reader) {
                if (sql.contains("lower(concat_ws(")) searches.add(sql.contains("flow_patch") ? "增量" : "全量");
                return super.query(sql, setter, reader);
            }
        });
    }

    private TransactionTemplate readTransaction() {
        var tx = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
        tx.setReadOnly(true);
        tx.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        return tx;
    }

    @Test
    void reusesDependenciesOnlyForProvenStableChangesAndKeepsExactTotals() {
        String month = day.toString().substring(0, 7);
        seedReceipt(company, base, null, "本月", 5000, day, "manual", "r", "客户", "R1");
        seedReceipt(company, base + 1, null, "上月", 6000, day.minusMonths(1), "manual", "s", "客户", "R2");
        long payable = seedPayable(company, base, null, "费用", "供应商", "manual", "p");
        seedPayment(company, base, payable, 3000, day, "COMPANY", "P1");
        seedRefund(company, base, base, null, 200, day, "client", "COMPANY", "本月退款");
        seedRefund(company, base + 1, base + 1, null, 100, day, "client", "COMPANY", "跨月退款");

        var scans = new ArrayList<String>();
        var tracked = new FinFlowReadService(new JdbcTemplate(jdbc.getDataSource()) {
            @Override
            public <T> List<T> queryForList(String sql, Class<T> type, Object... args) {
                if (sql.contains("FROM fr_fin_refund")) scans.add("依赖");
                return super.queryForList(sql, type, args);
            }

            @Override
            public Map<String, Object> queryForMap(String sql, Object... args) {
                scans.add(sql.contains("flow_delta") ? "局部" : "完整");
                return super.queryForMap(sql, args);
            }
        });
        var direct = new FinFlowReadService(jdbc);
        var tx = readTransaction();
        Runnable check = () -> {
            var expected = direct.summary(lead, month);
            var actual = tx.execute(t -> tracked.summary(lead, month));
            assertThat(actual).isEqualTo(expected);
        };
        check.run();
        jdbc.update("UPDATE fr_fin_receipt SET amount_cents=5300 WHERE id=?", base);
        check.run();
        jdbc.update("UPDATE fr_fin_receipt SET category='账户互转',source_ref='fund-movement:1' WHERE id=?", base);
        check.run();
        jdbc.update("UPDATE fr_fin_receipt SET source_ref='r' WHERE id=?", base);
        check.run();
        jdbc.update("UPDATE fr_fin_receipt SET name='历史更正' WHERE id=?", base + 1);
        check.run();
        long other = seedPayable(company, base + 1, null, "运费", "供应商", "manual", "other");
        check.run();
        jdbc.update("UPDATE fr_fin_payment SET payable_id=?,amount_cents=4500 WHERE id=?", other, base);
        check.run();
        jdbc.update("UPDATE fr_fin_receipt SET received_date=? WHERE id=?", day.minusMonths(2), base + 1);
        check.run();
        jdbc.update("UPDATE fr_fin_receipt SET name='移动后' WHERE id=?", base + 1);
        check.run();
        assertThat(scans).containsExactly("依赖", "完整", "局部", "局部", "局部", "完整",
                "依赖", "完整", "完整", "依赖", "完整", "完整");
    }

    @Test
    void consecutiveCorrectionsKeepExactAmountsVersionsAndSearchAcrossSummaryOnlyReads() {
        String month = day.toString().substring(0, 7);
        seedReceipt(company, base, null, "收款甲", 5000, day, "manual", "r", "客户", "R1");
        seedReceipt(company, base + 1, null, "收款乙", 6000, day, "manual", "s", "客户", "R2");
        seedRefund(company, base, base, null, 300, day, "client", "COMPANY", "退款");
        var direct = new FinFlowReadService(jdbc);
        var tx = readTransaction();
        var scans = new ArrayList<String>();
        var tracked = new FinFlowReadService(new JdbcTemplate(jdbc.getDataSource()) {
            @Override
            public Map<String, Object> queryForMap(String sql, Object... args) {
                if (sql.contains("flow_delta")) {
                    assertThat(sql).contains("id=?").doesNotContain("bit_xor(", "sum(received)");
                }
                scans.add(sql.contains("flow_delta") ? "更正" : "完整");
                return super.queryForMap(sql, args);
            }
        });
        var before = tx.execute(t -> tracked.page(lead, month, null, "all", null, null, 1, 20, null));
        for (long id : new long[]{base, base + 1, base}) {
            jdbc.update("""
                    UPDATE fr_fin_receipt SET amount_cents=amount_cents+37, name=name||'%_',
                      category='账户互转', source_ref=CASE WHEN source_ref='fund-movement:1' THEN 'r'
                        ELSE 'fund-movement:1' END WHERE company_id=? AND id=?
                    """, company, id);
            var expected = direct.summary(lead, month);
            var summary = tx.execute(t -> tracked.summary(lead, month));
            assertThat(summary).isEqualTo(expected);
        }
        assertThatThrownBy(() -> tx.execute(t -> tracked.page(lead, month, null, "all", null, null,
                2, 20, before.revision()))).isInstanceOf(ServiceException.class).hasMessageContaining("流水已变化");
        var expected = direct.page(lead, month, "%_", "all", null, null, 1, 20, null);
        var actual = tx.execute(t -> tracked.page(lead, month, "%_", "all", null, null, 1, 20, null));
        assertThat(actual).isEqualTo(expected);
        assertThat(actual.total()).isEqualTo(3);
        assertThat(scans).containsExactly("完整", "更正", "更正", "更正");
    }

    @Test
    void revisitingAnOlderSnapshotCannotReuseNewerReceiptContributions() {
        String month = day.toString().substring(0, 7);
        seedReceipt(company, base, null, "甲", 1000, day, "manual", "a", "甲", "A");
        seedReceipt(company, base + 1, null, "乙", 2000, day, "manual", "b", "乙", "B");
        var service = new FinFlowReadService(jdbc);
        var direct = new FinFlowReadService(jdbc);
        var tx = readTransaction();
        Runnable correct = () -> {
            for (long id : new long[]{base, base + 1}) {
                jdbc.update("UPDATE fr_fin_receipt SET amount_cents=amount_cents+70 WHERE id=?", id);
                var current = tx.execute(t -> service.summary(lead, month));
                assertThat(current).isEqualTo(direct.summary(lead, month));
            }
        };
        tx.executeWithoutResult(t -> {
            var old = service.summary(lead, month);
            CompletableFuture.runAsync(correct).orTimeout(15, TimeUnit.SECONDS).join();
            assertThat(service.summary(lead, month)).isEqualTo(old);
        });
        correct.run();
    }

    @Test
    void aProvenSingleEditPatchesOnlyItsOriginalAndRefunds() {
        String month = day.toString().substring(0, 7);
        seedReceipt(company, base, null, "旧名称", 5000, day.minusMonths(1), "manual", "r", "客户", "R1");
        long payable = seedPayable(company, base, null, "运费", "供应商", "manual", "p");
        seedPayment(company, base, payable, 3000, day, "COMPANY", "P1");
        seedRefund(company, base, base, null, 100, day, "client", "COMPANY", "退款");
        seedRefund(company, base + 1, null, base, 200, day, "expense", "COMPANY", "退回");

        var searches = new ArrayList<String>();
        var service = countSearches(searches);
        var tx = readTransaction();
        var direct = new FinFlowReadService(jdbc);
        java.util.function.Consumer<String> check = word -> {
            var expected = direct.page(lead, month, word, "all", null, null, 1, 20, null);
            var actual = tx.execute(t -> service.page(lead, month, word, "all", null, null, 1, 20, null));
            assertThat(actual).isEqualTo(expected);
        };
        check.accept("旧名称");
        jdbc.update("UPDATE fr_fin_receipt SET name='新名称%_' WHERE id=?", base);
        check.accept("旧名称");
        check.accept("新名称%_");
        jdbc.update("UPDATE fr_fin_payment SET transaction_no='MIX-2' WHERE id=?", base);
        check.accept("mix-2");
        check.accept("退回");
        assertThat(searches).containsExactly("全量", "增量", "增量");

        // 跳过一代时，即使当前只剩最后一条更正，也不能把中间的改名漏掉。
        jdbc.update("UPDATE fr_fin_receipt SET name='中间更正' WHERE id=?", base);
        jdbc.update("UPDATE fr_fin_receipt SET counterparty='末次更正' WHERE id=?", base);
        check.accept("中间更正");
        check.accept("末次更正");
        jdbc.update("UPDATE fr_fin_payment SET pay_date=? WHERE id=?", day.minusMonths(1), base);
        check.accept("mix-2");
        check.accept("退回");
        assertThat(searches).endsWith("全量", "全量");
    }

    @Test
    void indexedSearchAndSingleStatementAgreeAfterRenamesAndNewRefunds() {
        long project = base + 1;
        long receipt = base + 2;
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES(?,?,'旧工程','ACTIVE')", project, company);
        seedReceipt(company, receipt, project, "客户尾款", 12_000, day, "manual", "r", "张三", "I%_3");
        var before = flows.page(lead, null, "旧工程", "all", null, null, 1, 20, null);
        assertThat(keys(before.list())).containsExactly("r-" + receipt);

        jdbc.update("UPDATE fr_eng_project SET name='松柏MiX' WHERE id=?", project);
        assertThatThrownBy(() -> flows.page(lead, null, "旧工程", "all", null, null, 2, 1, before.revision()))
                .isInstanceOfSatisfying(ServiceException.class, error -> assertThat(error.getCode()).isEqualTo(409));
        assertThat(flows.page(lead, null, "旧工程", "all", null, null, 1, 20, null).total()).isZero();
        seedRefund(company, base + 3, receipt, null, 100, day, "client", "COMPANY", "更正后退款");

        // 不经过事务代理时必须回退到单语句查询。两条路径的所有返回字段都应一致。
        var direct = new FinFlowReadService(jdbc);
        for (String word : List.of("", "尾款 松柏mix", "张三 i%_", "不存在", "客户退款")) {
            for (String direction : List.of("all", "out", "in")) {
                var expected = direct.page(lead, null, word, direction, null, null, 1, 100, null);
                assertThat(flows.page(lead, null, word, direction, null, null, 1, 100, null)).isEqualTo(expected);
            }
        }
        assertThat(flows.summary(lead, null)).isEqualTo(direct.summary(lead, null));
    }

    private long seedPayable(long org, long id, Long projectId, String stage, String recipient,
                             String sourceType, String sourceRef) {
        jdbc.update("""
                INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient,status,source_type,source_ref,category)
                VALUES(?,?,?,?,?,?, '进行中',?,?, '其他费用')
                """, id, org, projectId, stage, 100_000, recipient, sourceType, sourceRef);
        return id;
    }

    private void seedReceipt(long org, long id, Long projectId, String name, long cents, LocalDate date,
                             String sourceType, String sourceRef, String counterparty, String transactionNo) {
        jdbc.update("""
                INSERT INTO fr_fin_receipt(id,company_id,project_id,category,counterparty,source_type,source_ref,name,
                  amount_cents,status,received_date,registrar_user_id,method,transaction_no,revision_version)
                VALUES(?,?,?,'其他收款',?,?,?,?,?,'已登记',?,?, 'bank',?,0)
                """, id, org, projectId, counterparty, sourceType, sourceRef, name, cents, date, lead.userId(), transactionNo);
    }

    private void seedPayment(long org, long id, long payableId, long cents, LocalDate date,
                             String fundingType, String transactionNo) {
        jdbc.update("""
                INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,status,pay_date,operator_user_id,
                  funding_type,transaction_no,account_name,payer_user_id,payer_name)
                VALUES(?,?,?,?,'已核实',?,?,?,?,'公司银行账户',?,'测试付款人')
                """, id, org, payableId, cents, date, lead.userId(), fundingType, transactionNo, lead.userId());
    }

    private void seedRefund(long org, long id, Long receiptId, Long paymentId, long cents, LocalDate date,
                            String direction, String fundingType, String reason) {
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,company_id,receipt_id,payment_id,amount_cents,status,reason,operator_user_id,
                  date,refund_direction,funding_type)
                VALUES(?,?,?,?,?,'已核实',?,?,?,?,?)
                """, id, org, receiptId, paymentId, cents, reason, lead.userId(), date, direction, fundingType);
    }

    private static List<String> keys(List<Map<String, Object>> rows) {
        return rows.stream().map(row -> String.valueOf(row.get("key"))).toList();
    }

    private static Map<String, Object> row(FinFlowReadService.FlowPage page, String key) {
        return page.list().stream().filter(candidate -> key.equals(candidate.get("key"))).findFirst().orElseThrow();
    }
}
