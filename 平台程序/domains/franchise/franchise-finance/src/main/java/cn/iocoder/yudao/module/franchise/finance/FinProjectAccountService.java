package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX;
import cn.iocoder.yudao.module.franchise.api.CommissionQueryPort;
import cn.iocoder.yudao.module.franchise.api.DesignFeeSettlementPort.Stage;
import cn.iocoder.yudao.module.franchise.finance.dal.FinPaymentDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinPaymentMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinReceiptMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinRefundDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinRefundMapper;
import jakarta.annotation.Resource;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;

/**
 * 项目账与设计费净额：实时聚合（不物化进度）；有效实收仅统计 status=已登记；退款只计已核实。
 * DesignFee 净额单侧口径（B1）：仅统计 source_type=design 的总部侧记录，按 stage 分列。
 */
@Service
public class FinProjectAccountService {

    @Resource
    private FinReceiptMapper receiptMapper;
    @Resource
    private FinRefundMapper refundMapper;
    @Resource
    private FinPaymentMapper paymentMapper;
    @Resource
    private CommissionQueryPort commissions;

    public record ProjectAccount(long projectId, long receivableRegistered, long receivedConfirmed,
                                 long refundedNet, long paidConfirmed) {
    }

    public ProjectAccount projectAccount(long companyId, long projectId) {
        List<FinReceiptDO> receipts = receiptMapper.selectList(new LambdaQueryWrapperX<FinReceiptDO>()
                .eq(FinReceiptDO::getCompanyId, companyId).eq(FinReceiptDO::getProjectId, projectId));
        long receivable = receipts.stream().filter(r -> "待登记".equals(r.getStatus()))
                .mapToLong(FinProjectAccountService::cents).sum();
        long received = receipts.stream().filter(r -> "已登记".equals(r.getStatus()))
                .mapToLong(FinProjectAccountService::cents).sum();
        List<Long> receiptIds = receipts.stream().filter(r -> "已登记".equals(r.getStatus()))
                .map(FinReceiptDO::getId).toList();
        long refunded = receiptIds.isEmpty() ? 0 : refundMapper.selectList(new LambdaQueryWrapperX<FinRefundDO>()
                        .in(FinRefundDO::getReceiptId, receiptIds).eq(FinRefundDO::getStatus, "已核实"))
                .stream().mapToLong(FinProjectAccountService::refundCents).sum();
        List<FinPaymentDO> projectPayments = paymentMapper.selectList(new LambdaQueryWrapperX<FinPaymentDO>()
                .eq(FinPaymentDO::getCompanyId, companyId).eq(FinPaymentDO::getProjectId, projectId)
                .eq(FinPaymentDO::getStatus, "已核实"));
        long paid = projectPayments.stream().filter(p -> !"EMPLOYEE".equals(p.getFundingType())).mapToLong(FinPaymentService::amount).sum();
        // M08-T08/R2 P1：支出退回冲减已付现金——该项目付款单的已核实退回（expense 行 payment_id 非空、
        // receipt_id 必空，828 CHECK 保证按 payment_id 聚合天然只含支出退回）
        List<Long> paymentIds = projectPayments.stream().filter(p -> !"EMPLOYEE".equals(p.getFundingType())).map(FinPaymentDO::getId).toList();
        long expenseRefunded = paymentIds.isEmpty() ? 0 : refundMapper.selectList(new LambdaQueryWrapperX<FinRefundDO>()
                        .in(FinRefundDO::getPaymentId, paymentIds).eq(FinRefundDO::getStatus, "已核实"))
                .stream().mapToLong(FinProjectAccountService::refundCents).sum();
        paid -= expenseRefunded;
        return new ProjectAccount(projectId, receivable, received, refunded, paid);
    }

    public record DesignFeeProgress(long commissionId, int submissionVersion, long firstReceived,
                                    long firstRefunded, long tailReceived, long tailRefunded,
                                    long fullReceived, long fullRefunded) {
        public long getFirstNet() { return Math.subtractExact(firstReceived, firstRefunded); }
        public long getTailNet() { return Math.subtractExact(tailReceived, tailRefunded); }
        public long getFullNet() { return Math.subtractExact(fullReceived, fullRefunded); }
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public DesignFeeProgress designFeeProgress(long designOrgId, long commissionId) {
        return designFeeProgress(designOrgId, commissionId, null);
    }

    /** 默认跟随当前提交（包括尚未收款的新版本）；历史查询始终限定本组织、本委托、本版本。 */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public DesignFeeProgress designFeeProgress(long designOrgId, long commissionId, Integer requestedVersion) {
        var fee = commissions.findCurrentFee(commissionId);
        if (fee != null && fee.designOrgId() != designOrgId) {
            return new DesignFeeProgress(commissionId, 0, 0, 0, 0, 0, 0, 0);
        }
        String prefix = commissionId + ":";
        Integer selected = requestedVersion;
        if (selected == null && fee != null) selected = fee.submissionVersion();
        List<FinReceiptDO> rows = receiptMapper.selectList(new LambdaQueryWrapperX<FinReceiptDO>()
                .eq(FinReceiptDO::getCompanyId, designOrgId)
                .eq(FinReceiptDO::getSourceType, "design").apply("NOT deleted")
                .likeRight(FinReceiptDO::getSourceRef, selected == null ? prefix : prefix + selected + ":"));
        // 历史账若已找不到委托快照，只按合法来源中的最新版本展示，不混算旧版。
        int version = selected != null ? selected : rows.stream()
                .mapToInt(row -> validVersion(row.getSourceRef(), prefix)).max().orElse(0);
        var stages = new HashMap<Long, Stage>();
        var received = new EnumMap<Stage, Long>(Stage.class);
        var refunded = new EnumMap<Stage, Long>(Stage.class);
        for (FinReceiptDO row : rows) {
            String ref = row.getSourceRef();
            if (!"已登记".equals(row.getStatus()) || version <= 0 || validVersion(ref, prefix) != version) continue;
            Stage stage = Stage.valueOf(ref.substring(ref.lastIndexOf(':') + 1).toUpperCase(Locale.ROOT));
            stages.put(row.getId(), stage);
            received.merge(stage, cents(row), Math::addExact);
        }
        if (!stages.isEmpty()) {
            var refunds = refundMapper.selectList(new LambdaQueryWrapperX<FinRefundDO>()
                    .eq(FinRefundDO::getCompanyId, designOrgId).eq(FinRefundDO::getRefundDirection, "client")
                    .eq(FinRefundDO::getStatus, "已核实").isNull(FinRefundDO::getReplacedById)
                    .apply("NOT deleted").in(FinRefundDO::getReceiptId, stages.keySet()));
            for (FinRefundDO refund : refunds) {
                refunded.merge(stages.get(refund.getReceiptId()), refundCents(refund), Math::addExact);
            }
        }
        return new DesignFeeProgress(commissionId, version,
                received.getOrDefault(Stage.FIRST, 0L), refunded.getOrDefault(Stage.FIRST, 0L),
                received.getOrDefault(Stage.TAIL, 0L), refunded.getOrDefault(Stage.TAIL, 0L),
                received.getOrDefault(Stage.FULL, 0L), refunded.getOrDefault(Stage.FULL, 0L));
    }

    private static int validVersion(String ref, String prefix) {
        if (ref == null || !ref.startsWith(prefix)) return 0;
        String[] parts = ref.substring(prefix.length()).split(":", -1);
        if (parts.length != 2 || !parts[0].matches("[1-9][0-9]{0,9}")) return 0;
        try {
            Stage.valueOf(parts[1].toUpperCase(Locale.ROOT));
            return Integer.parseInt(parts[0]);
        } catch (IllegalArgumentException invalidSource) {
            return 0;
        }
    }

    private static long cents(FinReceiptDO row) {
        return row.getAmountCents() == null ? 0 : row.getAmountCents();
    }

    private static long refundCents(FinRefundDO row) {
        return row.getAmountCents() == null ? 0 : row.getAmountCents();
    }

}
