package cn.iocoder.yudao.module.platform.operations;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.pojo.PageResult;
import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.crm.CustomerService;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.platform.command.CommandLog;
import cn.iocoder.yudao.module.platform.command.dal.CommandEventDO;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.util.Map;

@Service
public class OrganizationCustomers {

    private static final String ACTION = "headquarters-customer-profile";
    private static final String COLUMNS = "id, name, phone, wechat, summary, status, revision";
    private static final String STORE = """
            SELECT d.status = 0 AND o.status = 'ACTIVE'
            FROM pf_org_unit o JOIN system_dept d ON d.id = o.dept_id
            WHERE o.dept_id = ? AND o.org_id = o.dept_id AND o.kind = 'ORG' AND o.org_type = 'store'
              AND d.tenant_id = ? AND d.deleted = 0
            """;
    private static final String SEARCH = """
            FROM fr_customer WHERE company_id = ?
              AND concat_ws(' ',name,phone,wechat) ILIKE ? ESCAPE '!'
            """;
    private static final RowMapper<Row> ROW = (rs, row) -> new Row(rs.getString("id"),
            rs.getString("name"), rs.getString("phone"), rs.getString("wechat"), rs.getString("summary"),
            rs.getString("status"), rs.getLong("revision"));
    private static final Map<String, String> REASONS = Map.of(
            "PROFILE_CORRECTION", "资料更正",
            "CUSTOMER_REQUEST", "客户申请");

    public record Row(String id, String name, String phone, String wechat, String summary, String status, long revision) { }

    public record Update(String name, String wechat, String summary, Long revision, String requestKey, String reason) { }

    private final JdbcTemplate jdbc;
    private final OperationsGuard guard;
    private final OperationsAudit audit;
    private final CommandLog commandLog;

    public OrganizationCustomers(JdbcTemplate jdbc, OperationsGuard guard, OperationsAudit audit, CommandLog commandLog) {
        this.jdbc = jdbc;
        this.guard = guard;
        this.audit = audit;
        this.commandLog = commandLog;
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public PageResult<Row> page(long orgId, String keyword, int pageNo, int pageSize) {
        var actor = guard.require();
        requireStore(actor, orgId, false);
        if (pageNo < 1 || pageNo > 100_000 || pageSize < 1 || pageSize > 100) {
            throw new ServiceException(400, "分页参数无效");
        }
        String term = text(keyword, 100, "搜索内容");
        String pattern = term == null ? "%" : "%" + term.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%";
        Long total = jdbc.queryForObject("SELECT count(*) " + SEARCH, Long.class, orgId, pattern);
        var rows = jdbc.query("SELECT " + COLUMNS + " " + SEARCH + " ORDER BY id DESC LIMIT ? OFFSET ?",
                ROW, orgId, pattern, pageSize, (pageNo - 1) * pageSize);
        return new PageResult<>(rows, total);
    }

    @Transactional(rollbackFor = Exception.class)
    public Row update(long orgId, long customerId, Update input) {
        var actor = guard.require();
        requireStore(actor, orgId, true);
        if (input == null || input.revision() == null || input.revision() < 1 || input.revision() == Long.MAX_VALUE) {
            throw new ServiceException(400, "客户资料版本无效");
        }
        String name = text(input.name(), 64, "客户姓名");
        if (name == null) throw new ServiceException(400, "请填写客户姓名");
        String wechat = text(input.wechat(), 64, "微信号");
        String summary = text(input.summary(), 500, "资料摘要");
        OperationsGuard.text(input.requestKey(), 100, "请求编号");
        String reason = input.reason() == null ? null : REASONS.get(input.reason());
        if (reason == null) throw new ServiceException(400, "请选择更正原因");

        // Audit rows contain the reason label and revision metadata. Request values only contribute to the fingerprint.
        record Change(long customerId, long revision, String name, String wechat, String summary, String reason) { }
        String key = "customer-profile:" + audit.hash(input.requestKey().trim());
        String fingerprint = audit.hash(new Change(customerId, input.revision(), name, wechat, summary, reason));
        boolean replay = audit.replay(actor, orgId, ACTION, key, fingerprint);
        Row before = find(orgId, customerId);
        if (replay) return before;

        var changed = jdbc.query("""
                UPDATE fr_customer SET name = ?, wechat = ?, summary = ?, revision = revision + 1, update_time = now()
                WHERE company_id = ? AND id = ? AND revision = ?
                RETURNING
                """ + " " + COLUMNS, ROW, name, wechat, summary, orgId, customerId, input.revision());
        if (changed.isEmpty()) throw new ServiceException(409, "客户资料已更新，请刷新后重试");
        Row after = changed.get(0);
        var metadata = Map.of("customerId", after.id(), "revision", after.revision());
        // Preserve the CRM aggregate's revision history with the actual headquarters actor.
        commandLog.append(new CommandEventDO().setDomain(FranchiseRoles.DOMAIN).setAggregateType(CustomerService.AGGREGATE)
                .setAggregateId(customerId).setRevision(after.revision()).setCommand(ACTION).setOrgId(orgId)
                .setActorUserId(actor.userId()).setActorRoleCode("super_admin").setPayload(JsonUtils.toJsonString(metadata)));
        audit.append(actor, orgId, ACTION, key, fingerprint, reason,
                Map.of("customerId", before.id(), "revision", before.revision()), metadata);
        return after;
    }

    private void requireStore(OperationsGuard.Actor actor, long orgId, boolean writable) {
        // CRM rows store company_id. Lock the owning tenant's store through the write transaction.
        var stores = jdbc.queryForList(STORE + (writable ? "FOR SHARE OF o,d" : ""), Boolean.class, orgId, actor.tenantId());
        if (stores.isEmpty()) throw new ServiceException(404, "加盟商不存在");
        if (writable && !Boolean.TRUE.equals(stores.get(0))) {
            throw new ServiceException(409, "已停用的加盟商不能修改客户资料");
        }
    }

    private Row find(long orgId, long customerId) {
        var rows = jdbc.query("SELECT " + COLUMNS + " FROM fr_customer WHERE company_id = ? AND id = ?",
                ROW, orgId, customerId);
        if (rows.isEmpty()) throw new ServiceException(404, "客户资料不存在");
        return rows.get(0);
    }

    private static String text(String input, int max, String label) {
        if (input == null) return null;
        String value = input.strip();
        if (value.length() > max || input.indexOf(0) >= 0) {
            throw new ServiceException(400, "请正确填写" + label);
        }
        return value.isEmpty() ? null : value;
    }
}
