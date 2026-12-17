package cn.iocoder.yudao.module.franchise.commission;

import cn.hutool.crypto.digest.DigestUtil;
import cn.iocoder.yudao.module.franchise.commission.dal.CommissionDO;
import cn.iocoder.yudao.module.franchise.commission.dal.CommissionHandoverDO;
import org.springframework.jdbc.core.JdbcTemplate;

/** Only for old internal commissions. Contract/plan IDs are not inferred for stored packets. */
record InternalHandoverBasis(Long contractId, Integer planVersion) {

    static InternalHandoverBasis current(JdbcTemplate jdbc, CommissionDO commission) {
        var contracts = jdbc.query("""
                SELECT id, payment_plan_version FROM fr_sale_contract
                WHERE company_id=? AND customer_id=? AND status='SIGNED' AND NOT deleted
                  AND signed_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date
                  AND payment_plan_version>0
                """,
                (rs, i) -> new InternalHandoverBasis(rs.getLong(1), rs.getInt(2)),
                commission.getCompanyId(), commission.getCustomerId());
        return contracts.size() == 1 ? contracts.get(0) : new InternalHandoverBasis(null, null);
    }

    void describe(CommissionHandoverDO packet) {
        // No snapshot columns yet: every pending packet is historical. Keep both original
        // slots null in the version digest; the current contract is not the original.
        boolean returnOnly = contractId == null;
        String token = DigestUtil.sha256Hex(packet.getCompanyId() + ":" + packet.getCommissionId() + ":"
                + packet.getId() + ":" + packet.getVersion() + ":" + packet.getDispatchSeq() + ":"
                + packet.getManagerUserId() + ":null:null"
                + ":" + contractId + ":" + planVersion);
        String hint = returnOnly ? "原合同或付款计划已失效，请核对后退回补交"
                : "历史移交缺少版本记录，请复核一次。施工合同尾号 " + suffix(contractId) + " · 付款计划第 " + planVersion + " 版";
        packet.setDecisionToken(token).setDecisionReview(true)
                .setDecisionReturnOnly(returnOnly).setDecisionHint(hint);
    }

    private static String suffix(Long id) {
        String value = id.toString();
        return value.substring(Math.max(0, value.length() - 6));
    }
}
