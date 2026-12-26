package cn.iocoder.yudao.module.franchise.performance.report;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.performance.content.PerfOperatingService;
import cn.iocoder.yudao.module.franchise.performance.controller.admin.WorkReportController;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class WorkReportPgIntegrationTest extends FranchisePgIntegrationTest {

    @Resource
    JdbcTemplate jdbc;
    WorkReportSnapshotService reports;
    WorkReportController controller;

    @BeforeEach
    void initServices() {
        PerfOperatingService operating = new PerfOperatingService(null, null, null, jdbc);
        reports = new WorkReportSnapshotService(jdbc, new WorkReportAggregator(jdbc, operating));
        controller = new WorkReportController();
        ReflectionTestUtils.setField(controller, "currentPost", currentPost);
        ReflectionTestUtils.setField(controller, "reports", reports);
    }

    @AfterEach
    void clearTenant() {
        TenantContextHolder.clear();
    }

    @Test
    @Transactional
    void digestRequiresThreeSnapshotsAndReconciliationDoesNotDuplicateDeliveries() {
        tempSourceSchema();
        var store = fixture.store();
        var boss = fixture.post(store.orgId(), "boss", null);
        long org = store.orgId();
        TenantContextHolder.setTenantId(1L);
        String day = WorkReportPeriod.today().toString();
        jdbc.update("INSERT INTO system_dept(id,tenant_id) VALUES (?,1)", org);
        jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'测试老板')", boss.userId());
        reports.generateSnapshot(1, org, "ENG", "DAILY", day);
        reports.generateSnapshot(1, org, "FIN", "DAILY", day);
        assertThat(reports.deliverBossDigest(1, org, "DAILY", day)).isZero();
        var preview = reports.overview(boss, "DAILY", day);
        assertThat(preview).containsEntry("complete", false).containsEntry("mergedAt", null);
        var firstLine = (Map<?,?>) ((List<?>) preview.get("lines")).get(0);
        assertThat(firstLine.get("status")).isEqualTo("LIVE");
        assertThat(firstLine.get("generatedAt")).isNull();
        var scheduler = new WorkReportScheduler(reports);
        scheduler.reconcileDailyNightly();
        scheduler.reconcileDailyNightly();
        assertThat(reports.overview(boss, "DAILY", day)).containsEntry("complete", true)
                .hasEntrySatisfying("mergedAt", value -> assertThat(value).isNotNull());
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM fr_work_report_delivery
                WHERE company_id=? AND channel='WORKBENCH' AND batch_key LIKE '%:BOSS'
                """, Integer.class, org)).isOne();
    }

    @Test
    @Transactional
    void financeReaderWithoutScheduledDeliveryCanReadTheNextRevision() {
        tempSourceSchema();
        long org = fixture.store().orgId();
        var staff = fixture.post(org, "finance", null);
        var lead = fixture.post(org, "finance-lead", null);
        TenantContextHolder.setTenantId(1L);
        var today = WorkReportPeriod.today();
        String day = today.toString();
        long first = Long.parseLong((String) reports.generateSnapshot(1, org, "FIN", "DAILY", day).get("id"));
        reports.markRead(staff, first);
        jdbc.update("""
                INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type,name,deleted,method)
                VALUES (905,?,12000000,'已登记',?,'manual','首期款',false,'cash')
                """, org, today);
        long second = Long.parseLong((String) reports.generateSnapshot(1, org, "FIN", "DAILY", day).get("id"));
        assertThat(second).isNotEqualTo(first);
        assertThat(reports.markRead(staff, second)).containsEntry("alreadyRead", false);
        assertThat(reports.markRead(staff, first)).containsEntry("superseded", true);
        assertThat(reports.markRead(staff, second)).containsEntry("alreadyRead", true);
        var receipt = (Map<?,?>) reports.card(lead, "FIN", "DAILY", day).get("pushReceipt");
        assertThat(receipt.get("visible")).isEqualTo(false);
        var lines = (List<?>) reports.overview(fixture.post(org, "boss", null), "DAILY", day).get("lines");
        assertThat(((Map<?,?>) lines.get(2)).get("actionLabel")).isEqualTo("详情");
    }

    @Test
    @Transactional
    void oldVersionReadDoesNotAcknowledgeTheRevisedSnapshot() {
        tempSourceSchema();
        var store = fixture.store();
        var boss = fixture.post(store.orgId(), "boss", null);
        long org = store.orgId();
        TenantContextHolder.setTenantId(1L);
        String day = WorkReportPeriod.today().toString();
        jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'测试老板')", boss.userId());
        long first = Long.parseLong((String) reports.generateSnapshot(1, org, "BIZ", "DAILY", day).get("id"));
        reports.markRead(boss, first);
        jdbc.update("INSERT INTO fr_customer(id,company_id,name,owner_user_id,create_time) VALUES (988,?,'样本',?,now())", org, boss.userId());
        long second = Long.parseLong((String) reports.generateSnapshot(1, org, "BIZ", "DAILY", day).get("id"));
        assertThat(second).isNotEqualTo(first);
        assertThat(bossHasRead(boss, day)).isFalse();
        reports.markRead(boss, first);
        assertThat(bossHasRead(boss, day)).isFalse();
        assertThat(reports.markRead(boss, second)).containsEntry("alreadyRead", false);
        assertThat(reports.markRead(boss, second)).containsEntry("alreadyRead", true);
        assertThat(bossHasRead(boss, day)).isTrue();
    }

    private boolean bossHasRead(PostSnapshot post, String day) {
        return Boolean.TRUE.equals(((Map<?,?>) reports.card(post, "BIZ", "DAILY", day).get("pushReceipt")).get("bossRead"));
    }

    @Test
    @Transactional
    void restrictedLeadsCannotUseStoreSnapshotsEvenWithAnOldLink() {
        tempSourceSchema();
        var store = fixture.store();
        var pm = fixture.post(store.orgId(), "project-manager", null);
        var lead = fixture.post(store.orgId(), "sales-lead", store.salesTeamA());
        var boss = fixture.post(store.orgId(), "boss", null);
        TenantContextHolder.setTenantId(1L);
        String day = WorkReportPeriod.today().toString();
        for (var post : List.of(pm, lead, boss)) {
            jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'测试岗位')", post.userId());
        }
        for (var post : List.of(pm, lead)) {
            String line = post == pm ? "ENG" : "BIZ";
            long id = Long.parseLong((String) reports.generateSnapshot(1L, store.orgId(), line, "DAILY", day).get("id"));
            assertThat(reports.card(post, line, "DAILY", day)).containsEntry("mode", "LIVE_PERSONAL").containsEntry("id", "");
            assertThat(reports.detail(post, line, "DAILY", day)).containsEntry("status", "LIVE").containsEntry("versions", List.of());
            assertThat(reports.periods(post, line, "DAILY", 2)).hasSize(2)
                    .allSatisfy(row -> assertThat(row).containsOnlyKeys("periodKey", "label"));
            assertThatThrownBy(() -> reports.getById(post, id)).isInstanceOf(ServiceException.class)
                    .extracting("code").isEqualTo(403);
            assertThatThrownBy(() -> reports.markRead(post, id)).isInstanceOf(ServiceException.class)
                    .extracting("code").isEqualTo(403);
            assertThat(reports.getById(boss, id)).containsEntry("id", String.valueOf(id));
            assertThat(jdbc.queryForObject("""
                    SELECT count(*) FROM fr_work_report_delivery
                    WHERE company_id=? AND receiver_user_id=? AND report_id IS NULL AND channel='WORKBENCH'
                    """, Integer.class, store.orgId(), post.userId())).isOne();
        }
    }

    @Test
    @Transactional
    void personalPeriodsFollowTheCalendarWithoutAnyOrganizationSnapshots() {
        var store = fixture.store();
        var sales = fixture.post(store.orgId(), "sales", store.salesTeamA());
        var engineer = fixture.post(store.orgId(), "engineer", null);
        TenantContextHolder.setTenantId(1L);
        LocalDate today = WorkReportPeriod.today();

        for (String type : List.of("DAILY", "WEEKLY", "MONTHLY")) {
            var current = WorkReportPeriod.resolve(type, null, today);
            var periods = reports.periods(sales, "BIZ", type, 2);
            assertThat(periods).extracting(row -> row.get("periodKey"))
                    .containsExactly(current.periodKey(), current.previous().periodKey());
            assertThat(periods).allSatisfy(row -> assertThat(row).containsOnlyKeys("periodKey", "label"));
            assertThat(reports.periods(engineer, "ENG", type, 2)).isEqualTo(periods);
        }
        assertThat(reports.periods(sales, "BIZ", "DAILY", 0)).hasSize(1);
        assertThat(reports.periods(engineer, "ENG", "MONTHLY", 100)).hasSize(36);
        assertThatThrownBy(() -> reports.periods(sales, "ENG", "DAILY", 1))
                .isInstanceOf(ServiceException.class).extracting("code").isEqualTo(403);
        assertThatThrownBy(() -> reports.periods(engineer, "ENG", "INVALID", 1))
                .isInstanceOf(ServiceException.class);
        TenantContextHolder.clear();
        assertThatThrownBy(() -> reports.periods(engineer, "ENG", "DAILY", 1))
                .isInstanceOf(ServiceException.class).extracting("code").isEqualTo(403);
    }

    @Test
    @Transactional
    void snapshotsLifecycleIdempotencyVersioningReadReceiptAndIsolationWorkOnRealPg() throws Exception {
        tempSourceSchema();
        var storeA = fixture.store();
        var storeB = fixture.store();
        PostSnapshot bossA = fixture.post(storeA.orgId(), "boss", null);
        PostSnapshot leadA = fixture.post(storeA.orgId(), "sales-lead", null);
        PostSnapshot salesA = fixture.post(storeA.orgId(), "sales", storeA.salesTeamA());
        PostSnapshot engA = fixture.post(storeA.orgId(), "engineer", null);
        PostSnapshot finLeadA = fixture.post(storeA.orgId(), "finance-lead", null);
        PostSnapshot bossB = fixture.post(storeB.orgId(), "boss", null);

        LocalDate today = WorkReportPeriod.today();
        String todayKey = today.toString();
        long tenantId = 1L;
        TenantContextHolder.setTenantId(tenantId);

        // Seed minimal source facts in storeA
        jdbc.update("INSERT INTO system_dept(id,tenant_id,status,deleted) VALUES (?,1,0,0),(?,1,0,0)", storeA.orgId(), storeB.orgId());
        jdbc.update("""
                INSERT INTO system_users(id,tenant_id,nickname,status,deleted) VALUES
                 (?,1,'张老板',0,0),(?,1,'李经理',0,0),(?,1,'小王',0,0),(?,1,'赵工',0,0),(?,1,'陈财务',0,0),(?,1,'B老板',0,0)
                """, bossA.userId(), leadA.userId(), salesA.userId(), engA.userId(), finLeadA.userId(), bossB.userId());
        jdbc.update("""
                INSERT INTO fr_customer(id,company_id,name,owner_user_id,team_id,create_time,last_follow_at,next_visit_date)
                VALUES (901,?,'王女士',?,?,now(),now(),?)
                """, storeA.orgId(), salesA.userId(), storeA.salesTeamA(), today.minusDays(2));
        jdbc.update("""
                INSERT INTO fr_sale_contract(id,company_id,customer_id,status,deleted,signed_date,total_cents)
                VALUES (902,?,901,'SIGNED',false,?,36800000)
                """, storeA.orgId(), today);
        jdbc.update("""
                INSERT INTO fr_eng_project(id,company_id,customer_id,name,status,manager_user_id,assigned_engineer_user_id)
                VALUES (903,?,901,'测试别墅','IN_PROGRESS',?,?)
                """, storeA.orgId(), engA.userId(), engA.userId());
        jdbc.update("""
                INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,start_date,end_date,baseline_end_date,status,delay_reason,recovery_date)
                VALUES (904,?,903,1,'基础开挖',?,?,?,'IN_PROGRESS','雨天顺延',?)
                """, storeA.orgId(), today.minusDays(10), today.minusDays(5), today.minusDays(5), today.plusDays(3));
        jdbc.update("""
                INSERT INTO fr_fin_receipt(id,company_id,amount_cents,status,received_date,source_type,name,deleted,customer_id,method)
                VALUES (905,?,12000000,'已登记',?,'manual','首期款',false,901,'cash')
                """, storeA.orgId(), today);

        // 1. Generate BIZ / ENG / FIN daily snapshots
        Map<String, Object> bizV1 = reports.generateSnapshot(tenantId, storeA.orgId(), "BIZ", "DAILY", todayKey);
        assertThat(bizV1.get("version")).isEqualTo(1);
        assertThat(bizV1.get("replayed")).isEqualTo(false);
        long bizIdV1 = Long.parseLong(String.valueOf(bizV1.get("id")));

        Map<String, Object> engV1 = reports.generateSnapshot(tenantId, storeA.orgId(), "ENG", "DAILY", todayKey);
        Map<String, Object> finV1 = reports.generateSnapshot(tenantId, storeA.orgId(), "FIN", "DAILY", todayKey);
        assertThat(engV1.get("version")).isEqualTo(1);
        assertThat(finV1.get("version")).isEqualTo(1);

        // 2. Idempotent replay when source signature is unchanged
        Map<String, Object> bizReplay = reports.generateSnapshot(tenantId, storeA.orgId(), "BIZ", "DAILY", todayKey);
        assertThat(bizReplay.get("id")).isEqualTo(String.valueOf(bizIdV1));
        assertThat(bizReplay.get("version")).isEqualTo(1);
        assertThat(bizReplay.get("replayed")).isEqualTo(true);

        // 3. Source change triggers version 2 and marks version 1 not latest
        jdbc.update("""
                INSERT INTO fr_sale_contract(id,company_id,customer_id,status,deleted,signed_date,total_cents)
                VALUES (906,?,901,'SIGNED',false,?,10000000)
                """, storeA.orgId(), today);
        Map<String, Object> bizV2 = reports.generateSnapshot(tenantId, storeA.orgId(), "BIZ", "DAILY", todayKey);
        assertThat(bizV2.get("version")).isEqualTo(2);
        assertThat(bizV2.get("replayed")).isEqualTo(false);
        long bizIdV2 = Long.parseLong(String.valueOf(bizV2.get("id")));
        assertThat(jdbc.queryForObject("SELECT is_latest FROM fr_work_report_snapshot WHERE id=?", Boolean.class, bizIdV1)).isFalse();
        assertThat(jdbc.queryForObject("SELECT supersedes_id FROM fr_work_report_snapshot WHERE id=?", Long.class, bizIdV2)).isEqualTo(bizIdV1);

        // 4. Boss overview returns all 3 lines in BIZ, ENG, FIN order
        Map<String, Object> overview = reports.overview(bossA, "DAILY", todayKey);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> lines = (List<Map<String, Object>>) overview.get("lines");
        assertThat(lines).extracting(m -> m.get("line")).containsExactly("BIZ", "ENG", "FIN");
        assertThat(lines.get(1).get("healthStatus")).isEqualTo("RED"); // 5 days overdue > 3

        // 5. Mark read is idempotent and reflected on sales-lead push receipt
        Map<String, Object> read1 = reports.markRead(bossA, bizIdV2);
        Map<String, Object> read2 = reports.markRead(bossA, bizIdV2);
        assertThat(read1.get("alreadyRead")).isEqualTo(false);
        assertThat(read2.get("alreadyRead")).isEqualTo(true);

        Map<String, Object> leadCard = reports.card(leadA, "BIZ", "DAILY", todayKey);
        @SuppressWarnings("unchecked")
        Map<String, Object> receipt = (Map<String, Object>) leadCard.get("pushReceipt");
        assertThat(receipt.get("visible")).isEqualTo(true);
        assertThat(receipt.get("bossRead")).isEqualTo(true);
        assertThat(leadCard.get("summarySource")).isEqualTo("TEMPLATE");

        // 6. Sales gets LIVE_PERSONAL (never ORG snapshot)
        Map<String, Object> salesCard = reports.card(salesA, "BIZ", "DAILY", todayKey);
        assertThat(salesCard.get("mode")).isEqualTo("LIVE_PERSONAL");

        // 7. Authorization & cross-org isolation (HTTP 403)
        assertThatThrownBy(() -> reports.overview(salesA, "DAILY", todayKey))
                .isInstanceOf(ServiceException.class).extracting("code").isEqualTo(403);
        assertThatThrownBy(() -> reports.overview(finLeadA, "DAILY", todayKey))
                .isInstanceOf(ServiceException.class).extracting("code").isEqualTo(403);
        assertThatThrownBy(() -> reports.card(engA, "FIN", "DAILY", todayKey))
                .isInstanceOf(ServiceException.class).extracting("code").isEqualTo(403);
        assertThatThrownBy(() -> reports.getById(bossB, bizIdV2))
                .isInstanceOf(ServiceException.class).extracting("code").isEqualTo(403);
        assertThatThrownBy(() -> reports.markRead(bossB, bizIdV2))
                .isInstanceOf(ServiceException.class).extracting("code").isEqualTo(403);

        // 8. Boss digest creates one single batch per boss even when retried
        int firstDigest = reports.deliverBossDigest(tenantId, storeA.orgId(), "DAILY", todayKey);
        int secondDigest = reports.deliverBossDigest(tenantId, storeA.orgId(), "DAILY", todayKey);
        assertThat(firstDigest).isGreaterThanOrEqualTo(1);
        assertThat(secondDigest).isZero();

        // 9. Periods endpoint lists generated period
        List<Map<String, Object>> periods = reports.periods(bossA, "BIZ", "DAILY", 10);
        assertThat(periods).hasSize(1);
        assertThat(periods.get(0).get("periodKey")).isEqualTo(todayKey);
        assertThat(periods.get(0)).containsEntry("id", String.valueOf(bizIdV2))
                .containsEntry("version", 2).containsKey("healthStatus");
        assertThat(reports.periods(leadA, "BIZ", "DAILY", 10)).isEqualTo(periods);
        assertThat(reports.periods(finLeadA, "FIN", "DAILY", 1)).singleElement()
                .satisfies(row -> assertThat(row).containsEntry("id", finV1.get("id")));
        assertThat(reports.periods(bossB, "BIZ", "DAILY", 10)).isEmpty();
        assertThat(reports.periods(salesA, "BIZ", "DAILY", 1)).singleElement()
                .satisfies(row -> assertThat(row).containsOnlyKeys("periodKey", "label"));
        assertThat(reports.periods(engA, "ENG", "DAILY", 1)).singleElement()
                .satisfies(row -> assertThat(row).containsOnlyKeys("periodKey", "label"));
        assertThatThrownBy(() -> reports.getById(salesA, bizIdV2))
                .isInstanceOf(ServiceException.class).extracting("code").isEqualTo(403);
        assertThatThrownBy(() -> reports.markRead(engA, Long.parseLong((String) engV1.get("id"))))
                .isInstanceOf(ServiceException.class).extracting("code").isEqualTo(403);

        // 10. Detail view exposes version list (V2 latest, V1 superseded)
        Map<String, Object> detail = reports.getById(bossA, bizIdV2);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> versions = (List<Map<String, Object>>) detail.get("versions");
        assertThat(versions).hasSize(2);
        assertThat(versions.get(0).get("version")).isEqualTo(2);
        assertThat(versions.get(0).get("isLatest")).isEqualTo(true);

        // 11. HTTP contract via MockMvc (standaloneSetup)
        var mvc = MockMvcBuilders.standaloneSetup(controller).build();
        currentPost.use(bossA);
        mvc.perform(get("/franchise/reports/overview").param("reportType", "DAILY").param("periodKey", todayKey))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.lines.length()").value(3));
        mvc.perform(get("/franchise/reports/card").param("line", "BIZ").param("reportType", "DAILY").param("periodKey", todayKey))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(String.valueOf(bizIdV2)))
                .andExpect(jsonPath("$.data.summarySource").value("TEMPLATE"));
        mvc.perform(get("/franchise/reports/periods").param("line", "BIZ").param("reportType", "DAILY"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].periodKey").value(todayKey));
        mvc.perform(post("/franchise/reports/" + bizIdV2 + "/read").header("Idempotency-Key", "idem-read-test-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.alreadyRead").value(true));
        currentPost.use(engA);
        mvc.perform(get("/franchise/reports/periods").param("line", "ENG").param("reportType", "DAILY"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(12))
                .andExpect(jsonPath("$.data[0].periodKey").value(todayKey))
                .andExpect(jsonPath("$.data[0].label").isNotEmpty())
                .andExpect(jsonPath("$.data[*].id").isEmpty())
                .andExpect(jsonPath("$.data[*].version").isEmpty())
                .andExpect(jsonPath("$.data[*].healthStatus").isEmpty());
        // Also verify storeA active store listing finds storeA/storeB cleanly
        assertThat(reports.listActiveStores()).extracting(WorkReportSnapshotService.StoreTarget::orgId)
                .contains(storeA.orgId(), storeB.orgId());
    }

    @Test
    @Transactional
    void monthlyCompensationRestoresMissingBossDigestWithoutRepublishing() throws Exception {
        tempSourceSchema();
        var orgA = fixture.store().orgId();
        var orgB = fixture.store().orgId();
        var bossA = fixture.post(orgA, "boss", null);
        var bossB = fixture.post(orgB, "boss", null);
        var engineerA = fixture.post(orgA, "engineer", null);
        TenantContextHolder.setTenantId(1L);
        jdbc.update("INSERT INTO system_dept(id,tenant_id) VALUES (?,1),(?,1)", orgA, orgB);
        jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'A老板'),(?,1,'B老板')",
                bossA.userId(), bossB.userId());
        String month = "2026-12";
        var actual = Mockito.spy(reports);
        Mockito.doThrow(new CannotAcquireLockException("synthetic lock contention"),
                        new CannotAcquireLockException("contention persists on retry")).doCallRealMethod()
                .when(actual).generateSnapshot(1, orgA, "ENG", "MONTHLY", month);
        var scheduler = new WorkReportScheduler(actual);
        var mvc = MockMvcBuilders.standaloneSetup(controller).build();
        try (var calendar = Mockito.mockStatic(WorkReportPeriod.class, Mockito.CALLS_REAL_METHODS)) {
            calendar.when(WorkReportPeriod::now).thenReturn(LocalDateTime.of(2027, 1, 1, 9, 0));
            scheduler.generateBizAndEngMonthly();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_work_report_snapshot WHERE company_id=? AND period_key=? AND is_latest", Integer.class, orgA, month)).isOne();
            Mockito.verify(actual, Mockito.times(2)).generateSnapshot(1, orgA, "ENG", "MONTHLY", month);
            // Fresh stock changed after the first cutoff; the third-day job must not manufacture a first-day archive.
            assertThat(reports.detail(bossA, "ENG", "MONTHLY", month)).containsEntry("status", "LIVE");
            jdbc.update("INSERT INTO fr_eng_project(id,company_id,name,status) VALUES (999,?,'合成在建项目','IN_PROGRESS')", orgA);
            calendar.when(WorkReportPeriod::now).thenReturn(LocalDateTime.of(2027, 1, 3, 9, 0));
            scheduler.generateFinMonthlyAndDigest();
            assertThat(reports.overview(bossA, "MONTHLY", month)).containsEntry("complete", false).containsEntry("mergedAt",null);
            currentPost.use(bossA);
            mvc.perform(get("/franchise/reports/overview").param("reportType","MONTHLY").param("periodKey",month))
                    .andExpect(jsonPath("$.data.lines[1].line").value("ENG"))
                    .andExpect(jsonPath("$.data.lines[1].status").value("LIVE"))
                    .andExpect(jsonPath("$.data.lines[1].metrics[0].key").value("building"))
                    .andExpect(jsonPath("$.data.lines[1].metrics[0].total").value(1));
            assertThat(reports.overview(bossB, "MONTHLY", month)).containsEntry("complete", true);
            assertThat(bossBatchCount(orgA, month)).isZero();
            assertThat(bossBatchCount(orgB, month)).isOne();

            currentPost.use(engineerA);
            var request = Map.<String,Object>of("line", "ENG", "reportType", "MONTHLY", "periodKey", month);
            assertThatThrownBy(() -> controller.generate(request)).isInstanceOf(ServiceException.class)
                    .extracting("code").isEqualTo(403);
            currentPost.use(bossA);
            for (boolean replay : List.of(false, true)) {
                mvc.perform(post("/franchise/reports/internal/generate").contentType("application/json")
                                .content("{\"line\":\"ENG\",\"reportType\":\"MONTHLY\",\"periodKey\":\"2026-12\"}"))
                        .andExpect(status().isOk()).andExpect(jsonPath("$.data.replayed").value(replay));
                mvc.perform(get("/franchise/reports/overview").param("reportType","MONTHLY").param("periodKey",month))
                        .andExpect(status().isOk()).andExpect(jsonPath("$.data.complete").value(true));
                assertThat(bossBatchCount(orgB, month)).isOne();
                assertThat(bossBatchCount(orgA, month)).isOne();
                assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_work_report_snapshot WHERE company_id=? AND period_key=? AND line='ENG'", Integer.class, orgA, month)).isOne();
            }
        }
    }

    @Test
    @Transactional
    void monthlyLocksRetryInTheSameRunWhilePermanentErrorsDoNot() {
        tempSourceSchema();
        long retryStore = fixture.store().orgId();
        long healthyStore = fixture.store().orgId();
        long invalidStore = fixture.store().orgId();
        TenantContextHolder.setTenantId(1L);
        jdbc.update("INSERT INTO system_dept(id,tenant_id) VALUES (?,1),(?,1),(?,1)", retryStore, healthyStore, invalidStore);
        // A sequence survives rollback: count real INSERT attempts, not just mocked service calls.
        jdbc.execute("CREATE TEMP SEQUENCE monthly_lock_attempt");
        jdbc.execute("CREATE TEMP SEQUENCE monthly_invalid_attempt");
        jdbc.execute("""
                CREATE FUNCTION pg_temp.monthly_fault() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF NEW.line='ENG' AND NEW.report_type='MONTHLY' AND NEW.period_key='2026-12' THEN
                        IF NEW.company_id=%d THEN
                            IF nextval('pg_temp.monthly_lock_attempt')=1 THEN
                                RAISE EXCEPTION 'synthetic lock contention' USING ERRCODE='55P03';
                            END IF;
                        ELSIF NEW.company_id=%d THEN
                            PERFORM nextval('pg_temp.monthly_invalid_attempt');
                            RAISE EXCEPTION 'synthetic constraint violation' USING ERRCODE='23514';
                        END IF;
                    END IF;
                    RETURN NEW;
                END; $$
                """.formatted(retryStore, invalidStore));
        jdbc.execute("CREATE TRIGGER monthly_fault BEFORE INSERT ON fr_work_report_snapshot FOR EACH ROW EXECUTE FUNCTION pg_temp.monthly_fault()");
        // Each real service call needs its own rollback boundary inside this transactional fixture.
        var tx = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
        tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
        var jobs = Mockito.spy(reports);
        Mockito.doAnswer(call -> tx.execute(status -> reports.generateSnapshot(call.getArgument(0, Long.class),
                call.getArgument(1, Long.class), call.getArgument(2, String.class), call.getArgument(3, String.class),
                call.getArgument(4, String.class)))).when(jobs).generateSnapshot(Mockito.anyLong(), Mockito.anyLong(),
                Mockito.anyString(), Mockito.anyString(), Mockito.anyString());
        try (var calendar = Mockito.mockStatic(WorkReportPeriod.class, Mockito.CALLS_REAL_METHODS)) {
            calendar.when(WorkReportPeriod::now).thenReturn(LocalDateTime.of(2027, 1, 1, 9, 0));
            new WorkReportScheduler(jobs).generateBizAndEngMonthly();
            assertThat(jdbc.queryForObject("SELECT last_value FROM pg_temp.monthly_lock_attempt", Long.class)).isEqualTo(2L);
            assertThat(jdbc.queryForObject("SELECT last_value FROM pg_temp.monthly_invalid_attempt", Long.class)).isOne();
            Mockito.verify(jobs).generateSnapshot(1, healthyStore, "ENG", "MONTHLY", "2026-12");
            for (long org : List.of(retryStore, healthyStore)) {
                assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_work_report_snapshot WHERE company_id=? AND period_key='2026-12' AND version=1",
                        Integer.class, org)).isEqualTo(2);
                assertThat(bossBatchCount(org, "2026-12")).isZero();
            }
            assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_work_report_snapshot WHERE company_id=? AND period_key='2026-12'",
                    Integer.class, invalidStore)).isOne();
        }
    }

    @Test
    @Transactional
    void manualMonthlyDigestIsNotReleasedBeforeScheduledTimeAndCanHealOnReplay() {
        tempSourceSchema();
        var org = fixture.store().orgId();
        var boss = fixture.post(org,"boss",null);
        currentPost.use(boss);
        TenantContextHolder.setTenantId(1L);
        jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'测试老板')", boss.userId());
        try (var calendar = Mockito.mockStatic(WorkReportPeriod.class, Mockito.CALLS_REAL_METHODS)) {
            calendar.when(WorkReportPeriod::now).thenReturn(LocalDateTime.of(2027, 1, 3, 8, 59, 59));
            for (String line : List.of("BIZ","ENG","FIN")) {
                controller.generate(Map.of("line",line,"reportType","MONTHLY","periodKey","2026-12"));
            }
            assertThat(reports.overview(boss,"MONTHLY","2026-12")).containsEntry("complete",true);
            assertThat(bossBatchCount(org,"2026-12")).isZero();
            calendar.when(WorkReportPeriod::now).thenReturn(LocalDateTime.of(2027, 1, 3, 9, 0));
            for (int i=0; i<2; i++) {
                assertThat(controller.generate(Map.of("line","FIN","reportType","MONTHLY","periodKey","2026-12")).getData())
                        .containsEntry("replayed",true).containsEntry("version",1);
                assertThat(bossBatchCount(org,"2026-12")).isOne();
            }
        }
    }

    @Test
    @Transactional
    void manualCompensationThatCrossesNineRechecksTimeAfterArchiving() {
        tempSourceSchema();
        long org = fixture.store().orgId();
        var boss = fixture.post(org, "boss", null);
        currentPost.use(boss);
        TenantContextHolder.setTenantId(1L);
        jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'测试老板')", boss.userId());
        var before = LocalDateTime.of(2027, 1, 3, 8, 59, 59);
        var after = before.plusSeconds(2);
        var actual = Mockito.spy(reports);
        ReflectionTestUtils.setField(controller, "reports", actual);
        var clock = new java.util.concurrent.atomic.AtomicReference<>(before);
        try (var calendar = Mockito.mockStatic(WorkReportPeriod.class, Mockito.CALLS_REAL_METHODS)) {
            calendar.when(WorkReportPeriod::now).thenAnswer(ignored -> clock.get());
            reports.generateSnapshot(1, org, "BIZ", "MONTHLY", "2026-12");
            Mockito.doAnswer(call -> {
                clock.set(after);
                // Finance and the scheduled digest finish before the manual engineering snapshot commits.
                reports.generateSnapshot(1, org, "FIN", "MONTHLY", "2026-12");
                assertThat(reports.deliverBossDigest(1, org, "MONTHLY", "2026-12")).isZero();
                return call.callRealMethod();
            }).when(actual).generateSnapshot(1, org, "ENG", "MONTHLY", "2026-12");
            controller.generate(Map.of("line", "ENG", "reportType", "MONTHLY", "periodKey", "2026-12"));
            assertThat(bossBatchCount(org, "2026-12")).isOne();
        }
    }

    @Test
    @Transactional
    void replayDoesNotExtendAnAlreadyDeliveredMonthlyBatchToANewBoss() {
        tempSourceSchema();
        long org = fixture.store().orgId();
        var first = fixture.post(org, "boss", null);
        var coOwner = fixture.post(org, "owner", null);
        TenantContextHolder.setTenantId(1L);
        currentPost.use(first);
        jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'老板甲'),(?,1,'负责人乙')",
                first.userId(), coOwner.userId());
        String key = "2026-12";
        var now = LocalDateTime.of(2027, 1, 4, 10, 0);
        try (var calendar = Mockito.mockStatic(WorkReportPeriod.class, Mockito.CALLS_REAL_METHODS)) {
            calendar.when(WorkReportPeriod::now).thenReturn(now);
            for (String line : List.of("BIZ","ENG","FIN")) {
                reports.generateSnapshot(1, org, line, "MONTHLY", key);
            }
            assertThat(reports.deliverBossDigest(1, org, "MONTHLY", key)).isEqualTo(2);
            jdbc.update("UPDATE system_users SET status=1 WHERE id IN (?,?)", first.userId(), coOwner.userId());
            var newBoss = fixture.post(org, "boss", null);
            jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'新老板')", newBoss.userId());
            currentPost.use(newBoss);
            assertThat(controller.generate(Map.of("line","ENG","reportType","MONTHLY","periodKey",key)).getData())
                    .containsEntry("replayed",true);
            assertThat(bossBatchCount(org, key)).isEqualTo(2);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_work_report_delivery WHERE company_id=? AND batch_key=? AND receiver_user_id=?",
                    Integer.class, org, org + ":MONTHLY:" + key + ":BOSS", newBoss.userId())).isZero();
        }
    }

    @Test
    @Transactional
    void failedSubscriptionRowRollsBackTheWorkbenchReceiptBeforeAnIdempotentRepair() {
        tempSourceSchema();
        long org = fixture.store().orgId();
        var boss = fixture.post(org, "boss", null);
        TenantContextHolder.setTenantId(1L);
        currentPost.use(boss);
        jdbc.update("INSERT INTO system_users(id,tenant_id,nickname) VALUES (?,1,'老板')", boss.userId());
        var now = LocalDateTime.of(2027, 1, 3, 9, 1);
        try (var calendar = Mockito.mockStatic(WorkReportPeriod.class, Mockito.CALLS_REAL_METHODS)) {
            calendar.when(WorkReportPeriod::now).thenReturn(now);
            for (var line : List.of("BIZ", "ENG", "FIN")) {
                reports.generateSnapshot(1, org, line, "MONTHLY", "2026-12");
            }
            // The second insert fails after WORKBENCH was written. Use a savepoint to observe the rollback in this test.
            jdbc.execute("ALTER TABLE fr_work_report_delivery ADD CONSTRAINT test_block_second_channel " +
                    "CHECK (batch_key NOT LIKE '%:BOSS' OR channel <> 'SUBSCRIBE_MSG') NOT VALID");
            var tx = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
            tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
            assertThatThrownBy(() -> tx.executeWithoutResult(status -> reports.repairMissingMonthlyBossDigest(1, org, "2026-12")))
                    .isInstanceOf(DataIntegrityViolationException.class);
            assertThat(bossBatchCount(org, "2026-12")).isZero();
            jdbc.execute("ALTER TABLE fr_work_report_delivery DROP CONSTRAINT test_block_second_channel");
            assertThat(controller.generate(Map.of("line","ENG","reportType","MONTHLY","periodKey","2026-12")).getData())
                    .containsEntry("replayed",true).containsEntry("version",1);
            assertThat(bossBatchCount(org, "2026-12")).isOne();
        }
    }

    private int bossBatchCount(long org, String key) {
        return jdbc.queryForObject("SELECT count(*) FROM fr_work_report_delivery WHERE company_id=? AND batch_key=? AND channel='WORKBENCH'",
                Integer.class, org, org + ":MONTHLY:" + key + ":BOSS");
    }

    private void tempSourceSchema() { tempSourceSchema(jdbc); }

    static void tempSourceSchema(JdbcTemplate jdbc) {
        jdbc.execute("""
                CREATE TEMP TABLE system_dept(id bigint,tenant_id bigint,status int DEFAULT 0,deleted int DEFAULT 0);
                CREATE TEMP TABLE system_users(id bigint,tenant_id bigint,nickname text,status int DEFAULT 0,deleted int DEFAULT 0);
                CREATE TEMP TABLE fr_customer(id bigint,company_id bigint,name text,summary text,create_time timestamptz DEFAULT now(),owner_user_id bigint,team_id bigint,last_follow_at timestamptz,next_visit_date date);
                CREATE TEMP TABLE fr_customer_workflow(id bigint,company_id bigint,customer_id bigint,status text,status_reason_code text,status_reason text);
                CREATE TEMP TABLE fr_customer_workflow_step(workflow_id bigint,company_id bigint,step_code text,status text,occurred_on date);
                CREATE TEMP TABLE fr_customer_follow(customer_id bigint,company_id bigint,contact_kind text,occurred_on date);
                CREATE TEMP TABLE fr_content_publication(id bigint,company_id bigint,title text,platform text,status text,published_at timestamptz,author_user_id bigint,work_id bigint);
                CREATE TEMP TABLE fr_lead(id bigint,company_id bigint,source text,status text,customer_id bigint,registrar_user_id bigint,team_id bigint);
                CREATE TEMP TABLE fr_commission(id bigint,company_id bigint,customer_id bigint,status text,workflow_mode text,create_time timestamptz DEFAULT now(),handover_version int,customer_name text);
                CREATE TEMP TABLE fr_commission_submission(company_id bigint,commission_id bigint,version int,create_time timestamptz);
                CREATE TEMP TABLE fr_commission_external_version(company_id bigint,commission_id bigint,customer_id bigint,version int,action text,created_at timestamptz);
                CREATE TEMP TABLE fr_commission_handover(id bigint,company_id bigint,commission_id bigint,version int,status text,manager_user_id bigint,create_time timestamptz DEFAULT now());
                CREATE TEMP TABLE fr_customer_engineering_handover(id bigint,tenant_id bigint,company_id bigint,customer_id bigint,version int,status text,manager_user_id bigint,created_at timestamptz DEFAULT now());
                CREATE TEMP TABLE pf_command_event(domain text,aggregate_type text,aggregate_id bigint,org_id bigint,revision bigint,command text,occurred_at timestamptz,id bigint,payload jsonb,actor_user_id bigint,actor_role_code text);
                CREATE TEMP TABLE fr_fin_fund_movement(company_id bigint,kind text,receipt_id bigint,payment_id bigint);
                CREATE TEMP TABLE fr_fin_receipt(id bigint,category text,company_id bigint,amount_cents bigint,status text,received_date date,source_type text,source_ref text,name text,registrar_user_id bigint,deleted boolean DEFAULT false,book_id bigint,customer_id bigint,project_id bigint,transaction_no text,voucher_file_id bigint,method text DEFAULT 'bank');
                CREATE TEMP TABLE fr_fin_book(id bigint,name text,company_id bigint,project_id bigint,customer_id bigint,commission_id bigint);
                CREATE TEMP TABLE fr_fin_payment(id bigint,company_id bigint,payable_id bigint,amount_cents bigint,pending_link_cents bigint,status text,pay_date date,funding_type text,operator_user_id bigint,voided_at timestamptz,deleted boolean DEFAULT false,project_id bigint,transaction_no text,voucher_file_id bigint);
                CREATE TEMP TABLE fr_fin_refund(id bigint,company_id bigint,receipt_id bigint,payment_id bigint,amount_cents bigint,status text,date date,replaced_by_id bigint,refund_direction text,funding_type text,deleted boolean DEFAULT false,transaction_no text,voucher_file_id bigint,reason text);
                CREATE TEMP TABLE fr_fin_payable_terms(company_id bigint,payable_id bigint,version bigint,effective_date date,total_cents bigint,due_date date,kind text);
                CREATE TEMP TABLE fr_fin_payable(id bigint,category text,book_id bigint,company_id bigint,total_cents bigint,source_type text,source_ref text,business_date date,create_time timestamptz DEFAULT now(),due_date date,recipient text,status text DEFAULT '进行中',update_time timestamptz,deleted boolean DEFAULT false,project_id bigint,customer_id bigint,stage text);
                CREATE TEMP TABLE fr_sale_contract(id bigint,company_id bigint,customer_id bigint,status text,deleted boolean DEFAULT false,signed_date date,total_cents bigint);
                CREATE TEMP TABLE fr_sale_payment_stage(id bigint,company_id bigint,contract_id bigint,amount_cents bigint,deleted boolean DEFAULT false,due_date date,customer_id bigint,stage text,plan_version bigint);
                CREATE TEMP TABLE fr_sale_stage_receipt(company_id bigint,contract_id bigint,stage_id bigint,receipt_id bigint,amount_cents bigint);
                CREATE TEMP TABLE fr_sale_collection_declaration(id bigint,company_id bigint,stage_id bigint,status text,received_date date,amount_cents bigint,applicant_user_id bigint);
                CREATE TEMP TABLE fr_eng_project(id bigint,company_id bigint,sale_contract_id bigint,customer_id bigint,source_commission_id bigint,name text,status text,manager_user_id bigint,assigned_engineer_user_id bigint);
                CREATE TEMP TABLE fr_eng_collection_term(company_id bigint,project_id bigint,stage text,amount_cents bigint,create_time timestamptz,id bigint);
                CREATE TEMP TABLE fr_eng_collection(company_id bigint,project_id bigint,stage text,amount_cents bigint,receipt_id bigint,occurred_at date,id bigint GENERATED ALWAYS AS IDENTITY);
                CREATE TEMP TABLE fr_sale_stage_before_change(company_id bigint,stage_id bigint,contract_revision bigint,effective_on date,amount_cents bigint,due_date date,deleted boolean);
                CREATE TEMP TABLE fr_fin_purchase_allocation(company_id bigint,payment_id bigint,transaction_no text);
                CREATE TEMP TABLE fr_eng_closure(id bigint,company_id bigint,project_id bigint,delivered_at date);
                CREATE TEMP TABLE fr_eng_plan_node(id bigint,company_id bigint,project_id bigint,node_index int,name text,start_date date,end_date date,baseline_end_date date,status text,milestone text,completed_at date,delay_reason text,delay_owner_user_id bigint,recovery_date date);
                CREATE TEMP TABLE fr_eng_material(id bigint,company_id bigint,project_id bigint,status text,quantity numeric);
                CREATE TEMP TABLE fr_eng_supply(id bigint,company_id bigint,project_id bigint,material_id bigint,status text,payable_id bigint,supplier text,unit_price_cents bigint,basis text,promise_date date,quantity numeric);
                CREATE TEMP TABLE fr_eng_supply_receipt(id bigint,company_id bigint,project_id bigint,supply_id bigint,kind text,actual_quantity numeric,quality text,quality_resolution jsonb);
                CREATE TEMP TABLE fr_eng_rectification(id bigint,company_id bigint,project_id bigint,state text,title text,due_date date,owner_user_id bigint,created_by bigint);
                CREATE TEMP TABLE fr_eng_rectification_event(id bigint,issue_id bigint,actor_id bigint,action text,note text,create_time timestamptz DEFAULT now());
                CREATE TEMP TABLE fr_eng_expense(id bigint,company_id bigint,project_id bigint,status text,payable_id bigint,amount_cents bigint);
                """);
    }
}
