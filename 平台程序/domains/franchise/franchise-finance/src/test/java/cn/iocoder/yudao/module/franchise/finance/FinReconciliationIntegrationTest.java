package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.finance.dal.FinAbnormalFundDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinAbnormalFundMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptMapper;
import cn.iocoder.yudao.module.franchise.finance.todo.FinanceTodoProvider;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.test.FranchiseFixture;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.BANK_RECEIPT_NOT_PENDING;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.DESIGN_SOURCE_INVALID;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.ORG_MISMATCH;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.RECONCILIATION_MONTH_INVALID;
import static cn.iocoder.yudao.module.franchise.org.FranchiseRoles.FINANCE;
import static cn.iocoder.yudao.module.franchise.org.FranchiseRoles.FINANCE_LEAD;
import static cn.iocoder.yudao.module.franchise.org.FranchiseRoles.SALES;
import static cn.iocoder.yudao.module.franchise.test.FranchiseAssertions.assertError;
import static org.assertj.core.api.Assertions.assertThat;

/**
 * M08-T08 批次#34 对账视图（Testcontainers PG）：
 * 1. 四口径——毛额=Σ已登记收款（月内）；退款=Σ client 已核实未被替代（月内，expense 回流不计）；
 *    净额=毛−退；异常=已核待关联合计+笔数，其中日期待核子集单列（待归月不落月）。
 * 2. 月过滤边界：他月收款/退款不串月；日期待核（NULL）退款与异常不落任何月。
 * 3. 待办投影：已核待关联逐条 fr-fin:abnormal-link:*，route=对账视图页，作废后即消失；非 finance 岗不可见。
 */
@Import({FinReconciliationService.class, FinAbnormalFundService.class, FinanceTodoProvider.class,
        FinanceOrgScope.class, FinBankService.class, FinAttemptRecorder.class, FranchiseCommands.class, CommandLogImpl.class,
        FinReconciliationIntegrationTest.Config.class})
class FinReconciliationIntegrationTest extends FranchisePgIntegrationTest {

    @TestConfiguration
    static class Config {
        @Bean
        cn.iocoder.yudao.module.franchise.api.CommissionQueryPort commissionQueryPort() {
            return untouchedStub(cn.iocoder.yudao.module.franchise.api.CommissionQueryPort.class);
        }

        @Bean
        cn.iocoder.yudao.module.franchise.api.AssetAccessPort assetAccessPort() {
            return untouchedStub(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.class);
        }

        @Bean
        cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort storeServiceAccountPort() {
            return untouchedStub(cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort.class);
        }

        @SuppressWarnings("unchecked")
        private static <T> T untouchedStub(Class<T> type) {
            return (T) java.lang.reflect.Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[]{type},
                    (proxy, method, args) -> {
                        throw new UnsupportedOperationException("本测试不触达 " + type.getSimpleName() + "." + method.getName());
                    });
        }
    }

    private static final AtomicLong SEQ = new AtomicLong(9_300_000_000L + System.nanoTime() % 600_000_000L);

    @Resource
    private FinReconciliationService reconciliationService;
    @Resource
    private FinAbnormalFundService abnormalFundService;
    @Resource
    private FinanceTodoProvider todoProvider;
    @Resource
    private FinBankService bank;
    @Resource
    private FinReceiptMapper receiptMapper;
    @Resource
    private FinAbnormalFundMapper abnormalFundMapper;
    @Resource
    private JdbcTemplate jdbc;

    private FranchiseFixture.Store store;
    private PostSnapshot financeA;
    private PostSnapshot salesA;

    @BeforeEach
    void organization() {
        cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder.setTenantId(1L);
        store = fixture.store();
        jdbc.update("INSERT INTO system_dept(id,name,tenant_id,status,deleted) VALUES(?,'原单门店',1,0,0) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id",store.orgId());
        financeA = fixture.post(store.orgId(), FINANCE, null);
        salesA = fixture.post(store.orgId(), SALES, store.salesTeamA());
    }

    @org.junit.jupiter.api.AfterEach
    void clearTenant(){cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder.clear();}

    @Test
    void fourLedgersSplitGrossRefundNetAbnormal() {
        long companyId = store.orgId();
        newReceipt(1_000_000L, FinReceiptService.STATUS_REGISTERED, LocalDate.of(2026, 11, 2));
        newReceipt(500_000L, FinReceiptService.STATUS_REGISTERED, LocalDate.of(2026, 10, 28)); // 他月不串
        newReceipt(300_000L, FinReceiptService.STATUS_PENDING, LocalDate.of(2026, 11, 3)); // 待登记不计毛额
        newRefund(400_000L, "client", LocalDate.of(2026, 11, 4));
        newRefund(200_000L, "expense", LocalDate.of(2026, 11, 4)); // 支出回流不进收入对账
        newRefund(100_000L, "client", null); // 日期待核不落月

        var view = as(financeA, () -> reconciliationService.monthReconciliation(companyId, "2026-11"));
        assertThat(view.grossReceiptsCents()).as("毛额=月内已登记").isEqualTo(1_000_000L);
        assertThat(view.clientRefundsCents()).as("退款=月内 client 已核实").isEqualTo(400_000L);
        assertThat(view.netReceivedCents()).as("净额=毛−退").isEqualTo(600_000L);

        // 异常资金：一笔日期待核（待归月子集）、一笔已填日期——均不落月、全量单列
        as(financeA, () -> abnormalFundService.register(financeA, idem(),
                new FinAbnormalFundService.RegisterCommand("客户收款", 888_000L, "王某", null, null, null,
                        null, "bank", null, "原单缺失", null)));
        as(financeA, () -> abnormalFundService.register(financeA, idem(),
                new FinAbnormalFundService.RegisterCommand("客户收款", 600_000L, null, null, null, null,
                        LocalDate.of(2026, 11, 5), "bank", null, "超原单余额", null)));
        var withAbnormal = as(financeA, () -> reconciliationService.monthReconciliation(companyId, "2026-11"));
        assertThat(withAbnormal.abnormalPendingCents()).isEqualTo(1_488_000L);
        assertThat(withAbnormal.abnormalPendingCount()).isEqualTo(2);
        assertThat(withAbnormal.abnormalDatePendingCents()).as("待归月子集单列").isEqualTo(888_000L);
        assertThat(withAbnormal.abnormalDatePendingCount()).isEqualTo(1);
        // 异常不进毛额/净额（不凑平）
        assertThat(withAbnormal.grossReceiptsCents()).isEqualTo(1_000_000L);
        assertThat(withAbnormal.netReceivedCents()).isEqualTo(600_000L);
        var other = fixture.post(fixture.store().orgId(), FINANCE, null);
        assertThat(as(other, () -> reconciliationService.monthReconciliation(companyId, "2026-11")))
                .isEqualTo(new FinReconciliationService.MonthReconciliation("2026-11", 0, 0, 0, 0, 0, 0, 0));
    }

    @Test
    void reconciliationKeepsMonthBoundariesStoreAndTransferExclusions() {
        long company = store.orgId();
        LocalDate start = LocalDate.of(2026, 11, 1);
        long transfer = newReceipt(700, FinReceiptService.STATUS_REGISTERED, start);
        newReceipt(300, FinReceiptService.STATUS_REGISTERED, start.plusDays(29));
        newReceipt(200, FinReceiptService.STATUS_REGISTERED, start.plusMonths(1));
        long payment = newPaymentRow(700);
        jdbc.update("""
                INSERT INTO fr_fin_fund_movement(id,company_id,kind,business_date,amount_cents,counterparty,
                  receipt_id,payment_id,operator_user_id)
                VALUES(?,?,'TRANSFER',?,700,'公司',?,?,?)
                """, SEQ.incrementAndGet(), company, start, transfer, payment, financeA.userId());
        long replaced = newRefund(150, "client", start);
        long replacement = newRefund(100, "client", start);
        jdbc.update("UPDATE fr_fin_refund SET replaced_by_id=? WHERE id=?", replacement, replaced);
        newRefund(90, "client", start.plusMonths(1));

        assertThat(as(financeA, () -> reconciliationService.monthReconciliation(company, "2026-11")))
                .isEqualTo(new FinReconciliationService.MonthReconciliation("2026-11", 300, 100, 200, 0, 0, 0, 0));
        var empty = new FinReconciliationService.MonthReconciliation("2026-11", 0, 0, 0, 0, 0, 0, 0);
        assertThat(reconciliationService.monthReconciliation(company, "2026-11")).isEqualTo(empty);
        var other = fixture.post(fixture.store().orgId(), FINANCE, null);
        assertThat(as(other, () -> reconciliationService.monthReconciliation(company, "2026-11"))).isEqualTo(empty);
    }

    @Test
    void concurrentCommitBetweenGrossAndRefundDoesNotMixSnapshots() throws Exception {
        LocalDate date = LocalDate.of(2026, 11, 2);
        long receipt = newReceipt(1000, FinReceiptService.STATUS_REGISTERED, date);
        long refund = newRefund(300, "client", date);
        long company = store.orgId();
        var reader = Executors.newSingleThreadExecutor();
        try (var writer = jdbc.getDataSource().getConnection(); var sql = writer.createStatement()) {
            writer.setAutoCommit(false);
            sql.setQueryTimeout(5);
            // 仅锁住本测试库的退款表。等对账已读取毛额并在退款处排队时再提交两项更正。
            sql.execute("LOCK TABLE fr_fin_refund IN ACCESS EXCLUSIVE MODE");
            try (var gross = writer.prepareStatement("UPDATE fr_fin_receipt SET amount_cents=1500 WHERE id=?");
                 var returned = writer.prepareStatement("UPDATE fr_fin_refund SET amount_cents=400 WHERE id=?")) {
                gross.setQueryTimeout(5);
                returned.setQueryTimeout(5);
                gross.setLong(1, receipt);
                returned.setLong(1, refund);
                assertThat(gross.executeUpdate()).isOne();
                assertThat(returned.executeUpdate()).isOne();
            }
            var first = reader.submit(() -> {
                cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder.setTenantId(1L);
                try {
                    return as(financeA, () -> reconciliationService.monthReconciliation(company, "2026-11"));
                } finally {
                    clearTenant();
                }
            });
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(8);
            while (true) {
                try (var locks = sql.executeQuery("""
                        SELECT EXISTS (SELECT FROM pg_locks WHERE relation='fr_fin_refund'::regclass
                          AND NOT granted AND mode='AccessShareLock' AND pg_backend_pid()=ANY(pg_blocking_pids(pid)))
                        """)) {
                    locks.next();
                    if (locks.getBoolean(1)) break;
                }
                if (first.isDone()) throw new AssertionError("退款查询未等待写事务 " + first.get());
                if (System.nanoTime() > deadline) throw new AssertionError("等待退款查询超时");
                Thread.sleep(10);
            }
            writer.commit();
            assertThat(first.get(5, TimeUnit.SECONDS).netReceivedCents()).isEqualTo(700);
            assertThat(as(financeA, () -> reconciliationService.monthReconciliation(company, "2026-11"))
                    .netReceivedCents()).isEqualTo(1100);
        } finally {
            reader.shutdownNow();
        }
    }

    @Test
    void monthlyReconciliationUsesOneReadOnlyRepeatableSnapshot() throws Exception {
        var method=FinReconciliationService.class.getMethod("monthReconciliation",long.class,String.class);
        var transaction=method.getAnnotation(Transactional.class);
        assertThat(transaction).isNotNull();
        assertThat(transaction.readOnly()).isTrue();
        assertThat(transaction.isolation()).isEqualTo(Isolation.REPEATABLE_READ);
    }

    @Test
    void rejectsInvalidMonthFormat() {
        assertError(() -> as(financeA, () -> reconciliationService.monthReconciliation(store.orgId(), "2026-13")),
                RECONCILIATION_MONTH_INVALID);
        assertError(() -> as(financeA, () -> reconciliationService.monthReconciliation(store.orgId(), "abc")),
                RECONCILIATION_MONTH_INVALID);
    }

    @Test
    void todoProviderProjectsPendingAbnormalFundsOnlyForFinanceRoles() {
        // 无异常资金时 finance 岗也可能有到账待办——只断言 abnormal-link 子集
        long fundId = as(financeA, () -> abnormalFundService.register(financeA, idem(),
                new FinAbnormalFundService.RegisterCommand("客户退款", 250_000L, "李某", null, null, null,
                        null, "bank", null, "原收款单缺失", null)));
        var financeTodos = as(financeA, () -> todoProvider.list(financeA));
        TodoItem item = financeTodos.stream()
                .filter(t -> t.key().equals(FinanceTodoProvider.DOMAIN + ":abnormal-link:" + fundId))
                .findFirst().orElseThrow();
        assertThat(item.title()).contains("异常资金待关联").contains("客户退款").contains("日期待核");
        assertThat(item.amountCents()).isEqualTo(250_000L);
        assertThat(item.actionable()).isTrue();
        assertThat(item.appPath()).isEqualTo("/pages/admin/finance-desk/index?view=flows&tab=ledger&abnormalId="+fundId);

        cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder.setTenantId(73L);
        assertThat(as(financeA,()->todoProvider.list(financeA))).extracting(TodoItem::key).doesNotContain(item.key());
        cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder.setTenantId(1L);
        // 非 finance 岗不可见
        var salesTodos = as(salesA, () -> todoProvider.list(salesA));
        assertThat(salesTodos).isEmpty();

        // 作废后待办即消失（实时投影）
        asRun(financeA, () -> abnormalFundService.void_(financeA, fundId, "误录撤销"));
        var after = as(financeA, () -> todoProvider.list(financeA));
        assertThat(after.stream().noneMatch(t -> t.key().equals(FinanceTodoProvider.DOMAIN + ":abnormal-link:" + fundId)))
                .isTrue();
    }

    @Test
    void anomalyCannotBeAdvertisedAsActionableWithEitherPermissionRevoked(){
        var flow=org.mockito.Mockito.mock(cn.iocoder.yudao.module.franchise.finance.dal.FinBankFlowMapper.class);
        var permissions=org.mockito.Mockito.mock(cn.iocoder.yudao.module.platform.org.SystemDirectory.class);
        var provider=new FinanceTodoProvider(flow,abnormalFundMapper,permissions);
        long fund=as(financeA,()->abnormalFundService.register(financeA,idem(),new FinAbnormalFundService.RegisterCommand(
                "客户收款",3400L,null,null,null,null,null,"cash",null,"核对本笔",null)));
        for(String grant:java.util.List.of(FinPermissions.QUERY,FinPermissions.REGISTER)){
            org.mockito.Mockito.reset(permissions);
            org.mockito.Mockito.when(permissions.roleHasPermission(FINANCE,grant)).thenReturn(true);
            assertThat(as(financeA,()->provider.list(financeA))).extracting(TodoItem::key).doesNotContain("fr-fin:abnormal-link:"+fund);
        }
        org.mockito.Mockito.when(permissions.roleHasPermission(FINANCE,FinPermissions.QUERY)).thenReturn(true);
        assertThat(as(financeA,()->provider.list(financeA))).extracting(TodoItem::key).contains("fr-fin:abnormal-link:"+fund);
    }

    @Test
    void bankTodoRequiresAnExactActiveNonDesignReceiptAndNeverPicksOne() {
        long org = store.orgId();
        long flow = newBankFlow(org, 100_000L);
        String key = "fr-fin:bank-confirm:" + flow;
        PostSnapshot other = fixture.post(fixture.store().orgId(), FINANCE, null);
        long foreign = bankCandidate(other.orgId(), "manual", 1L, false);
        long otherTenant = bankCandidate(org, "manual", 2L, false);
        long deleted = bankCandidate(org, "manual", 1L, true);
        long design = bankCandidate(org, "design", 1L, false);
        newReceipt(100_001L, FinReceiptService.STATUS_PENDING, null);
        newReceipt(100_000L, FinReceiptService.STATUS_REGISTERED, LocalDate.of(2026, 11, 1));

        assertThat(as(financeA, () -> todoProvider.list(financeA))).singleElement().satisfies(todo -> {
            assertThat(todo.key()).isEqualTo(key);
            assertThat(todo.title()).isEqualTo("核对银行流水来源 · 尾号 8712");
            assertThat(todo.status()).isEqualTo("待核对来源");
            assertThat(todo.amountCents()).isEqualTo(100_000L);
            assertThat(todo.actionable()).isTrue();
            assertThat(todo.appPath()).isEqualTo("/pages/admin/finance-desk/index?view=flows&tab=receivables&bankFlowId=" + flow);
        });
        assertThat(as(other, () -> todoProvider.list(other))).isEmpty();
        // 即使误传别店快照，SQL 权限过滤也必须按实际工作身份收口。
        assertThat(as(other, () -> todoProvider.list(financeA))).isEmpty();
        assertThat(todoProvider.list(financeA)).isEmpty(); // as(...) 已清除工作身份
        assertThat(as(salesA, () -> todoProvider.list(salesA))).isEmpty();
        assertThat(as(financeA, () -> receiptMapper.selectByCompany(org, FinReceiptService.STATUS_PENDING)))
                .extracting(FinReceiptDO::getId).doesNotContain(deleted, foreign);
        assertError(() -> as(financeA, () -> bank.confirm(financeA, idem(), flow, foreign)), ORG_MISMATCH);
        assertError(() -> as(financeA, () -> bank.confirm(financeA, idem(), flow, otherTenant)), ORG_MISMATCH);
        assertError(() -> as(financeA, () -> bank.confirm(financeA, idem(), flow, deleted)), BANK_RECEIPT_NOT_PENDING);
        assertError(() -> as(financeA, () -> bank.confirm(financeA, idem(), flow, design)), DESIGN_SOURCE_INVALID);

        long first = bankCandidate(org, "manual", 1L, false);
        PostSnapshot lead = fixture.post(org, FINANCE_LEAD, null);
        assertThat(as(lead, () -> todoProvider.list(lead))).singleElement().satisfies(todo -> {
            assertThat(todo.key()).isEqualTo(key);
            assertThat(todo.title()).isEqualTo("匹配银行流水 · 尾号 8712");
            assertThat(todo.status()).isEqualTo("待匹配");
        });
        long second = bankCandidate(org, "intercompany", 1L, false);
        assertThat(as(financeA, () -> todoProvider.list(financeA))).extracting(TodoItem::key).containsExactly(key);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_bank_confirm WHERE bank_flow_id=?", Long.class, flow))
                .isZero();
        assertThat(as(financeA, () -> bank.confirm(financeA, idem(), flow, second))).isPositive();
        assertThat(jdbc.queryForObject("SELECT receipt_id FROM fr_fin_bank_confirm WHERE bank_flow_id=?", Long.class, flow))
                .isEqualTo(second);
        assertThat(jdbc.queryForObject("SELECT status FROM fr_fin_receipt WHERE id=?", String.class, first))
                .isEqualTo(FinReceiptService.STATUS_PENDING);
        assertThat(as(financeA, () -> todoProvider.list(financeA))).isEmpty();
        // 历史状态不一致也不能重复认领已确认流水。
        jdbc.update("UPDATE fr_fin_bank_flow SET status='待匹配' WHERE id=?", flow);
        assertThat(as(financeA, () -> todoProvider.list(financeA))).isEmpty();
    }

    @Test
    void bankTodoRevertsToSourceCheckAndUsesHeadquartersLedger() {
        PostSnapshot hq = fixture.post(fixture.headquarters(), FINANCE, null);
        long amount = SEQ.incrementAndGet(); // 总部由其他集成测试共用，避免与其候选同额
        long flow = newBankFlow(hq.orgId(), amount);
        long candidate = bankCandidate(hq.orgId(), "manual", 1L, false, amount);
        String key = "fr-fin:bank-confirm:" + flow;
        assertThat(as(hq, () -> todoProvider.list(hq))).filteredOn(t -> t.key().equals(key))
                .singleElement().satisfies(todo -> {
                    assertThat(todo.status()).isEqualTo("待匹配");
                    assertThat(todo.appPath()).endsWith("&tab=ledger&bankFlowId=" + flow);
                });
        jdbc.update("UPDATE fr_fin_receipt SET status='已撤销' WHERE id=?", candidate);
        assertThat(as(hq, () -> todoProvider.list(hq))).filteredOn(t -> t.key().equals(key))
                .singleElement().satisfies(todo -> assertThat(todo.status()).isEqualTo("待核对来源"));
    }

    // ========== helpers ==========

    private long newBankFlow(long org, long amount) {
        long id = 9_100_000_000_000_000L + SEQ.incrementAndGet(); // 超出前端安全整数，链接必须精确回指
        jdbc.update("INSERT INTO fr_fin_bank_flow(id,company_id,bank_ref,amount_cents,bank_date,source)"
                        + " VALUES(?,?,?,?,'2026-10-31','import')", id, org, "BANK-" + id + "-8712", amount);
        return id;
    }

    private long bankCandidate(long org, String source, long tenant, boolean deleted) {
        return bankCandidate(org, source, tenant, deleted, 100_000L);
    }

    private long bankCandidate(long org, String source, long tenant, boolean deleted, long amount) {
        long id = SEQ.incrementAndGet();
        jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,status,registrar_user_id,tenant_id,deleted)"
                        + " VALUES(?,?,?,'到账核对',?,'待登记',?,?,?)",
                id, org, source, amount, financeA.userId(), tenant, deleted);
        return id;
    }

    private long newReceipt(long amountCents, String status, LocalDate receivedDate) {
        long id = SEQ.incrementAndGet();
        jdbc.update("INSERT INTO fr_fin_receipt (id, company_id, source_type, name, amount_cents, status, "
                        + "registrar_user_id, received_date) VALUES (?, ?, 'manual', '对账测试收款', ?, ?, ?, ?)",
                id, store.orgId(), amountCents, status, financeA.userId(), receivedDate);
        return id;
    }

    private long newRefund(long amountCents, String direction, LocalDate date) {
        long id = SEQ.incrementAndGet();
        Long receiptId = null;
        Long paymentId = null;
        if ("client".equals(direction)) {
            receiptId = SEQ.incrementAndGet();
            // 原收款落 10 月——不污染 11 月毛额口径
            jdbc.update("INSERT INTO fr_fin_receipt (id, company_id, source_type, name, amount_cents, status, "
                            + "registrar_user_id, received_date) VALUES (?, ?, 'manual', '对账退款原收款', ?, '已登记', ?, '2026-10-05')",
                    receiptId, store.orgId(), amountCents + 1000L, financeA.userId());
        } else {
            paymentId = newPaymentRow(amountCents + 1000L);
        }
        jdbc.update("INSERT INTO fr_fin_refund (id, receipt_id, payment_id, company_id, amount_cents, status, reason, "
                        + "operator_user_id, refund_direction, date) VALUES (?, ?, ?, ?, ?, '已核实', '对账测试退款', ?, ?, ?)",
                id, receiptId, paymentId, store.orgId(), amountCents, financeA.userId(), direction, date);
        return id;
    }

    private long newPaymentRow(long amountCents) {
        long payableId = SEQ.incrementAndGet();
        jdbc.update("INSERT INTO fr_fin_payable (id, company_id, total_cents, recipient, status) "
                + "VALUES (?, ?, ?, '供应商', '进行中')", payableId, store.orgId(), amountCents);
        long id = SEQ.incrementAndGet();
        jdbc.update("INSERT INTO fr_fin_payment (id, payable_id, company_id, amount_cents, status, operator_user_id) "
                + "VALUES (?, ?, ?, ?, '已核实', ?)", id, payableId, store.orgId(), amountCents, financeA.userId());
        return id;
    }

    private <T> T as(PostSnapshot post, java.util.function.Supplier<T> action) {
        currentPost.use(post);
        try {
            return action.get();
        } finally {
            currentPost.clear();
        }
    }

    private void asRun(PostSnapshot post, Runnable action) {
        currentPost.use(post);
        try {
            action.run();
        } finally {
            currentPost.clear();
        }
    }

    private static String idem() {
        return "idem-" + SEQ.incrementAndGet();
    }
}
