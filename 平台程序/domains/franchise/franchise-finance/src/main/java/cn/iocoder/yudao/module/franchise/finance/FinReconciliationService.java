package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.finance.dal.FinAbnormalFundDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinAbnormalFundMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinRefundDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinRefundMapper;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import jakarta.annotation.Resource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.Map;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.finance.enums.FranchiseFinErrorCodes.RECONCILIATION_MONTH_INVALID;

/**
 * M08-T08（批次#34）对账视图：毛额/退款/净额/异常四口径——供财务月度对账与 M09-T03 净额门槛、
 * M10-T05 提成分状态引用。口径与有效账一致（FinProjectAccountService 同源语义）：
 * 毛额=Σ已登记收款（月内）；退款=Σ client 方向已核实且未被更正替代（月内）；净额=毛额−退款；
 * 异常=已核待关联资金全量（独立留痕不落月，R05）+ 其中日期待核子集单列（待归月，M08-T05 契约）。
 * 支出退回（expense 回流）属支出侧对账，不进收入四口径。
 */
@Service
public class FinReconciliationService {

    @Resource
    private FinReceiptMapper receiptMapper;
    @Resource
    private FinRefundMapper refundMapper;
    @Resource
    private FinAbnormalFundMapper abnormalFundMapper;

    public record MonthReconciliation(String month, long grossReceiptsCents, long clientRefundsCents,
                                      long netReceivedCents, long abnormalPendingCents, int abnormalPendingCount,
                                      long abnormalDatePendingCents, int abnormalDatePendingCount) {
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public MonthReconciliation monthReconciliation(long companyId, String month) {
        if (month == null || !month.matches("\\d{4}-(0[1-9]|1[0-2])")) {
            throw exception(RECONCILIATION_MONTH_INVALID);
        }
        LocalDate start = LocalDate.parse(month + "-01");
        LocalDate end = start.plusMonths(1);

        // 保留按表的组织权限过滤，让数据库只返回各口径的合计。
        long gross = receiptMapper.<Number>selectObjs(new QueryWrapper<FinReceiptDO>()
                .select("COALESCE(SUM(amount_cents),0)").lambda()
                .eq(FinReceiptDO::getCompanyId, companyId)
                .eq(FinReceiptDO::getStatus, FinReceiptService.STATUS_REGISTERED)
                .notExists("SELECT 1 FROM fr_fin_fund_movement t WHERE t.company_id={0} "
                        + "AND t.kind='TRANSFER' AND t.receipt_id=fr_fin_receipt.id", companyId)
                .ge(FinReceiptDO::getReceivedDate, start).lt(FinReceiptDO::getReceivedDate, end))
                .get(0).longValue();

        long refunded = refundMapper.<Number>selectObjs(new QueryWrapper<FinRefundDO>()
                .select("COALESCE(SUM(amount_cents),0)").lambda()
                .eq(FinRefundDO::getCompanyId, companyId)
                .eq(FinRefundDO::getStatus, "已核实")
                .eq(FinRefundDO::getRefundDirection, "client")
                .isNull(FinRefundDO::getReplacedById)
                .ge(FinRefundDO::getDate, start).lt(FinRefundDO::getDate, end))
                .get(0).longValue();

        // 异常资金不按月过滤，未定日期的子集单列。
        Map<String, Object> pending = abnormalFundMapper.selectMaps(new QueryWrapper<FinAbnormalFundDO>()
                .select("COALESCE(SUM(amount_cents),0) AS cents", "COUNT(*) AS entries",
                        "COALESCE(SUM(CASE WHEN business_date IS NULL THEN amount_cents END),0) AS undated",
                        "COUNT(*) - COUNT(business_date) AS missing")
                .lambda().eq(FinAbnormalFundDO::getCompanyId, companyId)
                .eq(FinAbnormalFundDO::getStatus, FinAbnormalFundDO.STATUS_PENDING_LINK)).get(0);

        return new MonthReconciliation(month, gross, refunded, gross - refunded,
                ((Number) pending.get("cents")).longValue(), ((Number) pending.get("entries")).intValue(),
                ((Number) pending.get("undated")).longValue(), ((Number) pending.get("missing")).intValue());
    }
}
