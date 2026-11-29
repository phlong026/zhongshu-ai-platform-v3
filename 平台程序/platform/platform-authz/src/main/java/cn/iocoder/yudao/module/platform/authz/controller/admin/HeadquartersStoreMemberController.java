package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.module.platform.authz.service.StaffAccountOnboardService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpHeaders;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@Tag(name = "平台 - 总部门店成员管理")
@RestController
@RequestMapping("/platform/org/directory/{orgId}")
@PreAuthorize("@ss.hasPermission('platform:org:onboard') && @ss.hasRole('super_admin')")
@Validated
public class HeadquartersStoreMemberController {
    private final StaffAccountOnboardService service;

    public HeadquartersStoreMemberController(StaffAccountOnboardService service) {
        this.service = service;
    }

    public record MemberRequest(@NotBlank(message = "姓名不能为空")
                                @Size(max = 20, message = "姓名最长 20 字") String name,
                                @NotBlank(message = "手机号不能为空")
                                @Pattern(regexp = "1\\d{10}", message = "请输入11位员工手机号") String mobile,
                                @NotBlank(message = "请选择员工岗位") @Size(max = 64) String roleCode,
                                @Positive Long teamId) { }

    @GetMapping("/member-options")
    @Operation(summary = "查询启用门店的员工岗位与部门")
    public CommonResult<StaffAccountOnboardService.MemberOptions> options(@PathVariable("orgId") @Positive long orgId) {
        return success(service.headquartersMemberOptions(orgId));
    }

    @PostMapping("/member-accounts")
    @Operation(summary = "总部为加盟门店开通员工账号并指派岗位")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<StaffAccountOnboardService.Result> open(@PathVariable("orgId") @Positive long orgId,
            @Valid @RequestBody MemberRequest request, HttpServletResponse response) {
        Long actor = SecurityFrameworkUtils.getLoginUserId();
        if (actor == null) throw new ServiceException(401, "请先登录");
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        return success(service.openFromHeadquarters(
                orgId, request.name(), request.mobile(), request.roleCode(), request.teamId(), actor));
    }
}
