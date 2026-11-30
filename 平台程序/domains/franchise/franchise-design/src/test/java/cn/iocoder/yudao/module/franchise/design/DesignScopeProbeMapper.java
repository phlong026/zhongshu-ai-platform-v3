package cn.iocoder.yudao.module.franchise.design;

import cn.iocoder.yudao.framework.mybatis.core.mapper.BaseMapperX;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/** 测试探针 mapper：本域生产代码当前全走 JdbcTemplate，这里提供 mapper 查询路径验证注册生效 */
@Mapper
public interface DesignScopeProbeMapper extends BaseMapperX<DesignScopeProbeDO> {

    default List<DesignScopeProbeDO> selectByCase(long externalCaseId) {
        return selectList(new cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX<DesignScopeProbeDO>()
                .eq(DesignScopeProbeDO::getExternalCaseId, externalCaseId));
    }

    /** 带别名的手写 SQL，确认规则对别名同样生效 */
    @Select("SELECT f.* FROM fr_design_case_favorite f JOIN fr_design_case_favorite g ON g.id = f.id "
            + "WHERE f.external_case_id = #{externalCaseId}")
    List<DesignScopeProbeDO> selectByCaseWithAlias(long externalCaseId);

}
