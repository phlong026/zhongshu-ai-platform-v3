package cn.iocoder.yudao.module.platform.workflow.message;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.org.dal.StaffPostDO;
import cn.iocoder.yudao.module.platform.test.PlatformPgIntegrationTest;
import cn.iocoder.yudao.module.platform.workflow.TodoList;
import cn.iocoder.yudao.module.platform.workflow.TodoService;
import cn.iocoder.yudao.module.platform.workflow.controller.admin.AccountClosureController;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import javax.sql.DataSource;
import java.sql.Connection;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

@Import({DbMessageStore.class, MessageSender.class})
class MessageCenterReadSnapshotIntegrationTest extends PlatformPgIntegrationTest {
    @Resource JdbcTemplate jdbc;
    @Resource DataSource dataSource;
    @Resource MessageSender sender;
    private final StaffPostService posts = mock(StaffPostService.class);
    private final SystemDirectory users = mock(SystemDirectory.class);
    private final long org = cn.hutool.core.util.IdUtil.getSnowflakeNextId();
    private final PostSnapshot applicant = new PostSnapshot(17, 4, org, "store", "sales", null, false, Set.of());
    private final AccountClosureController.Request yes = new AccountClosureController.Request(true);

    private StaffPostDO manager(long id) {
        return new StaffPostDO().setOrgId(org).setRoleCode("owner").setUserId(id).setStatus("ACTIVE");
    }

    private AccountClosureController controller(CurrentPost current) {
        return new AccountClosureController(current, posts, users, sender);
    }

    @Test void needsCurrentPostAndExplicitConfirmation() {
        assertThatThrownBy(() -> controller(Optional::empty).submit(yes)).isInstanceOf(ServiceException.class);
        assertThatThrownBy(() -> controller(() -> Optional.of(applicant)).submit(new AccountClosureController.Request(false)))
                .isInstanceOf(ServiceException.class);
        verifyNoInteractions(posts, users);
    }

    @Test void noOtherActiveManagerMeansNoReceipt() {
        when(posts.listOrgPosts(org)).thenReturn(List.of(manager(4), manager(5).setOrgId(org + 1),
                manager(6).setStatus("REVOKED"), manager(7).setRoleCode("sales"), manager(8)));
        when(users.roleHasPermission("owner", "platform:org:manage")).thenReturn(true);
        when(users.usersByIds(anyCollection())).thenReturn(List.of(new SystemDirectory.UserBrief(8,"停用","",false)));
        assertThatThrownBy(() -> controller(() -> Optional.of(applicant)).submit(yes))
                .isInstanceOf(ServiceException.class).hasMessageContaining("管理员");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_message WHERE org_id=?", Long.class, org)).isZero();
    }

    @Test void oneRealNotificationReachesOnlyTheEligibleManagerEvenWhenRetried() {
        when(posts.listOrgPosts(org)).thenReturn(List.of(manager(1).setOrgId(org + 1), manager(2).setStatus("REVOKED"),
                manager(3).setRoleCode("sales"), manager(4), manager(5), manager(6), manager(7)));
        when(users.roleHasPermission("owner", "platform:org:manage")).thenReturn(true);
        when(users.usersByIds(anyCollection())).thenReturn(List.of(
                new SystemDirectory.UserBrief(4,"申请人","不可披露",true), new SystemDirectory.UserBrief(5,"已停用","",false),
                new SystemDirectory.UserBrief(7,"其他管理员","",true), new SystemDirectory.UserBrief(6,"受理员","",true)));
        var endpoint = controller(() -> Optional.of(applicant));
        var receipt = endpoint.submit(yes).getData();
        assertThat(endpoint.submit(yes).getData()).isEqualTo(receipt);
        var recipient = new PostSnapshot(21, 6, org, "store", "owner", null, false, Set.of());
        var todos = mock(TodoService.class);
        when(todos.list(recipient)).thenReturn(new TodoList(List.of(), 0, List.of()));
        var center = new MessageCenterService(jdbc, todos, List.of());
        var page = center.list(recipient, new MessageCenterService.Query(null, null, null, "ALL", null, 30));
        assertThat(page.items()).singleElement().satisfies(item -> {
            assertThat(item.get("id")).isEqualTo(receipt.requestId());
            assertThat(item.get("title")).isEqualTo("账号注销申请");
            assertThat(item.toString()).contains("申请人", "17").doesNotContain("不可披露");
        });
        assertThat(center.unread(applicant)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_message WHERE org_id=?", Long.class, org)).isOne();
        verify(users, never()).setUserActive(anyLong(), anyBoolean());
    }

    @Test void bulkReadOnlyTouchesNotificationsVisibleWhenTheListWasRequested() throws Exception {
        long id=cn.hutool.core.util.IdUtil.getSnowflakeNextId();
        var post=new PostSnapshot(id,id,id,"franchise","sales",null,false,Set.of());
        var otherOrg=new PostSnapshot(id+8,id,id+8,"franchise","sales",null,false,Set.of());
        var todos=mock(TodoService.class);
        when(todos.list(post)).thenReturn(new TodoList(List.of(),0,List.of()));
        var service=new MessageCenterService(jdbc,todos,List.of());
        try(Connection connection=dataSource.getConnection()) {
            insert(connection,id,post);
            insert(connection,id+2,otherOrg);
            connection.setAutoCommit(false);
            // The late transaction began before the list and inserted a lower, backdated ID.
            insert(connection,id-1,post);
            var page=service.list(post,new MessageCenterService.Query(null,null,null,"ALL",null,30));
            assertThat(page.items()).extracting(row->row.get("id")).containsExactly(Long.toString(id));
            var cutoff=OffsetDateTime.parse(page.snapshotAt());
            connection.commit();
            assertThatThrownBy(() -> service.readAll(otherOrg,cutoff))
                .hasMessage("消息列表已过期，请刷新后重试");
            assertThat(service.readAll(post,cutoff)).isEqualTo(1);
            assertThat(service.readAll(post,cutoff)).isZero();
            jdbc.update("UPDATE pf_message_read_snapshot SET expires_at=? WHERE user_id=? AND org_id=? AND snapshot_at=?",
                OffsetDateTime.now().minusMinutes(1),post.userId(),post.orgId(),cutoff);
            assertThatThrownBy(() -> service.readAll(post,cutoff))
                .hasMessage("消息列表已过期，请刷新后重试");
            assertThat(jdbc.queryForObject("SELECT read FROM pf_message WHERE id=?",Boolean.class,id)).isTrue();
            assertThat(jdbc.queryForObject("SELECT read FROM pf_message WHERE id=?",Boolean.class,id-1)).isFalse();
            assertThat(jdbc.queryForObject("SELECT read FROM pf_message WHERE id=?",Boolean.class,id+2)).isFalse();
        }
    }

    private static void insert(Connection connection,long id,PostSnapshot recipient) throws Exception {
        try(var statement=connection.prepareStatement("""
            INSERT INTO pf_message(id,user_id,org_id,sender_domain,type,route,title,description,dedupe_key,received_at)
            VALUES (?,?,?,'snapshot-test','BUSINESS','customer','Notice','',?,now()-INTERVAL '1 day')
            """)) {
            statement.setLong(1,id);
            statement.setLong(2,recipient.userId());
            statement.setLong(3,recipient.orgId());
            statement.setString(4,Long.toString(id));
            statement.executeUpdate();
        }
    }
}
