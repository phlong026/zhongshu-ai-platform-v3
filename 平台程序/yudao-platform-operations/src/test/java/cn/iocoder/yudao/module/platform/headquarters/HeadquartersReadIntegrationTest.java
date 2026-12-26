package cn.iocoder.yudao.module.platform.headquarters;

import cn.iocoder.yudao.framework.common.biz.system.logger.OperateLogCommonApi;
import cn.iocoder.yudao.framework.common.biz.system.logger.dto.OperateLogCreateReqDTO;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.api.HeadquartersDocumentAccessPort.Request;
import cn.iocoder.yudao.module.franchise.api.PayrollReadPort;
import cn.iocoder.yudao.module.platform.headquarters.controller.admin.HeadquartersPayrollController;
import cn.iocoder.yudao.module.franchise.api.HeadquartersDocumentAccessPort.Resource;
import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowAssetPolicy;
import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowReadService;
import cn.iocoder.yudao.module.franchise.finance.FinWorkbenchService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.test.PlatformPgIntegrationTest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.jdbc.Sql;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

import static cn.iocoder.yudao.module.platform.headquarters.HeadquartersReadModel.Filter;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Real PostgreSQL ownership joins, workflow references, finance rows, exports and transaction boundaries. */
@TestPropertySource(properties = {"platform.test.extra-flyway-locations=,classpath:db/migration/franchise,classpath:db/migration/platform-wallet,classpath:db/migration/franchise-asset",
        "platform.legacy-design-bridge.enabled=false"})
@Import({HeadquartersReadGuard.class, HeadquartersReadService.class, HeadquartersExportService.class,
        HeadquartersDocumentAccess.class, CustomerWorkflowReadService.class, CustomerWorkflowAssetPolicy.class,
        HeadquartersReadIntegrationTest.Config.class})
@Sql("/fixtures/operations-system-users.sql")
class HeadquartersReadIntegrationTest extends PlatformPgIntegrationTest {
    @TestConfiguration
    static class Config {
        @Bean CurrentPost posts() { return mock(CurrentPost.class); }
        @Bean OperateLogCommonApi audit() { return mock(OperateLogCommonApi.class); }
        @Bean SystemDirectory directory() {
            var directory = mock(SystemDirectory.class);
            when(directory.usersByIds(anyList())).thenReturn(List.of());
            return directory;
        }
        @Bean FinWorkbenchService finance(JdbcTemplate jdbc) { return new FinWorkbenchService(jdbc, null, null, null); }
    }

    @jakarta.annotation.Resource JdbcTemplate jdbc;
    @jakarta.annotation.Resource CurrentPost posts;
    @jakarta.annotation.Resource OperateLogCommonApi audit;
    @jakarta.annotation.Resource HeadquartersReadGuard guard;
    @jakarta.annotation.Resource HeadquartersReadService reads;
    @jakarta.annotation.Resource HeadquartersExportService exports;
    @jakarta.annotation.Resource HeadquartersDocumentAccess documents;
    @jakarta.annotation.Resource PlatformTransactionManager transactions;
    private static final AtomicLong IDS = new AtomicLong(38_000_000);
    private long tenant, foreignTenant, headquarters, companyA, companyB, peerCompany, foreignCompany;
    private long user, customerA, customerB, peerCustomer, foreignCustomer, brandA, brandB;
    private PostSnapshot admin;

    @BeforeEach
    void setup() {
        jdbc.update("INSERT INTO pf_org_type(code,domain,name) VALUES('headquarters','franchise','总部'),('store','franchise','门店') ON CONFLICT DO NOTHING");
        for (String role : List.of("hq-admin", "finance", "finance-lead", "hq-design-admin", "boss", "sales"))
            jdbc.update("INSERT INTO pf_post_template(role_code,domain,org_types,lead) VALUES(?,'franchise','headquarters,store',false) ON CONFLICT DO NOTHING", role);
        tenant = id(); foreignTenant = id();
        headquarters = organization(tenant, "headquarters", null);
        companyA = organization(tenant, "store", "合家美宅");
        companyB = organization(tenant, "store", "金宅子");
        peerCompany = organization(tenant, "store", "合家美宅");
        foreignCompany = organization(foreignTenant, "store", "合家美宅");
        user = user(tenant);
        admin = post(user, headquarters, "headquarters", "hq-admin");
        brandA = jdbc.queryForObject("SELECT id FROM pf_map_brand WHERE tenant_id=? AND name='合家美宅'", Long.class, tenant);
        brandB = jdbc.queryForObject("SELECT id FROM pf_map_brand WHERE tenant_id=? AND name='金宅子'", Long.class, tenant);
        customerA = customer(companyA, "甲公司客户");
        customerB = customer(companyB, "乙公司客户");
        peerCustomer = customer(peerCompany, "同品牌同行客户");
        foreignCustomer = customer(foreignCompany, "外租户秘密");
        reset(audit);
        actor(admin, tenant);
    }

    @AfterEach void clear() { TenantContextHolder.clear(); SecurityContextHolder.clearContext(); }

    @Test
    void headquartersUsageFactsUseAuthoritativeTasksReceiptsAndScopedDetailEvents() {
        // The content schema is the real franchise migration. The two temporary
        // read-source fixtures mirror the B-only design migration's columns;
        // the real design migration and event writer run in PublicCaseAccessServiceTest.
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            jdbc.execute("""
                    CREATE TEMP TABLE fr_design_remote_command (
                        command_id bigint PRIMARY KEY, org_id bigint, tenant_id bigint, operation text,
                        state text, audited boolean, receipt_id text, response_json jsonb,
                        job_id bigint, updated_at timestamptz
                    ) ON COMMIT DROP
                    """);
            jdbc.execute("""
                    CREATE TEMP TABLE fr_platform_service_usage_event (
                        id bigint PRIMARY KEY, tenant_id bigint, org_id bigint,
                        service_code text, event_type text, occurred_at timestamptz
                    ) ON COMMIT DROP
                    """);
            // 16:00 UTC on Oct 31 is precisely Nov 1 in Shanghai.
            var at = java.time.OffsetDateTime.parse("2026-10-31T16:00:00Z");
            var prior = at.minusSeconds(1);
            for (var fact : List.of(
                    List.of(companyA, "ai_video", "SUCCEEDED", at),
                    List.of(companyA, "digital", "FAILED", at),
                    List.of(companyA, "copy", "SUCCEEDED", at),
                    List.of(companyA, "asr", "SUCCEEDED", at),
                    List.of(companyA, "copy", "SUCCEEDED", prior),
                    List.of(companyB, "ai_video", "SUCCEEDED", at),
                    List.of(foreignCompany, "copy", "SUCCEEDED", at))) {
                jdbc.update("""
                        INSERT INTO fr_content_task(id,company_id,author_user_id,kind,input_snapshot,status,create_time)
                        VALUES(?,?,?,?,'{}'::jsonb,?,?)
                        """, id(), fact.get(0), user, fact.get(1), fact.get(2), fact.get(3));
            }
            jdbc.update("INSERT INTO fr_content_task(id,company_id,author_user_id,kind,input_snapshot,status,provider,create_time) VALUES(?,?,?,'copy','{}'::jsonb,'SUCCEEDED','fake',?)",
                    id(), companyA, user, at);
            for (var fakeTask : List.of(List.of("ai_video", "QUEUED"), List.of("digital", "FAILED"),
                    List.of("copy", "SUCCEEDED"))) {
                jdbc.update("""
                        INSERT INTO fr_content_task(id,company_id,author_user_id,kind,input_snapshot,status,create_time)
                        VALUES(?,?,?,?,'{"_contentProviderMode":"FAKE"}'::jsonb,?,?)
                        """, id(), companyA, user, fakeTask.get(0), fakeTask.get(1), at);
            }
            // Historical fake rewrite may be labelled deepseek; the recorded fake call is stronger.
            long oldFakeCopy = id();
            jdbc.update("""
                    INSERT INTO fr_content_task(id,company_id,author_user_id,kind,input_snapshot,status,provider,create_time)
                    VALUES(?,?,?,'copy','{}'::jsonb,'SUCCEEDED','deepseek',?)
                    """, oldFakeCopy, companyA, user, at);
            jdbc.update("""
                    INSERT INTO fr_content_provider_call(id,company_id,task_id,provider,endpoint,latency_ms,result_code)
                    VALUES(?,?,?,'fake','chat/completions',0,'OK')
                    """, id(), companyA, oldFakeCopy);
            long realCopy = id();
            jdbc.update("""
                    INSERT INTO fr_content_task(id,company_id,author_user_id,kind,input_snapshot,status,create_time)
                    VALUES(?,?,?,'copy','{"_contentProviderMode":"REAL"}'::jsonb,'SUCCEEDED',?)
                    """, realCopy, companyA, user, at);
            // A bad reference in a different organization never removes this store's real task.
            jdbc.update("""
                    INSERT INTO fr_content_provider_call(id,company_id,task_id,provider,endpoint,latency_ms,result_code)
                    VALUES(?,?,?,'fake','chat/completions',0,'OK')
                    """, id(), foreignCompany, realCopy);
            jdbc.update("INSERT INTO fr_design_remote_command VALUES(?,?,?,'FLOW_BUDGET','SUCCEEDED',true,'receipt','{}'::jsonb,NULL,?)", id(), companyA, tenant, at);
            jdbc.update("INSERT INTO fr_design_remote_command VALUES(?,?,?,'FLOW_BUDGET','REJECTED',false,NULL,NULL,NULL,?)", id(), companyA, tenant, at);
            jdbc.update("INSERT INTO fr_design_remote_command VALUES(?,?,?,'FLOW_BUDGET','SUCCEEDED',true,'receipt','{}'::jsonb,NULL,?)", id(), companyA, foreignTenant, at);
            jdbc.update("INSERT INTO fr_platform_service_usage_event VALUES(?,?,?,'INSPIRATION','CASE_DETAIL',?)", id(), tenant, companyA, at);
            jdbc.update("INSERT INTO fr_platform_service_usage_event VALUES(?,?,?,'INSPIRATION','CASE_DETAIL',?)", id(), foreignTenant, companyA, at);
            var rows = new HeadquartersUsageFacts(jdbc).aggregate(guard.require(),
                    Set.of(companyA, companyB, headquarters, foreignCompany), LocalDate.of(2026,11,1), LocalDate.of(2026,11,1));
            var mine = rows.stream().filter(r -> r.companyId().equals(Long.toString(companyA)))
                    .collect(java.util.stream.Collectors.toMap(HeadquartersUsageFacts.Count::serviceCode, r -> r));
            assertThat(mine.keySet()).containsExactlyInAnyOrder("AI_COPY","AI_VIDEO","INSPIRATION","QUICK_BUDGET");
            assertThat(mine.get("AI_VIDEO").observedUses()).isEqualTo(2L);
            assertThat(mine.get("AI_VIDEO").successfulUses()).isEqualTo(1L);
            assertThat(mine.get("AI_COPY").observedUses()).isEqualTo(2L);
            assertThat(mine.get("AI_COPY").successfulUses()).isEqualTo(2L);
            assertThat(mine.get("INSPIRATION").observedUses()).isEqualTo(1L);
            assertThat(mine.get("QUICK_BUDGET").observedUses()).isEqualTo(1L);
            assertThat(rows).hasSize(5).allMatch(r -> r.companyId().equals(Long.toString(companyA)) || r.companyId().equals(Long.toString(companyB)));
            assertThat(rows).allMatch(r -> r.lastUsedAt().toInstant().equals(at.toInstant()));
            tx.setRollbackOnly();
        });
    }

    @Test
    void headquartersDashboardSharesCurrentStoreScopeAndComparableBusinessFacts() {
        long unknown = organization(tenant, "store", null);
        long disabled = organization(tenant, "store", "合家美宅");
        long unknownCustomer = customer(unknown, "未分品牌客户");
        long disabledCustomer = customer(disabled, "已停用客户");
        jdbc.update("UPDATE pf_org_unit SET status='DISABLED' WHERE dept_id=?", disabled);
        long aLate = customer(companyA, "下一个业务日客户");
        long aPrior = customer(companyA, "上期新增客户");
        long hqCustomer = customer(headquarters, "总部不进入门店指标");
        long foreignBrand = jdbc.queryForObject("SELECT id FROM pf_map_brand WHERE tenant_id=?", Long.class, foreignTenant);
        var dashboard = new HeadquartersDashboardService(jdbc, guard);
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            // The actual B design migrations and writer are covered by PublicCaseAccessServiceTest.
            // This fixture mirrors only columns read by HQ-01; CRM, contract and engineering use real migrated tables.
            jdbc.execute("""
                    CREATE TEMP TABLE fr_design_remote_command (
                        command_id bigint PRIMARY KEY, org_id bigint, tenant_id bigint, operation text,
                        state text, audited boolean, receipt_id text, response_json jsonb,
                        job_id bigint, updated_at timestamptz
                    ) ON COMMIT DROP
                    """);
            jdbc.execute("""
                    CREATE TEMP TABLE fr_platform_service_usage_event (
                        id bigint PRIMARY KEY, tenant_id bigint, org_id bigint,
                        service_code text, event_type text, occurred_at timestamptz
                    ) ON COMMIT DROP
                    """);
            var first = java.time.OffsetDateTime.parse("2026-10-31T16:00:00Z");
            var last = java.time.OffsetDateTime.parse("2026-11-27T15:59:59Z");
            var prior = java.time.OffsetDateTime.parse("2026-10-27T15:59:59Z");
            jdbc.update("UPDATE fr_customer SET create_time=? WHERE id=?", last, customerA);
            jdbc.update("UPDATE fr_customer SET create_time=? WHERE id=?", last.plusSeconds(1), aLate);
            jdbc.update("UPDATE fr_customer SET create_time=? WHERE id=?", prior, aPrior);
            jdbc.update("UPDATE fr_customer SET create_time=? WHERE id=?", prior.plusSeconds(1), peerCustomer);
            for (long id : List.of(customerB, unknownCustomer, disabledCustomer, foreignCustomer, hqCustomer))
                jdbc.update("UPDATE fr_customer SET create_time=? WHERE id=?", first, id);
            long signed = contract(companyA, customerA, 7001);
            jdbc.update("UPDATE fr_sale_contract SET signed_date=? WHERE id=?", LocalDate.of(2026,11,27), signed);
            long previous = contract(companyA, aPrior, 7002);
            jdbc.update("UPDATE fr_sale_contract SET signed_date=?, total_cents=2500 WHERE id=?", LocalDate.of(2026,10,27), previous);
            long voided = contract(companyB, customerB, 7003);
            jdbc.update("UPDATE fr_sale_contract SET status='VOIDED',signed_date=? WHERE id=?", LocalDate.of(2026,11,2), voided);
            long excluded = contract(foreignCompany, foreignCustomer, 7004);
            jdbc.update("UPDATE fr_sale_contract SET signed_date=? WHERE id=?", LocalDate.of(2026,11,2), excluded);
            long stopped = contract(disabled, disabledCustomer, 7005);
            jdbc.update("UPDATE fr_sale_contract SET signed_date=? WHERE id=?", LocalDate.of(2026,11,2), stopped);
            // Multiple services at A are a single used franchise, with distinct service facts.
            for (String kind : List.of("copy", "ai_video")) {
                jdbc.update("""
                        INSERT INTO fr_content_task(id,company_id,author_user_id,kind,input_snapshot,status,create_time)
                        VALUES(?,?,?,?,'{}'::jsonb,'SUCCEEDED',?)
                        """, id(), companyA, user, kind, first);
            }
            jdbc.update("INSERT INTO fr_content_task(id,company_id,author_user_id,kind,input_snapshot,status,create_time) VALUES(?,?,?,'copy','{}'::jsonb,'SUCCEEDED',?)",
                    id(), foreignCompany, user, first);
            jdbc.update("INSERT INTO fr_design_remote_command VALUES(?,?,?,'FLOW_BUDGET','SUCCEEDED',true,'receipt','{}'::jsonb,NULL,?)",
                    id(), companyA, tenant, first);
            jdbc.update("INSERT INTO fr_platform_service_usage_event VALUES(?,?,?,'INSPIRATION','CASE_DETAIL',?)",
                    id(), tenant, companyA, first);
            long activeProject = project(companyA, customerA, signed);
            jdbc.update("UPDATE fr_eng_project SET status='IN_PROGRESS',actual_start_at=? WHERE id=?", LocalDate.of(2026,11,3), activeProject);
            long finished = project(companyB, customerB, voided);
            jdbc.update("UPDATE fr_eng_project SET status='READY_DELIVER',actual_start_at=? WHERE id=?", LocalDate.of(2026,10,1), finished);
            for (int i=1;i<=2;i++) {
                jdbc.update("INSERT INTO fr_eng_plan_node(id,company_id,project_id,node_index,name,status,completed_at) VALUES(?,?,?,?,?,'DONE',?)",
                        id(), companyB, finished, i, "施工节点"+i, LocalDate.of(2026,11,10+i));
            }
            long pending = project(companyA, customerA, signed);
            long invalid = project(peerCompany, peerCustomer, previous);
            jdbc.update("UPDATE fr_eng_project SET status='READY_DELIVER',actual_start_at=? WHERE id=?", LocalDate.of(2026,10,1), invalid);
            long outside = project(foreignCompany, foreignCustomer, excluded);
            jdbc.update("UPDATE fr_eng_project SET status='IN_PROGRESS',actual_start_at=? WHERE id=?", LocalDate.of(2026,11,3), outside);
            var today = LocalDate.of(2026,11,27);
            var all = dashboard.dashboardAt(null, "2026-11", today);
            assertThat(all.readOnly()).isTrue();
            assertThat(all.scope().franchiseCount()).isEqualTo(4);
            assertThat(all.scope().brandCount()).isEqualTo(2);
            assertThat(all.scope().dateTo()).isEqualTo("2026-11-27");
            assertThat(all.business().newCustomers()).isEqualTo(3);
            assertThat(all.business().newCustomersMoM()).isEqualByComparingTo("200.0");
            assertThat(all.business().signedFranchiseCount()).isEqualTo(1);
            assertThat(all.business().signedFranchiseRate()).isEqualByComparingTo("25.0");
            assertThat(all.business().signedContracts()).isEqualTo(1);
            assertThat(all.business().signedAmountCents()).isEqualTo("5000");
            assertThat(all.business().signedAmountMoM()).isEqualByComparingTo("100.0");
            assertThat(all.platform().usedFranchiseCount()).isEqualTo(1L);
            assertThat(all.platform().coverageRate()).isEqualByComparingTo("25.0");
            assertThat(all.engineering().building()).isEqualTo(1L);
            assertThat(all.engineering().started()).isEqualTo(1L);
            assertThat(all.engineering().completed()).isEqualTo(1L);
            assertThat(all.dataQuality().unverifiedCompletionFacts()).isEqualTo(1);
            assertThat(all.dataQuality().unresolvedBrandCount()).isEqualTo(1);
            assertThat(all.dataQuality().usageCountsAreObservedOnly()).isTrue();
            assertThat(all.trends().newCustomers()).hasSize(6);
            assertThat(all.trends().newCustomers().get(4).value()).isEqualTo(1L);
            assertThat(all.trends().newCustomers().get(5).value()).isEqualTo(3L);
            assertThat(all.trends().usedFranchises().get(4).value()).isNull();
            assertThat(all.franchisePreview()).hasSize(3);
            assertThat(all.franchisePreview().get(0).companyId()).isEqualTo(s(companyA));
            assertThat(all.franchisePreview().get(0).usedServices()).containsExactly("AI_VIDEO","AI_COPY","INSPIRATION","QUICK_BUDGET");
            assertThat(JsonUtils.toJsonString(all)).doesNotContain("甲公司客户","外租户秘密","下一个业务日客户");
            var singleBrand = dashboard.dashboardAt(brandA, "2026-11", today);
            assertThat(singleBrand.scope().franchiseCount()).isEqualTo(2);
            assertThat(singleBrand.business().newCustomers()).isEqualTo(1);
            assertThat(singleBrand.platform().coverageRate()).isEqualByComparingTo("50.0");
            assertThat(singleBrand.engineering().completed()).isNull();
            assertThat(singleBrand.franchisePreview()).extracting(HeadquartersDashboardModel.FranchiseRow::companyId)
                    .containsExactly(s(companyA), s(peerCompany));
            code(404, () -> dashboard.dashboardAt(foreignBrand, "2026-11", today));
            tx.setRollbackOnly();
        });
    }

    @Test
    void franchiseListAndDetailShareDashboardFactsAndFilterRealDirectoryBeforePaging() {
        long unknown=organization(tenant,"store",null);
        long disabled=organization(tenant,"store","合家美宅");
        jdbc.update("UPDATE pf_org_unit SET status='DISABLED' WHERE dept_id=?",disabled);
        var dashboard=new HeadquartersDashboardService(jdbc,guard);
        var franchises=new HeadquartersFranchiseService(dashboard,guard,jdbc,
                new cn.iocoder.yudao.module.platform.authz.service.FranchiseRegionCatalog(jdbc));
        var today=LocalDate.of(2026,11,27);
        new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            jdbc.execute("""
                    CREATE TEMP TABLE fr_design_remote_command (
                        command_id bigint PRIMARY KEY, org_id bigint, tenant_id bigint, operation text,
                        state text, audited boolean, receipt_id text, response_json jsonb,
                        job_id bigint, updated_at timestamptz
                    ) ON COMMIT DROP
                    """);
            jdbc.execute("""
                    CREATE TEMP TABLE fr_platform_service_usage_event (
                        id bigint PRIMARY KEY, tenant_id bigint, org_id bigint,
                        service_code text, event_type text, occurred_at timestamptz
                    ) ON COMMIT DROP
                    """);
            jdbc.update("UPDATE system_dept SET name='100%_武汉门店' WHERE id=?",companyA);
            jdbc.update("UPDATE system_dept SET name='南昌门店' WHERE id=?",companyB);
            jdbc.update("UPDATE system_dept SET name='武汉待区县门店' WHERE id=?",peerCompany);
            // Use canonical administrative codes, never infer geography from a shop name.
            String directoryA=jdbc.queryForObject("SELECT id FROM pf_franchise_directory WHERE tenant_id=? AND org_id=?",String.class,tenant,companyA);
            String directoryB=jdbc.queryForObject("SELECT id FROM pf_franchise_directory WHERE tenant_id=? AND org_id=?",String.class,tenant,companyB);
            String directoryPeer=jdbc.queryForObject("SELECT id FROM pf_franchise_directory WHERE tenant_id=? AND org_id=?",String.class,tenant,peerCompany);
            for(String dir:List.of(directoryA,directoryB,directoryPeer))
                jdbc.update("DELETE FROM pf_franchise_directory_region WHERE tenant_id=? AND record_id=?",tenant,dir);
            jdbc.update("UPDATE pf_franchise_directory SET province_code='420000',city_code='420100',match_status='RESOLVED' WHERE id=?",directoryA);
            jdbc.update("INSERT INTO pf_franchise_directory_region(tenant_id,record_id,region_code) VALUES(?,?,'420116'),(?,?,'420117')",tenant,directoryA,tenant,directoryA);
            jdbc.update("UPDATE pf_franchise_directory SET province_code='360000',city_code='360100',match_status='RESOLVED' WHERE id=?",directoryB);
            jdbc.update("INSERT INTO pf_franchise_directory_region(tenant_id,record_id,region_code) VALUES(?,?,'360111')",tenant,directoryB);
            jdbc.update("UPDATE pf_franchise_directory SET province_code='420000',city_code='420100',match_status='UNRESOLVED' WHERE id=?",directoryPeer);
            var at=java.time.OffsetDateTime.parse("2026-11-10T00:00:00Z");
            jdbc.update("UPDATE fr_customer SET create_time=? WHERE id IN (?,?,?,?)",at,customerA,customerB,peerCustomer,foreignCustomer);
            long signed=contract(companyA,customerA,7001);
            jdbc.update("UPDATE fr_sale_contract SET signed_date=? WHERE id=?",today,signed);
            jdbc.update("INSERT INTO fr_content_task(id,company_id,author_user_id,kind,input_snapshot,status,create_time) VALUES(?,?,?,'copy','{}'::jsonb,'SUCCEEDED',?)",id(),companyA,user,at);
            jdbc.update("INSERT INTO fr_content_task(id,company_id,author_user_id,kind,input_snapshot,status,create_time) VALUES(?,?,?,'copy','{}'::jsonb,'SUCCEEDED',?)",id(),foreignCompany,user,at);
            long project=project(companyA,customerA,signed);
            jdbc.update("UPDATE fr_eng_project SET status='IN_PROGRESS',actual_start_at=? WHERE id=?",today,project);

            var all=franchises.pageAt(new HeadquartersFranchiseModel.Query(null,null,"2026-11",null,null,null,null,1,20),today);
            var board=dashboard.dashboardAt(null,"2026-11",today);
            assertThat(all.total()).isEqualTo(4);
            assertThat(all.summary().franchiseCount()).isEqualTo(board.scope().franchiseCount());
            assertThat(all.summary().observedUsedFranchiseCount()).isEqualTo(board.platform().observedUsedFranchiseCount());
            assertThat(all.summary().signedFranchiseCount()).isEqualTo(board.business().signedFranchiseCount());
            assertThat(all.list().subList(0,3).stream().map(HeadquartersFranchiseModel.Row::metrics).toList()).isEqualTo(board.franchisePreview());
            assertThat(all.list()).extracting(r -> r.metrics().companyId()).contains(s(companyA),s(companyB),s(peerCompany),s(unknown))
                    .doesNotContain(s(foreignCompany),s(disabled),s(headquarters));
            var city=franchises.pageAt(new HeadquartersFranchiseModel.Query(brandA,"420100","2026-11",null,null,null,null,1,1),today);
            assertThat(city.total()).isEqualTo(2);
            assertThat(city.summary().franchiseCount()).isEqualTo(2);
            assertThat(city.summary().observedUsedFranchiseCount()).isEqualTo(1);
            assertThat(city.list().get(0).metrics().companyId()).isEqualTo(s(companyA));
            assertThat(city.list().get(0).region().state()).isEqualTo("RESOLVED");
            assertThat(city.list().get(0).region().regionCodes()).containsExactly("420116","420117");
            var second=franchises.pageAt(new HeadquartersFranchiseModel.Query(brandA,"420100","2026-11",null,null,null,null,2,1),today);
            assertThat(second.total()).isEqualTo(2);
            assertThat(second.list().get(0).metrics().companyId()).isEqualTo(s(peerCompany));
            assertThat(second.list().get(0).region().state()).isEqualTo("PARTIAL");
            var district=franchises.pageAt(new HeadquartersFranchiseModel.Query(null,"420116","2026-11",null,null,null,null,1,20),today);
            assertThat(district.list()).extracting(r -> r.metrics().companyId()).containsExactly(s(companyA));
            var literal=franchises.pageAt(new HeadquartersFranchiseModel.Query(null,null,"2026-11","%_",null,null,null,1,20),today);
            assertThat(literal.total()).isEqualTo(1);
            var both=franchises.pageAt(new HeadquartersFranchiseModel.Query(brandA,"420100","2026-11",null,"USED","SIGNED","SIGNED_AMOUNT",1,20),today);
            assertThat(both.total()).isEqualTo(1);
            assertThat(both.summary()).isEqualTo(city.summary());
            var absent=franchises.pageAt(new HeadquartersFranchiseModel.Query(brandA,"420100","2026-11",null,"NO_OBSERVED_USAGE","UNSIGNED","SIGNED_CONTRACTS",1,20),today);
            assertThat(absent.total()).isEqualTo(1);
            assertThat(absent.list().get(0).metrics().usageStatus()).isEqualTo("NO_OBSERVED_USAGE");
            var detail=franchises.detailAt(companyA,brandA,"2026-11",today);
            assertThat(detail.franchise()).isEqualTo(both.list().get(0));
            assertThat(detail.newCustomerTrend()).hasSize(6);
            assertThat(detail.newCustomerTrend().get(5).value()).isEqualTo(1L);
            assertThat(detail.engineering().building()).isEqualTo(1L);
            assertThat(detail.engineering().started()).isEqualTo(1L);
            assertThat(JsonUtils.toJsonString(detail)).doesNotContain("甲公司客户","外租户秘密");
            code(404,()->franchises.detailAt(companyA,brandB,"2026-11",today));
            code(404,()->franchises.detailAt(foreignCompany,null,"2026-11",today));
            code(404,()->franchises.detailAt(disabled,null,"2026-11",today));
            code(404,()->franchises.detailAt(headquarters,null,"2026-11",today));
            code(400,()->franchises.pageAt(new HeadquartersFranchiseModel.Query(null,"999999","2026-11",null,null,null,null,1,20),today));
            code(400,()->franchises.pageAt(new HeadquartersFranchiseModel.Query(null,null,"2026-11",null,"UNUSED",null,null,1,20),today));
            code(400,()->franchises.pageAt(new HeadquartersFranchiseModel.Query(null,null,"2026-11",null,null,null,"bad",1,20),today));
            code(400,()->franchises.pageAt(new HeadquartersFranchiseModel.Query(null,null,"2026-11",null,null,null,null,1,101),today));
            // A linked directory must agree with the store's resolved brand.
            jdbc.update("UPDATE pf_franchise_directory SET brand_id=? WHERE id=?",brandB,directoryA);
            assertThat(franchises.detailAt(companyA,brandA,"2026-11",today).franchise().region().state()).isEqualTo("CONFLICT");
            assertThat(franchises.pageAt(new HeadquartersFranchiseModel.Query(null,"420116","2026-11",null,null,null,null,1,20),today).total()).isZero();
            tx.setRollbackOnly();
        });
        actor(post(user,headquarters,"headquarters","finance"),tenant);
        code(403,()->franchises.detailAt(companyA,null,"2026-11",today));
        actor(post(user,companyA,"store","boss"),tenant);
        code(403,()->franchises.pageAt(new HeadquartersFranchiseModel.Query(null,null,"2026-11",null,null,null,null,1,20),today));
    }

    @Test
    void franchiseSortingAndDecimalStringPreserveLongIdsAndExactLargeAmounts() {
        var first=new HeadquartersDashboardService.Store(9007199254740993L,"甲","1","品牌","RESOLVED");
        var second=new HeadquartersDashboardService.Store(9007199254740995L,"乙","1","品牌","RESOLVED");
        var facts=new HeadquartersDashboardService.MonthFacts(Map.of(first.id(),new HeadquartersDashboardService.Metrics(1,1,new java.math.BigInteger("900719925474099300")),
                second.id(),new HeadquartersDashboardService.Metrics(1,1,new java.math.BigInteger("900719925474099301"))),Map.of());
        assertThat(java.util.stream.Stream.of(first,second).sorted(HeadquartersFranchiseService.order(facts,"SIGNED_AMOUNT")).toList())
                .containsExactly(second,first);
        var item=HeadquartersDashboardService.row(second,facts,facts);
        assertThat(item.companyId()).isEqualTo("9007199254740995");
        assertThat(item.signedAmountCents()).isEqualTo("900719925474099301");
        assertThat(JsonUtils.toJsonString(item)).contains("\"companyId\":\"9007199254740995\"","\"signedAmountCents\":\"900719925474099301\"");
    }

    @Test
    void headquartersDashboardRejectsFinanceAndFutureMonthsWithoutChangingLegacyReadAccess() {
        var dashboard = new HeadquartersDashboardService(jdbc, guard);
        var today = LocalDate.of(2026,11,27);
        code(400, () -> dashboard.dashboardAt(null, "2026-12", today));
        code(400, () -> dashboard.dashboardAt(null, "2026-13", today));
        var finance = post(user, headquarters, "headquarters", "finance");
        actor(finance, tenant);
        code(403, () -> dashboard.dashboardAt(null, "2026-11", today));
        assertThat(reads.context().readOnly()).isTrue();
        actor(admin, tenant);
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now() WHERE id=?", admin.postId());
        code(403, () -> dashboard.dashboardAt(null, "2026-11", today));
    }

    @Test
    void headquartersDashboardCalendarAndDecimalRulesAreStable() {
        var current = HeadquartersDashboardService.windows("2024-03", LocalDate.of(2024,3,30));
        assertThat(current).hasSize(6);
        assertThat(current.get(4).through()).isEqualTo(LocalDate.of(2024,2,29));
        assertThat(current.get(5).through()).isEqualTo(LocalDate.of(2024,3,30));
        var historical = HeadquartersDashboardService.windows("2024-01", LocalDate.of(2024,3,1));
        assertThat(historical.get(4).month().toString()).isEqualTo("2023-12");
        assertThat(historical.get(4).through()).isEqualTo(LocalDate.of(2023,12,31));
        assertThat(historical.get(5).through()).isEqualTo(LocalDate.of(2024,1,31));
        assertThat(HeadquartersDashboardService.ratio(0,0)).isNull();
        assertThat(HeadquartersDashboardService.growth(7,0)).isNull();
        assertThat(HeadquartersDashboardService.growth(0,7)).isEqualByComparingTo("-100.0");
        assertThat(HeadquartersDashboardService.growth(new java.math.BigInteger("900719925474099300"),
                new java.math.BigInteger("450359962737049650"))).isEqualByComparingTo("100.0");
    }

    @Test
    void headquartersPayrollUsesExplicitCompanyAndRealHeadquartersGuardsForAllReadRoutes() throws Exception {
        var port=mock(PayrollReadPort.class);
        when(port.rulesAuthorized(anyLong(),anyLong(),nullable(String.class),anyInt(),anyInt())).thenReturn(Map.of("list",List.of()));
        when(port.recordsAuthorized(anyLong(),anyLong(),nullable(String.class),nullable(String.class),anyInt(),anyInt())).thenAnswer(call -> {
            assertThat(posts.require().orgId()).isEqualTo(headquarters);
            assertThat(TenantContextHolder.getTenantId()).isEqualTo(tenant);
            return Map.of("list",List.of(Map.of("companyId",Long.toString(call.getArgument(1,Long.class)))));
        });
        when(port.recordAuthorized(anyLong(),anyLong(),anyLong())).thenReturn(Map.of("id","8801"));
        when(port.historyAuthorized(anyLong(),anyLong(),anyLong(),anyInt(),anyInt())).thenReturn(Map.of("list",List.of()));
        var controller=new HeadquartersPayrollController(guard,port);
        for(String role:List.of("hq-admin","finance","finance-lead")) {
            actor(role.equals("hq-admin")?admin:post(user,headquarters,"headquarters",role),tenant);
            for(long company:List.of(companyA,companyB)) {
                var response=controller.records(company,"2026-11","BUSINESS",1,20);
                assertThat(response.getHeaders().getCacheControl()).contains("no-store");
                assertThat(response.getBody().getData()).containsEntry("readOnly",true);
                assertThat(controller.rules(company,"ENGINEERING",1,20).getBody().getData()).containsEntry("readOnly",true);
                assertThat(controller.record(company,8801).getBody().getData()).containsEntry("id","8801").containsEntry("readOnly",true);
                assertThat(controller.history(company,8801,1,20).getBody().getData()).containsEntry("readOnly",true);
            }
        }
        // Missing HTTP filters must stay null: the payroll port treats null as unrestricted, never the empty string.
        var mvc=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(controller).build();
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/platform/headquarters/companies/"+companyA+"/payroll/rules"))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isOk())
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.data.readOnly").value(true));
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/platform/headquarters/companies/"+companyA+"/payroll/records"))
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isOk())
            .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.data.readOnly").value(true));
        verify(port).rulesAuthorized(tenant,companyA,null,1,20);
        verify(port).recordsAuthorized(tenant,companyA,null,null,1,20);
        code(404,()->controller.records(foreignCompany,"2026-11","BUSINESS",1,20));
        verify(port,never()).recordsAuthorized(anyLong(),eq(foreignCompany),anyString(),anyString(),anyInt(),anyInt());
        for(var invalid:List.of(post(user,companyA,"store","finance"),post(user,headquarters,"headquarters","hq-design-admin"))) {
            actor(invalid,tenant);code(403,()->controller.rules(companyB,"BUSINESS",1,20));
        }
        actor(admin,foreignTenant);code(403,()->controller.records(companyA,"2026-11","BUSINESS",1,20));
    }

    @Test
    void payrollRechecksCompanyAndPostBeforeReturningTheSalaryResult() {
        var port=mock(PayrollReadPort.class);
        var controller=new HeadquartersPayrollController(guard,port);
        when(port.recordsAuthorized(tenant,companyB,"2026-11","BUSINESS",1,20)).thenAnswer(call -> {
            jdbc.update("UPDATE system_dept SET status=1 WHERE id=?",companyB);
            return Map.of("privateSalary",500000L);
        });
        code(403,()->controller.records(companyB,"2026-11","BUSINESS",1,20));
        when(port.recordAuthorized(tenant,companyA,8801)).thenAnswer(call -> {
            jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now() WHERE id=?",admin.postId());
            return Map.of("privateSalary",500000L);
        });
        code(403,()->controller.record(companyA,8801));
    }

    @Test
    void allThreeHeadquartersRolesReadAllBrandsOnlyInsideTheirActualTenant() {
        for (String role : List.of("hq-admin", "finance", "finance-lead")) {
            var reader = role.equals("hq-admin") ? admin : post(user, headquarters, "headquarters", role);
            actor(reader, tenant);
            var context = reads.context();
            assertThat(context.readOnly()).isTrue();
            assertThat(context.brands()).extracting(row -> row.get("id")).containsExactlyInAnyOrder(s(brandA), s(brandB));
            assertThat(context.companies()).extracting(row -> row.get("id")).contains(s(companyA), s(companyB), s(peerCompany)).doesNotContain(s(foreignCompany));
            var page = reads.page("customers", Filter.all());
            assertThat(page.total()).isEqualTo(3);
            assertThat(page.list()).extracting(row -> row.get("id")).containsExactlyInAnyOrder(s(customerA), s(customerB), s(peerCustomer));
            assertThat(page.readOnly()).isTrue();
            assertThat(reads.workflow(customerB).canWrite()).isFalse();
            assertThat(reads.workflow(customerB).steps()).allSatisfy(step -> {
                assertThat(step.canWrite()).isFalse(); assertThat(step.canComplete()).isFalse(); assertThat(step.canReopen()).isFalse();
            });
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_customer_workflow WHERE tenant_id=?", Long.class, tenant)).isZero();
        code(404, () -> reads.detail("customers", foreignCustomer));
        code(404, () -> reads.page("customers", filter(null, foreignCompany, 1, 20)));
        code(404, () -> reads.ledger(foreignCompany, "company"));
    }

    @Test
    void storeFinanceOtherHeadquartersRolesForgedPostAndTenantSwitchAreDenied() {
        actor(post(user, companyA, "store", "finance"), tenant);
        code(403, reads::context);
        code(403, () -> exports.export("customers", Filter.all()));
        actor(post(user, headquarters, "headquarters", "hq-design-admin"), tenant);
        code(403, reads::context);
        actor(new PostSnapshot(id(), user, headquarters, "headquarters", "hq-admin", null, false, Set.of()), tenant);
        code(403, reads::context);
        var storePost = post(user, companyB, "store", "hq-admin");
        actor(new PostSnapshot(storePost.postId(), user, companyB, "headquarters", "hq-admin", null, false, Set.of()), tenant);
        code(403, reads::context);
        actor(admin, foreignTenant);
        code(403, reads::context);
        actor(admin, tenant);
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now() WHERE id=?", admin.postId());
        code(403, reads::context);
    }

    @Test
    void authenticatedUserDisabledAccountAndDisabledCompanyCannotUseAStaleSnapshot() {
        actor(admin, tenant);
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                new LoginUser().setId(user(tenant)).setUserType(2).setTenantId(tenant), null, List.of()));
        code(403, reads::context);
        actor(admin, tenant);
        jdbc.update("UPDATE system_users SET status=1 WHERE id=?", user);
        code(403, reads::context);
        jdbc.update("UPDATE system_users SET status=0 WHERE id=?", user);
        jdbc.update("UPDATE system_dept SET status=1 WHERE id=?", companyA);
        code(404, () -> reads.detail("customers", customerA));
        jdbc.update("UPDATE system_dept SET tenant_id=? WHERE id=?", foreignTenant, headquarters);
        code(403, reads::context);
    }

    @Test
    void brandAndCompanyFiltersNeverWidenForUnassignedOrAmbiguousMappings() {
        assertThat(reads.page("customers", filter(brandA, null, 1, 20)).total()).isEqualTo(2);
        assertThat(reads.page("customers", filter(brandB, companyA, 1, 20)).total()).isZero();
        long unassigned = organization(tenant, "store", null), unassignedCustomer = customer(unassigned, "未配置品牌客户");
        // Model an unlinked historical directory projection, while retaining its real BOSS account/location.
        // A new directory link must still satisfy the tenant/org unique constraint; no trigger is disabled.
        jdbc.update("UPDATE pf_franchise_directory SET org_id=NULL WHERE tenant_id=? AND org_id=?", tenant, companyA);
        account(companyA, tenant, "金宅子");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_franchise_directory WHERE tenant_id=? AND org_id=?",
                Long.class, tenant, companyA)).isEqualTo(1);
        assertThat(reads.context().companies()).filteredOn(row -> s(companyA).equals(row.get("id")))
                .singleElement().satisfies(row -> assertThat(row).containsEntry("brandState", "AMBIGUOUS").containsEntry("brandId", null));
        assertThat(reads.page("customers", filter(brandA, null, 1, 20)).list()).extracting(row -> row.get("id")).containsExactly(s(peerCustomer));
        assertThat(reads.page("customers", filter(brandB, null, 1, 20)).list()).extracting(row -> row.get("id")).containsExactly(s(customerB));
        assertThat(reads.page("customers", Filter.all()).list()).extracting(row -> row.get("id"))
                .contains(s(customerA), s(unassignedCustomer)).doesNotContain(s(foreignCustomer));
        long foreignBrand = jdbc.queryForObject("SELECT id FROM pf_map_brand WHERE tenant_id=? LIMIT 1", Long.class, foreignTenant);
        assertThat(reads.page("customers", filter(foreignBrand, null, 1, 20)).total()).isZero();
    }

    @Test
    void customerReadsAndExportsExcludeWechatFromFieldsAndSearch() {
        String mobile = "13812345678";
        jdbc.update("UPDATE fr_customer SET phone=?,wechat='stored-wx' WHERE id=?", mobile, customerA);
        var phone = new Filter(null, null, mobile, "", null, null, 1, 20);
        var rows = reads.page("customers", phone).list();
        assertThat(rows).hasSize(1);
        assertThat(rows.get(0)).containsEntry("phone", mobile).doesNotContainKey("wechat");
        assertThat(reads.detail("customers", customerA)).containsEntry("phone", mobile).doesNotContainKey("wechat");
        var hidden = new Filter(null, null, "stored-wx", "", null, null, 1, 20);
        assertThat(reads.page("customers", hidden).total()).isZero();
        assertThat(new String(exports.export("customers", phone), StandardCharsets.UTF_8))
                .contains(mobile, "甲公司客户").doesNotContain("stored-wx");
        assertThat(new String(exports.export("customers", hidden), StandardCharsets.UTF_8))
                .doesNotContain("甲公司客户", mobile, "stored-wx");
    }

    @Test
    void paginationIsStableAndKeywordWildcardsRemainLiteral() {
        var first = reads.page("customers", filter(null, null, 1, 1));
        var second = reads.page("customers", filter(null, null, 2, 1));
        assertThat(first.total()).isEqualTo(3); assertThat(second.total()).isEqualTo(3);
        assertThat(first.list().get(0).get("id")).isNotEqualTo(second.list().get(0).get("id"));
        jdbc.update("UPDATE fr_customer SET name='100%_已确认' WHERE id=?", customerA);
        var literal = new Filter(null, null, "%_", "", null, null, 1, 20);
        assertThat(reads.page("customers", literal).list()).extracting(row -> row.get("id")).containsExactly(s(customerA));
        code(400, () -> reads.page("customers", filter(null, null, 0, 20)));
        code(400, () -> reads.page("customers", filter(null, null, 1, 101)));
        code(400, () -> reads.page("customers; DROP TABLE fr_customer", Filter.all()));
        code(400, () -> reads.workflowRecords(customerA, 0, 20));
    }

    @Test
    @SuppressWarnings("unchecked")
    void cancelledPayableShowsReviewInReadOnlyOriginalEvenAtZeroBalance() {
        long project=project(companyA,customerA,contract(companyA,customerA,7001));
        long payable=id(), material=id(), event=id();
        jdbc.update("INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient,status) VALUES(?,?,?,'engineering',5000,'材料商','已结清')",
                payable,companyA,project);
        jdbc.update("INSERT INTO fr_fin_payment(id,company_id,payable_id,project_id,amount_cents,operator_user_id) VALUES(?,?,?,?,5000,?)",
                id(),companyA,payable,project,user);
        jdbc.update("INSERT INTO fr_eng_supply(id,company_id,project_id,material_id,payable_id,quantity,status) VALUES(?,?,?,?,?,0,'CANCELLED')",
                id(),companyA,project,material,payable);
        jdbc.update("""
                INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,org_id,revision,command,payload,actor_user_id,payload_hash)
                VALUES(?,'franchise','fr-eng-project',?,?,1,'eng-material-adjust',
                  jsonb_build_object('materialId',?::text,'quantity',0)::text,?,repeat('a',64))
                """,event,project,companyA,material,user);
        assertThat(reads.detail("payables",payable)).containsEntry("materialReviewPending",true)
                .containsEntry("readOnly",true).containsEntry("status","已结清");
        assertThat(reads.page("payables", filter(null,companyA,1,20)).list())
                .filteredOn(r->s(payable).equals(r.get("id"))).singleElement().satisfies(r->assertThat(r).containsEntry("materialReviewPending",true));
        var ledger=reads.ledger(companyA,"project:"+project);
        var summary=(Map<String,Object>)ledger.get("summary");
        assertThat(summary).containsEntry("material_review_count",1L).containsEntry("material_review_cents","0")
                .containsEntry("posted_outstanding_cents","0").containsEntry("actionable_outstanding_cents","0");
        assertThat(((Number)summary.get("paid_cents")).longValue()).isEqualTo(5000);
        assertThat((List<Map<String,Object>>)ledger.get("entries")).anySatisfy(row->
                assertThat(row).containsEntry("id",s(payable)).containsEntry("payable_hold","CANCELLED"));
        jdbc.update("""
                INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,org_id,revision,command,actor_user_id,payload_hash)
                VALUES(?,'franchise','fin-material-review',?,?,1,'fin-payable-material-review',?,repeat('b',64))
                """,id(),event,companyA,user);
        assertThat(reads.detail("payables",payable)).containsEntry("materialReviewPending",false)
                .containsEntry("status","已结清");
    }

    @Test
    void financeUsesCanonicalCompanyTenantAndDoesNotJoinOtherCompaniesCounterparties() {
        long ownReceipt = receipt(companyA, "本公司收款", 5000, 9001), otherReceipt = receipt(foreignCompany, "外租户收款", 9000, 9002);
        assertThat(jdbc.queryForObject("SELECT tenant_id FROM fr_fin_receipt WHERE id=?", Long.class, ownReceipt)).isEqualTo(1);
        assertThat(reads.page("receipts", Filter.all()).list()).extracting(row -> row.get("id")).contains(s(ownReceipt)).doesNotContain(s(otherReceipt));
        assertThat(reads.detail("receipts", ownReceipt)).containsEntry("companyId", s(companyA)).containsEntry("assetId", "9001");
        long payable = id(), payment = id();
        jdbc.update("INSERT INTO fr_fin_payable(id,company_id,stage,total_cents,recipient) VALUES(?,?,'外租户应付',5000,'外租户供应商秘密')", payable, foreignCompany);
        jdbc.update("INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,operator_user_id) VALUES(?,?,?,?,?)", payment, companyA, payable, 300, user);
        assertThat(reads.detail("payments", payment)).containsEntry("counterparty", null).containsEntry("name", "付款登记");
        assertThat(reads.books(companyA, "")).isNotEmpty();
        assertThat(reads.ledger(companyA, "company")).isNotNull();
        code(404, () -> reads.detail("receipts", otherReceipt));
        code(404, () -> documents.requireReadable(new Request(Resource.RECEIPT, otherReceipt, "VOUCHER", 9002)));
        assertThat(documents.requireReadable(new Request(Resource.RECEIPT, ownReceipt, "VOUCHER", 9001)).ownerOrgId()).isEqualTo(companyA);
        code(404, () -> documents.requireReadable(new Request(Resource.RECEIPT, ownReceipt, "VOUCHER", 9002)));
    }

    @Test
    void workflowAttachmentsRemainReadableThroughHistoryButNeverAnotherCustomerOrStep() {
        long workflow = id();
        jdbc.update("INSERT INTO fr_customer_workflow(id,tenant_id,company_id,customer_id,revision) VALUES(?,?,?,?,1)", workflow, tenant, companyA, customerA);
        jdbc.update("INSERT INTO fr_customer_workflow_event(id,workflow_id,tenant_id,company_id,step_code,action,revision,attachments,actor_user_id,actor_post_id) "
                + "VALUES(?,?,?,?,'HOUSE_SELECTION','SAVE',1,CAST(? AS jsonb),?,?)", id(), workflow, tenant, companyA, "[{\"assetId\":\"9010\",\"title\":\"历史图纸\"}]", user, admin.postId());
        var request = new Request(Resource.CUSTOMER, customerA, "HOUSE_SELECTION", 9010);
        var scope = documents.requireReadable(request);
        assertThat(scope.tenantId()).isEqualTo(tenant); assertThat(scope.ownerOrgId()).isEqualTo(companyA);
        assertThat(scope.readerPostId()).isEqualTo(admin.postId());
        assertThat(reads.workflowRecords(customerA, 1, 20).getTotal()).isEqualTo(1);
        assertThatThrownBy(() -> documents.requireReadable(new Request(Resource.CUSTOMER, customerA, "QUOTATION", 9010))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> documents.requireReadable(new Request(Resource.CUSTOMER, customerB, "HOUSE_SELECTION", 9010))).isInstanceOf(ServiceException.class);
        code(404, () -> documents.requireReadable(new Request(Resource.CUSTOMER, foreignCustomer, "HOUSE_SELECTION", 9010)));
        actor(post(user, companyA, "store", "boss"), tenant);
        code(403, () -> documents.requireReadable(request));
    }

    @Test
    void signedContractFilesAndProjectDocumentsUseActualRelationsWithoutReturningRawUrls() {
        long contract = contract(companyA, customerA, 9020), project = project(companyA, customerA, contract);
        assertThat(documents.requireReadable(new Request(Resource.CUSTOMER, customerA, "CONTRACT", 9020)).allowedTypes()).containsExactly("CONTRACT_ATTACHMENT");
        code(404, () -> documents.requireReadable(new Request(Resource.CUSTOMER, customerB, "CONTRACT", 9020)));
        assertThat(documents.requireReadable(new Request(Resource.PROJECT, project, "CONTRACT", 9020)).ownerOrgId()).isEqualTo(companyA);
        long localDocument = document(companyA, project, "图纸", "9021");
        long external = document(companyA, project, "待迁移历史资料", "https://private.invalid/path?signature=secret");
        for (int i = 0; i < 23; i++) document(companyA, project, "资料" + i, "9021");
        var page = reads.projectItems(project, "documents", 1, 20);
        assertThat(page.total()).isEqualTo(25); assertThat(page.list()).hasSize(20);
        var next = reads.projectItems(project, "documents", 2, 20);
        assertThat(next.list()).hasSize(5);
        assertThat(JsonUtils.toJsonString(next)).doesNotContain("private.invalid", "signature", "file_ref", "reference");
        assertThat(next.list()).filteredOn(row -> s(external).equals(row.get("id"))).singleElement()
                .satisfies(row -> assertThat(row).containsEntry("assetId", null).containsEntry("downloadAvailable", false));
        assertThat(documents.requireReadable(new Request(Resource.PROJECT, project, "DOCUMENT", localDocument)).assetId()).isEqualTo(9021);
        code(404, () -> documents.requireReadable(new Request(Resource.PROJECT, project, "DOCUMENT", external)));
        jdbc.update("UPDATE fr_sale_contract SET status='VOIDED' WHERE id=?", contract);
        code(404, () -> documents.requireReadable(new Request(Resource.CUSTOMER, customerA, "CONTRACT", 9020)));
    }

    @Test
    void historicalDrawingOwnerComesFromTheDispatchAndBothCompaniesMustBelongToTheTenant() {
        long contract = contract(companyA, customerA, 9020), project = project(companyA, customerA, contract), commission = id();
        jdbc.update("INSERT INTO fr_commission(id,company_id,design_org_id,customer_id,customer_name,status,submission_version,dispatch_seq) "
                + "VALUES(?,?,?,?,'客户','ACCEPTED',1,1)", commission, companyA, headquarters, customerA);
        jdbc.update("UPDATE fr_eng_project SET source_commission_id=? WHERE id=?", commission, project);
        jdbc.update("INSERT INTO fr_commission_dispatch_manifest(id,commission_id,dispatch_seq,submission_version,design_org_id,"
                + "result_asset_id,drawing_asset_id,review_asset_id,drawing_version,actor_user_id,actor_post_id) VALUES(?,?,1,1,?,9101,9102,9103,'v1',?,?)",
                id(), commission, headquarters, user, admin.postId());
        String reference = JsonUtils.toJsonString(Map.of("commissionId", s(commission), "dispatchSeq", 1, "slot", "DRAWING", "assetId", "9102"));
        long document = document(companyA, project, "历史交底图纸", reference);
        var request = new Request(Resource.PROJECT, project, "DOCUMENT", document);
        var scope = documents.requireReadable(request);
        assertThat(scope.ownerOrgId()).isEqualTo(headquarters); assertThat(scope.assetId()).isEqualTo(9102);
        assertThat(scope.allowedTypes()).containsExactly("DESIGN_DELIVERABLE");
        jdbc.update("UPDATE fr_eng_document SET file_ref=? WHERE id=?", reference.replace("9102", "9103"), document);
        code(404, () -> documents.requireReadable(request));
        jdbc.update("UPDATE fr_eng_document SET file_ref=? WHERE id=?", reference, document);
        jdbc.update("UPDATE fr_commission_dispatch_manifest SET design_org_id=? WHERE commission_id=?", foreignCompany, commission);
        code(404, () -> documents.requireReadable(request));
        jdbc.update("UPDATE fr_commission_dispatch_manifest SET design_org_id=? WHERE commission_id=?", headquarters, commission);
        jdbc.update("UPDATE fr_commission SET company_id=? WHERE id=?", foreignCompany, commission);
        code(404, () -> documents.requireReadable(request));
    }

    @Test
    @SuppressWarnings("unchecked")
    void projectPaymentReadReturnsEveryActualStageAndUsesSameCompanyNetReceipts() {
        long contract = contract(companyA, customerA, 9030), project = project(companyA, customerA, contract);
        long first = 0;
        for (String stage : List.of("first", "tail", "SIGN_AFTER", "BASE_DONE", "CAP_DONE")) {
            long stageId = id(); if (first == 0) first = stageId;
            jdbc.update("INSERT INTO fr_sale_payment_stage(id,company_id,customer_id,contract_id,stage,amount_cents) VALUES(?,?,?,?,?,1000)",
                    stageId, companyA, customerA, contract, stage);
        }
        long receipt = receipt(companyA, "本期收款", 800, 0);
        jdbc.update("INSERT INTO fr_sale_stage_receipt(id,company_id,contract_id,stage_id,receipt_id,amount_cents) VALUES(?,?,?,?,?,800)", id(), companyA, contract, first, receipt);
        jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,reason,operator_user_id) VALUES(?,?,?,100,'退回',?)", id(), companyA, receipt, user);
        jdbc.update("INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,reason,operator_user_id) VALUES(?,?,?,123,'不应计入的异公司关系',?)", id(), foreignCompany, receipt, user);
        var detail = reads.detail("projects", project);
        var stages = (List<Map<String,Object>>) detail.get("paymentStages");
        assertThat(stages).hasSize(5);
        String firstId = s(first);
        assertThat(stages).filteredOn(row -> firstId.equals(row.get("stageId"))).singleElement().satisfies(row -> {
            assertThat(((Number)row.get("grossCents")).longValue()).isEqualTo(800);
            assertThat(((Number)row.get("refundedCents")).longValue()).isEqualTo(100);
            assertThat(((Number)row.get("collectedCents")).longValue()).isEqualTo(700);
            assertThat(((Number)row.get("balanceCents")).longValue()).isEqualTo(300);
        });
        assertThat(((Map<String,Object>) detail.get("saleContract")).get("id")).isEqualTo(s(contract));
    }

    @Test
    void exportUsesTheSameFiltersEscapesFormulasAndRequiresAuditBeforeBytes() {
        jdbc.update("UPDATE fr_customer SET name='=HYPERLINK(\"secret\")' WHERE id=?", customerA);
        var filtered = filter(brandA, companyA, 1, 20);
        String csv = new String(exports.export("customers", filtered), StandardCharsets.UTF_8);
        assertThat(csv).startsWith("\uFEFF").contains("'=HYPERLINK").doesNotContain("乙公司客户", "同品牌同行客户", "外租户秘密");
        var logged = ArgumentCaptor.forClass(OperateLogCreateReqDTO.class);
        verify(audit).createOperateLog(logged.capture());
        assertThat(logged.getValue().getUserId()).isEqualTo(user);
        assertThat(logged.getValue().getExtra()).contains(s(tenant), s(admin.postId())).doesNotContain("HYPERLINK");
        reset(audit); doThrow(new IllegalStateException("audit unavailable")).when(audit).createOperateLog(any());
        assertThatThrownBy(() -> exports.export("customers", filtered)).hasMessageContaining("audit unavailable");
    }

    @Test
    void exportRevocationDuringAuditIsObservedOutsideTheOldReadSnapshot() {
        doAnswer(call -> {
            var tx = new TransactionTemplate(transactions);
            tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            tx.executeWithoutResult(status -> jdbc.update("UPDATE pf_staff_post SET status='REVOKED',revoked_at=now() WHERE id=?", admin.postId()));
            return null;
        }).when(audit).createOperateLog(any());
        code(403, () -> exports.export("customers", filter(null, companyA, 1, 20)));
    }

    @Test
    void exportCompanyTransferDuringAuditIsObservedOutsideTheOldReadSnapshot() {
        doAnswer(call -> {
            var tx = new TransactionTemplate(transactions);
            tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            tx.executeWithoutResult(status -> jdbc.update("UPDATE system_dept SET tenant_id=? WHERE id=?", foreignTenant, companyA));
            return null;
        }).when(audit).createOperateLog(any());
        code(403, () -> exports.export("customers", filter(null, companyA, 1, 20)));
    }

    @Test
    void exportCompanyDisablementDuringAuditDoesNotReleasePreparedBytes() {
        doAnswer(call -> {
            var tx = new TransactionTemplate(transactions);
            tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            tx.executeWithoutResult(status -> jdbc.update("UPDATE pf_org_unit SET status='DISABLED' WHERE dept_id=?", companyB));
            return null;
        }).when(audit).createOperateLog(any());
        code(403, () -> exports.export("customers", Filter.all()));
    }

    @Test
    void oversizedExportFailsBeforeRowsOrAuditAreReleased() {
        long base = IDS.getAndAdd(60_000);
        jdbc.update("INSERT INTO fr_customer(id,company_id,owner_user_id,name,phone,source,status) "
                + "SELECT ?+n,?,?,'批量记录','1'||lpad(n::text,10,'0'),'test','REGISTERED' FROM generate_series(1,50001)n", base, companyA, user);
        code(400, () -> exports.export("customers", filter(null, companyA, 1, 20)));
        verifyNoInteractions(audit);
    }

    private long id() { return IDS.incrementAndGet(); }
    private static String s(long id) { return Long.toString(id); }
    private long user(long userTenant) {
        long id = id();
        jdbc.update("INSERT INTO system_users(id,tenant_id,nickname,username,password,mobile,status,deleted) VALUES(?,?,?,?,'unused',?,0,0)",
                id, userTenant, "人员" + id, "hq-test-" + id, "1" + String.format("%010d", id));
        return id;
    }
    private long organization(long orgTenant, String type, String brand) {
        long id = id();
        jdbc.update("INSERT INTO system_dept(id,name,tenant_id,status,deleted) VALUES(?,?,?,0,0)", id, "公司" + id, orgTenant);
        jdbc.update("INSERT INTO pf_org_unit(dept_id,kind,org_id,org_type) VALUES(?,'ORG',?,?)", id, id, type);
        if (brand != null) account(id, orgTenant, brand);
        return id;
    }
    private void account(long company, long accountTenant, String brand) {
        long owner = user(accountTenant);
        jdbc.update("INSERT INTO pf_franchise_account(account_id,tenant_id,org_id,user_id,login_name,org_name,owner_name,brand,province,city,area,area_pinyin,owner_pinyin,created_by) "
                + "VALUES(?,?,?,?,?,?,?,?,'江西','南昌','青山湖','qingshanhu','owner',?)", UUID.randomUUID().toString(), accountTenant,
                company, owner, "account-" + owner, "门店" + owner, "老板" + owner, brand, owner);
    }
    private PostSnapshot post(long actor, long org, String type, String role) {
        long id = id();
        jdbc.update("INSERT INTO pf_staff_post(id,user_id,org_id,role_code) VALUES(?,?,?,?)", id, actor, org, role);
        return new PostSnapshot(id, actor, org, type, role, null, false, Set.of());
    }
    private void actor(PostSnapshot post, long actorTenant) {
        when(posts.require()).thenReturn(post);
        TenantContextHolder.setTenantId(actorTenant);
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(
                new LoginUser().setId(post.userId()).setUserType(2).setTenantId(actorTenant), null, List.of()));
    }
    private long customer(long company, String name) {
        long id = id();
        jdbc.update("INSERT INTO fr_customer(id,company_id,owner_user_id,name,phone,source,status) VALUES(?,?,?,?,?,'test','REGISTERED')",
                id, company, user, name, "1" + String.format("%010d", id));
        return id;
    }
    private long receipt(long company, String name, long amount, long asset) {
        long id = id();
        jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,name,source_type,amount_cents,registrar_user_id,received_date,voucher_file_id) VALUES(?,?,?,'manual',?,?,CURRENT_DATE,?)",
                id, company, name, amount, user, asset == 0 ? null : asset);
        return id;
    }
    private long contract(long company, long customer, long asset) {
        long id = id();
        jdbc.update("INSERT INTO fr_sale_contract(id,company_id,customer_id,total_cents,first_cents,status,signed_date,asset_id,author_user_id) VALUES(?,?,?,5000,1000,'SIGNED',CURRENT_DATE,?,?)",
                id, company, customer, asset, user);
        return id;
    }
    private long project(long company, long customer, long contract) {
        long id = id();
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,customer_id,customer_name,source_type,manager_user_id,name,sale_contract_id,author_user_id) VALUES(?,?,?,'客户','MANUAL',?,?,?,?)",
                id, company, customer, user, "工程" + id, contract, user);
        return id;
    }
    private long document(long company, long project, String name, String reference) {
        long id = id();
        jdbc.update("INSERT INTO fr_eng_document(id,company_id,project_id,name,file_ref,kind) VALUES(?,?,?,?,?,'DOCUMENT')", id, company, project, name, reference);
        return id;
    }
    private static Filter filter(Long brand, Long company, int pageNo, int pageSize) { return new Filter(brand, company, "", "", null, null, pageNo, pageSize); }
    private static void code(int code, org.assertj.core.api.ThrowableAssert.ThrowingCallable action) {
        assertThatThrownBy(action).isInstanceOfSatisfying(ServiceException.class, failure -> assertThat(failure.getCode()).isEqualTo(code));
    }
}
