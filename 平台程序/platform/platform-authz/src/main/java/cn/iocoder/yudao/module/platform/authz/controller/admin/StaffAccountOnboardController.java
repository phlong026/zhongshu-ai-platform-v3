package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.authz.service.StaffAccountOnboardService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.annotation.Resource;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpHeaders;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@Tag(name = "平台 - 员工账号")
@RestController
@RequestMapping("/platform/org")
@Validated
public class StaffAccountOnboardController {
    @Resource private CurrentPost currentPost;
    @Resource private StaffAccountOnboardService service;

    @PostMapping("/staff-accounts")
    @Operation(summary = "门店老板开通员工独立账号并指派岗位；仅新用户返回一次初始密码")
    @PreAuthorize("@post.has('platform:org:manage')")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<StaffAccountOnboardService.Result> open(@Valid @RequestBody StaffOrgAdminController.CreateStaffReqVO req) {
        var post = currentPost.require();
        return success(service.open(req.orgId(), req.userId(), req.name(), req.mobile(), req.roleCode(), req.teamId(), post.userId(), post.postId()));
    }

    public record HeadquartersStaffRequest(@NotNull @Positive Long orgId,
                                           @NotBlank @Size(max = 20) String name,
                                           @NotBlank @Pattern(regexp = "1\\d{10}") String mobile,
                                           @NotBlank String roleCode) { }

    @PostMapping("/headquarters-staff-accounts")
    @Operation(summary = "开通总部管理员或财务独立账号并交付初始密码")
    @PreAuthorize("@ss.hasPermission('platform:org:onboard') && @ss.hasRole('super_admin')")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<StaffAccountOnboardService.Result> openHeadquarters(
            @Valid @RequestBody HeadquartersStaffRequest req, HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        return success(service.openHeadquarters(req.orgId(), req.name(), req.mobile(), req.roleCode(),
                SecurityFrameworkUtils.getLoginUserId()));
    }
}
