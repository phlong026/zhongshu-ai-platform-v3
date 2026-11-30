package cn.iocoder.yudao.module.franchise.design;

import cn.iocoder.yudao.module.platform.authz.OrgScopeCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 设计域五表组织过滤注册（SQL 层追加 org_id = 当前组织；content 的 fr_content_ai_usage 同 org_id 列名惯例）。
 *
 * <p>审计出处：全栈审计 raw/02 C8（BE-T15）——设计远程指令/计费/收藏/镜像/平台启用事实此前
 * 无 DB 级组织过滤，仅靠服务层显式 org_id 条件；本注册收紧为 SQL 层 fail-closed（无工作身份恒假）。
 *
 * <p>口径说明：
 * <ul>
 * <li>表分布在 franchise-design 的 franchise-design-remote 迁移目录（db/migration 下唯一子目录）；
 *     设计政策/定价策略等 fr_design_policy、fr_design_pricing_policy 由 commission 域建表并已在
 *     CommissionOrgScope 注册，不在此重复。</li>
 * <li>未注册 1 张表：fr_design_price —— 平台级价格目录，PK(tenant_id,id,version)，无组织列，
 *     全组织共享读取属设计语义（门店读价、平台管理员维护）。</li>
 * <li>残余风险：本域全部数据访问走 JdbcTemplate（RemoteDesignCommandStore / DesignAccessService /
 *     PublicCaseAccessService 等），不受 MyBatis 拦截器影响，仍依赖服务层校验。特别注意
 *     RemoteDesignCommandStore 的派发轮询（按 next_attempt_at 跨组织领取命令）是合法的后台跨组织读——
 *     若未来 mapper 化，须以 DataPermissionUtils.executeIgnore 显式包裹。platform-authz
 *     OrgDirectoryService 对 fr_design_remote_command 的组织统计、performance 域仪表盘计数同为
 *     JdbcTemplate 直查，均按 org_id 显式过滤。</li>
 * </ul>
 */
@Configuration
public class DesignOrgScope {

    @Bean
    public OrgScopeCustomizer designOrgScopeCustomizer() {
        return rule -> {
            rule.register("fr_design_remote_command", "org_id");
            rule.register("fr_design_billing", "org_id");
            rule.register("fr_design_case_favorite", "org_id");
            rule.register("fr_design_reference_mirror", "org_id");
            rule.register("fr_platform_service_usage_event", "org_id");
        };
    }
}
