package cn.iocoder.yudao.module.franchise.asset;

import cn.iocoder.yudao.framework.tenant.core.aop.TenantIgnore;
import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;
import lombok.experimental.Accessors;

/** 测试探针：映射真实 fr_asset 表，验证 AssetOrgScope 注册后的 SQL 层组织过滤（validation_token 复用为批次标记） */
@TableName("fr_asset")
@TenantIgnore
@Data
@Accessors(chain = true)
public class AssetScopeProbeDO {

    @TableId(type = IdType.INPUT)
    private Long id;
    private Long orgId;
    private String assetType;
    private String uploadStatus;
    /** 复用为测试批次标记，避免引入表外列 */
    private String validationToken;

}
