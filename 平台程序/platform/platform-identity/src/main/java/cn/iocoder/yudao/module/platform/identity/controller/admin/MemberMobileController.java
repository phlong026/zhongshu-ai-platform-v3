package cn.iocoder.yudao.module.platform.identity.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.module.platform.identity.MemberMobileService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.constraints.Positive;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@Tag(name = "平台 - 总部门店成员管理")
@RestController
@RequestMapping("/platform/org/directory/{orgId}/members/{userId}/mobile")
@Validated
public class MemberMobileController {

    private final MemberMobileService service;

    public MemberMobileController(MemberMobileService service) {
        this.service = service;
    }

    public record MobileRequest(String mobile, String expectedMobile) {}

    @PutMapping
    @Operation(summary = "总部修改加盟门店员工账号手机号")
    @PreAuthorize("@ss.hasRole('super_admin') && @ss.hasPermission('platform:org:onboard')"
            + " && @ss.hasPermission('system:user:update')")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<Boolean> update(@PathVariable("orgId") @Positive long orgId,
            @PathVariable("userId") @Positive long userId, @RequestBody MobileRequest request) {
        Long actor = SecurityFrameworkUtils.getLoginUserId();
        if (actor == null) throw new ServiceException(401, "请先登录");
        if (request.mobile() == null || !request.mobile().matches("1\\d{10}")) {
            throw new ServiceException(400, "请输入11位员工手机号");
        }
        if (request.expectedMobile() == null || request.expectedMobile().length() > 11) {
            throw new ServiceException(412, "请刷新管理台页面后重新确认员工手机号");
        }
        service.update(orgId, userId, request.mobile(), request.expectedMobile(), actor);
        return success(true);
    }
}
