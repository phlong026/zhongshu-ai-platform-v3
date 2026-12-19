package cn.iocoder.yudao.module.franchise.finance.todo;

import cn.iocoder.yudao.module.franchise.finance.dal.FinAbnormalFundDO;
import cn.iocoder.yudao.module.franchise.finance.dal.FinAbnormalFundMapper;
import cn.iocoder.yudao.module.franchise.finance.dal.FinBankFlowMapper;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoProvider;
import cn.iocoder.yudao.module.franchise.finance.FinPermissions;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * 财务域待办投影（实时查询，状态变化即消失）：跨端到账待确认 + 异常资金待关联（M08-T08 批次#34），
 * 仅 finance 系岗位可见。key 前缀 fr-fin:（与 franchise 域既有待办区分）；无推送派送，纯实时计算。
 */
@Component
public class FinanceTodoProvider implements TodoProvider {

    public static final String DOMAIN = "fr-fin";
    private static final String FLOWS_PAGE = "/pages/admin/finance-desk/index?view=flows";
    /** 旧端仍能打开台账；支持精确原单的小程序按同一 key 打开新版页。 */
    private static final String ABNORMAL_PAGE = "/pages/admin/finance-desk/index?view=flows&tab=ledger&abnormalId=";

    private final FinBankFlowMapper flowMapper;
    private final FinAbnormalFundMapper abnormalFundMapper;
    private final SystemDirectory permissions;

    public FinanceTodoProvider(FinBankFlowMapper flowMapper,FinAbnormalFundMapper abnormalFundMapper,SystemDirectory permissions) {
        this.flowMapper=flowMapper;
        this.abnormalFundMapper=abnormalFundMapper;
        this.permissions=permissions;
    }

    @Override
    public String domain() {
        return DOMAIN;
    }

    @Override
    public List<TodoItem> list(PostSnapshot post) {
        // 到账待确认 + 异常资金待关联：仅 finance/finance-lead
        if (!FranchiseRoles.FINANCE.equals(post.roleCode()) && !FranchiseRoles.FINANCE_LEAD.equals(post.roleCode())) {
            return List.of();
        }
        List<TodoItem> todos = new ArrayList<>();
        String tab = "headquarters".equals(post.orgType()) ? "ledger" : "receivables";
        for (var flow : flowMapper.selectPendingTodos(post.orgId())) {
            String ref = flow.bankRef().strip();
            String suffix = ref.length() > 4 ? " · 尾号 " + ref.substring(ref.length() - 4) : "";
            todos.add(new TodoItem(DOMAIN, DOMAIN + ":bank-confirm:" + flow.id(),
                    (flow.hasCandidate() ? "匹配银行流水" : "核对银行流水来源") + suffix,
                    flow.hasCandidate() ? "待匹配" : "待核对来源", flow.amountCents(), true, null,
                    FLOWS_PAGE + "&tab=" + tab + "&bankFlowId=" + flow.id(), flow.createTime()));
        }
        // Viewing the original and picking its real cash document are both required to process it.
        if (!permissions.roleHasPermission(post.roleCode(),FinPermissions.QUERY)
                || !permissions.roleHasPermission(post.roleCode(),FinPermissions.REGISTER)) return todos;
        // M08-T08：已核待关联的异常资金逐条投影（关联/作废后即消失）；待归月日期待核子集包含其中
        for (FinAbnormalFundDO fund : abnormalFundMapper.pendingOriginals(
                post.orgId(), cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder.getTenantId())) {
            String title = "异常资金待关联 · " + fund.getFundDirection()
                    + (fund.getCounterparty() == null ? "" : " · " + fund.getCounterparty())
                    + (fund.getBusinessDate() == null ? " · 日期待核" : "");
            todos.add(new TodoItem(DOMAIN, DOMAIN + ":abnormal-link:" + fund.getId(), title, "待关联",
                    fund.getAmountCents(), true, null, ABNORMAL_PAGE + fund.getId(), fund.getCreateTime()));
        }
        return todos;
    }
}
