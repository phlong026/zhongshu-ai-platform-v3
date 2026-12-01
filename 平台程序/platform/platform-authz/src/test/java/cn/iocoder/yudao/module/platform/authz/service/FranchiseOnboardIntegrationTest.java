package cn.iocoder.yudao.module.platform.authz.service;

import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.platform.authz.FakeSystemDirectoryForOnboard;
import cn.iocoder.yudao.module.platform.org.FranchiseAccountNaming;
import cn.iocoder.yudao.module.platform.org.OrgServiceImpl;
import cn.iocoder.yudao.module.platform.org.StaffPostServiceImpl;
import cn.iocoder.yudao.module.platform.test.PlatformPgIntegrationTest;
import jakarta.annotation.Resource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Import({OrgServiceImpl.class, StaffPostServiceImpl.class, FranchiseAccountNaming.class,
        FranchiseOnboardService.class, StaffAccountOnboardService.class, FranchiseOnboardIntegrationTest.Config.class})
class FranchiseOnboardIntegrationTest extends PlatformPgIntegrationTest {
    @TestConfiguration
    static class Config {
        @Bean Directory directory() { return new Directory(); }
        @Bean RegisteredCompanies registeredCompanies() { return new RegisteredCompanies(); }
    }

    static class RegisteredCompanies {
        final java.util.List<cn.iocoder.yudao.module.platform.org.CompanyAccountRegistered> events = new java.util.concurrent.CopyOnWriteArrayList<>();
        boolean fail;
        @org.springframework.context.event.EventListener
        public void registered(cn.iocoder.yudao.module.platform.org.CompanyAccountRegistered event) {
            events.add(event);
            if (fail) throw new IllegalStateException("公司额度开户失败");
        }
    }

    static class Directory extends FakeSystemDirectoryForOnboard {
        final Map<Long, String> passwords = new ConcurrentHashMap<>();
        @Override public long createDept(Long parent, String name) {
            return super.createDept(parent, TenantContextHolder.getRequiredTenantId() + ":" + name);
        }
        @Override public java.util.List<Long> findRootDeptIdsByName(String name) {
            return super.findRootDeptIdsByName(TenantContextHolder.getRequiredTenantId() + ":" + name);
        }
        @Override public String deptName(Long id) {
            return super.deptName(id).replaceFirst("^[0-9]+:", "");
        }
        @Override public long createUserWithPassword(String name, String mobile, Long deptId, String password) {
            long id = createUser(name, mobile, deptId);
            passwords.put(id, password);
            return id;
        }
        @Override public boolean roleHasPermission(String roleCode, String permission) {
            return "boss".equals(roleCode) && "platform:org:manage".equals(permission);
        }
    }

    @Resource private FranchiseOnboardService service;
    @Resource private StaffAccountOnboardService staffAccounts;
    @Resource private cn.iocoder.yudao.module.platform.org.OrgService orgs;
    @Resource private cn.iocoder.yudao.module.platform.org.StaffPostService staffPosts;
    @Resource private Directory directory;
    @Resource private JdbcTemplate jdbc;
    @Resource private RegisteredCompanies registeredCompanies;
    private static final java.util.concurrent.atomic.AtomicLong IDS = new java.util.concurrent.atomic.AtomicLong(100);

    @BeforeEach
    void setup() {
        jdbc.execute("CREATE TABLE IF NOT EXISTS system_users(id BIGINT PRIMARY KEY, tenant_id BIGINT NOT NULL, nickname VARCHAR(128), mobile VARCHAR(32), username VARCHAR(64), status INT DEFAULT 0, deleted INT2 DEFAULT 0)");
        registeredCompanies.events.clear();
        registeredCompanies.fail = false;
        TenantContextHolder.setTenantId(IDS.incrementAndGet());
        jdbc.update("INSERT INTO pf_org_type(code, domain, name) VALUES ('store','test','加盟门店') ON CONFLICT DO NOTHING");
        jdbc.update("INSERT INTO pf_post_template(role_code, domain, org_types, line, lead) VALUES ('boss','test','store,t-store,t-hq,headquarters','management',FALSE) ON CONFLICT (role_code) DO UPDATE SET org_types='store,t-store,t-hq,headquarters'");
        directory.roleIdsByCode.put("boss", 501L);
        jdbc.update("INSERT INTO pf_post_template(role_code, domain, org_types, line, lead) VALUES ('sales','test','store','sales',FALSE),('finance','test','store','finance',FALSE) ON CONFLICT DO NOTHING");
        directory.roleIdsByCode.put("sales", 502L);
        directory.roleIdsByCode.put("finance", 503L);
        long tenant = TenantContextHolder.getRequiredTenantId();
        jdbc.execute("ALTER TABLE system_role ADD COLUMN IF NOT EXISTS deleted int2 DEFAULT 0");
        jdbc.update("""
                INSERT INTO system_role(id,name,code,status,tenant_id)
                VALUES(?,'业务员','sales',0,?),(?,'财务专员','finance',0,?)
                """, tenant * 100 + 51, tenant, tenant * 100 + 52, tenant);
    }
    @AfterEach void clearTenant() { TenantContextHolder.clear(); }

    private FranchiseOnboardService.Result open(String owner, String mobile) {
        return service.onboard("合家美宅", "江西省", "南昌市", "高新区", owner, mobile, null, null, "测试开通", 9L);
    }

    @Test
    void successfulNewAndRepeatedRegistrationPublishCompanyPoolIdentity() {
        var first = open("开户测试", "13800100901");
        var repeated = open("开户测试", "13800100901");
        var expected = new cn.iocoder.yudao.module.platform.org.CompanyAccountRegistered(
                TenantContextHolder.getRequiredTenantId(), first.orgId());
        assertThat(repeated.orgId()).isEqualTo(first.orgId());
        assertThat(registeredCompanies.events).containsExactly(expected, expected);
        assertThatThrownBy(() -> open("开户测试", "13800100902")).hasMessageContaining("已开通");
        assertThat(registeredCompanies.events).hasSize(2);
    }

    @Test
    void companyPoolFailureRollsBackTheActualRegistration() {
        registeredCompanies.fail = true;
        assertThatThrownBy(() -> open("回滚测试", "13800100903")).hasMessageContaining("公司额度开户失败");
        long orgId = registeredCompanies.events.get(0).orgId();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_franchise_account WHERE org_id=?", Long.class, orgId)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_staff_post WHERE org_id=?", Long.class, orgId)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_org_unit WHERE org_id=?", Long.class, orgId)).isZero();
    }

    @Test
    void districtSelectionProjectsAnOpenedStoreAndRejectsMismatchedCity() {
        assertThat(service.districts("北京市", "市辖区")).extracting(FranchiseOnboardService.District::code).contains("110101");
        assertThat(service.districts("湖北省", "省直辖县级行政区划")).extracting(FranchiseOnboardService.District::code).contains("429004");
        var store = service.onboardWithDistrict("众墅之家", "浙江省", "杭州市", "科技园", "陈明",
                "13900100121", null, null, "", 9L, "330110");
        assertThat(jdbc.queryForObject("SELECT region_code FROM pf_store_location WHERE account_id=?", String.class,
                store.accountId())).isEqualTo("330110");
        assertThatThrownBy(() -> service.onboardWithDistrict("众墅之家", "浙江省", "杭州市", "工业园", "李明",
                "13900100122", null, null, "", 9L, "110101")).hasMessageContaining("不匹配");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_store_location WHERE tenant_id=?", Integer.class,
                TenantContextHolder.getRequiredTenantId())).isEqualTo(1);
    }

    @Test
    void opensSingleUserAndOnlyReturnsInitialPasswordOnce() {
        var preview = service.preview("合家美宅", "江西省", "南昌市", "高新区", "李忠", null, null);
        assertThat(preview.ownerName()).isEqualTo("李忠");
        var first = open("李忠", "13800100001");
        assertThat(first.ownerName()).isEqualTo("李忠");
        assertThat(first.loginName()).isEqualTo(preview.loginName());
        assertThat(first.loginName()).isEqualTo("hjmz-jxnc-gaoxin");
        assertThat(first.orgName()).isEqualTo("合家美宅-江西南昌-高新-李忠");
        assertThat(first.initialPassword()).hasSize(16);
        assertThat(directory.passwords.get(first.adminUserId())).isEqualTo(first.initialPassword());
        assertThat(first.requiresPasswordChange()).isTrue();
        assertThat(jdbc.queryForObject("SELECT user_id FROM pf_franchise_account WHERE account_id=?", Long.class, first.accountId()))
                .isEqualTo(first.adminUserId());
        assertThat(jdbc.queryForObject("SELECT role_code FROM pf_staff_post WHERE id=? AND user_id=? AND org_id=?",
                String.class, first.postId(), first.adminUserId(), first.orgId())).isEqualTo("boss");
        var repeated = open("李忠", "13800100001");
        assertThat(repeated.orgId()).isEqualTo(first.orgId());
        assertThat(repeated.adminUserId()).isEqualTo(first.adminUserId());
        assertThat(repeated.accountId()).isEqualTo(first.accountId());
        assertThat(repeated.ownerName()).isEqualTo(first.ownerName());
        assertThat(repeated.loginName()).isEqualTo(first.loginName());
        assertThat(repeated.initialPassword()).isNull();
        assertThat(repeated.reusedUser()).isTrue();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM pf_franchise_account WHERE account_id=?", Integer.class, first.accountId())).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM pf_franchise_account_alias WHERE account_id=? AND alias='lz'", Integer.class, first.accountId())).isEqualTo(1);
        assertThat(first.toString()).doesNotContain(first.initialPassword());
    }

    @Test
    void regionalCollisionsKeepOriginalLoginAndAppendOwnerThenSequence() {
        var first = open("张三", "13800100002");
        var second = open("李忠", "13800100003");
        assertThat(second.loginName()).isEqualTo("hjmz-jxnc-gaoxin-lizhong");
        var third = open("李中", "13800100004");
        assertThat(third.loginName()).isEqualTo("hjmz-jxnc-gaoxin-lizhong-2");
        assertThat(open("张三", "13800100002").loginName()).isEqualTo(first.loginName());
    }

    @Test
    void anotherStoreForTheSamePersonReusesUserAndNeverResetsPassword() {
        var first = open("王五", "13800100005");
        String password = directory.passwords.get(first.adminUserId());
        var other = service.onboard("合家美宅", "江西", "南昌", "红谷滩", "王五", "13800100005", null, null, "", 9L);
        assertThat(other.adminUserId()).isEqualTo(first.adminUserId());
        assertThat(other.orgId()).isNotEqualTo(first.orgId());
        assertThat(other.initialPassword()).isNull();
        assertThat(directory.passwords.get(first.adminUserId())).isEqualTo(password);
    }

    @Test
    void identicalNameWithDifferentOwnerAccountCannotGrantAnotherBossSilently() {
        var first = open("赵六", "13800100006");
        assertThatThrownBy(() -> open("赵六", "13800100007")).hasMessageContaining("已开通");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM pf_staff_post WHERE org_id=? AND status='ACTIVE'", Integer.class, first.orgId())).isEqualTo(1);
    }

    @Test
    void invalidOrDisabledAccountCannotLeaveHalfOpenedData() {
        var first = open("孙七", "13800100008");
        directory.userActive.put(first.adminUserId(), false);
        assertThatThrownBy(() -> service.onboard("合家美宅", "江西", "南昌", "经开", "孙七", "13800100008", null, null, "", 9L))
                .hasMessageContaining("停用");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM pf_franchise_account WHERE user_id=?", Integer.class, first.adminUserId())).isEqualTo(1);
    }

    @Test
    void concurrentRegionalOpeningProducesUniqueNamesAndSingleUserPerPhone() throws Exception {
        long tenant = TenantContextHolder.getRequiredTenantId();
        var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            var start = new java.util.concurrent.CountDownLatch(1);
            java.util.concurrent.Callable<FranchiseOnboardService.Result> task = () -> {
                TenantContextHolder.setTenantId(tenant);
                try { start.await(); return open("周八", "13800100009"); }
                finally { TenantContextHolder.clear(); }
            };
            var a = pool.submit(task); var b = pool.submit(task); start.countDown();
            var x = a.get(); var y = b.get();
            assertThat(x.orgId()).isEqualTo(y.orgId());
            assertThat(x.adminUserId()).isEqualTo(y.adminUserId());
            assertThat((x.initialPassword() == null) != (y.initialPassword() == null)).isTrue();
        } finally { pool.shutdownNow(); }
    }

    @Test
    void bossCreatesIndependentEmployeeAccountInSameStoreAndCanCopyPasswordOnlyOnce() {
        var boss = open("吴九", "13800100010");
        var employee = staffAccounts.open(boss.orgId(), null, "张三", "13900100001", "sales", null,
                boss.adminUserId(), boss.postId());
        assertThat(employee.userId()).isNotEqualTo(boss.adminUserId());
        assertThat(employee.loginName()).isEqualTo("zhangsan");
        assertThat(staffAccounts.loginNamesInOrg(boss.orgId())).containsEntry(employee.userId(), employee.loginName());
        assertThat(employee.initialPassword()).hasSize(16).isNotEqualTo("zhangsan123");
        assertThat(employee.orgName()).isEqualTo(boss.orgName());
        assertThat(employee.aliases()).contains("zhangsan", "zs");
        assertThat(employee.toString()).doesNotContain(employee.initialPassword());
        var repeat = staffAccounts.open(boss.orgId(), null, "张三", "13900100001", "finance", null,
                boss.adminUserId(), boss.postId());
        assertThat(repeat.userId()).isEqualTo(employee.userId());
        assertThat(repeat.accountId()).isEqualTo(employee.accountId());
        assertThat(repeat.initialPassword()).isNull();
        assertThat(repeat.reusedUser()).isTrue();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM pf_staff_post WHERE user_id=? AND org_id=? AND status='ACTIVE'", Integer.class, employee.userId(), boss.orgId())).isEqualTo(2);
    }

    @Test
    void employeeCannotOpenAccountsOrManageAnotherStore() {
        var boss = open("郑十", "13800100011");
        var employee = staffAccounts.open(boss.orgId(), null, "王五", "13900100002", "sales", null,
                boss.adminUserId(), boss.postId());
        assertThatThrownBy(() -> staffAccounts.open(boss.orgId(), null, "李四", "13900100003", "sales", null,
                employee.userId(), employee.postId())).hasMessageContaining("负责人");
        assertThatThrownBy(() -> staffAccounts.open(boss.orgId()+1000000, null, "李四", "13900100003", "sales", null,
                boss.adminUserId(), boss.postId())).hasMessageContaining("本门店");
        assertThat(directory.userIdByMobile("13900100003")).isNull();
    }

    @Test
    void bossCannotCreateAnotherManagementAccountThroughEmployeeOpening() {
        var boss = open("钱一", "13800100012");
        assertThatThrownBy(() -> staffAccounts.open(boss.orgId(), null, "新老板", "13900100004", "boss", null,
                boss.adminUserId(), boss.postId())).hasMessageContaining("总部");
        assertThat(directory.userIdByMobile("13900100004")).isNull();
    }

    @Test
    void headquartersCanAddMultipleBossesWithoutReplacingPrimaryAccount() {
        var primary = open("多老板测试", "13800101231");
        long store = primary.orgId();
        addDepartment(store, TenantContextHolder.getRequiredTenantId(), "多老板门店");
        var second = staffAccounts.openBossFromHeadquarters(store, null, "共同经营者", "13900101231", 99);
        assertThat(second.userId()).isNotEqualTo(primary.adminUserId());
        assertThat(second.roleCode()).isEqualTo("boss");
        assertThat(second.initialPassword()).isNotBlank();
        assertThat(jdbc.queryForObject("SELECT account_type FROM pf_franchise_account WHERE account_id=?",
                String.class, second.accountId())).isEqualTo("STAFF");
        var repeated = staffAccounts.openBossFromHeadquarters(store, second.userId(), null, null, 99);
        assertThat(repeated.postId()).isEqualTo(second.postId());
        assertThat(repeated.accountId()).isEqualTo(second.accountId());
        assertThat(repeated.initialPassword()).isNull();
        var employee = staffAccounts.open(store, null, "合伙员工", "13900101232", "sales", null,
                primary.adminUserId(), primary.postId());
        var third = staffAccounts.openBossFromHeadquarters(store, employee.userId(), null, null, 99);
        assertThat(third.accountId()).isEqualTo(employee.accountId());
        assertThat(third.initialPassword()).isNull();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM pf_staff_post WHERE org_id=? AND role_code='boss' AND status='ACTIVE'",
                Long.class, store)).isEqualTo(3L);
        assertThat(jdbc.queryForObject("SELECT user_id FROM pf_franchise_account WHERE account_id=?",
                Long.class, primary.accountId())).isEqualTo(primary.adminUserId());
        assertThatThrownBy(() -> staffAccounts.open(store, null, "越权老板", "13900101233", "boss", null,
                second.userId(), second.postId())).hasMessageContaining("总部");
    }

    private void persistUser(long userId, String name, String mobile) {
        jdbc.update("""
                INSERT INTO system_users(id,tenant_id,nickname,mobile,username)
                VALUES(?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET tenant_id=excluded.tenant_id,nickname=excluded.nickname,
                    mobile=excluded.mobile,username=excluded.username
                """, userId, TenantContextHolder.getRequiredTenantId(), name, mobile, "user" + userId);
    }

    @Test
    void headquartersCannotRestoreBossStatusForAnEmployeeWithoutBossHistory() {
        var primary = open("恢复边界主联系人", "13800101242");
        long store = primary.orgId();
        long tenant = TenantContextHolder.getRequiredTenantId();
        addDepartment(store, tenant, "恢复边界门店");
        long team = orgs.createTeam(store, null, "业务部", "sales");
        addDepartment(team, tenant, "业务部");
        var employee = staffAccounts.openNewFromHeadquarters(store, "普通业务员", "13900101242", "sales", team, 99);
        persistUser(employee.userId(), employee.name(), employee.mobile());
        assertThatThrownBy(() -> staffAccounts.setBossStatusFromHeadquarters(store, employee.userId(), true,
                "尝试恢复无历史的老板身份", "never-boss-" + store, 99))
                .hasMessageContaining("不是本门店老板");
        assertThat(jdbc.queryForObject("""
                SELECT COUNT(*) FROM pf_staff_post WHERE org_id=? AND user_id=? AND role_code='boss'
                """, Long.class, store, employee.userId())).isZero();
    }

    @Test
    void headquartersCanSuspendRestoreCoOwnersAndProtectPrimaryAndLastBoss() {
        var primary = open("生命周期主联系人", "13800101241");
        long store = primary.orgId();
        addDepartment(store, TenantContextHolder.getRequiredTenantId(), "老板生命周期门店");
        persistUser(primary.adminUserId(), primary.ownerName(), "13800101241");
        var coOwner = staffAccounts.openBossFromHeadquarters(store, null, "共同老板", "13900101241", 99);
        persistUser(coOwner.userId(), coOwner.name(), coOwner.mobile());

        var initial = staffAccounts.headquartersBossAccounts(store);
        assertThat(initial).hasSize(2);
        assertThat(initial).anySatisfy(item -> {
            assertThat(item.userId()).isEqualTo(Long.toString(primary.adminUserId()));
            assertThat(item.primary()).isTrue();
            assertThat(item.active()).isTrue();
        });
        assertThat(initial).anySatisfy(item -> {
            assertThat(item.userId()).isEqualTo(Long.toString(coOwner.userId()));
            assertThat(item.primary()).isFalse();
            assertThat(item.active()).isTrue();
        });

        String disableKey = "boss-disable-" + store;
        staffAccounts.setBossStatusFromHeadquarters(store, coOwner.userId(), false, "共同经营者离开门店",
                disableKey, 99);
        assertThat(staffAccounts.headquartersBossAccounts(store))
                .anySatisfy(item -> {
                    assertThat(item.userId()).isEqualTo(Long.toString(coOwner.userId()));
                    assertThat(item.active()).isFalse();
                });
        assertThat(jdbc.queryForObject("""
                SELECT COUNT(*) FROM pf_franchise_account
                WHERE tenant_id=? AND org_id=? AND user_id=? AND account_type='STAFF'
                """, Long.class, TenantContextHolder.getRequiredTenantId(), store, coOwner.userId())).isEqualTo(1L);
        assertThat(jdbc.queryForObject("""
                SELECT COUNT(*) FROM pf_staff_post WHERE org_id=? AND user_id=? AND role_code='boss' AND status='ACTIVE'
                """, Long.class, store, coOwner.userId())).isZero();

        staffAccounts.setBossStatusFromHeadquarters(store, coOwner.userId(), true, "恢复共同经营者权限",
                "boss-enable-" + store, 99);
        assertThat(staffAccounts.headquartersBossAccounts(store))
                .anySatisfy(item -> {
                    assertThat(item.userId()).isEqualTo(Long.toString(coOwner.userId()));
                    assertThat(item.active()).isTrue();
                });
        assertThatThrownBy(() -> staffAccounts.setBossStatusFromHeadquarters(store, primary.adminUserId(), false,
                "尝试停用主联系人", "boss-primary-" + store, 99))
                .hasMessageContaining("主联系人");

        // 模拟历史数据中主联系人岗位已被撤销的异常状态，仍不得撤销最后一位有效老板。
        staffPosts.revokePostForHeadquarters(primary.postId(), 99);
        assertThatThrownBy(() -> staffAccounts.setBossStatusFromHeadquarters(store, coOwner.userId(), false,
                "尝试撤销最后一位老板", "boss-last-" + store, 99))
                .isInstanceOf(RuntimeException.class);
    }

    @Test
    void headquartersCanOpenStoreEmployeeWithoutTakingAStorePost() {
        long tenant = TenantContextHolder.getRequiredTenantId();
        var boss = open("总部开户测试", "13800101200");
        long store = boss.orgId();
        addDepartment(store, tenant, "授权门店");
        long team = orgs.createTeam(store, null, "业务部", "sales");
        addDepartment(team, tenant, "业务部");

        var options = staffAccounts.headquartersMemberOptions(store);
        assertThat(options.roles()).extracting(StaffAccountOnboardService.MemberRole::roleCode)
                .contains("sales").doesNotContain("boss", "owner");
        assertThat(options.teams()).containsExactly(
                new StaffAccountOnboardService.MemberTeam(Long.toString(team), Long.toString(store), "业务部", "sales"));

        var employee = staffAccounts.openNewFromHeadquarters(store, "甲进", "13900101200", "sales", team, 99);
        assertThat(employee.initialPassword()).hasSize(16);
        assertThat(employee.loginName()).isEqualTo("jiajin");
        assertThat(employee.teamId()).isEqualTo(team);
        assertThatThrownBy(() -> staffAccounts.openNewFromHeadquarters(
                store, "错录姓名", "13900101200", "finance", null, 99)).hasMessageContaining("选择已有人员");
        assertThat(jdbc.queryForList("SELECT role_code FROM pf_staff_post WHERE user_id=? AND org_id=?",
                String.class, employee.userId(), store)).containsExactly("sales");
        assertThatThrownBy(() -> staffAccounts.openExistingFromHeadquarters(store, employee.userId(), "finance", team, 99))
                .hasMessageContaining("部门与岗位条线不匹配");
        assertThat(jdbc.queryForObject("SELECT created_by FROM pf_staff_post WHERE id=?", Long.class, employee.postId()))
                .isEqualTo(99);
        var repeat = staffAccounts.openExistingFromHeadquarters(store, employee.userId(), "sales", team, 99);
        assertThat(repeat.postId()).isEqualTo(employee.postId());
        assertThat(repeat.initialPassword()).isNull();
        assertThat(repeat.reusedUser()).isTrue();
        assertThat(staffAccounts.loginNamesInOrg(store)).containsEntry(employee.userId(), employee.loginName());
        var fromBoss = staffAccounts.open(store, employee.userId(), employee.name(), employee.mobile(), "sales", team,
                boss.adminUserId(), boss.postId());
        assertThat(fromBoss.accountId()).isEqualTo(employee.accountId());
        assertThat(fromBoss.initialPassword()).isNull();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_franchise_account WHERE tenant_id=? AND org_id=? AND user_id=?",
                Long.class, tenant, store, employee.userId())).isEqualTo(1);

        jdbc.update("UPDATE pf_franchise_account SET user_id=? WHERE account_id=?", employee.userId(), boss.accountId());
        var afterHandover = staffAccounts.openFromHeadquarters(store, "甲进", "13900101200", "sales", team, 99);
        assertThat(afterHandover.accountId()).isEqualTo(employee.accountId());
        assertThat(afterHandover.loginName()).isEqualTo(employee.loginName());
        assertThat(afterHandover.initialPassword()).isNull();
    }

    @Test
    void headquartersRejectsOtherTenantInactiveStoreNonStoreAndOutOfScopeTeamBeforeOpening() {
        long tenant = TenantContextHolder.getRequiredTenantId();
        long store = open("总部范围测试", "13800101201").orgId();
        addDepartment(store, tenant + 1, "其他租户门店");
        String mobile = "13900101201";

        assertThatThrownBy(() -> staffAccounts.headquartersMemberOptions(store)).hasMessageContaining("门店");
        assertThatThrownBy(() -> staffAccounts.openFromHeadquarters(store, "测试", mobile, "sales", null, 99))
                .hasMessageContaining("门店");

        jdbc.update("UPDATE system_dept SET tenant_id=?,status=1 WHERE id=?", tenant, store);
        assertThatThrownBy(() -> staffAccounts.openFromHeadquarters(store, "测试", mobile, "sales", null, 99))
                .hasMessageContaining("门店");
        jdbc.update("UPDATE system_dept SET status=0 WHERE id=?", store);
        jdbc.update("INSERT INTO pf_org_type(code,domain,name) VALUES('headquarters','test','总部') ON CONFLICT DO NOTHING");
        long headquarters = orgs.createOrg("headquarters", "总部组织", null);
        addDepartment(headquarters, tenant, "总部组织");
        long foreignTeam = orgs.createTeam(headquarters, null, "总部团队", "sales");
        addDepartment(foreignTeam, tenant, "总部团队");

        assertThatThrownBy(() -> staffAccounts.openFromHeadquarters(headquarters, "测试", mobile, "sales", null, 99))
                .hasMessageContaining("门店");
        assertThatThrownBy(() -> staffAccounts.openFromHeadquarters(store, "测试", mobile, "sales", foreignTeam, 99))
                .hasMessageContaining("团队");
        assertThatThrownBy(() -> staffAccounts.openFromHeadquarters(store, "测试", mobile, "boss", null, 99))
                .hasMessageContaining("员工岗位");
        assertThatThrownBy(() -> staffAccounts.openFromHeadquarters(store, "测试", mobile, "unknown", null, 99))
                .hasMessageContaining("岗位");
        assertThat(directory.userIdByMobile(mobile)).isNull();

        long admin = directory.createUser("平台管理员", mobile, headquarters);
        directory.roleIdsByCode.put("super_admin", 504L);
        directory.replaceUserRoles(admin, java.util.Set.of(504L));
        assertThatThrownBy(() -> staffAccounts.openFromHeadquarters(store, "平台管理员", mobile, "sales", null, 99))
                .hasMessageContaining("平台管理员");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_staff_post WHERE user_id=?", Long.class, admin))
                .isZero();
    }

    private void addDepartment(long department, long tenant, String name) {
        jdbc.update("INSERT INTO system_dept(id,name,tenant_id) VALUES(?,?,?)", department, name, tenant);
    }

    @Test
    void undoRejectsNonemptyAccountDataAndKeepsUserMappings() throws Exception {
        var boss = open("陈二", "13800100013");
        String undo = new org.springframework.core.io.ClassPathResource("db/migration-undo/pf/V20261115.710__undo_pf_franchise_account.sql")
                .getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        assertThatThrownBy(() -> jdbc.execute(undo)).hasMessageContaining("加盟商账号表非空");
        assertThat(jdbc.queryForObject("SELECT user_id FROM pf_franchise_account WHERE account_id=?", Long.class, boss.accountId()))
                .isEqualTo(boss.adminUserId());
    }
}
