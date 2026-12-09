package cn.iocoder.yudao.module.franchise.org;

import cn.iocoder.yudao.module.platform.org.PostSnapshot;

import java.util.Arrays;
import java.util.List;
import java.util.Objects;

/** Additional read-only fields a company can grant to a project's current manager. */
public enum ProjectLedgerVisibility {
    EXPENSES("expenses", 1), PAYMENTS("payments", 2), COST("cost", 4), PROFIT("profit", 8);

    private final String section;
    private final int bit;

    ProjectLedgerVisibility(String section, int bit) {
        this.section = section;
        this.bit = bit;
    }

    public boolean contains(int mask) {
        return (mask & bit) != 0;
    }

    public static List<String> sections(int mask) {
        return Arrays.stream(values()).filter(section -> section.contains(mask)).map(section -> section.section).toList();
    }

    public static int mask(List<String> sections) {
        int mask = 0;
        for (String section : sections) {
            var permission = Arrays.stream(values()).filter(value -> value.section.equals(section)).findFirst()
                    .orElseThrow(() -> new IllegalArgumentException("未知的项目账本查看范围"));
            mask |= permission.bit;
        }
        return mask;
    }

    public static boolean isCurrentManager(PostSnapshot post, Long manager) {
        return "store".equals(post.orgType()) && Objects.equals(manager, post.userId())
                && (FranchiseRoles.PROJECT_MANAGER.equals(post.roleCode()) || FranchiseRoles.ENGINEER.equals(post.roleCode()));
    }

    public static boolean isStoreFinance(PostSnapshot post) {
        return "store".equals(post.orgType())
                && (FranchiseRoles.FINANCE.equals(post.roleCode()) || FranchiseRoles.FINANCE_LEAD.equals(post.roleCode()));
    }
}
