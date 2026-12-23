package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinCashOverviewController;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinWorkbenchController;
import cn.iocoder.yudao.module.franchise.finance.controller.admin.FinanceController;
import cn.iocoder.yudao.module.franchise.finance.dal.*;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.context.ApplicationContext;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.springframework.test.util.ReflectionTestUtils.setField;

/** 财务页面所需的真实控制器和隔离样本。 */
final class FinanceDeskBenchmark {
    static void run(String script, PostSnapshot post, CurrentPost current, JdbcTemplate jdbc,
                    FinWorkbenchService workbench, ApplicationContext context) throws Exception {
        seed(jdbc, post);
        var finance = new FinanceController();
        setField(finance, "currentPost", current);
        setField(finance, "workbench", workbench);
        setField(finance, "receiptMapper", context.getBean(FinReceiptMapper.class));
        setField(finance, "paymentMapper", context.getBean(FinPaymentMapper.class));
        setField(finance, "payableMapper", context.getBean(FinPayableMapper.class));
        setField(finance, "refundMapper", context.getBean(FinRefundMapper.class));
        setField(finance, "flowMapper", context.getBean(FinBankFlowMapper.class));
        setField(finance, "reconciliationService", context.getAutowireCapableBeanFactory().createBean(FinReconciliationService.class));
        var cash = new FinCashOverviewService(jdbc, context.getBean(FinProjectAccountingAccess.class));
        var mvc = MockMvcBuilders.standaloneSetup(finance, new FinWorkbenchController(workbench, current),
                new FinCashOverviewController(cash, current)).build();
        cn.iocoder.yudao.module.franchise.test.PageReadBenchmark.run(script, mvc, "finance");
    }

    private static void seed(JdbcTemplate jdbc, PostSnapshot post) {
        jdbc.execute("CREATE TABLE IF NOT EXISTS system_users(id bigint primary key,tenant_id bigint,username varchar(64),nickname varchar(64),password varchar(100),mobile varchar(32),status int default 0,deleted int2 default 0)");
        jdbc.execute("ALTER TABLE fr_eng_collection ADD COLUMN IF NOT EXISTS id bigint, ADD COLUMN IF NOT EXISTS stage text, ADD COLUMN IF NOT EXISTS amount_cents bigint");
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_collection_term(company_id bigint,project_id bigint,stage text)");
        long base = IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,registrar_user_id,received_date,category)
            SELECT ?::bigint+n,?,'manual','营业收款',10000,?,CURRENT_DATE-(n%365),'其他收款' FROM generate_series(1,1000) n
            """,base,post.orgId(),post.userId());
        jdbc.update("""
            INSERT INTO fr_fin_payable(id,company_id,stage,total_cents,recipient,status)
            SELECT ?::bigint+n,?,'运费'||n,10000,'供应商',CASE WHEN n<=500 THEN '已结清' ELSE '进行中' END
            FROM generate_series(1,504) n
            """,base,post.orgId());
        jdbc.update("""
            INSERT INTO fr_fin_payment(id,company_id,payable_id,amount_cents,operator_user_id,pay_date)
            SELECT id,company_id,id,CASE WHEN status='已结清' THEN 10000 ELSE 3000 END,?,CURRENT_DATE
            FROM fr_fin_payable WHERE company_id=?
            """,post.userId(),post.orgId());
        jdbc.update("""
            INSERT INTO fr_fin_refund(id,company_id,receipt_id,amount_cents,status,reason,operator_user_id,date)
            SELECT id,company_id,id,1000,'已核实','客户退回',?,CURRENT_DATE
            FROM fr_fin_receipt WHERE company_id=? ORDER BY id LIMIT 100
            """,post.userId(),post.orgId());
        // 批量灌入后固定统计信息，避免自动分析恰好落在某轮采样中。
        jdbc.execute("ANALYZE fr_fin_receipt,fr_fin_payment,fr_fin_refund,fr_fin_payable");
    }
}
