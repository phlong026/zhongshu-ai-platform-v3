package cn.iocoder.yudao.module.franchise.design;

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
 * BE-T15（全栈审计 raw/02 C8）：设计域五表 OrgScope 注册后的 SQL 层组织隔离回归。
 *
 * <p>探针直查真实 fr_design_case_favorite（fr_design_remote_command/fr_design_billing/
 * fr_design_reference_mirror/fr_platform_service_usage_event 同为 org_id 单列注册），
 * 断言三条口径：门店岗位只见本公司行；无工作身份恒假（fail-closed）；executeIgnore 显式豁免可见全量。
 *
 * <p>fr_design_price 平台级价格目录无组织列，不注册（见 DesignOrgScope javadoc）；本域生产读路径
 * 当前全走 JdbcTemplate，注册为未来 mapper 化预留 SQL 层强制。
 */
@org.springframework.context.annotation.Import({DesignOrgScope.class})
@TestPropertySource(properties = "platform.test.extra-flyway-locations=,classpath:db/migration/platform-wallet,classpath:db/migration/franchise,classpath:db/migration/franchise-design-remote")
class DesignOrgScopeIntegrationTest extends FranchisePgIntegrationTest {

    private static final AtomicLong IDS = new AtomicLong(9_800_000_000L + System.nanoTime() % 200_000_000L);

    @Resource private DesignScopeProbeMapper probeMapper;
    @Resource private JdbcTemplate jdbc;

    private long orgA;
    private long orgB;
    private PostSnapshot postA;
    private PostSnapshot postB;
    private long caseId;
    private long favoriteA;
    private long favoriteB;

    @BeforeEach
    void organizations() {
        orgA = fixture.store().orgId();
        orgB = fixture.store().orgId();
        postA = fixture.post(orgA, "sales", null);
        postB = fixture.post(orgB, "sales", null);
        caseId = IDS.incrementAndGet();
        favoriteA = seedFavorite(orgA);
        favoriteB = seedFavorite(orgB);
    }

    @Test
    void storePostSeesOnlyItsOwnFavorites() {
        currentPost.use(postA);
        assertThat(probeMapper.selectByCase(caseId)).extracting(DesignScopeProbeDO::getId)
                .containsExactly(favoriteA);
        assertThat(probeMapper.selectById(favoriteB)).isNull();
        assertThat(probeMapper.selectById(favoriteA).getOrgId()).isEqualTo(orgA);
        assertThat(probeMapper.selectByCaseWithAlias(caseId)).extracting(DesignScopeProbeDO::getId)
                .containsExactly(favoriteA);

        currentPost.use(postB);
        assertThat(probeMapper.selectByCase(caseId)).extracting(DesignScopeProbeDO::getId)
                .containsExactly(favoriteB);
        assertThat(probeMapper.selectById(favoriteA)).isNull();
    }

    @Test
    void noWorkIdentityYieldsEmptyFailClosed() {
        assertThat(probeMapper.selectByCase(caseId)).isEmpty();
        assertThat(probeMapper.selectById(favoriteA)).isNull();
        assertThat(probeMapper.selectById(favoriteB)).isNull();
        assertThat(probeMapper.selectByCaseWithAlias(caseId)).isEmpty();
    }

    @Test
    void explicitIgnoreSeesEverythingForBackgroundTasks() {
        assertThat(DataPermissionUtils.executeIgnore(() -> probeMapper.selectByCase(caseId)))
                .extracting(DesignScopeProbeDO::getId).containsExactlyInAnyOrder(favoriteA, favoriteB);
    }

    private long seedFavorite(long org) {
        long id = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_design_case_favorite (id, tenant_id, org_id, employee_user_id, external_case_id)
                VALUES (?, 1, ?, ?, ?)
                """, id, org, IDS.incrementAndGet(), caseId);
        return id;
    }
}
