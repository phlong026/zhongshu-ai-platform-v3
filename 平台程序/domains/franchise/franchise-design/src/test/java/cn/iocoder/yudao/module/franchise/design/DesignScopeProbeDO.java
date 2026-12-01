package cn.iocoder.yudao.module.franchise.design;

import cn.iocoder.yudao.framework.tenant.core.aop.TenantIgnore;
import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;
import lombok.experimental.Accessors;

/** 测试探针：映射真实 fr_design_case_favorite 表，验证 DesignOrgScope 注册后的 SQL 层组织过滤 */
@TableName("fr_design_case_favorite")
@TenantIgnore
@Data
@Accessors(chain = true)
public class DesignScopeProbeDO {

    @TableId(type = IdType.INPUT)
    private Long id;
    private Long orgId;
    private Long employeeUserId;
    private Long externalCaseId;

}
