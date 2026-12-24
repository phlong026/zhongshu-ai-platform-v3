package cn.iocoder.yudao.module.franchise.test;

import cn.iocoder.yudao.framework.datapermission.config.YudaoDataPermissionAutoConfiguration;
import cn.iocoder.yudao.framework.datapermission.core.db.DataPermissionRuleHandler;
import cn.iocoder.yudao.module.platform.authz.OrgScopeRule;
import cn.iocoder.yudao.module.platform.org.OrgService;
import cn.iocoder.yudao.module.platform.org.OrgServiceImpl;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import cn.iocoder.yudao.module.platform.org.StaffPostServiceImpl;
import cn.iocoder.yudao.module.platform.test.PlatformPgIntegrationTest;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.AfterEach;
import org.mybatis.spring.SqlSessionTemplate;
import org.slf4j.LoggerFactory;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Lazy;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;

import java.util.Arrays;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * 加盟协同域集成测试基类：在平台表之上再执行本域迁移（db/migration/franchise），
 * 平台组织与任职用真实实现，组织范围数据过滤（OrgScopeRule）真实生效，
 * yudao 系统目录用内存实现，当前工作身份由 {@link #currentPost} 手动切换。
 */
@Import({OrgServiceImpl.class, StaffPostServiceImpl.class, YudaoDataPermissionAutoConfiguration.class, OrgScopeRule.class,
        FranchisePgIntegrationTest.Config.class})
@TestPropertySource(properties = "platform.test.extra-flyway-locations=,classpath:db/migration/franchise")
public abstract class FranchisePgIntegrationTest extends PlatformPgIntegrationTest {

    // 只给显式的对照实验复用连接，每次业务调用仍使用自己的真实事务。
    @org.springframework.test.context.DynamicPropertySource
    static void benchmarkPool(org.springframework.test.context.DynamicPropertyRegistry registry) {
        if (Boolean.getBoolean("franchise.benchmark") && Boolean.getBoolean("franchise.benchmark.pool")) {
            registry.add("spring.datasource.type", () -> "com.zaxxer.hikari.HikariDataSource");
            registry.add("spring.datasource.hikari.maximum-pool-size", () -> Integer.getInteger("franchise.benchmark.poolSize", 4));
        }
    }

    @TestConfiguration
    public static class Config {
        @Bean
        FakeSystemDirectory fakeSystemDirectory() {
            return FakeSystemDirectory.INSTANCE;
        }

        @Bean
        @Primary
        FixedCurrentPost fixedCurrentPost() {
            return new FixedCurrentPost();
        }

        /** 测试上下文默认懒加载；数据权限拦截器要在 Bean 创建时挂到 MyBatis 上，这里强制创建 */
        @Bean
        @Lazy(false)
        Object eagerDataPermission(DataPermissionRuleHandler handler) {
            return handler;
        }

        @Bean
        FranchiseFixture franchiseFixture(OrgService orgService, StaffPostService staffPostService) {
            return new FranchiseFixture(orgService, staffPostService);
        }
    }

    @Resource
    protected FixedCurrentPost currentPost;
    @Resource
    protected FranchiseFixture fixture;
    @Resource
    private SqlSessionTemplate sessions;

    /** 同一测试事务复用数据库连接。每次清空一级缓存，计时只覆盖真实服务调用。 */
    protected <T> void checkRead(JdbcTemplate jdbc, String scenario, T expected, Supplier<T> read) {
        sessions.clearCache();
        assertThat(read.get()).isEqualTo(expected);
        if (!Boolean.getBoolean("franchise.benchmark")) return;

        int samples = 31;
        long[] nanos = new long[samples];
        boolean stats = jdbc.queryForObject("SELECT to_regclass('pg_stat_statements') IS NOT NULL", Boolean.class);
        long before = 0;
        for (int i = -5; i < samples; i++) {
            if (i == 0 && stats) before = selectCount(jdbc);
            sessions.clearCache();
            long start = System.nanoTime();
            T result = read.get();
            if (i >= 0) nanos[i] = System.nanoTime() - start;
            assertThat(result).isEqualTo(expected);
        }
        long calls = stats ? selectCount(jdbc) - before : -1;
        Arrays.sort(nanos);
        LoggerFactory.getLogger(getClass()).info("BENCH {} samples={} p50Us={} p95Us={} totalSelects={}",
                scenario, samples, nanos[samples / 2] / 1000, nanos[(int) Math.ceil(samples * .95) - 1] / 1000, calls);
    }

    private long selectCount(JdbcTemplate jdbc) {
        return jdbc.queryForObject("""
                SELECT COALESCE(sum(calls),0) FROM pg_stat_statements
                WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
                  AND query ~* '^(SELECT|WITH)' AND query NOT LIKE '%pg_stat_statements%'
                """, Long.class);
    }

    @AfterEach
    void clearCurrentPost() {
        currentPost.clear();
    }

}
