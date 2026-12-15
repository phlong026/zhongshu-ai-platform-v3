package cn.iocoder.yudao.module.franchise.finance.todo;

import cn.iocoder.yudao.module.franchise.finance.FinPermissions;
import cn.iocoder.yudao.module.franchise.finance.MaterialReturnResolutionSql;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Set;

@Component
public class MaterialReturnTodoProvider implements TodoProvider {
    private final JdbcTemplate jdbc;
    private final SystemDirectory permissions;

    public MaterialReturnTodoProvider(JdbcTemplate jdbc, SystemDirectory permissions) {
        this.jdbc = jdbc;
        this.permissions = permissions;
    }

    @Override public String domain() { return "fr-fin-material-return"; }

    @Override
    public List<TodoItem> list(PostSnapshot post) {
        if (!"store".equals(post.orgType()) || !Set.of("finance","finance-lead").contains(post.roleCode())
                || !permissions.roleHasPermission(post.roleCode(),FinPermissions.QUERY)
                || !permissions.roleHasPermission(post.roleCode(),FinPermissions.REGISTER)) return List.of();
        return jdbc.query("""
            SELECT v.id,m.name AS material_name,p.name AS project_name,v.create_time
            """ + MaterialReturnResolutionSql.SOURCE + """
            WHERE v.company_id=? AND v.kind='RETURN' AND v.settlement_status='PENDING_SETTLE'
              AND
            """ + MaterialReturnResolutionSql.ELIGIBLE + " AND " + MaterialReturnResolutionSql.PENDING,
                (row, i) -> {
                    String id = Long.toString(row.getLong("id"));
                    return new TodoItem(domain(), domain() + ":" + id,
                            "核实退料结算 · " + row.getString("material_name") + " · " + row.getString("project_name"),
                            "退料待结算",null,true,null,
                            "/pages/admin/purchases/return-settlement/index?movementId=" + id,
                            row.getObject("create_time",OffsetDateTime.class));
                },post.orgId());
    }
}
