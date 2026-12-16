package cn.iocoder.yudao.module.franchise.finance.dal;

import cn.iocoder.yudao.framework.mybatis.core.mapper.BaseMapperX;
import cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.time.OffsetDateTime;
import java.util.List;

@Mapper
public interface FinBankFlowMapper extends BaseMapperX<FinBankFlowDO> {
    default List<FinBankFlowDO> selectByCompanyAndStatus(Long companyId, String status) {
        return selectList(new LambdaQueryWrapperX<FinBankFlowDO>()
                .eq(FinBankFlowDO::getCompanyId, companyId)
                .eqIfPresent(FinBankFlowDO::getStatus, status)
                .orderByDesc(FinBankFlowDO::getCreateTime));
    }

    /** 只投影同额候选的有无，避免多候选重复及逐流水查库；最终核验和认领仍由财务在原入口完成。 */
    @Select("""
            SELECT b.id, b.bank_ref, b.amount_cents, b.create_time,
                   EXISTS (SELECT 1 FROM fr_fin_receipt r
                           WHERE r.company_id = b.company_id AND r.tenant_id = b.tenant_id
                             AND r.status = '待登记' AND NOT r.deleted AND r.source_type <> 'design'
                             AND r.amount_cents = b.amount_cents) AS has_candidate
            FROM fr_fin_bank_flow b
            WHERE b.company_id = #{companyId} AND b.status = '待匹配'
              AND NOT EXISTS (SELECT 1 FROM fr_fin_bank_confirm c WHERE c.bank_flow_id = b.id)
            ORDER BY b.create_time DESC, b.id DESC
            """)
    List<BankTodo> selectPendingTodos(@Param("companyId") long companyId);

    record BankTodo(long id, String bankRef, long amountCents, OffsetDateTime createTime, boolean hasCandidate) {
    }
}
