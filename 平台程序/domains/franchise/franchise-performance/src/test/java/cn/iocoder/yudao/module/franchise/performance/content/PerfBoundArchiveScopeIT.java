package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.franchise.test.FakeSystemDirectory;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;
import java.time.LocalDate;
import java.util.Map;
import cn.iocoder.yudao.framework.common.exception.ServiceException;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import static org.assertj.core.api.Assertions.assertThat;

/** Preset receipt facts and archive revisions use real cross-domain Flyway resources (Backend CI). */
@Import({PerfTaskService.class, PerfMetrics.class, PerfGoalService.class, FranchiseCommands.class, CommandLogImpl.class})
class PerfBoundArchiveScopeIT extends FranchisePgIntegrationTest {
    @Resource private PerfTaskService tasks;
    @Resource private JdbcTemplate jdbc;
    @Resource private FranchiseCommands commands;

    @Test
    void archivedBoundTasksFollowLiveViewerScopeWithoutChangingFrozenLegacyRows() {
        var store = fixture.store();
        var employee = fixture.post(store.orgId(), "sales", store.salesTeamA());
        var colleague = fixture.post(store.orgId(), "sales", store.salesTeamB());
        var lead = fixture.post(store.orgId(), "sales-lead", store.salesTeamA());
        var otherLead = fixture.post(store.orgId(), "sales-lead", store.salesTeamB());
        var switched = fixture.postFor(employee.userId(), store.orgId(), "engineer", store.engineeringTeam());
        var boss = fixture.post(store.orgId(), "boss", null);
        String stored = """
                [{"type":"manual","title":"无归属历史手工"},
                 {"type":"auto:signedContracts","title":"甲组签约","assigneeDept":"business","assigneeUserId":"%d"},
                 {"type":"auto:signedContracts","title":"乙组签约","assigneeDept":"business","assigneeUserId":%d},
                 {"type":"manual","title":"甲组手工反馈","manualDone":{"note":"只给负责人"},"assigneeDept":"business","assigneeUserId":%d},
                 {"type":"auto:collectionsAmount","title":"乙组回款金额","assigneeDept":"business","assigneeUserId":%d}]
                """.formatted(employee.userId(), colleague.userId(), employee.userId(), colleague.userId());
        jdbc.update("""
                INSERT INTO fr_perf_task_archive(id,company_id,period,archive_no,tasks,source_signature,author_user_id)
                VALUES(?,?, '2026-11',1,CAST(? AS jsonb),'fixture',?)
                """, cn.hutool.core.util.IdUtil.getSnowflakeNextId(),store.orgId(),stored,boss.userId());
        var otherStore = fixture.store();
        var outside = fixture.post(otherStore.orgId(), "boss", null);
        currentPost.use(outside);
        assertThat((List<?>) tasks.archiveView(outside, "2026-11").get("archives")).isEmpty();
        assertThat(archiveTitles(employee)).containsExactly("甲组签约", "甲组手工反馈");
        assertThat(archiveTitles(lead)).containsExactly("甲组签约", "甲组手工反馈");
        assertThat(archiveTitles(otherLead)).containsExactly("乙组签约", "乙组回款金额");
        assertThat(archiveTitles(switched)).isEmpty();
        assertThat(archiveTitles(boss)).containsExactly("无归属历史手工","甲组签约","乙组签约","甲组手工反馈","乙组回款金额");
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED', revoked_at=now() WHERE id=?",employee.postId());
        assertThat(archiveTitles(lead)).isEmpty();
        assertThat(archiveTitles(employee)).isEmpty();
        assertThat(archiveTitles(boss)).containsExactly("无归属历史手工","甲组签约","乙组签约","甲组手工反馈","乙组回款金额");
    }

    @Test
    void retryArchiveActionsIsExactAndSupportsLegacyRecordedResult() {
        var store = fixture.store();
        var boss = fixture.post(store.orgId(), "boss", null);
        var staff = fixture.postFor(FakeSystemDirectory.INSTANCE.createUser("归档测试成员", "", store.salesTeamA()),
                store.orgId(), "sales", store.salesTeamA());
        currentPost.use(boss);
        String period = "2026-11", note = "记住首次归档说明";
        tasks.create(boss, new PerfTaskService.TaskCommand(period, "客户回访", staff.userId(), "", "business",
                "manual", 0L, LocalDate.of(2026, 11, 30), null), "archive-fixture-task");
        var first = tasks.archive(boss, period, note, false, "lost-freeze-ack");
        assertThat((List<?>) first.get("archives")).hasSize(1);
        assertThat(tasks.archive(boss, period, note, false, "lost-freeze-ack")).isEqualTo(first);
        assertThatThrownBy(() -> tasks.archive(boss, period, "另一份说明", false, "lost-freeze-ack"))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> tasks.archive(boss, period, note, true, "lost-freeze-ack"))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> tasks.archive(boss, period, note, false, "second-freeze"))
                .isInstanceOfSatisfying(ServiceException.class, failure -> assertThat(failure.getCode())
                        .isEqualTo(cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.CYCLE_ACTION_INVALID.getCode()));
        assertThat((List<?>) tasks.archiveView(boss, period).get("archives")).hasSize(1);

        var archive = (Map<?, ?>) ((List<?>) first.get("archives")).get(0);
        long id = Long.parseLong(archive.get("id").toString());
        // A genuine pre-upgrade event belongs to its own saved aggregate and revision.
        long legacyId = cn.hutool.core.util.IdUtil.getSnowflakeNextId();
        String legacyPeriod = "2026-10";
        jdbc.update("""
                INSERT INTO fr_perf_task_archive(id,company_id,period,archive_no,tasks,source_signature,note,author_user_id)
                VALUES(?,?,?,1,CAST(? AS jsonb),'legacy-sig',?,?)
                """, legacyId, store.orgId(), legacyPeriod, "[]", note, boss.userId());
        var originalLegacy = new java.util.LinkedHashMap<String,Object>();
        originalLegacy.put("archiveNo", 1);
        originalLegacy.put("period", legacyPeriod);
        commands.record(boss, PerfTaskService.AGGREGATE, legacyId, 1, "perf-task-archive", originalLegacy, "legacy-lost-ack");
        assertThat(tasks.archive(boss, legacyPeriod, note, false, "legacy-lost-ack"))
                .isEqualTo(tasks.archiveView(boss, legacyPeriod));
        assertThatThrownBy(() -> tasks.archive(boss, legacyPeriod, "不能冒充旧说明", false, "legacy-lost-ack"))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> tasks.archive(boss, period, note, false, "legacy-lost-ack"))
                .isInstanceOf(ServiceException.class);

        jdbc.update("UPDATE fr_perf_task_archive SET source_signature=? WHERE company_id=? AND id=?",
                "test-stale-source", store.orgId(), id);
        var second = tasks.archive(boss, period, "修订依据", true, "lost-revise-ack");
        assertThat((List<?>) second.get("archives")).hasSize(2);
        assertThat(tasks.archive(boss, period, "修订依据", true, "lost-revise-ack")).isEqualTo(second);
        assertThatThrownBy(() -> tasks.archive(boss, period, "修订依据", false, "lost-revise-ack"))
                .isInstanceOf(ServiceException.class);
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

    private List<String> archiveTitles(cn.iocoder.yudao.module.platform.org.PostSnapshot post) {
        currentPost.use(post);
        var view = tasks.archiveView(post, "2026-11");
        var versions = (List<?>) view.get("archives");
        if (versions.isEmpty()) return List.of();
        var archive = (java.util.Map<?, ?>) versions.get(0);
        // The frozen fixture predates the current facts; only the boss can actually create a revision.
        boolean canRevise = "boss".equals(post.roleCode());
        assertThat(view.get("needsRevision")).isEqualTo(canRevise);
        assertThat(archive.containsKey("sourceSignature")).isEqualTo(canRevise);
        assertThat(archive.containsKey("note")).isEqualTo(canRevise);
        return JsonUtil.parseList((String) archive.get("tasks")).stream().map(r -> r.get("title").toString()).toList();
    }
}
