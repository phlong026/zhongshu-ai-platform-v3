package cn.iocoder.yudao.module.platform.identity;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.platform.identity.dal.WechatBindingMapper;
import cn.iocoder.yudao.module.platform.org.StaffPostService;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.org.WalletSessionRevocation;
import cn.iocoder.yudao.module.platform.test.PlatformPgIntegrationTest;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

import java.util.List;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import static cn.iocoder.yudao.module.platform.identity.dal.WechatBindingDO.REASON_MOBILE_CHANGED;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@Import({MemberMobileService.class, StaffWechatBindingServiceImpl.class})
class MemberMobileServiceIntegrationTest extends PlatformPgIntegrationTest {

    private static final AtomicLong IDS = new AtomicLong(9_007_199_254_740_993L);
    private static final long TENANT = 816L;
    private static final long OPERATOR = 42L;
    private static final String OLD = "13900008001";
    private static final String NEXT = "13900008002";

    @Resource private MemberMobileService service;
    @Resource private JdbcTemplate jdbc;
    @Resource private StaffWechatBindingService bindings;
    @Resource private WechatBindingMapper bindingMapper;
    @MockitoBean private StaffPostService staffPosts;
    @MockitoBean private SystemDirectory directory;
    @MockitoBean private TokenIssuer tokenIssuer;
    @MockitoBean private WalletSessionRevocation walletSessions;

    private long store;
    private long user;
    private long tenant;

    @BeforeEach
    void setUp() {
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS system_users (
                    id bigint PRIMARY KEY, username varchar(30) NOT NULL, password varchar(100) NOT NULL,
                    nickname varchar(30) NOT NULL, mobile varchar(11), dept_id bigint,
                    status smallint NOT NULL DEFAULT 0, deleted smallint NOT NULL DEFAULT 0,
                    tenant_id bigint NOT NULL DEFAULT 0
                )
                """);
        jdbc.execute("ALTER TABLE system_users ADD COLUMN IF NOT EXISTS update_time timestamp");
        jdbc.update("INSERT INTO pf_org_type(code,domain,name) VALUES('store','test','门店') ON CONFLICT DO NOTHING");
        for (String role : List.of("sales", "owner", "boss", "mobile-test-finance")) {
            jdbc.update("""
                    INSERT INTO pf_post_template(role_code,domain,org_types) VALUES (?,'test','store')
                    ON CONFLICT DO NOTHING
                    """, role);
        }
        tenant = TENANT + IDS.incrementAndGet();
        TenantContextHolder.setTenantId(tenant);
        store = store(tenant);
        user = user(tenant, OLD);
        post(store, user, "sales", "ACTIVE");
    }

    @AfterEach
    void clearTenant() {
        TenantContextHolder.clear();
    }

    @Test
    void updatesTheExistingAccountAndInvalidatesEveryWechatBindingAndSession() {
        long secondStore = store(tenant);
        post(secondStore, user, "owner", "ACTIVE");
        when(staffPosts.listOrgIdsEverHeld(user)).thenReturn(List.of(store, secondStore));
        for (String app : List.of("fixture-app-a", "fixture-app-b")) {
            bindings.bind(app, app + user, user, OLD);
        }
        var otherFields = jdbc.queryForMap(
                "SELECT username,password,nickname,dept_id,status FROM system_users WHERE id=?", user);
        var posts = jdbc.queryForList("SELECT * FROM pf_staff_post WHERE user_id=? ORDER BY id", user);

        service.update(store, user, NEXT, OLD, OPERATOR);

        assertThat(mobile(user)).isEqualTo(NEXT);
        assertThat(jdbc.queryForMap(
                "SELECT username,password,nickname,dept_id,status FROM system_users WHERE id=?", user))
                .isEqualTo(otherFields);
        assertThat(jdbc.queryForList("SELECT * FROM pf_staff_post WHERE user_id=? ORDER BY id", user))
                .isEqualTo(posts);
        assertThat(bindingMapper.selectActiveByUserInAllApps(user)).isEmpty();
        assertThat(jdbc.queryForList("""
                SELECT revoke_reason FROM pf_wechat_binding WHERE user_id=?
                """, String.class, user)).containsExactly(REASON_MOBILE_CHANGED, REASON_MOBILE_CHANGED);
        verify(tokenIssuer).revokeAll(user);
        verify(walletSessions).revokeForUserOrgs(user, List.of(store, secondStore));
    }

    @Test
    void staleCorrectionCannotReplaceCommittedNumberOrRevokeSessionsAgain() {
        when(staffPosts.listOrgIdsEverHeld(user)).thenReturn(List.of(store));
        service.update(store, user, NEXT, OLD, OPERATOR);
        service.update(store, user, NEXT, OLD, OPERATOR);
        assertRejected(412, () -> service.update(store, user, "13900008003", OLD, OPERATOR + 1));
        assertThat(mobile(user)).isEqualTo(NEXT);
        verify(tokenIssuer).revokeAll(user);
        verify(walletSessions).revokeForUserOrgs(user, List.of(store));
    }

    @Test
    void sameNumberIsANoOpAndAStoreManagerCanChangeTheirNumber() {
        long manager = user(tenant, NEXT);
        post(store, manager, "owner", "ACTIVE");
        service.update(store, user, OLD, OLD, OPERATOR);
        verifyNoInteractions(tokenIssuer, walletSessions);

        service.update(store, manager, "13900008003", NEXT, OPERATOR);
        assertThat(mobile(manager)).isEqualTo("13900008003");
        verify(tokenIssuer).revokeAll(manager);
    }

    @Test
    void rejectsDuplicatesInactiveStoresOtherTenantsRevokedPostsAndProtectedAccounts() {
        long duplicate = user(tenant, NEXT);
        assertRejected(409, () -> service.update(store, user, NEXT, OLD, OPERATOR));
        assertRejected(404, () -> service.update(store, duplicate, "13900008003", NEXT, OPERATOR));
        post(store, duplicate, "sales", "REVOKED");
        assertRejected(404, () -> service.update(store, duplicate, "13900008003", NEXT, OPERATOR));

        long otherTenantStore = store(tenant + 1);
        long otherTenantUser = user(tenant + 1, NEXT);
        post(otherTenantStore, otherTenantUser, "sales", "ACTIVE");
        assertRejected(404, () -> service.update(otherTenantStore, otherTenantUser, "13900008003", NEXT, OPERATOR));
        assertRejected(404, () -> service.update(store, otherTenantUser, "13900008003", NEXT, OPERATOR));
        assertRejected(404, () -> service.update(store(tenant), user, "13900008003", OLD, OPERATOR));

        long owner = user(tenant, "13900008004");
        post(store, owner, "boss", "ACTIVE");
        post(store, owner, "sales", "ACTIVE");
        assertRejected(403, () -> service.update(store, owner, "13900008003", "13900008004", OPERATOR));
        when(directory.roleIdByCode("super_admin")).thenReturn(1L);
        when(directory.userRoleIds(user)).thenReturn(Set.of(1L));
        assertRejected(403, () -> service.update(store, user, "13900008003", OLD, OPERATOR));
        when(directory.userRoleIds(user)).thenReturn(Set.of());
        jdbc.update("UPDATE pf_org_unit SET status='DISABLED' WHERE dept_id=?", store);
        assertRejected(404, () -> service.update(store, user, "13900008003", OLD, OPERATOR));
        assertThat(mobile(user)).isEqualTo(OLD);
        verifyNoInteractions(tokenIssuer, walletSessions);
    }

    @Test
    void onlyOneConcurrentChangeCanClaimTheSameNumberInATenant() throws Exception {
        long other = user(tenant, "13900008003");
        post(store, other, "mobile-test-finance", "ACTIVE");
        var start = new CyclicBarrier(2);
        var pool = Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(changeAtBarrier(start, user, OLD));
            var second = pool.submit(changeAtBarrier(start, other, "13900008003"));
            assertThat(List.of(first.get(15, TimeUnit.SECONDS), second.get(15, TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(200, 409);
            assertThat(jdbc.queryForObject("""
                    SELECT COUNT(*) FROM system_users WHERE tenant_id=? AND mobile=?
                    """, Long.class, tenant, NEXT)).isEqualTo(1L);
        } finally {
            pool.shutdownNow();
        }
    }

    private Callable<Integer> changeAtBarrier(CyclicBarrier start, long userId, String expectedMobile) {
        return () -> {
            TenantContextHolder.setTenantId(tenant);
            try {
                start.await(5, TimeUnit.SECONDS);
                service.update(store, userId, NEXT, expectedMobile, OPERATOR);
                return 200;
            } catch (ServiceException exception) {
                return exception.getCode();
            } finally {
                TenantContextHolder.clear();
            }
        };
    }

    private long store(long tenantId) {
        long id = IDS.incrementAndGet();
        jdbc.update("INSERT INTO system_dept(id,tenant_id,name) VALUES (?,?,?)", id, tenantId, "门店" + id);
        jdbc.update("""
                INSERT INTO pf_org_unit(dept_id,kind,org_id,org_type,status) VALUES (?,'ORG',?,'store','ACTIVE')
                """, id, id);
        return id;
    }

    private long user(long tenantId, String phone) {
        long id = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO system_users(id,username,password,nickname,mobile,tenant_id) VALUES (?,?,?,?,?,?)
                """, id, "staff-" + id, "test-password-hash", "测试员工", phone, tenantId);
        return id;
    }

    private void post(long orgId, long userId, String role, String status) {
        jdbc.update("""
                INSERT INTO pf_staff_post(id,org_id,user_id,role_code,status,revoked_at)
                VALUES (?,?,?,?,?,CASE WHEN ?='REVOKED' THEN now() END)
                """, IDS.incrementAndGet(), orgId, userId, role, status, status);
    }

    private String mobile(long id) {
        return jdbc.queryForObject("SELECT mobile FROM system_users WHERE id=?", String.class, id);
    }

    private void assertRejected(int code, Runnable action) {
        assertThatThrownBy(action::run).isInstanceOfSatisfying(ServiceException.class,
                error -> assertThat(error.getCode()).isEqualTo(code));
    }
}
