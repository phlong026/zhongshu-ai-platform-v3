package cn.iocoder.yudao.module.franchise.finance.dal;

import cn.iocoder.yudao.framework.tenant.core.aop.TenantIgnore;
import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;
import lombok.experimental.Accessors;

import java.time.LocalDate;
import java.time.OffsetDateTime;

/** 应付 */
@TableName("fr_fin_payable")
@TenantIgnore
@Data
@Accessors(chain = true)
public class FinPayableDO {

    @TableId(type = IdType.ASSIGN_ID)
    private Long id;
    private Long companyId;
    private Long bookId;
    // 仅供付款守卫读取，不向通用应付列表暴露，也不由通用应付写接口变更。
    @com.fasterxml.jackson.annotation.JsonIgnore
    @com.baomidou.mybatisplus.annotation.TableField(
            insertStrategy = com.baomidou.mybatisplus.annotation.FieldStrategy.NEVER,
            updateStrategy = com.baomidou.mybatisplus.annotation.FieldStrategy.NEVER)
    private Long payrollRecordId;
    private String category;
    private LocalDate businessDate;
    private LocalDate dueDate;

    private Long projectId;
    private String stage;
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private String name;
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    private String materialReviewId;
    @com.baomidou.mybatisplus.annotation.TableField(exist = false)
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    private Boolean materialReturnHold;
    private Long totalCents;
    private String recipient;
    private String status;
    private String agreementRef;
    private String sourceType;
    private String sourceRef;
    private Long customerId;
    private Long designOrgId;
    private Long tenantId;
    private OffsetDateTime createTime;
}
