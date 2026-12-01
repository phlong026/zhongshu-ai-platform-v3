package cn.iocoder.yudao.module.franchise.asset;

import cn.iocoder.yudao.module.platform.authz.OrgScopeCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 资产三表组织过滤注册（SQL 层追加 org_id = 当前组织；content 的 fr_content_ai_usage 同 org_id 列名惯例）。
 *
 * <p>审计出处：全栈审计 raw/02 C8（BE-T14）——资产表此前无 DB 级组织过滤，仅靠服务层
 * 每个 Actor 显式携带 tenant_id+org_id 条件；本注册收紧为 SQL 层 fail-closed（无工作身份恒假）。
 *
 * <p>口径说明：
 * <ul>
 * <li>本域三表（fr_asset / fr_asset_upload_ticket / fr_asset_download_ticket）组织列名为
 *     {@code org_id}（建表即如此，与多数 fr_* 表的 company_id 不同名同义），按列注册。</li>
 * <li>本域是"胶水域"：只登记自己 CREATE TABLE 的三张表；asset_type 枚举引用兄弟域数据
 *     （财务凭证/工程图纸/合同附件/内容素材）但不在本域建表，各自随所属域注册。</li>
 * <li>残余风险：本域全部数据访问走 JdbcTemplate（LocalAssetService / AssetEvidenceQueryAdapter），
 *     不受 MyBatis 拦截器影响，仍依赖服务层校验（Actor 显式带 tenant+org 条件的既有口径不变）；
 *     注册为未来 mapper 化预留 SQL 层强制。</li>
 * </ul>
 */
@Configuration
public class AssetOrgScope {

    @Bean
    public OrgScopeCustomizer assetOrgScopeCustomizer() {
        return rule -> {
            rule.register("fr_asset", "org_id");
            rule.register("fr_asset_upload_ticket", "org_id");
            rule.register("fr_asset_download_ticket", "org_id");
        };
    }
}
