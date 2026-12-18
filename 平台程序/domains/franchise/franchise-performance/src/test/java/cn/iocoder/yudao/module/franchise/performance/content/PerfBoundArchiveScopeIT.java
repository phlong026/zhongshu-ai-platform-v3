package cn.iocoder.yudao.module.franchise.performance.content;

import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/** A boss revision reads cross-domain facts. Run with the actual business migration resources (Backend CI). */
@Import({PerfTaskService.class, PerfMetrics.class, PerfGoalService.class, FranchiseCommands.class, CommandLogImpl.class})
class PerfBoundArchiveScopeIT extends FranchisePgIntegrationTest {
    @Resource private PerfTaskService tasks;
    @Resource private JdbcTemplate jdbc;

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
                [{"type":"manual","title":"历史手工"},
                 {"type":"auto:signedContracts","title":"甲组签约","assigneeDept":"business","assigneeUserId":"%d"},
                 {"type":"auto:signedContracts","title":"乙组签约","assigneeDept":"business","assigneeUserId":%d}]
                """.formatted(employee.userId(), colleague.userId());
        jdbc.update("""
                INSERT INTO fr_perf_task_archive(id,company_id,period,archive_no,tasks,source_signature,author_user_id)
                VALUES(?,?, '2026-11',1,CAST(? AS jsonb),'fixture',?)
                """, cn.hutool.core.util.IdUtil.getSnowflakeNextId(),store.orgId(),stored,boss.userId());
        var otherStore = fixture.store();
        var outside = fixture.post(otherStore.orgId(), "boss", null);
        currentPost.use(outside);
        assertThat((List<?>) tasks.archiveView(outside, "2026-11").get("archives")).isEmpty();
        assertThat(archiveTitles(employee)).containsExactly("历史手工","甲组签约");
        assertThat(archiveTitles(lead)).containsExactly("历史手工","甲组签约");
        assertThat(archiveTitles(otherLead)).containsExactly("历史手工","乙组签约");
        assertThat(archiveTitles(switched)).containsExactly("历史手工");
        assertThat(archiveTitles(boss)).containsExactly("历史手工","甲组签约","乙组签约");
        jdbc.update("UPDATE pf_staff_post SET status='REVOKED', revoked_at=now() WHERE id=?",employee.postId());
        assertThat(archiveTitles(lead)).containsExactly("历史手工");
        assertThat(archiveTitles(employee)).containsExactly("历史手工");
        assertThat(archiveTitles(boss)).containsExactly("历史手工","甲组签约","乙组签约");
    }

    private List<String> archiveTitles(cn.iocoder.yudao.module.platform.org.PostSnapshot post) {
        currentPost.use(post);
        var view = tasks.archiveView(post, "2026-11");
        var archive = (java.util.Map<?, ?>) ((List<?>) view.get("archives")).get(0);
        // The frozen fixture predates the current facts; only the boss can actually create a revision.
        boolean canRevise = "boss".equals(post.roleCode());
        assertThat(view.get("needsRevision")).isEqualTo(canRevise);
        assertThat(archive.containsKey("sourceSignature")).isEqualTo(canRevise);
        return JsonUtil.parseList((String) archive.get("tasks")).stream().map(r -> r.get("title").toString()).toList();
    }
}
