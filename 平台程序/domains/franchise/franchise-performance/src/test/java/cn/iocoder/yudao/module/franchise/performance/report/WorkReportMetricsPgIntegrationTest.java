package cn.iocoder.yudao.module.franchise.performance.report;

import cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

@Transactional
class WorkReportMetricsPgIntegrationTest extends FranchisePgIntegrationTest {
    @Resource JdbcTemplate jdbc;
    private WorkReportAggregator aggregator;
    private final LocalDate today = WorkReportPeriod.today();
    private final WorkReportPeriod day = WorkReportPeriod.resolve("DAILY", null, today);

    @BeforeEach
    void prepare() {
        WorkReportPgIntegrationTest.tempSourceSchema(jdbc);
        aggregator = new WorkReportAggregator(jdbc, new PerfOperatingService(null, null, null, jdbc));
        jdbc.update("INSERT INTO system_dept(id,tenant_id) VALUES (1,1)");
    }

    private static Map<String, Object> metric(WorkReportAggregator.AggregatedReport report, String key) {
        return report.metrics().stream().filter(m -> key.equals(m.get("key"))).findFirst().orElseThrow();
    }

    @Test
    void managerSeesOnlyTheirProjects() {
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,name,status,manager_user_id,assigned_engineer_user_id) VALUES
                (1,1,'本人管理','IN_PROGRESS',8,NULL),(2,1,'本人执行','IN_PROGRESS',9,8),(3,1,'其他项目','IN_PROGRESS',9,NULL)
                """);
        var manager = new PostSnapshot(1,8,1,"store","project-manager",null,true, Set.of());
        var report = aggregator.aggregatePersonal(manager, "ENG", day);
        assertThat(metric(report,"building").get("total")).isEqualTo(2L);
    }

    @Test
    void teamLeadSeesOnlyManagedOrOwnedCustomersAndCannotReadStoreGoal() {
        jdbc.update("""
                INSERT INTO fr_customer(id,company_id,name,owner_user_id,team_id,next_visit_date) VALUES
                (1,1,'本人负责',8,3,?),(2,1,'管理团队',9,2,?),(3,1,'其他团队',9,3,?)
                """,today.minusDays(1),today.minusDays(1),today.minusDays(1));
        var lead = new PostSnapshot(1,8,1,"store","sales-lead",2L,true,Set.of(2L));
        var report = aggregator.aggregatePersonal(lead, "BIZ", WorkReportPeriod.resolve("MONTHLY",null,today));
        assertThat(report.alerts()).extracting(a->a.get("customerId")).containsExactly("1","2");
        assertThat(report.sections()).extracting(a->a.get("key")).doesNotContain("monthlyGoal");
        var revoked = new PostSnapshot(1,8,1,"store","sales-lead",2L,true,Set.of());
        assertThat(aggregator.aggregatePersonal(revoked,"BIZ",day).alerts()).hasSize(1);
    }
}
