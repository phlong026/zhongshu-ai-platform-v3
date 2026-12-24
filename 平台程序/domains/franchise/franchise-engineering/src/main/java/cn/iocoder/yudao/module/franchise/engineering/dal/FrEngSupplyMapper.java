package cn.iocoder.yudao.module.franchise.engineering.dal;

import cn.iocoder.yudao.framework.mybatis.core.mapper.BaseMapperX;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

@Mapper
public interface FrEngSupplyMapper extends BaseMapperX<FrEngSupplyDO> {

    record SettlementLine(Long payableId, boolean cancelled, long costCents) {}

    // 已挂接材料沿用有效原应付，取消需用也不抹掉原债务。未挂接按需用量逐行四舍五入到分。
    @Select("""
            SELECT s.payable_id, COALESCE(m.status = 'CANCELLED', false) AS cancelled,
                   CASE WHEN s.payable_id IS NOT NULL THEN COALESCE(p.total_cents, 0)
                        WHEN m.status <> 'CANCELLED' AND s.unit_price_cents > 0
                        THEN round(s.unit_price_cents * m.quantity)::bigint + s.freight_cents
                        ELSE 0 END AS cost_cents
            FROM fr_eng_supply s
            LEFT JOIN fr_eng_material m ON m.id = s.material_id AND m.company_id = s.company_id
            LEFT JOIN fr_fin_payable p ON p.id = s.payable_id AND p.company_id = s.company_id
                AND NOT p.deleted AND p.status <> '已作废'
            WHERE s.company_id = #{companyId} AND s.project_id = #{projectId}
            """)
    java.util.List<SettlementLine> settlementLines(@Param("companyId") long companyId, @Param("projectId") long projectId);

    default java.util.List<FrEngSupplyDO> selectByProject(long companyId, long projectId) {
        return selectList(new cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX<FrEngSupplyDO>()
                .eq(FrEngSupplyDO::getCompanyId, companyId)
                .eq(FrEngSupplyDO::getProjectId, projectId));
    }

    default FrEngSupplyDO selectByMaterial(long companyId, long materialId) {
        java.util.List<FrEngSupplyDO> rows = selectList(
                new cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX<FrEngSupplyDO>()
                        .eq(FrEngSupplyDO::getCompanyId, companyId)
                        .eq(FrEngSupplyDO::getMaterialId, materialId)
                        .last("LIMIT 1"));
        return rows.isEmpty() ? null : rows.get(0);
    }
}
