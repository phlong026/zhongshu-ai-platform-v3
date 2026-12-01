package cn.iocoder.yudao.module.franchise.asset;

import cn.iocoder.yudao.framework.mybatis.core.mapper.BaseMapperX;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/** 测试探针 mapper：本域生产代码当前全走 JdbcTemplate，这里提供 mapper 查询路径验证注册生效 */
@Mapper
public interface AssetScopeProbeMapper extends BaseMapperX<AssetScopeProbeDO> {

    default List<AssetScopeProbeDO> selectBatch(String batch) {
        return selectList(new cn.iocoder.yudao.framework.mybatis.core.query.LambdaQueryWrapperX<AssetScopeProbeDO>()
                .eq(AssetScopeProbeDO::getValidationToken, batch));
    }

    /** 带别名的手写 SQL，确认规则对别名同样生效 */
    @Select("SELECT a.* FROM fr_asset a JOIN fr_asset b ON b.id = a.id WHERE a.validation_token = #{batch}")
    List<AssetScopeProbeDO> selectBatchWithAlias(String batch);

}
