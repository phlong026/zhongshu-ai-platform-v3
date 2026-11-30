package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.finance.dal.FinAbnormalFundDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinAbnormalFundMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinBankFlowDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinBankFlowMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinFileDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinPayableDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinPayableMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinPaymentDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinPaymentMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinRefundDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinRefundMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinTxnNoDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinTxnNoMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinVoucherMapper;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.LocalDate;
import java.util.concurrent.atomic.AtomicLong;

import static cn.iocoder.yudao.module.franchise.org.FranchiseRoles.FINANCE;
import static org.assertj.core.api.Assertions.assertThat;

/**
 * BE-T13（全栈审计 raw/02 C8）：财务表 OrgScope 注册后的 SQL 层组织隔离回归。
 *
 * <p>断言三条口径：
 * <ol>
 * <li>门店岗位只见本公司财务行，他公司行（selectById/lockById/selectByCompany/selectPage）为空；</li>
 * <li>设计费应付双列口径——总部设计组织经 design_org_id 可见门店委托应付（fr_commission 同惯例）；</li>
 * <li>无工作身份恒假（fail-closed）：全部查询返回空。</li>
 * </ol>
 *
 * <p>残余风险（注册不能覆盖）：本域工作台/账本/薪酬/项目核算走 JdbcTemplate，不受 MyBatis 拦截器
 * 影响，仍依赖服务层校验；fr_fin_receipt_revision / fr_fin_match_attempt 无 company_id 列未注册
 * （见 FinanceOrgScope javadoc）。
 */
@org.springframework.context.annotation.Import(FinanceOrgScope.class)
class FinanceOrgScopeIntegrationTest extends FranchisePgIntegrationTest {

    private static final AtomicLong SEQ = new AtomicLong(9_600_000_000L + System.nanoTime() % 400_000_000L);

    @Resource private FinReceiptMapper receiptMapper;
    @Resource private FinPayableMapper payableMapper;
    @Resource private FinPaymentMapper paymentMapper;
    @Resource private FinRefundMapper refundMapper;
    @Resource private FinBankFlowMapper flowMapper;
    @Resource private FinAbnormalFundMapper abnormalFundMapper;
    @Resource private FinVoucherMapper voucherMapper;
    @Resource private FinTxnNoMapper txnNoMapper;
    @Resource private JdbcTemplate jdbc;

    private long orgA;
    private long orgB;
    private long headquartersOrg;
    private PostSnapshot postA;
    private PostSnapshot postB;
    private PostSnapshot hqDesign;
    private long receiptB;
    private long payableB;
    private long designPayableB;
    private long paymentB;
    private long refundB;
    private long flowB;
    private long abnormalB;
    private long fileB;
    private long txnB;

    @BeforeEach
    void organizations() {
        var storeA = fixture.store();
        var storeB = fixture.store();
        orgA = storeA.orgId();
        orgB = storeB.orgId();
        headquartersOrg = fixture.headquarters();
        postA = fixture.post(orgA, FINANCE, null);
        postB = fixture.post(orgB, FINANCE, null);
        hqDesign = fixture.post(headquartersOrg, FINANCE, null);
        receiptB = seedReceipt(orgB, "scope-rB");
        payableB = seedPayable(orgB, null, "scope-qB");
        designPayableB = seedPayable(orgB, headquartersOrg, "scope-designB");
        paymentB = seedPayment(orgB, payableB);
        refundB = seedRefund(orgB, receiptB);
        flowB = seedFlow(orgB, "scope-fB");
        abnormalB = seedAbnormalFund(orgB);
        fileB = seedFile(orgB);
        txnB = seedTxnNo(orgB, "scope-tB");
    }

    @Test
    void storePostSeesOnlyItsOwnCompanyRows() {
        long receiptA = seedReceipt(orgA, "scope-rA");
        long payableA = seedPayable(orgA, null, "scope-qA");
        long paymentA = seedPayment(orgA, payableA);
        long refundA = seedRefund(orgA, receiptA);
        long flowA = seedFlow(orgA, "scope-fA");
        long abnormalA = seedAbnormalFund(orgA);
        long fileA = seedFile(orgA);

        long txnA = seedTxnNo(orgA, "scope-tA");
        currentPost.use(postA);
        assertThat(receiptMapper.selectById(receiptB)).isNull();
        assertThat(receiptMapper.selectById(receiptA).getCompanyId()).isEqualTo(orgA);
        assertThat(receiptMapper.selectByCompany(orgA, null)).extracting(FinReceiptDO::getId)
                .contains(receiptA).doesNotContain(receiptB);

        assertThat(payableMapper.selectById(payableB)).isNull();
        assertThat(payableMapper.selectById(payableA).getCompanyId()).isEqualTo(orgA);
        assertThat(payableMapper.selectByCompany(orgA, null)).extracting(FinPayableDO::getId)
                .contains(payableA).doesNotContain(payableB, designPayableB);

        assertThat(paymentMapper.selectById(paymentB)).isNull();
        assertThat(paymentMapper.selectByCompany(orgA, null)).extracting(FinPaymentDO::getId)
                .contains(paymentA).doesNotContain(paymentB);

        assertThat(refundMapper.selectById(refundB)).isNull();
        assertThat(refundMapper.selectByCompany(orgA)).extracting(FinRefundDO::getId)
                .contains(refundA).doesNotContain(refundB);

        assertThat(flowMapper.selectByCompanyAndStatus(orgA, null)).extracting(FinBankFlowDO::getId)
                .contains(flowA).doesNotContain(flowB);

        assertThat(abnormalFundMapper.selectByCompany(orgA, null, false))
                .extracting(FinAbnormalFundDO::getId).contains(abnormalA).doesNotContain(abnormalB);

        assertThat(voucherMapper.selectByCompany(orgA)).extracting(FinFileDO::getId)
                .contains(fileA).doesNotContain(fileB);

        assertThat(txnNoMapper.find(orgB, "scope-tB")).isNull();
        assertThat(txnNoMapper.find(orgA, "scope-tA").getId()).isEqualTo(txnA);

        // 换门店岗位：对称地只见 B 公司行（隔离是双向的）
        currentPost.use(postB);
        assertThat(receiptMapper.selectById(receiptB).getCompanyId()).isEqualTo(orgB);
        assertThat(payableMapper.selectById(payableB).getCompanyId()).isEqualTo(orgB);
        assertThat(payableMapper.selectById(designPayableB).getCompanyId()).isEqualTo(orgB);
        assertThat(paymentMapper.selectById(paymentB).getCompanyId()).isEqualTo(orgB);
        assertThat(refundMapper.selectById(refundB).getCompanyId()).isEqualTo(orgB);
        assertThat(txnNoMapper.find(orgB, "scope-tB").getId()).isEqualTo(txnB);
    }

    @Test
    void headquartersDesignPostSeesDelegatedPayablesViaDesignOrgColumnOnly() {
        currentPost.use(hqDesign);
        // 双列口径：design_org_id=headquarters 的委托应付对总部设计组织可见
        assertThat(payableMapper.selectById(designPayableB).getDesignOrgId()).isEqualTo(headquartersOrg);
        assertThat(payableMapper.selectByCompany(headquartersOrg, null)).extracting(FinPayableDO::getId)
                .contains(designPayableB);
        // 但总部岗位依然看不到他公司非委托财务行（收款/付款/退款等单列 company_id 表）
        assertThat(receiptMapper.selectById(receiptB)).isNull();
        assertThat(paymentMapper.selectById(paymentB)).isNull();
        assertThat(refundMapper.selectById(refundB)).isNull();
        assertThat(flowMapper.selectByCompanyAndStatus(orgB, null)).isEmpty();
        assertThat(abnormalFundMapper.selectByCompany(orgB, null, false)).isEmpty();
        assertThat(txnNoMapper.find(orgB, "scope-tB")).isNull();
    }

    @Test
    void noWorkIdentityYieldsEmptyFailClosed() {
        seedReceipt(orgA, "scope-rA2");
        // 不设置 currentPost（无工作身份）→ NULL = NULL 恒假
        assertThat(receiptMapper.selectByCompany(orgA, null)).isEmpty();
        assertThat(receiptMapper.selectById(receiptB)).isNull();
        assertThat(payableMapper.selectByCompany(orgA, null)).isEmpty();
        assertThat(payableMapper.selectById(designPayableB)).isNull();
        assertThat(paymentMapper.selectByCompany(orgA, null)).isEmpty();
        assertThat(refundMapper.selectByCompany(orgA)).isEmpty();
        assertThat(flowMapper.selectByCompanyAndStatus(orgA, null)).isEmpty();
        assertThat(abnormalFundMapper.selectByCompany(orgA, null, false)).isEmpty();
        assertThat(voucherMapper.selectByCompany(orgA)).isEmpty();
        assertThat(txnNoMapper.find(orgB, "scope-tB")).isNull();
    }

    @Test
    void payablePageDualColumnFilterKeepsDesignDelegationScoped() {
        currentPost.use(hqDesign);
        var page = payableMapper.selectPage(new cn.iocoder.yudao.framework.common.pojo.PageParam(),
                headquartersOrg, null, null, null);
        assertThat(page.getList()).extracting(FinPayableDO::getId).contains(designPayableB)
                .doesNotContain(payableB);
        currentPost.use(postA);
        var storeAPage = payableMapper.selectPage(new cn.iocoder.yudao.framework.common.pojo.PageParam(),
                orgA, null, null, null);
        assertThat(storeAPage.getList()).extracting(FinPayableDO::getId)
                .doesNotContain(payableB, designPayableB);
    }

    // ===== 数据构造（JdbcTemplate 直插，绕过被测拦截器以固定基线） =====

    private long seedReceipt(long company, String ref) {
        long id = SEQ.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_receipt (id, company_id, source_type, source_ref, name, amount_cents, status,
                        received_date, registrar_user_id, method)
                VALUES (?, ?, 'manual', ?, 'orgscope应收', 10000, '已登记', ?, 1, 'bank')
                """, id, company, ref, LocalDate.of(2026, 11, 20));
        return id;
    }

    private long seedPayable(long company, Long designOrg, String ref) {
        long id = SEQ.incrementAndGet();
        if (designOrg == null) {
            jdbc.update("INSERT INTO fr_fin_payable (id, company_id, stage, total_cents, recipient, status, source_ref) "
                    + "VALUES (?, ?, '一期', 20000, 'scope供应商', '进行中', ?)", id, company, ref);
        } else {
            jdbc.update("""
                    INSERT INTO fr_fin_payable (id, company_id, stage, total_cents, recipient, status,
                            source_type, source_ref, customer_id, design_org_id)
                    VALUES (?, ?, 'FULL', 30000, '总部设计', '进行中', 'design', ?, 321, ?)
                    """, id, company, ref, designOrg);
        }
        return id;
    }

    private long seedPayment(long company, long payableId) {
        long id = SEQ.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_payment (id, payable_id, company_id, amount_cents, status, operator_user_id, pay_date)
                VALUES (?, ?, ?, 5000, '已核实', 1, ?)
                """, id, payableId, company, LocalDate.of(2026, 11, 21));
        return id;
    }

    private long seedRefund(long company, long receiptId) {
        long id = SEQ.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_refund (id, receipt_id, company_id, amount_cents, status, reason,
                        operator_user_id, refund_direction, date)
                VALUES (?, ?, ?, 1000, '已核实', 'scope退款', 1, 'client', ?)
                """, id, receiptId, company, LocalDate.of(2026, 11, 22));
        return id;
    }

    private long seedFlow(long company, String bankRef) {
        long id = SEQ.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_bank_flow (id, company_id, bank_ref, amount_cents, bank_date, status, source)
                VALUES (?, ?, ?, 8000, ?, '待匹配', 'dev')
                """, id, company, bankRef, LocalDate.of(2026, 11, 23));
        return id;
    }

    private long seedAbnormalFund(long company) {
        long id = SEQ.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_abnormal_fund (id, company_id, fund_direction, amount_cents, counterparty,
                        status, operator_user_id)
                VALUES (?, ?, '客户收款', 7000, 'scope王某', '已核待关联', 1)
                """, id, company);
        return id;
    }

    private long seedFile(long company) {
        long id = SEQ.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_file (id, company_id, file_name, storage_key, uploaded_by_user_id)
                VALUES (?, ?, 'scope凭证.png', 'scope/key', 1)
                """, id, company);
        return id;
    }

    private long seedTxnNo(long company, String txnNo) {
        long id = SEQ.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_txn_no (id, company_id, txn_no, owner_type, owner_id, closed)
                VALUES (?, ?, ?, 'receipt', ?, FALSE)
                """, id, company, txnNo, id);
        return id;
    }
}
