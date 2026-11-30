package cn.iocoder.yudao.module.franchise.asset;

import cn.iocoder.yudao.framework.datapermission.core.util.DataPermissionUtils;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;

import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * BE-T14（全栈审计 raw/02 C8）：资产三表 OrgScope 注册后的 SQL 层组织隔离回归。
 *
 * <p>本域生产读路径当前全走 JdbcTemplate（不受拦截器影响），故用测试探针 mapper 直查真实
 * fr_asset 表断言三条口径：门店岗位只见本公司行；无工作身份恒假（fail-closed）；
 * executeIgnore 显式豁免可见全量。org 列名为 org_id（非 company_id）。
 */
@org.springframework.context.annotation.Import({AssetOrgScope.class})
@TestPropertySource(properties = "platform.test.extra-flyway-locations=,classpath:db/migration/franchise,classpath:db/migration/franchise-asset")
class AssetOrgScopeIntegrationTest extends FranchisePgIntegrationTest {

    private static final AtomicLong IDS = new AtomicLong(9_700_000_000L + System.nanoTime() % 300_000_000L);

    @Resource private AssetScopeProbeMapper probeMapper;
    @Resource private JdbcTemplate jdbc;

    private long orgA;
    private long orgB;
    private PostSnapshot postA;
    private PostSnapshot postB;
    private String batch;
    private long assetA;
    private long assetB;

    @BeforeEach
    void organizations() {
        orgA = fixture.store().orgId();
        orgB = fixture.store().orgId();
        postA = fixture.post(orgA, "finance", null);
        postB = fixture.post(orgB, "finance", null);
        batch = "b" + IDS.incrementAndGet();
        assetA = seedAsset(orgA);
        assetB = seedAsset(orgB);
    }

    @Test
    void storePostSeesOnlyItsOwnAssets() {
        currentPost.use(postA);
        assertThat(probeMapper.selectBatch(batch)).extracting(AssetScopeProbeDO::getId)
                .containsExactly(assetA);
        assertThat(probeMapper.selectById(assetB)).isNull();
        assertThat(probeMapper.selectById(assetA).getOrgId()).isEqualTo(orgA);
        assertThat(probeMapper.selectBatchWithAlias(batch)).extracting(AssetScopeProbeDO::getId)
                .containsExactly(assetA);

        currentPost.use(postB);
        assertThat(probeMapper.selectBatch(batch)).extracting(AssetScopeProbeDO::getId)
                .containsExactly(assetB);
        assertThat(probeMapper.selectById(assetA)).isNull();
    }

    @Test
    void noWorkIdentityYieldsEmptyFailClosed() {
        assertThat(probeMapper.selectBatch(batch)).isEmpty();
        assertThat(probeMapper.selectById(assetA)).isNull();
        assertThat(probeMapper.selectById(assetB)).isNull();
        assertThat(probeMapper.selectBatchWithAlias(batch)).isEmpty();
    }

    @Test
    void explicitIgnoreSeesEverythingForBackgroundTasks() {
        assertThat(DataPermissionUtils.executeIgnore(() -> probeMapper.selectBatch(batch)))
                .extracting(AssetScopeProbeDO::getId).containsExactlyInAnyOrder(assetA, assetB);
    }

    private long seedAsset(long org) {
        long id = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_asset (id, tenant_id, org_id, service_account_id, creator_user_id, creator_post_id,
                        asset_type, declared_mime, size_bytes, sha256, upload_key, upload_status, validation_token)
                VALUES (?, 1, ?, 1, 1, 1, 'FIN_VOUCHER', 'image/png', 1024, ?, ?, 'PENDING', ?)
                """, id, org, String.format("%064x", id), "scope-" + id, batch);
        return id;
    }
}
