package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.platform.authz.OrgScopeCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * 财务十一表组织过滤注册（SQL 层追加 company_id = 当前组织；sales/crm 同惯例）。
 *
 * <p>审计出处：全栈审计 raw/02 C8（BE-T13）——财务资金表此前仅靠各 Service 自觉传 post 校验，
 * 无 DB 级强制；本注册收紧为 SQL 层 fail-closed（无工作身份恒假）。
 *
 * <p>口径说明：
 * <ul>
 * <li>{@code fr_fin_payable} 双列（company_id + design_org_id）：设计费应付由委托门店归属、
 *     总部设计行政按 design_org_id 可见，与 commission 域 {@code fr_commission} 惯例一致。</li>
 * <li>设计核收实收行（fr_fin_receipt source_type='design'）company_id 落总部设计组织，
 *     即总部设计岗位自身的 orgId，单 company_id 列即可覆盖。</li>
 * <li>唯一合法跨组织 mapper 读：设计核收校验原付款（门店付款、总部核收，FinReceiptService.register），
 *     已在该处用 DataPermissionUtils.executeIgnore 显式豁免并注释；来源真伪由
 *     {@code origin.getCompanyId()==fee.companyId()} 显式校验兜底。</li>
 * <li>未注册 2 张无 company_id 列的子表：fr_fin_receipt_revision（收款修订留痕，仅经父单
 *     receipt_id 读取）、fr_fin_match_attempt（到账匹配失败留痕，仅写入）。</li>
 * <li>残余风险：本域工作台/账本/薪酬/项目核算走 JdbcTemplate（不受 MyBatis 拦截器影响），
 *     仍依赖服务层校验（FinProjectAccountingService「调用方必须先验证公司范围」口径不变）。</li>
 * </ul>
 */
@Configuration
public class FinanceOrgScope {

    @Bean
    public OrgScopeCustomizer financeOrgScopeCustomizer() {
        return rule -> {
            rule.register("fr_fin_receipt", "company_id");
            rule.register("fr_fin_payable", "company_id", "design_org_id");
            rule.register("fr_fin_payment", "company_id");
            rule.register("fr_fin_refund", "company_id");
            rule.register("fr_fin_txn_no", "company_id");
            rule.register("fr_fin_bank_flow", "company_id");
            rule.register("fr_fin_bank_confirm", "company_id");
            rule.register("fr_fin_file", "company_id");
            rule.register("fr_fin_abnormal_fund", "company_id");
            // 以下四表当前仅 JdbcTemplate 访问（无 mapper，不受拦截器影响）；注册为未来 mapper 化预留 SQL 层强制。
            rule.register("fr_fin_book", "company_id");
            rule.register("fr_fin_project_accounting", "company_id");
            rule.register("fr_fin_payroll_rule", "company_id");
            rule.register("fr_fin_payroll_record", "company_id");
        };
    }
}
