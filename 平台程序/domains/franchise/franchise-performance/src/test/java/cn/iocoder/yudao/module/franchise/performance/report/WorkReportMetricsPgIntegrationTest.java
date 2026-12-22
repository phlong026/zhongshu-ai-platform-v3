package cn.iocoder.yudao.module.franchise.performance.report;

import cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.franchise.api.ContentCustomerOutcomesPort;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import org.springframework.test.util.ReflectionTestUtils;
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

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> rows(WorkReportAggregator.AggregatedReport report, String key) {
        return (List<Map<String, Object>>) report.sections().stream()
                .filter(s -> key.equals(s.get("key"))).findFirst().orElseThrow().get("rows");
    }

    @Test
    void handoverDeduplicatesSignedCustomersAndIncludesReturnedAndLegacyCases() {
        jdbc.update("""
                INSERT INTO fr_customer(id,company_id,name) VALUES (1,1,'双合同'),(2,1,'退回'),(3,1,'历史委托');
                INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date) VALUES
                (1,1,1,'SIGNED',current_date),(2,1,1,'SIGNED',current_date);
                INSERT INTO fr_customer_engineering_handover(id,tenant_id,company_id,customer_id,version,status)
                VALUES (1,1,1,2,1,'RETURNED');
                INSERT INTO fr_commission(id,company_id,customer_id,status) VALUES (1,1,3,'HANDOVER_RETURNED')
                """);
        assertThat(metric(aggregator.aggregateOrg(1,"BIZ",day),"handover").get("total")).isEqualTo(3L);
    }

    @Test
    void eightStepsUseFirstUnfinishedStepEvenWhenStepsAreCompletedOutOfOrder() {
        jdbc.execute("""
                INSERT INTO fr_customer(id,company_id,name) VALUES (1,1,'新客'),(2,1,'跳步'),(3,1,'已暂缓');
                INSERT INTO fr_customer_workflow(id,company_id,customer_id,status) VALUES (2,1,2,'ACTIVE'),(3,1,3,'PAUSED');
                INSERT INTO fr_customer_workflow_step(workflow_id,company_id,step_code,status) VALUES
                (2,1,'INVITATION','COMPLETED'),(2,1,'HOUSE_SELECTION','COMPLETED')
                """);
        var steps = rows(aggregator.aggregateOrg(1,"BIZ",day), "steps");
        assertThat(steps).extracting(r -> r.get("value")).containsExactly("1 人","1 人","0 人","0 人","0 人","0 人","0 人","0 人","0 人");
    }

    @Test
    void convertedCustomersUseVerifiedContractNetReceiptsRatherThanAnyPayment() {
        jdbc.execute("""
                INSERT INTO fr_customer(id,company_id,name,owner_user_id) VALUES (1,1,'全额退款',8),(2,1,'别组',9);
                INSERT INTO fr_lead(id,company_id,source,status,customer_id,registrar_user_id) VALUES
                 (3,1,'内容发布:4','CONVERTED',1,8),(5,1,'内容发布:4','CONVERTED',2,8);
                INSERT INTO fr_content_publication(id,company_id,status,author_user_id) VALUES (4,1,'published',8);
                INSERT INTO fr_fin_receipt(id,company_id,customer_id,status,amount_cents) VALUES (6,1,1,'已登记',1500)
                """);
        ContentCustomerOutcomesPort outcomes = (tenant,org,ids) -> {
            assertThat(ids).containsExactly(1L);
            return Map.of(1L,new ContentCustomerOutcomesPort.SignedCustomer(false));
        };
        ReflectionTestUtils.setField(aggregator, "outcomes",outcomes);
        TenantContextHolder.setTenantId(1L);
        try {
            var sales = new PostSnapshot(1,8,1,"store","sales",null,false,Set.of());
            var funnel = rows(aggregator.aggregatePersonal(sales,"BIZ",day),"funnel");
            assertThat(funnel).extracting(r -> r.get("value")).containsExactly("1","2","1","1","0");
        } finally {
            TenantContextHolder.clear();
        }
    }
}
