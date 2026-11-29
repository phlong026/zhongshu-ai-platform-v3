package cn.iocoder.yudao.module.platform.org;

import java.util.Collection;
import java.util.List;
import java.util.Set;

/**
 * 平台组织模块对 yudao 系统模块（部门、角色、用户）的最小依赖面。
 * 生产实现为 {@link YudaoSystemDirectory}；测试中替换为内存实现，避免引入 yudao 的全部系统表。
 */
public interface SystemDirectory {

    /** 在 parentDeptId 下新建部门（null 表示根），返回部门编号 */
    long createDept(Long parentDeptId, String name);

    /** 部门自身及全部下级部门编号 */
    Set<Long> deptAndDescendants(long deptId);

    /** 岗位编码对应的 yudao 角色编号；未配置返回 null */
    Long roleIdByCode(String roleCode);

    /** 在任职写入事务内锁定仍启用的业务角色。 */
    default boolean lockEnabledRoleForAssignment(String roleCode) {
        return roleIdByCode(roleCode) != null;
    }

    boolean userExists(long userId);

    /**
     * 用户存在且启用（M01-T01 任职校验纵深：删除/停用账号的残留任职不得形成有效快照）。
     * 默认按存在性判定；生产实现须同时校验启用状态。
     */
    default boolean userUsable(long userId) {
        return userExists(userId);
    }

    Set<Long> userRoleIds(long userId);

    /** 用给定集合整体替换用户的角色 */
    void replaceUserRoles(long userId, Set<Long> roleIds);

    /**
     * 岗位对应的角色（须为启用状态）是否拥有该权限码。
     * 与 yudao 一致采用严格模式：权限码找不到对应菜单时视为没有权限。
     */
    boolean roleHasPermission(String roleCode, String permission);

    // ===== 成员管理（组织管理员指派制）=====

    /** 员工简要视图（列表展示用） */
    record UserBrief(long userId, String name, String mobile, boolean active) {
    }

    /**
     * 按手机号查用户编号；不存在返回 null。
     * 多账号时仅允许唯一有效任职账号消歧，其余情况显式拒绝。
     */
    Long userIdByMobile(String mobile);

    /** 新建后台用户（username 即手机号；员工经微信/短信登录，不使用密码） */
    long createUser(String name, String mobile, Long deptId);

    /** 正式开通新用户；初始密码只经开通响应交付，正式登录别名另行映射至同一用户。 */
    default long createUserWithPassword(String name, String mobile, Long deptId, String initialPassword) {
        throw new UnsupportedOperationException("当前用户目录未配置账号密码开通");
    }

    /** 批量取员工简要视图 */
    List<UserBrief> usersByIds(Collection<Long> userIds);

    /** 启用或停用后台用户（停用后登录被拒、既有令牌失效） */
    void setUserActive(long userId, boolean active);

    /** 部门名称；不存在返回空串 */
    String deptName(Long deptId);

    /** 不支持部门状态的测试目录默认可用；生产目录必须检查部门存在及启用状态。 */
    default boolean deptUnavailable(Long deptId) { return false; }

    /** 按名称查根层级部门编号（M01-T06 组织开通幂等查重用）；无匹配返回空列表 */
    java.util.List<Long> findRootDeptIdsByName(String name);

}
