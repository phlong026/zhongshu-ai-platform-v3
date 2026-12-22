package cn.iocoder.yudao.module.franchise.performance.report;

import cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.franchise.api.ContentCustomerOutcomesPort;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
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
import static org.assertj.core.api.Assertions.assertThatThrownBy;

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

    @Test
    void legacyAgreementsCountTowardsBalanceOnlyAndUncertainLinksNeverBecomeZero() {
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES (1,1,'旧项目','IN_PROGRESS')");
        jdbc.update("INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents,create_time) VALUES (1,1,1,'START',1234500,now())");
        var finance = aggregator.aggregateOrg(1,"FIN",day);
        assertThat(metric(finance,"receivable").get("centsExact")).isEqualTo("1234500");
        assertThat(metric(finance,"dueReceipt")).containsEntry("centsExact","0")
                .containsEntry("overdueCentsExact","0").containsEntry("overdueCount",0L);
        jdbc.update("INSERT INTO fr_eng_collection(company_id,project_id,stage,amount_cents,receipt_id,occurred_at) VALUES (1,1,'START',500,77,?)",today);
        var uncertain = aggregator.aggregateOrg(1,"FIN",day);
        assertThat(metric(uncertain,"receivable")).containsEntry("known",false).containsEntry("centsExact",null);
        assertThat(uncertain.healthStatus()).isNotEqualTo("GREEN");
    }

    @Test
    void currentCashClassifiesCompanyReceiptsAndUnassignedPaymentsAndRefunds() {
        jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,source_type,category,status,amount_cents,received_date) VALUES (1,1,'manual','其他收入','已登记',1000,?)",today);
        jdbc.update("INSERT INTO fr_fin_payable(id,company_id,source_type,total_cents) VALUES (1,1,'manual',500)");
        jdbc.update("INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,funding_type,status,pay_date) VALUES (2,1,1,500,'COMPANY','已核实',?)",today);
        jdbc.update("INSERT INTO fr_fin_refund(id,company_id,payment_id,refund_direction,funding_type,status,amount_cents,date) VALUES (3,1,2,'expense','COMPANY','已核实',50,?)",today);
        assertThat(metric(aggregator.aggregateOrg(1,"FIN",day),"unassigned").get("total")).isEqualTo(2L);
    }

    @Test
    void analyticsFailureDoesNotPublishAnIncompleteMonth() {
        var operating = new PerfOperatingService(null, null, null, jdbc) {
            @Override
            public Map<String, Object> analytics(PostSnapshot post, String period) {
                throw new IllegalStateException("经营分析查询失败");
            }
        };
        var reports = new WorkReportSnapshotService(jdbc, new WorkReportAggregator(jdbc, operating));
        String month = WorkReportPeriod.resolve("MONTHLY", null, today).previous().periodKey();
        assertThatThrownBy(() -> reports.generateSnapshot(1, 1, "FIN", "MONTHLY", month))
                .isInstanceOf(IllegalStateException.class).hasMessage("经营分析查询失败");
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM fr_work_report_snapshot
                WHERE tenant_id=1 AND company_id=1 AND line='FIN' AND report_type='MONTHLY' AND period_key=?
                """, Integer.class, month)).isZero();
    }

    @Test
    void monthEndOutstandingAndAgingIgnoreLaterPayment() {
        var past = WorkReportPeriod.resolve("MONTHLY",null,today).previous();
        jdbc.update("INSERT INTO fr_fin_payable(id,company_id,source_type,total_cents,business_date,due_date) VALUES (1,1,'manual',500,?,?)",past.startDate(),past.asOf().minusDays(1));
        jdbc.update("INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,funding_type,status,pay_date) VALUES (2,1,1,500,'COMPANY','已核实',?)",today);
        var report = aggregator.aggregateOrg(1,"FIN",past);
        assertThat(metric(report,"payable").get("centsExact")).isEqualTo("500");
        assertThat(rows(report,"payableAging").get(1).get("value")).isEqualTo(WorkReportEngine.formatMoney(500L));
        assertThat(metric(aggregator.aggregateOrg(1,"FIN",day),"payable").get("centsExact")).isEqualTo("0");
    }

    @Test
    void nodeScheduleAndDrillDownFollowEngineeringPermissions() {
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status,manager_user_id) VALUES (1,1,'工程','IN_PROGRESS',8),(2,1,'别组','IN_PROGRESS',9)");
        jdbc.update("INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,status,end_date,baseline_end_date,completed_at) VALUES (1,1,1,1,'完成节点','DONE',?,?,?),(2,1,1,2,'延期节点','IN_PROGRESS',?,?,NULL)",
                today,today.minusDays(3),today.minusDays(1),today.minusDays(1),today.minusDays(1));
        jdbc.update("INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents,create_time) VALUES (1,1,1,'START',200,now()),(2,1,2,'START',100,now())");
        jdbc.update("UPDATE fr_eng_plan_node SET start_date=? WHERE id=1",today.minusDays(5));
        jdbc.update("INSERT INTO fr_fin_payable(id,company_id,project_id,source_type,total_cents,stage) VALUES (10,1,1,'engineering',900,'engineering'),(11,1,2,'engineering',700,'engineering')");
        jdbc.update("INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,status,payable_id,quantity) VALUES (30,1,1,41,'CANCELLED',10,0),(31,1,2,42,'CANCELLED',11,0)");
        jdbc.execute("""
                INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,org_id,revision,command,payload) VALUES
                (100,'franchise','fr-eng-project',1,1,1,'eng-material-adjust','{"materialId":41,"quantity":0}'),
                (101,'franchise','fr-eng-project',2,1,1,'eng-material-adjust','{"materialId":42,"quantity":0}')
                """);
        var manager = new PostSnapshot(1,8,1,"store","project-manager",null,true, Set.of());
        var report = aggregator.aggregatePersonal(manager,"ENG",day);
        assertThat(metric(report,"completedNodes").get("total")).isEqualTo(1L);
        assertThat(metric(report,"onTimeNodes").get("total")).isEqualTo(1L);
        assertThat(metric(report,"projectDue").get("centsExact")).isEqualTo("200");
        assertThat(metric(report,"materialPayableReview")).containsEntry("total",1L).containsEntry("centsExact","900");
        assertThat(rows(report,"overdue").get(0).get("targetUrl")).isEqualTo("/pages/build/record/index?id=1&view=node&nodeId=2");
    }

    @Test
    void signatureAlwaysUsesLinePeriodMetricsAlertsAndSectionsInThatOrder() {
        for (String line : List.of("BIZ", "ENG", "FIN")) {
            var report = aggregator.aggregateOrg(1, line, day);
            String canonical = JsonUtils.toJsonString(List.of(line, day.periodKey(),
                    report.metrics(), report.alerts(), report.sections()));
            assertThat(report.sourceSignature()).as(line).isEqualTo(WorkReportEngine.signature(canonical));
        }
    }

    @Test
    void publicationScopeUsesActiveSalesPostsEvenWhenAuthorsHaveNoCustomers() {
        var store = fixture.store();
        var lead = fixture.post(store.orgId(), "sales-lead", store.salesTeamA());
        var ownTeam = fixture.post(store.orgId(), "sales", store.salesTeamA());
        var otherTeam = fixture.post(store.orgId(), "sales", store.salesTeamB());
        jdbc.update("INSERT INTO system_dept(id,tenant_id) VALUES (?,1)",store.orgId());
        for (var post : List.of(lead, ownTeam, otherTeam)) {
            jdbc.update("INSERT INTO system_users(id,tenant_id) VALUES (?,1)",post.userId());
            jdbc.update("INSERT INTO fr_content_publication(id,company_id,author_user_id,status,published_at) VALUES (?,?,?,'published',now())",
                    post.userId(),store.orgId(),post.userId());
        }
        assertThat(metric(aggregator.aggregatePersonal(lead,"BIZ",day),"publications").get("total")).isEqualTo(2L);
        jdbc.update("UPDATE system_users SET status=1 WHERE id=?",ownTeam.userId());
        assertThat(metric(aggregator.aggregatePersonal(lead,"BIZ",day),"publications").get("total")).isEqualTo(1L);
    }

    @Test
    void replacingLegacyAgreementWithContractStagesDoesNotDoubleTheReceivable() {
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status,sale_contract_id,customer_id) VALUES (1,1,'工程','IN_PROGRESS',5,4)");
        jdbc.update("INSERT INTO fr_eng_collection_term(id,company_id,project_id,stage,amount_cents,create_time) VALUES (1,1,1,'START',1234500,now())");
        jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,status,signed_date,total_cents) VALUES (5,1,4,'SIGNED',?,9900)",today.minusDays(4));
        jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,contract_id,amount_cents,due_date,customer_id,stage) VALUES (7,1,5,9900,?,4,'START')",today.minusDays(1));
        var report = aggregator.aggregateOrg(1,"FIN",day);
        assertThat(metric(report,"receivable")).containsEntry("centsExact","9900");
        assertThat(metric(report,"dueReceipt")).containsEntry("overdueCount",1L).containsEntry("overdueCentsExact","9900");
    }

    @Test
    void laterRefundOnlyReopensThePayableInItsOwnMonth() {
        var past = WorkReportPeriod.resolve("MONTHLY",null,today).previous();
        jdbc.update("INSERT INTO fr_fin_payable(id,company_id,source_type,total_cents,business_date,due_date) VALUES (1,1,'manual',500,?,?)",past.startDate(),past.asOf());
        jdbc.update("INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,funding_type,status,pay_date) VALUES (2,1,1,500,'COMPANY','已核实',?)",past.asOf());
        jdbc.update("INSERT INTO fr_fin_refund(id,company_id,payment_id,refund_direction,funding_type,status,amount_cents,date) VALUES (3,1,2,'expense','COMPANY','已核实',50,?)",today);
        assertThat(metric(aggregator.aggregateOrg(1,"FIN",past),"payable")).containsEntry("centsExact","0");
        assertThat(metric(aggregator.aggregateOrg(1,"FIN",day),"payable")).containsEntry("centsExact","50");
    }
}
