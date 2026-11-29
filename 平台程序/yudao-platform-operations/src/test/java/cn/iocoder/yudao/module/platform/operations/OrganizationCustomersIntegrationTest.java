package cn.iocoder.yudao.module.platform.operations;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.security.core.LoginUser;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.test.PlatformPgIntegrationTest;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.jdbc.Sql;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@TestPropertySource(properties = {
        "platform.test.extra-flyway-locations=,classpath:db/migration/franchise,classpath:db/migration/platform-wallet,classpath:db/migration/franchise-asset",
        "zhongshu.org-point.headquarters-tenant-id=1"
})
@Import({OrganizationCustomers.class, OperationsGuard.class, OperationsAudit.class, CommandLogImpl.class})
@Sql("/fixtures/operations-system-users.sql")
class OrganizationCustomersIntegrationTest extends PlatformPgIntegrationTest {

    private static final AtomicLong IDS = new AtomicLong(940_000);
    private static final String PHONE = "13800000001";
    private static final String CUSTOMER_NAME = "刘某100%_";
    private static final String EDITED_NAME = "刘女士";

    @Resource
    private JdbcTemplate jdbc;
    @Resource
    private OrganizationCustomers customers;

    private long admin;
    private long staff;
    private long store;
    private long otherStore;
    private long foreignStore;
    private long headquarters;
    private long customer;
    private long otherCustomer;

    @BeforeEach
    void setup() {
        jdbc.execute("ALTER TABLE system_role ADD COLUMN IF NOT EXISTS deleted int2 DEFAULT 0");
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS system_user_role(
                  id bigserial PRIMARY KEY,user_id bigint,role_id bigint,tenant_id bigint,deleted int2 DEFAULT 0)
                """);
        long role = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO system_role(id,code,name,status,tenant_id,deleted)
                VALUES(?,'super_admin','平台管理员',0,1,0)
                """, role);
        jdbc.update("""
                INSERT INTO pf_org_type(code,domain,name) VALUES
                  ('store','test','门店'),('headquarters','test','总部') ON CONFLICT DO NOTHING
                """);
        admin = user();
        staff = user();
        jdbc.update("INSERT INTO system_user_role(user_id,role_id,tenant_id) VALUES(?,?,1)", admin, role);
        store = org("store", 1);
        otherStore = org("store", 1);
        foreignStore = org("store", 2);
        headquarters = org("headquarters", 1);
        customer = customer(store, CUSTOMER_NAME, PHONE);
        otherCustomer = customer(otherStore, "其他门店客户", PHONE);
        customer(foreignStore, "其他租户客户", PHONE);
        customer(headquarters, "总部客户", PHONE);
        login(admin, 1);
    }

    @AfterEach
    void clear() {
        TenantContextHolder.clear();
        SecurityContextHolder.clearContext();
    }

    @Test
    void pageMatchesLiteralKeywordAndOnlySelectedStore() {
        customer(store, "别的客户", "13800000002");

        var search = customers.page(store, "%_", 1, 20);
        assertThat(search.getTotal()).isEqualTo(1);
        assertThat(search.getList()).extracting(OrganizationCustomers.Row::id)
                .containsExactly(Long.toString(customer));

        var firstPage = customers.page(store, "", 1, 1);
        assertThat(firstPage.getTotal()).isEqualTo(2);
        assertThat(firstPage.getList()).hasSize(1);
        assertThat(customers.page(store, PHONE, 1, 20).getList())
                .extracting(OrganizationCustomers.Row::id)
                .containsExactly(Long.toString(customer));
    }

    @Test
    void rejectsUnprivilegedUsersAndOutOfScopeStoresOrCustomers() {
        code(404, () -> customers.page(headquarters, "", 1, 20));
        code(404, () -> customers.page(foreignStore, "", 1, 20));
        code(404, () -> customers.update(store, otherCustomer, edit(1, key())));
        assertThat(customers.page(otherStore, "", 1, 20).getList()).extracting(OrganizationCustomers.Row::name)
                .containsExactly("其他门店客户");

        login(staff, 1);
        code(403, () -> customers.page(store, "", 1, 20));
        code(403, () -> customers.update(store, customer, edit(1, key())));
        login(admin, 2);
        code(403, () -> customers.page(foreignStore, "", 1, 20));
    }

    @Test
    void profileChangesReplayOnceAndDoNotExposeCustomerDataInAudits() {
        var input = edit(1, key());
        var old = jdbc.queryForMap("""
                SELECT company_id,owner_user_id,phone,province,address_detail,status,source,next_visit_date
                FROM fr_customer WHERE id=?
                """, customer);

        var updated = customers.update(store, customer, input);
        assertThat(updated.name()).isEqualTo(EDITED_NAME);
        assertThat(updated.wechat()).isNull();
        assertThat(updated.summary()).isEqualTo("新的资料");
        assertThat(updated.revision()).isEqualTo(2);
        assertThat(customers.update(store, customer, input)).isEqualTo(updated);
        assertThat(jdbc.queryForMap("""
                SELECT company_id,owner_user_id,phone,province,address_detail,status,source,next_visit_date
                FROM fr_customer WHERE id=?
                """, customer)).isEqualTo(old);

        var audits = jdbc.queryForList("""
                SELECT reason,before_data::text,after_data::text FROM pf_ops_action_audit
                WHERE tenant_id=1 AND org_id=?
                """, store);
        assertThat(audits).hasSize(1);
        assertThat(audits.toString()).doesNotContain(CUSTOMER_NAME, EDITED_NAME, PHONE, "新的资料", "旧微信");
        assertThat(audits.get(0).get("reason")).isEqualTo("资料更正");

        var events = jdbc.queryForList("""
                SELECT command,revision,actor_user_id,actor_post_id,payload FROM pf_command_event
                WHERE aggregate_type='customer' AND aggregate_id=?
                """, customer);
        assertThat(events).hasSize(1);
        assertThat(events.get(0)).containsEntry("revision", 2L)
                .containsEntry("actor_user_id", admin).containsEntry("actor_post_id", null);
        assertThat(events.toString()).doesNotContain(CUSTOMER_NAME, EDITED_NAME, PHONE, "新的资料", "旧微信");
    }

    @Test
    void respectsVersionAndReplayConflictsAndValidatesInput() {
        String key = key();
        customers.update(store, customer, edit(1, key));
        code(409, () -> customers.update(store, customer, edit(1, key())));
        code(409, () -> customers.update(store, customer, edit(2, key)));
        code(400, () -> customers.update(store, customer,
                new OrganizationCustomers.Update(" ", null, null, 2L, key(), "PROFILE_CORRECTION")));
        code(400, () -> customers.update(store, customer,
                new OrganizationCustomers.Update(EDITED_NAME, null, null, 2L, key(), PHONE)));
        assertThat(customers.page(store, "", 1, 20).getList().get(0).revision()).isEqualTo(2);
    }

    @Test
    void suspendedStoresPermitReadButCannotMutateCustomerRecords() {
        jdbc.update("UPDATE pf_org_unit SET status='DISABLED' WHERE dept_id=?", store);
        assertThat(customers.page(store, "", 1, 20).getTotal()).isEqualTo(1);
        code(409, () -> customers.update(store, customer, edit(1, key())));
        jdbc.update("UPDATE system_dept SET deleted=1 WHERE id=?", store);
        code(404, () -> customers.page(store, "", 1, 20));
    }

    private long user() {
        long id = IDS.incrementAndGet();
        jdbc.update("INSERT INTO system_users(id,tenant_id,username) VALUES(?,1,?)", id, "customer-admin-" + id);
        return id;
    }

    private long org(String type, long tenant) {
        long id = IDS.incrementAndGet();
        jdbc.update("INSERT INTO system_dept(id,name,tenant_id) VALUES(?,?,?)", id, "组织" + id, tenant);
        jdbc.update("INSERT INTO pf_org_unit(dept_id,kind,org_id,org_type) VALUES(?,'ORG',?,?)", id, id, type);
        return id;
    }

    private long customer(long org, String name, String phone) {
        long id = IDS.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_customer(id,company_id,owner_user_id,name,phone,wechat,province,address_detail,source,status)
                VALUES(?,?,?,?,?,'旧微信','江西','地址','TEST','FOLLOWING')
                """, id, org, staff, name, phone);
        return id;
    }

    private static String key() {
        return UUID.randomUUID().toString();
    }

    private static OrganizationCustomers.Update edit(long revision, String key) {
        return new OrganizationCustomers.Update(" " + EDITED_NAME + " ", " ", " 新的资料 ", revision, key,
                "PROFILE_CORRECTION");
    }

    private static void login(long user, long tenant) {
        TenantContextHolder.setTenantId(tenant);
        var principal = new LoginUser().setId(user).setUserType(2).setTenantId(tenant);
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(principal, null, List.of()));
    }

    private static void code(int code, Runnable request) {
        assertThatThrownBy(request::run)
                .isInstanceOfSatisfying(ServiceException.class, error -> assertThat(error.getCode()).isEqualTo(code));
    }
}
