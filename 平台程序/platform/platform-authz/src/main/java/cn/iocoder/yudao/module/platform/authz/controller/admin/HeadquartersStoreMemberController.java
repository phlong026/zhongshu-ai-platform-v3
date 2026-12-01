package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.security.core.util.SecurityFrameworkUtils;
import cn.iocoder.yudao.module.platform.authz.service.StaffAccountOnboardService;
import cn.iocoder.yudao.module.platform.org.DepartureHandoverService;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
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
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@Tag(name = "平台 - 总部门店成员管理")
@RestController
@RequestMapping("/platform/org/directory/{orgId}")
@PreAuthorize("@ss.hasPermission('platform:org:onboard') && @ss.hasRole('super_admin')")
@Validated
public class HeadquartersStoreMemberController {
    private final StaffAccountOnboardService service;
    private final DepartureHandoverService handover;

    public HeadquartersStoreMemberController(StaffAccountOnboardService service, DepartureHandoverService handover) {
        this.service = service;
        this.handover = handover;
    }

    public record MemberRequest(@Positive Long userId,
                                Boolean createNew,
                                @Size(max = 20, message = "姓名最长 20 字") String name,
                                @Pattern(regexp = "1\\d{10}", message = "请输入11位员工手机号") String mobile,
                                @NotBlank(message = "请选择员工岗位") @Size(max = 64) String roleCode,
                                @Positive Long teamId) { }

    public record BossRequest(@Positive Long userId,
                              @Size(max = 20, message = "姓名最长 20 字") String name,
                              @Pattern(regexp = "1\\d{10}", message = "请输入11位手机号") String mobile) { }

    @GetMapping("/boss-accounts")
    @Operation(summary = "查询加盟商主联系人及共同老板账号")
    public CommonResult<List<StaffAccountOnboardService.BossAccount>> bossAccounts(
            @PathVariable("orgId") @Positive long orgId) {
        return success(service.headquartersBossAccounts(orgId));
    }

    public record BossStatusRequest(@NotNull Boolean active,
                                    @NotBlank @Size(max = 500) String reason,
                                    @NotBlank @Size(max = 100) String requestKey) { }

    @PutMapping("/boss-accounts/{userId}/status")
    @Operation(summary = "总部停用或恢复共同老板在本门店的老板身份")
    public CommonResult<Boolean> bossStatus(@PathVariable("orgId") @Positive long orgId,
            @PathVariable("userId") @Positive long userId, @Valid @RequestBody BossStatusRequest request) {
        service.setBossStatusFromHeadquarters(orgId, userId, request.active(), request.reason(),
                request.requestKey(), actor());
        return success(true);
    }

    @PostMapping("/boss-accounts")
    @Operation(summary = "总部为现有加盟商新增独立老板账号")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<StaffAccountOnboardService.Result> openBoss(@PathVariable("orgId") @Positive long orgId,
            @Valid @RequestBody BossRequest request, HttpServletResponse response) {
        long actor = actor();
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        if (request.userId() != null) {
            if (request.name() != null || request.mobile() != null) {
                throw new ServiceException(400, "选已有人员时请仅传人员编号");
            }
        } else if (request.name() == null || request.name().isBlank() || request.mobile() == null) {
            throw new ServiceException(400, "新建人员请填写姓名和手机号");
        }
        return success(service.openBossFromHeadquarters(orgId, request.userId(), request.name(), request.mobile(), actor));
    }

    public record AppointmentRequest(@NotBlank(message = "请选择目标岗位") @Size(max = 64) String roleCode,
                                     @Positive Long teamId) { }

    public record HandoverRequest(@NotNull @Positive Long fromUserId,
                                  Map<@NotBlank @Size(max = 64) String, @Positive Long> receivers) { }

    public record HandoverPreview(List<DepartureHandoverService.HandoverItem> items,
                                  Map<String, List<StaffAccountOnboardService.HandoverCandidate>> candidatesByDomain) { }

    @GetMapping("/member-options")
    @Operation(summary = "查询启用门店的员工岗位与部门")
    public CommonResult<StaffAccountOnboardService.MemberOptions> options(@PathVariable("orgId") @Positive long orgId) {
        return success(service.headquartersMemberOptions(orgId));
    }

    @GetMapping("/member-candidates")
    @Operation(summary = "在本租户按姓名、手机号或账号查找最多20个可复用成员")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<List<StaffAccountOnboardService.MemberCandidate>> candidates(
            @PathVariable("orgId") @Positive long orgId, @RequestParam("keyword") String keyword,
            HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        return success(service.headquartersMemberCandidates(orgId, keyword, actor()));
    }

    @PostMapping("/member-accounts")
    @Operation(summary = "复用已有人员账号或开通新账号并指派门店岗位")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<StaffAccountOnboardService.Result> open(@PathVariable("orgId") @Positive long orgId,
            @Valid @RequestBody MemberRequest request, HttpServletResponse response) {
        long actor = actor();
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        if (request.userId() != null) {
            if (Boolean.TRUE.equals(request.createNew()) || request.name() != null || request.mobile() != null) {
                throw new ServiceException(400, "选已有人员时请仅传人员编号");
            }
            return success(service.openExistingFromHeadquarters(
                    orgId, request.userId(), request.roleCode(), request.teamId(), actor));
        }
        if (request.name() == null || request.name().isBlank() || request.mobile() == null) {
            throw new ServiceException(400, "新建人员请填写姓名和手机号");
        }
        if (Boolean.TRUE.equals(request.createNew())) {
            return success(service.openNewFromHeadquarters(
                    orgId, request.name(), request.mobile(), request.roleCode(), request.teamId(), actor));
        }
        return success(service.openFromHeadquarters(
                orgId, request.name(), request.mobile(), request.roleCode(), request.teamId(), actor));
    }

    @GetMapping("/member-appointments")
    @Operation(summary = "查询该人员在当前门店的有效任职")
    public CommonResult<List<StaffAccountOnboardService.MemberAppointment>> appointments(
            @PathVariable("orgId") @Positive long orgId, @RequestParam("userId") @Positive long userId) {
        return success(service.headquartersMemberAppointments(orgId, userId));
    }

    @PutMapping("/member-appointments/{postId}")
    @Operation(summary = "调整当前门店的普通员工任职")
    public CommonResult<Boolean> adjust(@PathVariable("orgId") @Positive long orgId,
            @PathVariable("postId") @Positive long postId, @Valid @RequestBody AppointmentRequest request) {
        long actor = actor();
        service.requireHeadquartersAppointmentRole(orgId, request.roleCode());
        handover.adjustPostInOrg(orgId, postId, request.roleCode(), request.teamId(), actor);
        return success(true);
    }

    @DeleteMapping("/member-appointments/{postId}")
    @Operation(summary = "核验在途事项并撤销当前门店的一条普通员工任职")
    public CommonResult<Boolean> revoke(@PathVariable("orgId") @Positive long orgId,
            @PathVariable("postId") @Positive long postId) {
        long actor = actor();
        service.requireHeadquartersActiveStore(orgId);
        handover.revokePostInOrg(orgId, postId, actor);
        return success(true);
    }

    @GetMapping("/member-handover-preview")
    @Operation(summary = "预览当前门店的待交接事项和接收人")
    public CommonResult<HandoverPreview> handoverPreview(
            @PathVariable("orgId") @Positive long orgId, @RequestParam("userId") @Positive long userId) {
        service.requireHeadquartersDeparture(orgId, userId);
        var items = handover.preview(orgId, userId);
        if (items.stream().noneMatch(item -> item.inFlight() > 0)) {
            return success(new HandoverPreview(items, Map.of()));
        }
        var rolesByDomain = handover.receiverRoleCodesByDomain();
        var candidates = service.headquartersHandoverCandidates(orgId, userId);
        var byDomain = new LinkedHashMap<String, List<StaffAccountOnboardService.HandoverCandidate>>();
        for (var item : items) {
            if (item.inFlight() <= 0) continue;
            var roleCodes = rolesByDomain.get(item.domain());
            var eligible = new LinkedHashMap<String, StaffAccountOnboardService.HandoverCandidate>();
            if (roleCodes != null) {
                for (var candidate : candidates) {
                    if (roleCodes.isEmpty() || roleCodes.contains(candidate.roleCode())) {
                        eligible.putIfAbsent(candidate.userId(), candidate);
                    }
                }
            }
            byDomain.put(item.domain(), List.copyOf(eligible.values()));
        }
        return success(new HandoverPreview(items, byDomain));
    }

    @PostMapping("/member-handover")
    @Operation(summary = "交接当前门店的在途事项并撤销离职人员在该门店的任职")
    public CommonResult<DepartureHandoverService.HandoverResult> handover(
            @PathVariable("orgId") @Positive long orgId, @Valid @RequestBody HandoverRequest request) {
        long actor = actor();
        service.requireHeadquartersDeparture(orgId, request.fromUserId());
        return success(handover.handoverActiveStore(orgId, request.fromUserId(), request.receivers(), actor));
    }

    private long actor() {
        Long userId = SecurityFrameworkUtils.getLoginUserId();
        if (userId == null) throw new ServiceException(401, "请先登录");
        return userId;
    }
}
