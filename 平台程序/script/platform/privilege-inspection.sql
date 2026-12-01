-- =====================================================================================
-- 高危授予巡检（D4 / Codex 评审「账号分层」的第一步）
--
-- 目的：本平台有两套授权口径——业务面按「当前岗位」（pf_staff_post + @post.has），
-- 管理面按「用户全部角色的并集」（@ss.hasPermission）。只要一个持有门店岗位的人同时
-- 拥有 system:*/infra:* 菜单权限，就能越过「仅当前岗位办事」的约束操作管理面资源。
-- 本脚本只读巡检这类交叉授予与敏感权限持有者，输出 user_id 与聚合计数（不导出姓名/手机号）。
--
-- 用法（服务器上，只读）：
--   docker exec -u postgres zhongshu-platform-b-integration-postgres-b-1 \
--     psql -XAtq -d zhongshu_platform_b -v ON_ERROR_STOP=1 \
--     -f - < script/platform/privilege-inspection.sql
--   （或经 ops.py 的既有只读会话执行；本脚本只含 SELECT，可随时重跑）
--
-- 判读：
--   §1 super_admin 持有者 = 隐式拥有全部权限（只应包括平台租户的超管账号）；
--   §3 出现任何行 = 「门店岗位 × 管理面权限」交叉授予，需要逐个收回或豁免登记；
--   §4 敏感权限持有者 = 逐个核对是否总部管理账号；门店账号命中即高危。
-- 建议纳入发布前例行核对或定时作业；命中行数应趋近于 0。
-- =====================================================================================

\echo '===== §1 super_admin 持有者（隐式全部权限；只应出现在平台租户管理账号上） ====='
SELECT ur.user_id,
       count(*)                                     AS super_admin_role_count,
       min(ur.tenant_id)                            AS tenant_id
FROM system_user_role ur
JOIN system_role r ON r.id = ur.role_id AND r.deleted = 0 AND r.status = 0 AND r.code = 'super_admin'
WHERE ur.deleted = 0
GROUP BY ur.user_id
ORDER BY ur.user_id;

\echo '===== §2 逐用户有效权限聚合（排除 super_admin；按权限前缀分组计数） ====='
SELECT ur.user_id,
       string_agg(DISTINCT r.code, ',')                                        AS role_codes,
       count(DISTINCT m.permission)                                            AS permission_total,
       count(DISTINCT m.permission) FILTER (WHERE m.permission LIKE 'system:%') AS system_perm_count,
       count(DISTINCT m.permission) FILTER (WHERE m.permission LIKE 'infra:%')  AS infra_perm_count,
       count(DISTINCT m.permission) FILTER (WHERE m.permission LIKE 'franchise:%') AS franchise_perm_count
FROM system_user_role ur
JOIN system_role r ON r.id = ur.role_id AND r.deleted = 0 AND r.status = 0 AND r.code <> 'super_admin'
JOIN system_role_menu rm ON rm.role_id = r.id AND rm.deleted = 0
JOIN system_menu m ON m.id = rm.menu_id AND m.deleted = 0
       AND NULLIF(m.permission, '') IS NOT NULL
WHERE ur.deleted = 0
GROUP BY ur.user_id
ORDER BY system_perm_count DESC, infra_perm_count DESC, ur.user_id;

\echo '===== §3 [告警] 门店岗位 × 管理面权限（system:*/infra:* 或 super_admin）交叉授予 ====='
SELECT ur.user_id,
       string_agg(DISTINCT r.code, ',') FILTER (WHERE r.code = 'super_admin' OR m.permission IS NOT NULL) AS role_codes,
       count(DISTINCT m.permission) FILTER (WHERE m.permission LIKE 'system:%')  AS system_perm_count,
       count(DISTINCT m.permission) FILTER (WHERE m.permission LIKE 'infra:%')   AS infra_perm_count,
       count(DISTINCT p.org_id)                                                  AS store_post_count,
       MAX(CASE WHEN r.code = 'super_admin' THEN 1 ELSE 0 END) = 1               AS implicit_super_admin
FROM system_user_role ur
JOIN system_role r ON r.id = ur.role_id AND r.deleted = 0 AND r.status = 0
LEFT JOIN system_role_menu rm ON rm.role_id = r.id AND rm.deleted = 0
LEFT JOIN system_menu m ON m.id = rm.menu_id AND m.deleted = 0
       AND (m.permission LIKE 'system:%' OR m.permission LIKE 'infra:%')
JOIN pf_staff_post p ON p.user_id = ur.user_id AND p.status = 'ACTIVE'
JOIN pf_org_unit ou ON ou.dept_id = p.org_id AND ou.org_type = 'store'
WHERE ur.deleted = 0
GROUP BY ur.user_id
HAVING count(DISTINCT m.permission) > 0
    OR MAX(CASE WHEN r.code = 'super_admin' THEN 1 ELSE 0 END) = 1;

\echo '===== §4 敏感权限持有者（逐条；super_admin 隐式持有另行见 §1） ====='
SELECT ur.user_id,
       r.code                                             AS role_code,
       m.permission                                       AS permission,
       (r.code = 'super_admin')                           AS via_super_admin
FROM system_user_role ur
JOIN system_role r ON r.id = ur.role_id AND r.deleted = 0 AND r.status = 0
JOIN system_role_menu rm ON rm.role_id = r.id AND rm.deleted = 0
JOIN system_menu m ON m.id = rm.menu_id AND m.deleted = 0
WHERE ur.deleted = 0
  AND (m.permission IN ('system:user:update-password', 'system:tenant:visit')
       OR m.permission LIKE 'infra:file:%'
       OR m.permission LIKE 'infra:config:%')
  AND r.code <> 'super_admin'
ORDER BY m.permission, ur.user_id;

\echo '===== §5 孤儿授予：加盟商/员工角色落在无任何在职岗位的用户上 ====='
SELECT ur.user_id,
       string_agg(DISTINCT r.code, ',') AS franchise_role_codes,
       count(p.id)                      AS active_post_count
FROM system_user_role ur
JOIN system_role r ON r.id = ur.role_id AND r.deleted = 0 AND r.status = 0
LEFT JOIN pf_staff_post p ON p.user_id = ur.user_id AND p.status = 'ACTIVE'
WHERE ur.deleted = 0
  AND r.code IN ('boss', 'owner', 'sales', 'sales-lead', 'finance-lead', 'hq-admin', 'hq-operations', 'hq-design-admin')
GROUP BY ur.user_id
HAVING count(p.id) = 0
ORDER BY ur.user_id;
