package cn.iocoder.yudao.module.franchise.engineering.dal;

import cn.iocoder.yudao.framework.mybatis.core.mapper.BaseMapperX;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

@Mapper
public interface FrEngSupplyReceiptMapper extends BaseMapperX<FrEngSupplyReceiptDO> {

    default java.util.List<FrEngSupplyReceiptDO> selectByProject(long companyId, long projectId) {
        return selectList(new cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX<FrEngSupplyReceiptDO>()
                .eq(FrEngSupplyReceiptDO::getCompanyId, companyId)
                .eq(FrEngSupplyReceiptDO::getProjectId, projectId)
                .orderByAsc(FrEngSupplyReceiptDO::getOccurredAt));
    }

    @Select("""
            SELECT r.* FROM fr_eng_supply_receipt r
            JOIN fr_eng_supply s ON s.company_id=r.company_id AND s.project_id=r.project_id AND s.id=r.supply_id
            WHERE r.company_id=#{companyId} AND r.project_id=#{projectId} AND s.material_id=#{materialId}
            """)
    java.util.List<FrEngSupplyReceiptDO> selectByMaterial(@Param("companyId") long companyId,
                                                         @Param("projectId") long projectId,
                                                         @Param("materialId") long materialId);

    default java.util.List<FrEngSupplyReceiptDO> selectBySupply(long companyId, long supplyId) {
        return selectList(new cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX<FrEngSupplyReceiptDO>()
                .eq(FrEngSupplyReceiptDO::getCompanyId, companyId)
                .eq(FrEngSupplyReceiptDO::getSupplyId, supplyId)
                .orderByAsc(FrEngSupplyReceiptDO::getOccurredAt));
    }
}
