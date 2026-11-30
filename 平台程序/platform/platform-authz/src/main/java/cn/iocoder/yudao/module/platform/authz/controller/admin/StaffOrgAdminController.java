package cn.iocoder.yudao.module.platform.authz.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.authz.enums.PlatformAuthzErrorCodes;
import cn.iocoder.yudao.module.platform.authz.service.StaffAccountOnboardService;
import cn.iocoder.yudao.module.platform.org.DepartureHandoverService;
import cn.iocoder.yudao.module.platform.org.OrgService;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import cn.iocoder.yudao.module.platform.org.StaffHandoverHistoryQuery;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.org.dal.OrgUnitDO;
import cn.iocoder.yudao.module.platform.org.dal.StaffPostDO;
import cn.iocoder.yudao.module.platform.org.enums.PlatformOrgErrorCodes;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.annotation.Resource;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;
import static cn.iocoder.yudao.module.platform.authz.enums.PlatformAuthzErrorCodes.POST_REQUIRED;

/**
 * 组织成员管理（管理员指派制）：部门、员工录入、岗位指派/撤销、员工停用。
 *
 * <p>关联关系一律由管理员建立（员工登录后经 /platform/posts/mine 发现任职），不开放自助选部门。
 * 操作者仅能管理「当前岗位所在组织」：老板/门店负责人管本店，总部老板管总部。
 */
@Tag(name = "平台 - 组织成员管理")
@RestController
@RequestMapping("/platform/org")
@Validated
public class StaffOrgAdminController {

    @Resource
    private CurrentPost currentPost;
    @Resource
    private StaffPostService staffPostService;
    @Resource
    private OrgService orgService;
    @Resource
    private TeamCommandService teamCommandService;
    @Resource
    private SystemDirectory systemDirectory;
    @Resource
    private StaffAccountOnboardService staffAccountOnboardService;
    // CV01 联验修复（批次#38）：@Resource 按字段名注入撞 bean 名第四课——commission.HandoverService
    // 同简单名已注册（fatjar 全量装配），字段名 handoverService 按名命中错 bean。
    // 字段名与 bean 名严格一致改用 name 显式指定 + 命名带域前缀。
    @Resource(name = "departureHandoverService")
    private DepartureHandoverService handoverService;
    @Resource
    private StaffHandoverHistoryQuery handoverHistory;

    public record Team(long deptId, long orgId, String name, String line) {
    }

    public record PostTemplate(String roleCode, String line, boolean lead) {
    }

    public record StaffRow(long postId, long userId, String name, String mobile, boolean active,
                           String roleCode, Long teamId, String teamName, String createTime, String loginName) {
        public StaffRow(long postId, long userId, String name, String mobile, boolean active, String roleCode,
                        Long teamId, String teamName, String createTime) {
            this(postId, userId, name, mobile, active, roleCode, teamId, teamName, createTime, null);
        }
    }

    public record CreateStaffReqVO(@NotNull(message = "组织不能为空") Long orgId,
                                   Long userId,
                                   @NotBlank(message = "姓名不能为空") @Size(max = 20, message = "姓名最长 20 字") String name,
                                   @NotBlank(message = "手机号不能为空") @Pattern(regexp = "1\\d{10}", message = "手机号格式不正确") String mobile,
                                   @NotBlank(message = "岗位不能为空") @Size(max = 64) String roleCode,
                                   Long teamId) {
    }

    public record AssignPostReqVO(@NotNull(message = "组织不能为空") Long orgId,
                                  @NotNull(message = "员工不能为空") Long userId,
                                  @NotBlank(message = "岗位不能为空") @Size(max = 64) String roleCode,
                                  Long teamId) {
    }

    public record CreateTeamReqVO(@NotNull(message = "组织不能为空") Long orgId,
                                  @NotBlank(message = "部门名称不能为空") @Size(max = 32, message = "部门名称最长 32 字") String name,
                                  @Size(max = 32) String line) {
    }

    public record StaffStatusReqVO(@NotNull(message = "员工不能为空") Long userId,
                                   boolean active) {
    }

    public record StaffHandoverReqVO(@NotNull(message = "组织不能为空") Long orgId,
                                     @NotNull(message = "被交接人不能为空") Long fromUserId,
                                     Long toUserId,
                                     @Size(max = 32) Map<@NotBlank @Size(max = 64) String, @NotNull Long> receivers) {
        public StaffHandoverReqVO(Long orgId, Long fromUserId, Long toUserId) {
            this(orgId, fromUserId, toUserId, null);
        }
    }

    public record StaffEmergencyRevokeReqVO(@NotNull(message = "组织不能为空") Long orgId,
                                            @NotNull(message = "被撤权人不能为空") Long userId) {
    }

    @GetMapping("/teams")
    @Operation(summary = "组织内的部门列表")
    @PreAuthorize("@post.has('platform:org:query')")
    public CommonResult<List<Team>> teams(@RequestParam("orgId") long orgId) {
        requireScope(orgId);
        return success(orgService.listTeams(orgId).stream()
                .map(unit -> new Team(unit.getDeptId(), unit.getOrgId(),
                        systemDirectory.deptName(unit.getDeptId()), unit.getLine()))
                .toList());
    }

    @GetMapping("/post-templates")
    @Operation(summary = "当前组织类型可指派的岗位模板")
    @PreAuthorize("@post.has('platform:org:query')")
    public CommonResult<List<PostTemplate>> postTemplates(@RequestParam("orgId") long orgId) {
        requireScope(orgId);
        return success(orgService.listPostTemplates(orgId).stream()
                .filter(template -> cn.iocoder.yudao.module.platform.org.MemberRolePolicy.isAssignable(currentPost.require().orgType(), template.getRoleCode()))
                .map(template -> new PostTemplate(template.getRoleCode(), template.getLine(),
                        Boolean.TRUE.equals(template.getLead())))
                .toList());
    }

    @PostMapping("/teams")
    @Operation(summary = "在组织内新建部门")
    @PreAuthorize("@post.has('platform:org:manage')")
    public CommonResult<Team> createTeam(@RequestHeader("Idempotency-Key") String idempotencyKey,
                                         @Valid @RequestBody CreateTeamReqVO req) {
        requireScope(req.orgId());
        PostSnapshot post = currentPost.require();
        long deptId = teamCommandService.create(post, idempotencyKey, req.name(), req.line());
        return success(new Team(deptId, req.orgId(), req.name(), req.line()));
    }

    @GetMapping("/staff")
    @Operation(summary = "组织内的成员与任职列表")
    @PreAuthorize("@post.has('platform:org:query')")
    public CommonResult<List<StaffRow>> staff(@RequestParam("orgId") long orgId) {
        requireScope(orgId);
        List<StaffPostDO> posts = staffPostService.listOrgPosts(orgId);
        Map<Long, SystemDirectory.UserBrief> users = usersByPosts(posts);
        Map<Long, String> loginNames = Set.of("boss", "owner").contains(scope().roleCode())
                ? staffAccountOnboardService.loginNamesInOrg(orgId) : Map.of();
        return success(posts.stream().map(post -> {
            SystemDirectory.UserBrief user = users.get(post.getUserId());
            return new StaffRow(post.getId(), post.getUserId(),
                    user == null ? "" : user.name(),
                    user == null ? "" : user.mobile(),
                    user != null && user.active(),
                    post.getRoleCode(), post.getTeamId(),
                    systemDirectory.deptName(post.getTeamId()),
                    post.getCreateTime() == null ? "" : post.getCreateTime().toString(), loginNames.get(post.getUserId()));
        }).toList());
    }

    @PostMapping("/staff")
    @Operation(summary = "录入员工并指派岗位（同号多账号时可用 userId 明确指定）")
    @PreAuthorize("@post.has('platform:org:manage')")
    public CommonResult<StaffRow> createStaff(@Valid @RequestBody CreateStaffReqVO req) {
        requireScope(req.orgId());
        cn.iocoder.yudao.module.platform.org.MemberRolePolicy.requireAssignable(currentPost.require().orgType(), req.roleCode());
        // M01-T05：编排下沉 service（建号+指派同一事务）；M01-T03：teamId 冲突由 service 显式拒绝
        long postId = staffPostService.createStaffInOrg(req.orgId(), req.userId(), req.name(), req.mobile(), req.roleCode(), req.teamId(),
                currentPost.find().orElseThrow(() -> exception(POST_REQUIRED)).userId());
        // Codex R1 P2-3：以任职行 userId 取资料（提交后按可变手机号二次定位可能错配他人或查空）
        StaffPostDO post = staffPostService.getPost(postId).orElseThrow(() -> exception(PlatformOrgErrorCodes.POST_NOT_FOUND));
        return success(row(post, systemDirectory.usersByIds(List.of(post.getUserId())).stream().findFirst().orElse(null)));
    }

    @PostMapping("/posts")
    @Operation(summary = "给已有员工追加岗位（同一岗位幂等返回）")
    @PreAuthorize("@post.has('platform:org:manage')")
    public CommonResult<StaffRow> assignPost(@Valid @RequestBody AssignPostReqVO req) {
        requireScope(req.orgId());
        cn.iocoder.yudao.module.platform.org.MemberRolePolicy.requireAssignable(currentPost.require().orgType(), req.roleCode());
        long postId = staffPostService.assignPostInOrg(req.userId(), req.orgId(), req.roleCode(), req.teamId(),
                currentPost.find().orElseThrow(() -> exception(POST_REQUIRED)).userId());
        return success(row(staffPostService.getPost(postId).orElseThrow(() -> exception(PlatformOrgErrorCodes.POST_NOT_FOUND)),
                systemDirectory.usersByIds(List.of(req.userId())).stream().findFirst().orElse(null)));
    }

    @DeleteMapping("/posts/{postId}")
    @Operation(summary = "撤销任职（员工登录后该岗位立即消失）")
    @PreAuthorize("@post.has('platform:org:manage')")
    @Parameter(name = "postId", description = "任职编号")
    public CommonResult<Boolean> revokePost(@PathVariable("postId") long postId) {
        StaffPostDO post = staffPostService.getPost(postId).orElseThrow(() -> exception(PlatformOrgErrorCodes.POST_NOT_FOUND));
        requireScope(post.getOrgId());
        handoverService.revokePost(postId, currentPost.find().orElseThrow(() -> exception(POST_REQUIRED)).userId());
        return success(true);
    }

    @PostMapping("/staff-status")
    @Operation(summary = "停用员工（本组织任职撤销：M01-T02——其他组织任职不受影响；全局账号停用仅平台管理员经 Web 底座执行）")
    @PreAuthorize("@post.has('platform:org:manage')")
    public CommonResult<Boolean> setStatus(@Valid @RequestBody StaffStatusReqVO req) {
        PostSnapshotView post = scope();
        if (!req.active()) {
            // R01：组织管理员「停用」= 撤销本组织全部任职（org 级），不是全局停用
            boolean belongs = staffPostService.listActivePosts(req.userId()).stream()
                    .anyMatch(p -> p.getOrgId() == post.orgId());
            if (!belongs) {
                throw exception(PlatformOrgErrorCodes.USER_NOT_IN_ORG);
            }
            // 保留旧接口 Boolean 契约，真实撤权/逐域扫描/待分配仍走独立事务编排。
            handoverService.emergencyRevoke(post.orgId(), req.userId(),
                    currentPost.find().orElseThrow(() -> exception(POST_REQUIRED)).userId());
            return success(true);
        }
        // M01-T02：active=true 不再执行全局启用。全局停用账号仅平台管理员可启用；
        // 本组织停职（任职已撤）的恢复路径=重新指派岗位（assign 端点）。
        if (!systemDirectory.userExists(req.userId())) {
            throw exception(PlatformOrgErrorCodes.USER_NOT_FOUND);
        }
        if (!systemDirectory.userUsable(req.userId())) {
            throw exception(PlatformOrgErrorCodes.STAFF_GLOBAL_RESUME_FORBIDDEN);
        }
        if (staffPostService.listActivePosts(req.userId()).stream()
                .anyMatch(p -> p.getOrgId() == post.orgId())) {
            return success(true); // 本就在本组织任职：幂等成功
        }
        if (staffPostService.listOrgIdsEverHeld(req.userId()).stream().anyMatch(o -> o == post.orgId())) {
            // 曾任职本组织、现已撤销（组织级停职）：恢复须重新指派岗位，不能翻转全局账号状态
            throw exception(PlatformOrgErrorCodes.STAFF_RESUME_NEED_ASSIGN);
        }
        throw exception(PlatformOrgErrorCodes.USER_NOT_IN_ORG);
    }

    @PostMapping("/staff-handover")
    @Operation(summary = "正常离职交接（M01-T04：先校验接收人，逐域批量转移在途对象，再撤本组织任职与钱包会话；返回交接清单；失败整体回滚可重试）")
    @PreAuthorize("@post.has('platform:org:manage')")
    public CommonResult<DepartureHandoverService.HandoverResult> handover(@Valid @RequestBody StaffHandoverReqVO req) {
        requireScope(req.orgId());
        long operator = currentPost.find().orElseThrow(() -> exception(POST_REQUIRED)).userId();
        if (req.receivers() == null && req.toUserId() != null) {
            return success(handoverService.handover(req.orgId(), req.fromUserId(), req.toUserId(), operator));
        }
        return success(handoverService.handover(req.orgId(), req.fromUserId(), req.toUserId(), req.receivers(), operator));
    }

    @GetMapping("/staff-handover-preview")
    @Operation(summary = "读取本组织员工的在办交接类别，提交时重新校验")
    @PreAuthorize("@post.has('platform:org:manage')")
    public CommonResult<List<DepartureHandoverService.HandoverItem>> handoverPreview(
            @RequestParam("orgId") long orgId, @RequestParam("fromUserId") long fromUserId) {
        requireScope(orgId);
        return success(handoverService.preview(orgId, fromUserId));
    }

    @PostMapping("/staff-emergency-revoke")
    @Operation(summary = "紧急撤权（M01-T04：立即撤本组织任职与钱包会话，不等待交接；在途对象逐域转入待分配并返回清单）")
    @PreAuthorize("@post.has('platform:org:manage')")
    public CommonResult<DepartureHandoverService.HandoverResult> emergencyRevoke(@Valid @RequestBody StaffEmergencyRevokeReqVO req) {
        requireScope(req.orgId());
        return success(handoverService.emergencyRevoke(req.orgId(), req.userId(),
                currentPost.find().orElseThrow(() -> exception(POST_REQUIRED)).userId()));
    }

    @GetMapping("/handover-pending")
    @Operation(summary = "待分配清单（M01-T04：紧急撤权后在途事项，可对其发起补交接）")
    @PreAuthorize("@post.has('platform:org:query')")
    public CommonResult<List<DepartureHandoverService.PendingRow>> handoverPending(@RequestParam("orgId") long orgId) {
        requireScope(orgId);
        return success(handoverService.listPending(orgId));
    }

    @GetMapping("/handover-sources")
    @Operation(summary = "分页查找本组织曾任职员工，用于补交接历史遗留事项")
    @PreAuthorize("@post.has('platform:org:manage')")
    public CommonResult<StaffHandoverHistoryQuery.Page> handoverSources(
            @RequestParam("orgId") long orgId,
            @RequestParam("keyword") String keyword,
            @RequestParam(value = "pageNo", defaultValue = "1") int pageNo) {
        requireScope(orgId);
        return success(handoverHistory.search(orgId, keyword, pageNo));
    }

    // ===== 范围与组装 =====

    private record PostSnapshotView(long postId, long userId, long orgId, String roleCode) {
    }

    private PostSnapshotView scope() {
        return currentPost.find()
                .map(p -> new PostSnapshotView(p.postId(), p.userId(), p.orgId(), p.roleCode()))
                .orElseThrow(() -> exception(POST_REQUIRED));
    }

    /** 只能管理当前岗位所在组织（越权即拒绝，权限码之外的第二道校验） */
    private void requireScope(long orgId) {
        PostSnapshotView post = scope();
        if (post.orgId() != orgId) {
            throw exception(PlatformAuthzErrorCodes.ORG_SCOPE_FORBIDDEN);
        }
    }

    private Map<Long, SystemDirectory.UserBrief> usersByPosts(List<StaffPostDO> posts) {
        Set<Long> ids = posts.stream().map(StaffPostDO::getUserId)
                .collect(Collectors.toCollection(LinkedHashSet::new));
        return systemDirectory.usersByIds(ids).stream()
                .collect(Collectors.toMap(SystemDirectory.UserBrief::userId, Function.identity()));
    }

    private StaffRow row(StaffPostDO post, SystemDirectory.UserBrief user) {
        return new StaffRow(post.getId(), post.getUserId(),
                user == null ? "" : user.name(),
                user == null ? "" : user.mobile(),
                user != null && user.active(),
                post.getRoleCode(), post.getTeamId(),
                systemDirectory.deptName(post.getTeamId()),
                post.getCreateTime() == null ? "" : post.getCreateTime().toString());
    }

}
