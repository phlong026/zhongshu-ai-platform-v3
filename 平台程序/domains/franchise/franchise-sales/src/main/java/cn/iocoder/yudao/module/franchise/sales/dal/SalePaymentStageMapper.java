package cn.iocoder.yudao.module.franchise.sales.dal;

import cn.iocoder.yudao.framework.mybatis.core.mapper.BaseMapperX;
import cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX;
import cn.iocoder.yudao.module.franchise.api.UnifiedStageAccountPort;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;

@Mapper
public interface SalePaymentStageMapper extends BaseMapperX<SalePaymentStageDO> {

    default List<SalePaymentStageDO> selectByContract(Long contractId) {
        // M06-T04：按业务期次排序（签约后→基础完成后→封顶后；存量两期值排最后）
        return selectList(new LambdaQueryWrapperX<SalePaymentStageDO>()
                .eq(SalePaymentStageDO::getContractId, contractId)
                .orderByAsc(SalePaymentStageDO::getSequence, SalePaymentStageDO::getId));
    }

    // SETTLED can owe money again after a confirmed refund; read the live balance in the same statement.
    // Every version must prove the same original term before interpreting a migrated BEFORE_START as signing.
    @Select("""
            SELECT s.id, c.id AS contract_id, c.customer_id, customer.name AS customer_name,
                   s.stage, s.label,
                   CASE WHEN s.trigger_type='BEFORE_START' AND s.stage IN ('SIGN_AFTER','first')
                             AND s.plan_version=c.payment_plan_version
                             AND (
                                 SELECT COUNT(*) FROM fr_sale_payment_plan_version v
                                 WHERE v.company_id=s.company_id AND v.contract_id=s.contract_id
                                   AND v.version BETWEEN 1 AND s.plan_version
                                   AND v.stages @> jsonb_build_array(jsonb_build_object(
                                       'id', s.id, 'stage', s.stage, 'trigger_type', 'BEFORE_START'))
                             )=s.plan_version
                        THEN 'ON_SIGN' ELSE s.trigger_type END AS trigger_type,
                   s.trigger_node_index, s.due_date, c.signed_date,
                   s.amount_cents - COALESCE(net.collected, 0) AS remaining_cents, s.create_time,
                   s.plan_version, s.after_delivery
            FROM fr_sale_payment_stage s
            JOIN fr_sale_contract c ON c.id=s.contract_id AND c.company_id=s.company_id AND c.customer_id=s.customer_id
            JOIN fr_customer customer ON customer.id=c.customer_id AND customer.company_id=c.company_id
            LEFT JOIN (
            """ + UnifiedStageAccountPort.STAGE_NET + """
            ) net ON net.company_id=s.company_id AND net.stage_id=s.id
            WHERE s.company_id=#{companyId} AND c.status='SIGNED' AND NOT c.deleted AND NOT s.deleted
              AND s.status IN ('PENDING','OPEN','SETTLED') AND s.amount_cents > 0
              AND s.amount_cents > COALESCE(net.collected, 0)
            ORDER BY c.id, s.sequence, s.id
            """)
    List<TodoCandidate> selectOwingForTodo(@Param("companyId") long companyId);

    record TodoCandidate(long id, long contractId, long customerId, String customerName, String stage, String label,
                         String triggerType, Integer triggerNodeIndex, LocalDate dueDate, LocalDate signedDate,
                         long remainingCents, OffsetDateTime createTime, Integer planVersion, boolean afterDelivery) {
    }

    default SalePaymentStageDO lockById(Long id) {
        return selectOne(new LambdaQueryWrapperX<SalePaymentStageDO>()
                .eq(SalePaymentStageDO::getId, id).last("FOR UPDATE"));
    }

}
