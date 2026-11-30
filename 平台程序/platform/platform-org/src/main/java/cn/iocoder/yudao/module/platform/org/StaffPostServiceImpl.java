package cn.iocoder.yudao.module.platform.org;

import cn.iocoder.yudao.module.platform.org.dal.*;
import jakarta.annotation.Resource;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.*;
import java.util.stream.Collectors;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.platform.org.enums.PlatformOrgErrorCodes.*;

@Service
public class StaffPostServiceImpl implements StaffPostService {

    /** 系统发起的撤销操作者编号（M01-T01 用户删除回收；非人工操作） */
    private static final long REVOKED_BY_SYSTEM = 0L;

    @Resource
    private StaffPostMapper staffPostMapper;
    @Resource
    private PostTemplateMapper postTemplateMapper;
    @Resource
    private OrgUnitMapper orgUnitMapper;
    @Resource
    private SystemDirectory systemDirectory;
    /** 钱包会话撤权回调（franchise-org 实现；组装裁剪时静默跳过） */
    @Resource
    private ObjectProvider<WalletSessionRevocation> walletSessionRevocation;

    @Override
    @Transactional(rollbackFor = Exception.class)
    public long assignPost(long userId, long orgId, String roleCode, Long teamId, long operatorUserId) {
        PostTemplateDO template = postTemplateMapper.selectById(roleCode);
        if (template == null) {
            throw exception(POST_TEMPLATE_NOT_FOUND);
        }
        // 09 钱包会话桥接撤权协议：锁序=用户→组织（岗位新增/发卡与成员停用/组织停用经行锁互斥）
        // M01-T01：advisory 用户锁先行——零历史岗位用户的行锁为空集，与删除回收并发须靠本锁串行化
        staffPostMapper.lockUserAdvisoryForWrite(userId);
        staffPostMapper.lockUserPostsForShare(userId);
        orgUnitMapper.lockOrgForShare(orgId);
        OrgUnitDO org = orgUnitMapper.selectById(orgId);
        if (org == null || !org.isOrg()) {
            throw exception(ORG_NOT_FOUND);
        }
        if (!org.isActive()) {
            throw exception(ORG_DISABLED);
        }
        if (!template.allows(org.getOrgType())) {
            throw exception(POST_NOT_ALLOWED_FOR_ORG);
        }
        if (teamId != null) {
            OrgUnitDO team = orgUnitMapper.selectById(teamId);
            if (team == null || team.isOrg() || team.getOrgId() != orgId) {
                throw exception(TEAM_NOT_IN_ORG);
            }
        }
        if (!systemDirectory.userExists(userId)) {
            throw exception(USER_NOT_FOUND);
        }
        if (systemDirectory.roleIdByCode(roleCode) == null) {
            throw exception(ROLE_NOT_CONFIGURED);
        }
        if (staffPostMapper.existsActive(userId, orgId, roleCode)) {
            throw exception(POST_ALREADY_ACTIVE);
        }
        StaffPostDO post = new StaffPostDO().setUserId(userId).setOrgId(orgId).setRoleCode(roleCode)
                .setTeamId(teamId).setStatus(StaffPostDO.STATUS_ACTIVE).setCreatedBy(operatorUserId);
        try {
            staffPostMapper.insert(post);
        } catch (DuplicateKeyException e) { // 并发重复分配，被部分唯一索引拦下
            throw exception(POST_ALREADY_ACTIVE);
        }
        syncUserRoles(userId);
        return post.getId();
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void revokePost(long postId, long operatorUserId) {
        revokePost(postId, operatorUserId, false);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void revokePostForHeadquarters(long postId, long operatorUserId) {
        revokePost(postId, operatorUserId, true);
    }

    private void revokePost(long postId, long operatorUserId, boolean headquarters) {
        StaffPostDO post = lockRevocablePost(postId, headquarters);
        markRevoked(postId, operatorUserId);
        syncUserRoles(post.getUserId());
        walletSessionRevocation.ifAvailable(cb -> cb.revokeForUserOrgs(post.getUserId(), List.of(post.getOrgId())));
    }

    private void markRevoked(long postId, long operatorUserId) {
        staffPostMapper.updateById(new StaffPostDO().setId(postId).setStatus(StaffPostDO.STATUS_REVOKED)
                .setRevokedAt(OffsetDateTime.now()).setRevokedBy(operatorUserId));
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public StaffPostDO validateRevokePost(long postId) {
        return lockRevocablePost(postId, false);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY, rollbackFor = Exception.class)
    public StaffPostDO lockEmployeePostInOrg(long orgId, long postId) {
        return lockEmployeePost(orgId, postId).post();
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY, rollbackFor = Exception.class)
    public void replaceEmployeePostInOrg(long orgId, long postId, String roleCode, Long teamId, long operatorUserId) {
        LockedPost locked = lockEmployeePost(orgId, postId);
        StaffPostDO previous = locked.post();
        if (!MemberRolePolicy.isEmployeeRole(roleCode)) {
            throw exception(STAFF_RESERVED_ROLE);
        }
        if (Objects.equals(previous.getRoleCode(), roleCode) && Objects.equals(previous.getTeamId(), teamId)) {
            return;
        }
        if (!systemDirectory.userUsable(previous.getUserId())) {
            throw exception(STAFF_GLOBAL_RESUME_FORBIDDEN);
        }
        if (teamId != null) {
            OrgUnitDO team = orgUnitMapper.selectById(teamId);
            if (team == null || team.isOrg() || team.getOrgId() != orgId
                    || !team.isActive() || systemDirectory.deptUnavailable(teamId)) {
                throw exception(TEAM_NOT_IN_ORG);
            }
            PostTemplateDO template = postTemplateMapper.selectById(roleCode);
            if (template == null) throw exception(POST_TEMPLATE_NOT_FOUND);
            if (!MemberRolePolicy.allowsTeamLine(template.getLine(), team.getLine())) {
                throw exception(POST_TEAM_LINE_MISMATCH);
            }
        }

        if (!systemDirectory.lockEnabledRoleForAssignment(roleCode)) {
            throw exception(ROLE_NOT_CONFIGURED).setMessage("所选员工岗位对应的角色未启用");
        }
        StaffPostDO replacement = new StaffPostDO().setUserId(previous.getUserId()).setRoleCode(roleCode);
        if (!isEffectiveManager(replacement)) {
            requireRevocable(locked.org(), locked.activePosts(), List.of(previous), false);
        }
        // 同岗换团队也保留旧记录，唯一索引要求旧任职先撤销。新任职失败会一并回滚。
        markRevoked(postId, operatorUserId);
        assignPost(previous.getUserId(), orgId, roleCode, teamId, operatorUserId);
        walletSessionRevocation.ifAvailable(cb -> cb.revokeForUserOrgs(previous.getUserId(), List.of(orgId)));
    }

    private record LockedPost(OrgUnitDO org, List<StaffPostDO> activePosts, StaffPostDO post) {
    }

    private LockedPost lockEmployeePost(long orgId, long postId) {
        LockedPost locked = lockActivePost(postId, orgId);
        if (!locked.org().isActive() || systemDirectory.deptUnavailable(orgId)) {
            throw exception(ORG_DISABLED);
        }
        if (!MemberRolePolicy.isEmployeeRole(locked.post().getRoleCode())) {
            throw exception(STAFF_RESERVED_ROLE);
        }
        return locked;
    }

    private StaffPostDO lockRevocablePost(long postId, boolean headquarters) {
        LockedPost locked = lockActivePost(postId, null);
        requireRevocable(locked.org(), locked.activePosts(), List.of(locked.post()), headquarters);
        return locked.post();
    }

    private LockedPost lockActivePost(long postId, Long expectedOrgId) {
        StaffPostDO probe = staffPostMapper.selectById(postId);
        if (probe == null || expectedOrgId != null && !expectedOrgId.equals(probe.getOrgId())) {
            throw exception(POST_NOT_FOUND);
        }
        // 用户行在组织锁之前持有。替换需要重新指派，提前锁此用户的全部任职行。
        staffPostMapper.lockUserAdvisoryForWrite(probe.getUserId());
        if (expectedOrgId != null) {
            staffPostMapper.lockUserPostsForUpdate(probe.getUserId());
        } else {
            staffPostMapper.lockPostForUpdate(postId);
        }
        OrgUnitDO org = lockRevocationOrg(probe.getOrgId());
        List<StaffPostDO> activePosts = staffPostMapper.selectActiveByOrg(org.getDeptId());
        StaffPostDO post = activePosts.stream().filter(p -> p.getId() == postId).findFirst()
                .orElseThrow(() -> exception(POST_NOT_FOUND));
        return new LockedPost(org, activePosts, post);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void revokeAllForDeletedUser(long userId) {
        // 09 撤权协议：先取用户全部岗位行排他锁（覆盖其全部组织，堵跨组织窗口）
        // M01-T01：advisory 用户锁先行，堵「删除回收与首次分配并发」的零岗位窗口（Codex R1 P2-4）
        staffPostMapper.lockUserAdvisoryForWrite(userId);
        staffPostMapper.lockUserPostsForUpdate(userId);
        List<StaffPostDO> actives = staffPostMapper.selectActiveByUser(userId);
        if (actives.isEmpty()) {
            return; // 无有效任职：幂等返回，不触发钱包调用
        }
        for (StaffPostDO post : actives) {
            staffPostMapper.updateById(new StaffPostDO().setId(post.getId()).setStatus(StaffPostDO.STATUS_REVOKED)
                    .setRevokedAt(OffsetDateTime.now()).setRevokedBy(REVOKED_BY_SYSTEM));
        }
        syncUserRoles(userId);
        // 按曾任职组织吊销钱包会话（含此前已撤销组织，覆盖孤儿会话）；与状态修改同事务
        List<Long> orgIds = staffPostMapper.selectOrgIdsEverHeld(userId);
        walletSessionRevocation.ifAvailable(cb -> cb.revokeForUserOrgs(userId, orgIds));
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public long createStaffInOrg(long orgId, String name, String mobile, String roleCode, Long teamId, long operatorUserId) {
        return createStaffInOrg(orgId, null, name, mobile, roleCode, teamId, operatorUserId);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public long createStaffInOrg(long orgId, Long requestedUserId, String name, String mobile, String roleCode,
                                 Long teamId, long operatorUserId) {
        Long existing;
        if (requestedUserId == null) {
            existing = systemDirectory.userIdByMobile(mobile);
        } else {
            existing = validateRequestedUser(requestedUserId, mobile);
        }
        long userId = existing != null ? existing : systemDirectory.createUser(name, mobile, orgId);
        // 同一事务：新账号指派失败整体回滚（不留孤立账号）；已有账号原资料不在本事务内、自然保留
        return findOrAssignValidated(userId, orgId, roleCode, teamId, operatorUserId);
    }

    private long validateRequestedUser(long userId, String mobile) {
        SystemDirectory.UserBrief user = systemDirectory.usersByIds(List.of(userId)).stream()
                .filter(candidate -> candidate.userId() == userId)
                .findFirst()
                .orElseThrow(() -> exception(USER_NOT_FOUND));
        if (!Objects.equals(user.mobile(), mobile)) {
            throw exception(STAFF_USER_MOBILE_MISMATCH);
        }
        return userId;
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public long assignPostInOrg(long userId, long orgId, String roleCode, Long teamId, long operatorUserId) {
        return findOrAssignValidated(userId, orgId, roleCode, teamId, operatorUserId);
    }

    /** M01-T03：同组织同岗位幂等语义 + teamId 冲突校验（一致幂等返回，不一致显式拒绝，不静默改部门）。
     * Codex R1 P2-1：advisory+行锁先于查询——并发首指派时后进请求在锁后必命中已插入行，
     * 同 team 幂等返回原 postId、异 team 得到 015，而非 assignPost 的 006。 */
    private long findOrAssignValidated(long userId, long orgId, String roleCode, Long teamId, long operatorUserId) {
        staffPostMapper.lockUserAdvisoryForWrite(userId);
        staffPostMapper.lockUserPostsForUpdate(userId);
        List<StaffPostDO> actives = staffPostMapper.selectActiveByUser(userId);
        java.util.Optional<StaffPostDO> existing = actives.stream()
                .filter(p -> p.getOrgId() == orgId && roleCode.equals(p.getRoleCode()))
                .findFirst();
        if (existing.isPresent()) {
            StaffPostDO post = existing.get();
            if (!java.util.Objects.equals(post.getTeamId(), teamId)) {
                throw exception(POST_TEAM_CONFLICT);
            }
            return post.getId();
        }
        return assignPost(userId, orgId, roleCode, teamId, operatorUserId);
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void revokeAllInOrg(long userId, long orgId, long operatorUserId) {
        List<StaffPostDO> actives = lockRevocablePostsInOrg(userId, orgId, false);
        if (actives.isEmpty()) {
            return; // 本组织无有效任职：幂等返回
        }
        for (StaffPostDO post : actives) {
            staffPostMapper.updateById(new StaffPostDO().setId(post.getId()).setStatus(StaffPostDO.STATUS_REVOKED)
                    .setRevokedAt(OffsetDateTime.now()).setRevokedBy(operatorUserId));
        }
        syncUserRoles(userId);
        walletSessionRevocation.ifAvailable(cb -> cb.revokeForUserOrgs(userId, List.of(orgId)));
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void validateRevokeAllInOrg(long userId, long orgId) {
        lockRevocablePostsInOrg(userId, orgId, false);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY, rollbackFor = Exception.class)
    public void validateActiveStoreHandover(long userId, long orgId) {
        lockRevocablePostsInOrg(userId, orgId, true);
    }

    private List<StaffPostDO> lockRevocablePostsInOrg(long userId, long orgId, boolean activeStoreRequired) {
        staffPostMapper.lockUserAdvisoryForWrite(userId);
        staffPostMapper.lockUserPostsForUpdate(userId);
        OrgUnitDO org = lockRevocationOrg(orgId);
        if (activeStoreRequired) {
            if (!"store".equals(org.getOrgType())) {
                throw exception(ORG_NOT_FOUND);
            }
            if (!org.isActive() || systemDirectory.deptUnavailable(orgId)) {
                throw exception(ORG_DISABLED);
            }
        }
        List<StaffPostDO> activePosts = staffPostMapper.selectActiveByOrg(orgId);
        List<StaffPostDO> removed = activePosts.stream().filter(p -> p.getUserId() == userId).toList();
        if (activeStoreRequired && removed.isEmpty()) {
            throw exception(HANDOVER_SOURCE_NO_POST).setMessage("该员工在本门店已无有效任职，请刷新成员列表");
        }
        requireRevocable(org, activePosts, removed, false);
        return removed;
    }

    private OrgUnitDO lockRevocationOrg(long orgId) {
        if (orgUnitMapper.lockOrgForUpdate(orgId) == null) {
            throw exception(ORG_NOT_FOUND);
        }
        OrgUnitDO org = orgUnitMapper.selectById(orgId);
        if (org == null || !org.isOrg()) {
            throw exception(ORG_NOT_FOUND);
        }
        return org;
    }

    private void requireRevocable(OrgUnitDO org, List<StaffPostDO> activePosts,
                                  List<StaffPostDO> removed, boolean headquarters) {
        if (!headquarters) {
            removed.forEach(post -> MemberRolePolicy.requireRevocable(org.getOrgType(), post.getRoleCode()));
        }
        if (removed.isEmpty() || !org.isActive() || systemDirectory.deptUnavailable(org.getDeptId())) {
            return;
        }
        Set<Long> removedIds = removed.stream().map(StaffPostDO::getId).collect(Collectors.toSet());
        // 与当前岗位授权使用同一权限口径；不能把已停用用户或没有管理权限的负责人当作接任人。
        boolean removesManager = removed.stream().anyMatch(this::isEffectiveManager);
        boolean keepsManager = activePosts.stream().anyMatch(post -> !removedIds.contains(post.getId())
                && isEffectiveManager(post));
        if (removesManager && !keepsManager) {
            throw exception(STAFF_LAST_MANAGER);
        }
    }

    private boolean isEffectiveManager(StaffPostDO post) {
        return postTemplateMapper.selectById(post.getRoleCode()) != null
                && systemDirectory.roleHasPermission(post.getRoleCode(), "platform:org:manage")
                && systemDirectory.userUsable(post.getUserId());
    }

    @Override
    @Transactional(rollbackFor = Exception.class)
    public void revalidateActivePost(long userId, long postId) {
        // M01-T01：锁用户全部岗位行至调用方（发卡）事务提交，堵外呼暂停窗口（Codex R1 P1-3）
        staffPostMapper.lockUserPostsForUpdate(userId);
        if (findActivePost(userId, postId).isEmpty()) {
            throw exception(POST_NOT_FOUND);
        }
    }

    @Override
    public List<StaffPostDO> listActivePosts(long userId) {
        return staffPostMapper.selectActiveByUser(userId);
    }

    @Override
    public Optional<PostSnapshot> findActivePost(long userId, long postId) {
        StaffPostDO post = staffPostMapper.selectById(postId);
        if (post == null || post.getUserId() != userId || !StaffPostDO.STATUS_ACTIVE.equals(post.getStatus())) {
            return Optional.empty();
        }
        // M01-T01 纵深防线：删除/停用账号的残留任职不得形成有效快照（旧令牌即使漏清也办理不了业务）
        if (!systemDirectory.userUsable(userId)) {
            return Optional.empty();
        }
        OrgUnitDO org = orgUnitMapper.selectById(post.getOrgId());
        PostTemplateDO template = postTemplateMapper.selectById(post.getRoleCode());
        if (org == null || !org.isActive() || template == null || systemDirectory.deptUnavailable(org.getDeptId())) {
            return Optional.empty();
        }
        boolean lead = Boolean.TRUE.equals(template.getLead());
        Set<Long> managed = lead && post.getTeamId() != null
                ? Set.copyOf(systemDirectory.deptAndDescendants(post.getTeamId()))
                : Set.of();
        return Optional.of(new PostSnapshot(post.getId(), userId, org.getDeptId(), org.getOrgType(),
                post.getRoleCode(), post.getTeamId(), lead, managed));
    }

    @Override
    public Optional<StaffPostDO> getPost(long postId) {
        StaffPostDO post = staffPostMapper.selectById(postId);
        return post != null && StaffPostDO.STATUS_ACTIVE.equals(post.getStatus()) ? Optional.of(post) : Optional.empty();
    }

    @Override
    public List<StaffPostDO> listOrgPosts(long orgId) {
        return staffPostMapper.selectActiveByOrg(orgId);
    }

    @Override
    public List<StaffPostDO> listActivePostsInOrg(long orgId, String roleCode) {
        return staffPostMapper.selectActiveByOrgAndRole(orgId, roleCode);
    }

    @Override
    public List<Long> listOrgIdsEverHeld(long userId) {
        return staffPostMapper.selectOrgIdsEverHeld(userId);
    }

    @Override
    public boolean roleHas(String roleCode, String wanted) {
        if (Objects.equals(roleCode, wanted)) {
            return true;
        }
        PostTemplateDO template = postTemplateMapper.selectById(roleCode);
        return template != null && Objects.equals(template.getInheritsRoleCode(), wanted);
    }

    /**
     * 用户角色 = 平台岗位之外的原有角色（如超级管理员，不受平台管理）+ 全部有效任职对应的角色。
     */
    private void syncUserRoles(long userId) {
        Set<Long> platformRoleIds = postTemplateMapper.selectList().stream()
                .map(t -> systemDirectory.roleIdByCode(t.getRoleCode()))
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());
        Set<Long> roles = new HashSet<>(systemDirectory.userRoleIds(userId));
        roles.removeAll(platformRoleIds);
        for (StaffPostDO post : staffPostMapper.selectActiveByUser(userId)) {
            roles.add(systemDirectory.roleIdByCode(post.getRoleCode()));
        }
        systemDirectory.replaceUserRoles(userId, roles);
    }

}
