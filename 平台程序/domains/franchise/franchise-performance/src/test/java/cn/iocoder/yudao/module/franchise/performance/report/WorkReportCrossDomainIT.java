package cn.iocoder.yudao.module.franchise.performance.report;

import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** 与 PerfBoundArchiveScopeIT 共用跨域迁移。仅替代平台用户目录，不模拟业务表。 */
class WorkReportCrossDomainIT extends FranchisePgIntegrationTest {
    @Resource JdbcTemplate jdbc;

    @AfterEach
    void clearTenant() {
        TenantContextHolder.clear();
    }

    @Test
    @Transactional
    @SuppressWarnings("unchecked")
    void realSourceTablesSupportAllPeriodsAndLegacyEngineeringTerms() {
        long org = fixture.store().orgId();
        var boss = fixture.post(org, "boss", null);
        TenantContextHolder.setTenantId(1L);
        jdbc.execute("CREATE TEMP TABLE system_dept(id bigint, tenant_id bigint, status int DEFAULT 0, deleted int DEFAULT 0)");
        jdbc.update("INSERT INTO system_dept(id,tenant_id) VALUES (?,1)", org);
        jdbc.execute("CREATE TEMP TABLE system_users(id bigint, tenant_id bigint, nickname text, status int DEFAULT 0, deleted int DEFAULT 0)");
        jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'测试老板')", boss.userId());
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,source_type,manager_user_id,name,status,author_user_id)
                VALUES (4999,?,'MANUAL',22,'工程收款约定样本','IN_PROGRESS',22)
                """, org);
        jdbc.update("""
                INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents)
                VALUES (5111,?,4999,'START',1234500)
                """, org);
        var operating = new PerfOperatingService(null, null, null, jdbc);
        var reports = new WorkReportSnapshotService(jdbc, new WorkReportAggregator(jdbc, operating));
        for (String type : List.of("DAILY", "WEEKLY", "MONTHLY")) {
            var current = WorkReportPeriod.resolve(type, null, WorkReportPeriod.today());
            String key = ("DAILY".equals(type) ? current : current.previous()).periodKey();
            for (String line : WorkReportEngine.LINES) {
                var result = reports.generateSnapshot(1, org, line, type, key);
                assertThat(result).containsEntry("version", 1);
                var detail = reports.detail(boss, line, type, key);
                assertThat(detail).containsEntry("id", result.get("id")).containsEntry("periodKey", key);
                if ("FIN".equals(line) && "MONTHLY".equals(type)) {
                    var sections = (List<Map<String, Object>>) detail.get("sections");
                    assertThat(sections).extracting(s -> s.get("key")).contains("trend6m", "aging");
                }
            }
            assertThat(reports.deliverBossDigest(1, org, type, key)).isOne();
            assertThat(reports.deliverBossDigest(1, org, type, key)).isZero();
        }
        var metrics = (List<Map<String,Object>>) reports.detail(boss, "FIN", "DAILY", null).get("metrics");
        assertThat(metrics).filteredOn(m -> "receivable".equals(m.get("key")))
                .singleElement().satisfies(m -> assertThat(m).containsEntry("centsExact", "1234500"));
        assertThat(metrics).filteredOn(m -> "dueReceipt".equals(m.get("key")))
                .singleElement().satisfies(m -> assertThat(m).containsEntry("centsExact", "0"));
    }
}
