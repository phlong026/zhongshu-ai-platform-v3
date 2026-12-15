package cn.iocoder.yudao.module.franchise.finance.todo;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/** Show procurement review tasks only while their authoritative source remains actionable. */
@Component
public class MaterialProcurementTodoProvider implements TodoProvider {
    private static final Set<String> FINANCE_ROLES = Set.of("finance", "finance-lead");
    private final JdbcTemplate jdbc;
    private final SystemDirectory permissions;

    public MaterialProcurementTodoProvider(JdbcTemplate jdbc, SystemDirectory permissions) {
        this.jdbc = jdbc;
        this.permissions = permissions;
    }

    @Override public String domain() {
        return "fr-fin-material";
    }

    @Override
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public List<TodoItem> list(PostSnapshot post) {
        if (!"store".equals(post.orgType()) || !FINANCE_ROLES.contains(post.roleCode())) return List.of();
        var todos = new ArrayList<TodoItem>();

        if (has(post, "franchise:engineering:query") && has(post, "franchise:engineering:terms")) {
            todos.addAll(jdbc.query(MaterialProcurementTodoSql.TERMS, (row, index) -> {
                long supply = row.getLong("supply_id");
                boolean newTerms = row.getObject("payable_id") == null;
                String status = newTerms ? "待确认采购金额" : "待重新确认采购金额";
                String title = (newTerms ? "确认" : "复核") + row.getString("material_name")
                        + (newTerms ? "采购金额" : "采购新金额") + " · " + row.getString("project_name");
                String path = "/pages/build/record/index?view=material&id=" + row.getLong("project_id")
                        + "&planId=" + row.getLong("material_plan_id") + "&homeSupply=" + supply
                        + "&materialId=" + row.getLong("material_id");
                return new TodoItem(domain(), domain() + ":terms:" + supply,
                        title,
                        status, null, true, null, path, row.getObject("since", OffsetDateTime.class));
            }, post.orgId()));
        }

        if (has(post, "franchise:fin:query") && has(post, "franchise:fin:register")) {
            todos.addAll(jdbc.query(MaterialProcurementTodoSql.CANCELLATIONS, (row, index) -> {
                long payable = row.getLong("payable_id");
                String review = row.getString("review_id");
                String path = "/pages/admin/finance-desk/index?view=flows&tab=payables&homePayable=" + payable
                        + "&projectId=" + row.getLong("project_id") + "&materialReviewId=" + review;
                return new TodoItem(domain(), domain() + ":cancel:" + payable + ":" + review,
                        "核实已取消采购的应付 · " + row.getString("project_name") + " · " + row.getString("recipient"),
                        "材料已取消，原应付待核实", null, true, null, path,
                        row.getObject("since", OffsetDateTime.class));
            }, post.orgId()));
        }
        return List.copyOf(todos);
    }

    private boolean has(PostSnapshot post, String permission) {
        return permissions.roleHasPermission(post.roleCode(), permission);
    }
}
