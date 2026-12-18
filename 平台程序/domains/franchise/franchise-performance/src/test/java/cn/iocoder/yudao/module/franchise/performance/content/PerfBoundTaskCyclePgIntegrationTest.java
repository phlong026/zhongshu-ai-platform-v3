package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.test.FakeSystemDirectory;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.LocalDate;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Import({PerfCycleService.class, PerfCycleAccess.class, PerfTaskService.class, PerfMetrics.class,
        PerfGoalService.class, FranchiseCommands.class, CommandLogImpl.class})
class PerfBoundTaskCyclePgIntegrationTest extends FranchisePgIntegrationTest {
    @Resource private PerfCycleService cycles;
    @Resource private PerfTaskService tasks;
    @Resource private PerfMetrics metrics;
    @Resource private JdbcTemplate jdbc;
    @Resource private PlatformTransactionManager transactionManager;

    @Test
    void realFactQueriesKeepOriginalActorSeparateFromNewOwnerAndInvitationFromVisit() {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            jdbc.execute("""
                    CREATE TEMP TABLE fr_customer (id bigint, company_id bigint, owner_user_id bigint, create_time timestamptz) ON COMMIT DROP;
                    CREATE TEMP TABLE pf_command_event (org_id bigint, domain text, aggregate_type text, aggregate_id bigint,
                      revision bigint, command text, actor_user_id bigint) ON COMMIT DROP;
                    CREATE TEMP TABLE fr_customer_workflow (id bigint, company_id bigint, customer_id bigint) ON COMMIT DROP;
                    CREATE TEMP TABLE fr_customer_workflow_step (workflow_id bigint, company_id bigint, step_code text,
                      status text, occurred_on date, fields jsonb) ON COMMIT DROP;
                    CREATE TEMP TABLE fr_customer_workflow_event (workflow_id bigint, company_id bigint, step_code text,
                      action text, revision bigint, actor_user_id bigint, fields jsonb) ON COMMIT DROP;
                    CREATE TEMP TABLE fr_customer_follow (company_id bigint, customer_id bigint, author_user_id bigint,
                      occurred_on date, contact_kind text) ON COMMIT DROP;
                    CREATE TEMP TABLE fr_sale_contract (id bigint, company_id bigint, author_user_id bigint,
                      signed_date date, status text, deleted boolean) ON COMMIT DROP;
                    CREATE TEMP TABLE fr_eng_project (id bigint, company_id bigint) ON COMMIT DROP;
                    CREATE TEMP TABLE fr_eng_plan_node (id bigint, company_id bigint, project_id bigint,
                      responsible_user_id bigint, baseline_end_date date, end_date date, completed_at date, status text) ON COMMIT DROP;
                    INSERT INTO fr_customer VALUES (11,1,90,'2026-11-03T10:00Z'),(12,2,50,'2026-11-03T10:00Z');
                    INSERT INTO pf_command_event VALUES (1,'franchise','customer',11,1,'customer-create',50),
                      (2,'franchise','customer',12,1,'customer-create',80);
                    INSERT INTO fr_customer_workflow VALUES (201,1,11);
                    INSERT INTO fr_customer_workflow_step VALUES
                      (201,1,'INVITATION','COMPLETED','2026-11-04','{"invitationResult":"CONFIRMED","appointmentAt":"2026-11-05T10:00:00"}'),
                      (201,1,'INTRODUCTION','COMPLETED','2026-11-05','{}');
                    INSERT INTO fr_customer_workflow_event VALUES
                      (201,1,'INVITATION','COMPLETE',5,51,'{"invitationResult":"CONFIRMED","appointmentAt":"2026-11-05T10:00:00"}'),
                      (201,1,'INTRODUCTION','COMPLETE',6,52,'{}'),(201,1,'INTRODUCTION','SAVE',7,90,'{}');
                    INSERT INTO fr_customer_follow VALUES (1,11,52,'2026-11-05','VISIT'),(1,11,90,'2026-11-03','PHONE');
                    INSERT INTO fr_sale_contract VALUES (300,1,53,'2026-11-30','SIGNED',false),
                      (301,1,90,'2026-11-29','SIGNED',true);
                    INSERT INTO fr_eng_project VALUES (400,1);
                    INSERT INTO fr_eng_plan_node VALUES (401,1,400,54,'2026-11-30','2026-12-06','2026-11-29','DONE'),
                      (402,1,400,90,'2026-12-01','2026-11-27','2026-11-29','DONE');
                    """);
            assertOwner("auto:customerRegistrations", 50L);
            assertOwner("auto:confirmedInvitations", 51L);
            assertOwner("auto:actualVisits", 52L);
            assertOwner("auto:signedContracts", 53L);
            assertOwner("auto:baselineCompletedNodes", 54L);
            status.setRollbackOnly();
        });
    }

    @Test
    void presetCannotMixAmountAndCountOrUseInactiveRoleAndLegacyCustomTitleStillWorks() {
        var store = fixture.store();
        var salesperson = fixture.postFor(FakeSystemDirectory.INSTANCE.createUser("绩效测试成员", "", store.salesTeamA()),
                store.orgId(), "sales", store.salesTeamA());
        var accountant = fixture.post(store.orgId(), "finance", null);
        var boss = fixture.post(store.orgId(), "boss", null);
        currentPost.use(boss);
        var period = "2026-11";
        var due = LocalDate.of(2026, 11, 30);
        var amount = "auto:collectionsAmount";
        var count = "auto:signedContracts";
        assertThat(tasks.taskOptions(boss)).anySatisfy(row ->
                assertThat(row).containsEntry("id", amount).containsEntry("unit", "元"))
                .anySatisfy(row -> assertThat(row).containsEntry("id", count).containsEntry("unit", "单"));
        assertThatThrownBy(() -> tasks.create(boss, new PerfTaskService.TaskCommand(
                period, "回款金额", salesperson.userId(), "", "business", count, 1200L, due, null, amount), "mixed-preset"))
                .isInstanceOf(ServiceException.class).hasMessageContaining("不匹配");
        assertThatThrownBy(() -> tasks.create(boss, new PerfTaskService.TaskCommand(
                period, "新增合同签约", salesperson.userId(), "", "business", count, 1250L, due, null, count), "decimal-contract"))
                .isInstanceOf(ServiceException.class).hasMessageContaining("不匹配");
        assertThatThrownBy(() -> tasks.create(boss, new PerfTaskService.TaskCommand(
                period, "回款金额", accountant.userId(), "", "business", amount, 1200L, due, null, amount), "wrong-role"))
                .isInstanceOf(ServiceException.class).hasMessageContaining("在岗员工");
        assertThat(tasks.create(boss, new PerfTaskService.TaskCommand(period, "回款金额",
                salesperson.userId(), "", "business", amount, 1250L, due, null, amount), "fixed-cash-preset"))
                .containsEntry("title", "回款金额").containsEntry("type", amount).containsEntry("targetCents", 1250L);
        assertThat(tasks.create(boss, new PerfTaskService.TaskCommand(period, "乡墅推广签约",
                salesperson.userId(), "", "business", count, 1200L, due, null), "existing-custom"))
                .containsEntry("title", "乡墅推广签约").containsEntry("unit", "单").containsEntry("targetCents", 1200L);
        var task = tasks.create(boss, new PerfTaskService.TaskCommand(period, "回访客户",
                salesperson.userId(), "", "business", "manual", 0L, due, null, "custom"), "manual-note");
        long taskId = Long.parseLong(task.get("id").toString());
        currentPost.use(salesperson);
        tasks.completeManual(salesperson, taskId, new PerfTaskService.ManualDoneCommand(
                "原反馈", List.of("historical-id")), "legacy-photo");
        var feedback = tasks.completeManual(salesperson, taskId, new PerfTaskService.ManualDoneCommand("新版反馈", null), "note-only");
        assertThat(String.valueOf(feedback.get("manualDone"))).contains("historical-id", "新版反馈");
        assertThat(tasks.taskOriginals(salesperson, taskId)).containsEntry("rows", List.of())
                .containsEntry("assigneeId", String.valueOf(salesperson.userId()));
        currentPost.use(accountant);
        assertThatThrownBy(() -> tasks.taskOriginals(accountant, taskId)).isInstanceOf(ServiceException.class);
    }

    private void assertOwner(String source, long user) {
        assertThat(PerfTaskFacts.load(jdbc, 1, "2026-11", PerfTaskFacts.definition(source)))
                .singleElement().satisfies(row -> {
                    assertThat(row.userId()).isEqualTo(user);
                    assertThat(row.value()).isEqualTo(100);
                    assertThat(row.pending()).isFalse();
                });
    }

    @Test
    void exactlyIssuedVideoUsesRealPGBusinessReceiptsAndDoesNotApproveWhileUnknown() {
        var store = fixture.store();
        var author = fixture.postFor(FakeSystemDirectory.INSTANCE.createUser("测试原视频经办", "", store.salesTeamA()),
                store.orgId(), "sales", store.salesTeamA());
        var other = fixture.post(store.orgId(), "sales-lead", store.salesTeamB());
        var boss = fixture.post(store.orgId(), "boss", null);
        var outside = fixture.store();
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            jdbc.execute("""
                    CREATE TEMP TABLE fr_content_publication (id bigint,company_id bigint,author_user_id bigint,work_id bigint,
                      title text,platform text,published_at timestamptz,status text,published_url text) ON COMMIT DROP;
                    CREATE TEMP TABLE fr_content_draft (id bigint,company_id bigint,author_user_id bigint,kind text,
                      task_id bigint,deleted boolean) ON COMMIT DROP;
                    CREATE TEMP TABLE fr_content_task (id bigint,company_id bigint,author_user_id bigint,kind text,
                      status text,result_snapshot jsonb,result_url text) ON COMMIT DROP
                    """);
            String period = "2026-11", type = "auto:verifiedVideoPublications";
            jdbc.update("""
                    INSERT INTO fr_content_publication VALUES
                    (201,?,?,501,'视频','示例','2026-11-30T10:00Z','published','https://platform.example/one'),
                    (202,?,?,502,'异店','示例','2026-11-30T10:00Z','published','https://platform.example/two'),
                    (203,?,?,503,'下个月','示例','2026-11-30T16:00Z','published','https://platform.example/three')
                    """, store.orgId(), author.userId(), outside.orgId(), author.userId(), store.orgId(), author.userId());
            currentPost.use(boss);
            var assigned = tasks.create(boss, new PerfTaskService.TaskCommand(period, "发布两个视频", author.userId(),
                    "客户端名字无效", "business", type, 200L, LocalDate.of(2026,11,30), null), "video-assignment");
            var assignedId = Long.parseLong(String.valueOf(assigned.get("id")));
            assertThat(assigned).containsEntry("assigneeName", "测试原视频经办").containsEntry("status", "待核实")
                    .containsEntry("pendingCount", 1L).containsEntry("collected", null);
            currentPost.use(other);
            assertThat(tasks.list(other, period, "member", null, author.userId())).isEmpty();
            assertThatThrownBy(() -> tasks.taskOriginals(other, assignedId)).isInstanceOf(ServiceException.class);
            currentPost.use(author);
            var evidence = tasks.taskOriginals(author, assignedId);
            assertThat(evidence).containsEntry("assigneeId", String.valueOf(author.userId()))
                    .containsEntry("type", type).containsEntry("revision", assigned.get("revision"));
            assertThat((List<?>) evidence.get("rows")).singleElement().satisfies(raw -> {
                var row = (java.util.Map<?, ?>) raw;
                assertThat(row.get("sourceType")).isEqualTo("publication");
                assertThat(row.get("sourceId")).isEqualTo("201");
                assertThat(row.get("pending")).isEqualTo(true);
            });

            assertThatThrownBy(() -> cycles.list(author, period, false))
                    .isInstanceOf(ServiceException.class).hasMessageContaining("更新小程序");
            var first = cycles.submit(author, period, 0, "首条原单尚待核", 0L, "first-video-review", true);
            assertThat(String.valueOf(first.get("submission"))).contains("pendingCount", ":201").doesNotContain(":202",":203");
            currentPost.use(boss);
            assertThatThrownBy(() -> cycles.review(boss, period, author.userId(), true, "", 1L, "cannot-blind", false))
                    .isInstanceOf(ServiceException.class).hasMessageContaining("更新小程序");
            assertThatThrownBy(() -> cycles.review(boss, period, author.userId(), true, "", 1L, "cannot-close-unknown", true))
                    .isInstanceOf(ServiceException.class).hasMessageContaining("待核");
            assertThat(cycles.review(boss, period, author.userId(), false, "核原单", 1L, "return-video", true))
                    .containsEntry("status","RETURNED");
            jdbc.update("INSERT INTO fr_content_task VALUES(601,?,?,'digital','SUCCEEDED','{\"videoUrl\":\"https://asset.example/video.mp4\"}','https://asset.example/video.mp4')",
                    store.orgId(), author.userId());
            jdbc.update("INSERT INTO fr_content_draft VALUES(501,?,?,'digital',601,false)",store.orgId(),author.userId());
            currentPost.use(author);
            var second = cycles.submit(author, period, 0, "原视频已核", 2L, "resubmit-video", true);
            assertThat(String.valueOf(second.get("submission"))).contains("\"actualCents\": \"100\"");
            assertThat(metrics.taskSources(author,period,List.of(),List.of(type))).hasSize(1);
            currentPost.use(boss);
            assertThat(cycles.review(boss, period, author.userId(), true, "", 3L, "approve-video", true))
                    .containsEntry("status","REVIEWED");
            // Keep the temp rows and expected rejection subcalls inside one discarded fixture transaction.
            status.setRollbackOnly();
        });
    }
}
