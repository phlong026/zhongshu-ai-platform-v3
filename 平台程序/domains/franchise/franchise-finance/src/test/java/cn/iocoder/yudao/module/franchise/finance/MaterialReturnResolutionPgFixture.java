package cn.iocoder.yudao.module.franchise.finance;

import cn.iocoder.yudao.module.franchise.finance.todo.MaterialReturnTodoProvider;
import cn.iocoder.yudao.module.franchise.finance.todo.WorkbenchTodoProvider;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import com.baomidou.mybatisplus.core.toolkit.IdWorker;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

final class MaterialReturnResolutionPgFixture {
    private final JdbcTemplate jdbc;
    private final PostSnapshot finance;
    private final long org,project,material,supply,payable,payment,refund,movement;
    private final MaterialReturnResolutionService service;
    private final MaterialReturnTodoProvider todos;
    private final PurchaseCheckService purchases;
    private final FinPaymentService payments;
    private final SystemDirectory permissions;

    MaterialReturnResolutionPgFixture(JdbcTemplate jdbc,PostSnapshot finance,FranchiseCommands commands,FinPaymentService payments) {
        this.jdbc=jdbc;
        this.finance=finance;
        this.payments=payments;
        this.org=finance.orgId();
        project=IdWorker.getId();material=IdWorker.getId();supply=IdWorker.getId();payable=IdWorker.getId();
        payment=IdWorker.getId();refund=IdWorker.getId();movement=IdWorker.getId();
        var access=mock(FinProjectAccountingAccess.class);
        permissions=mock(SystemDirectory.class);
        when(permissions.roleHasPermission(finance.roleCode(),FinPermissions.QUERY)).thenReturn(true);
        canRegister(true);
        service=new MaterialReturnResolutionService(jdbc,access,commands,permissions);
        todos=new MaterialReturnTodoProvider(jdbc,permissions);
        purchases=new PurchaseCheckService(jdbc,access,commands,payments);

        jdbc.execute("CREATE TEMP TABLE fr_eng_project(id bigint PRIMARY KEY,company_id bigint,name text,manager_user_id bigint,ledger_viewer_user_id bigint,ledger_visibility bigint DEFAULT 0)");
        jdbc.execute("""
            CREATE TEMP TABLE fr_eng_material(id bigint PRIMARY KEY,company_id bigint,project_id bigint,material_plan_id bigint,
                name text,spec text,unit text,quantity numeric,status text)
            """);
        jdbc.execute("""
            CREATE TEMP TABLE fr_eng_supply(id bigint PRIMARY KEY,company_id bigint,project_id bigint,material_id bigint,
                payable_id bigint,supplier text,status text,payer text,quantity numeric,basis text,terms_user_id bigint,
                unit_price_cents bigint,freight_cents bigint,terms_at timestamptz DEFAULT now())
            """);
        jdbc.execute("""
            CREATE TEMP TABLE fr_eng_material_movement(id bigint PRIMARY KEY,company_id bigint,project_id bigint,material_id bigint,
                kind text,quantity numeric,settlement_status text,create_time timestamptz DEFAULT now())
            """);
        jdbc.execute("""
            CREATE TEMP TABLE fr_eng_supply_receipt(id bigint PRIMARY KEY,company_id bigint,project_id bigint,supply_id bigint,
                actual_quantity numeric, quality text, quality_resolution jsonb)
            """);
        // 池化连接上已有的查询可能仍指向同名常规表，建好临时表后重新解析。
        jdbc.execute("DISCARD PLANS");
        jdbc.update("INSERT INTO fr_eng_project VALUES (?,?,'南山项目')",project,org);
        jdbc.update("INSERT INTO fr_eng_material VALUES (?,?,?,99,'水泥','','袋',100,'SUBMITTED')",material,org,project);
        jdbc.update("""
            INSERT INTO fr_eng_supply VALUES (?,?,?,?,?,'供应商','READY_FINANCE','STORE',100,'原单',2,10000,0)
            """,supply,org,project,material,payable);
        jdbc.update("INSERT INTO fr_eng_supply_receipt VALUES (77,?,?,?,100,'OK',null)",org,project,supply);
        // Midnight in Shanghai is still yesterday in UTC. Use the original's business
        // date for its terms, just as the financial posting does, regardless of DB timezone.
        var originalDay=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE);
        jdbc.update("""
            INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient,create_time)
            VALUES (?,?,?,'engineering',800000,'供应商',?)
            """,payable,org,project,originalDay.atStartOfDay(BusinessDateGuard.BUSINESS_ZONE).toOffsetDateTime());
        jdbc.update("""
            INSERT INTO fr_fin_payable_terms(company_id,payable_id,version,effective_date,total_cents,kind)
            VALUES(?,?,0,?,1000000,'ORIGINAL'),(?,?,1,?,800000,'ADJUST')
            """,org,payable,originalDay,org,payable,originalDay);
    }

    void paidReturnClosesReopensAndNeverReusesEvidence() {
        addReturn(movement);
        jdbc.update("""
            INSERT INTO fr_fin_payment(id,payable_id,project_id,company_id,amount_cents,operator_user_id)
            VALUES (?,?,?,?,1000000,?)
            """,payment,payable,project,org,finance.userId());
        verifiedRefund(refund,null);
        assertThat(todoKeys()).containsExactly("fr-fin-material-return:"+movement);
        assertThat(purchaseResult()).isEqualTo("退料待核");
        var reader=new MaterialReturnSettlementStatusReader(jdbc);
        assertThat(reader.effectiveSettlements(finance,project)).isEmpty();
        var open=service.detail(finance,movement);
        assertThat(open.state()).isEqualTo("PENDING_SETTLE");
        assertThat(open.canConfirmNone()).isFalse();
        assertThat(open.refundOptions()).extracting(MaterialReturnResolutionService.RefundOption::refundId)
                .containsExactly(Long.toString(refund));
        assertThat(service.forSupply(finance,supply,1).items()).extracting(MaterialReturnResolutionService.Summary::movementId)
                .containsExactly(Long.toString(movement));
        assertThatThrownBy(()->service.confirm(finance,movement,"not-entire",
                new MaterialReturnResolutionService.Confirmation(open.snapshot(),0L,"REFUND",refund,false,"仅收到一部分")))
                .hasMessageContaining("有证据");
        assertThatThrownBy(()->service.confirm(finance,movement,"foreign-refund",
                new MaterialReturnResolutionService.Confirmation(open.snapshot(),0L,"REFUND",refund+1,true,"不是同一退款")))
                .hasMessageContaining("同一原付款");
        var confirm=new MaterialReturnResolutionService.Confirmation(open.snapshot(),0L,"REFUND",refund,true,"同原付款，实际已退");
        var ack=service.confirm(finance,movement,"return-cash",confirm);
        assertThat(service.confirm(finance,movement,"return-cash",confirm)).isEqualTo(ack);
        assertThat(service.detail(finance,movement).state()).isEqualTo("SETTLED");
        assertThat(todoKeys()).isEmpty();
        assertThat(purchaseResult()).isEqualTo("账实相符");
        assertThat(reader.effectiveSettlements(finance,project)).containsExactly(movement);
        assertThat(reader.effectiveSettlements(finance,project+1)).isEmpty();
        assertThat(jdbc.queryForObject("SELECT settlement_status FROM fr_eng_material_movement WHERE id=?",String.class,movement))
                .isEqualTo("PENDING_SETTLE");
        assertThat(cashCount()).containsExactly(1L,1L);

        long second=IdWorker.getId();
        addReturn(second);
        var again=service.detail(finance,second);
        assertThat(again.refundOptions()).isEmpty();
        assertThatThrownBy(()->service.confirm(finance,second,"attempt-reuse",
                new MaterialReturnResolutionService.Confirmation(again.snapshot(),0L,"REFUND",refund,true,"重复凭据")))
                .hasMessageContaining("同一原付款");
        assertThat(todoKeys()).containsExactly("fr-fin-material-return:"+second);

        long replacement=IdWorker.getId();
        jdbc.update("UPDATE fr_fin_refund SET status='已作废',voided_at=now(),void_reason='退款号码更正' WHERE id=?",refund);
        verifiedRefund(replacement,refund);
        jdbc.update("UPDATE fr_fin_refund SET replaced_by_id=? WHERE id=?",replacement,refund);
        assertThat(todoKeys()).containsExactlyInAnyOrder("fr-fin-material-return:"+second,"fr-fin-material-return:"+movement);
        var reopened=service.detail(finance,movement);
        assertThat(reopened.state()).isEqualTo("PENDING_SETTLE");
        assertThat(reader.effectiveSettlements(finance,project)).isEmpty();
        service.confirm(finance,movement,"replacement-return",new MaterialReturnResolutionService.Confirmation(
                reopened.snapshot(),1L,"REFUND",replacement,true,"原退款已作废，已核实更正退款"));
        assertThat(service.detail(finance,movement).state()).isEqualTo("SETTLED");
        assertThat(todoKeys()).containsExactly("fr-fin-material-return:"+second);
        assertThat(cashCount()).containsExactly(1L,2L);
        assertThat(reader.effectiveSettlements(finance,project)).containsExactly(movement);
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_fin_payable WHERE id=?",Long.class,payable)).isEqualTo(800000L);
    }

    void partiallyPaidReturnOffsetsOnlyTheRemainder() {
        addReturn(movement);
        jdbc.update("INSERT INTO fr_fin_payment(id,payable_id,project_id,company_id,amount_cents,operator_user_id) VALUES (?,?,?,?,600000,?)",
                payment,payable,project,org,finance.userId());
        var open=service.detail(finance,movement);
        assertThat(open.payableCents()).isEqualTo(800000L);
        assertThat(open.paidCents()).isEqualTo(600000L);
        assertThat(open.reductionCents()).isEqualTo(200000L);
        assertThat(open.canConfirmAdjustment()).isTrue();
        assertThat(open.canConfirmNone()).isFalse();
        assertThat(open.refundOptions()).isEmpty();
        assertThat(todoKeys()).containsExactly("fr-fin-material-return:"+movement);
        assertThat(ordinary()).noneMatch(t->t.key().equals(ordinaryKey(payable)));
        var cmd=new MaterialReturnResolutionService.Confirmation(open.snapshot(),0L,"ADJUSTMENT",null,true,"退料20袋已冲抵未付余款");
        var ack=service.confirm(finance,movement,"partial-return",cmd);
        assertThat(service.confirm(finance,movement,"partial-return",cmd)).isEqualTo(ack);
        assertThat(cashCount()).containsExactly(1L,0L);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payable_terms WHERE payable_id=?",Long.class,payable)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_material_return_resolution WHERE movement_id=?",Long.class,movement)).isEqualTo(1);
        assertThat(todoKeys()).isEmpty();
        assertThat(ordinary()).singleElement().satisfies(t->{
            assertThat(t.key()).isEqualTo(ordinaryKey(payable));
            assertThat(t.amountCents()).isEqualTo(200000L);
        });
        var reader=new MaterialReturnSettlementStatusReader(jdbc);
        assertThat(reader.effectiveSettlements(finance,project)).containsExactly(movement);
        var cost=new MaterialBudgetCostReader(jdbc).read(finance,project).get(0);
        assertThat(cost.grossCents()).isEqualTo("1000000");
        assertThat(cost.reductionCents()).isEqualTo("200000");
        assertThat(cost.actualCents()).isEqualTo("800000");
        long second=IdWorker.getId();
        addReturn(second);
        assertThat(service.detail(finance,second).canConfirmAdjustment()).isFalse();
        jdbc.update("UPDATE fr_fin_payable_terms SET total_cents=810000 WHERE company_id=? AND payable_id=? AND version=1",org,payable);
        assertThat(service.detail(finance,movement).state()).isEqualTo("PENDING_SETTLE");
        assertThat(reader.effectiveSettlements(finance,project)).isEmpty();
        assertThat(ordinary()).noneMatch(t->t.key().equals(ordinaryKey(payable)));
        assertThat(cashCount()).containsExactly(1L,0L);
    }

    void postedOriginalCorrectionReopensTheReturn(FinWorkbenchService workbench,PostSnapshot lead,long voucher) {
        addReturn(movement);
        jdbc.update("INSERT INTO fr_fin_payment(id,payable_id,project_id,company_id,amount_cents,operator_user_id) VALUES (?,?,?,?,600000,?)",
                payment,payable,project,org,finance.userId());
        var open=service.detail(finance,movement);
        service.confirm(finance,movement,"offset-then-correct",new MaterialReturnResolutionService.Confirmation(
                open.snapshot(),0L,"ADJUSTMENT",null,true,"原采购退料冲未付余额"));
        workbench.adjustPayable(lead,payable,"later-purchase",new FinWorkbenchService.PayableAdjustment(
                820000L,"后续独立采购调整",null,FinWorkbenchService.PayableChange.ADJUST,
                LocalDate.now(BusinessDateGuard.BUSINESS_ZONE),null,1L));
        assertThat(service.detail(finance,movement).state()).isEqualTo("SETTLED");
        workbench.adjustPayable(lead,payable,"restate-original",new FinWorkbenchService.PayableAdjustment(
                950000L,"原账核实金额有误",null,FinWorkbenchService.PayableChange.CORRECT,null,voucher,2L));
        var reopened=service.detail(finance,movement);
        assertThat(reopened.state()).isEqualTo("PENDING_SETTLE");
        assertThat(reopened.canConfirmAdjustment()).isFalse();
        assertThat(todoKeys()).containsExactly("fr-fin-material-return:"+movement);
        assertThat(new MaterialReturnSettlementStatusReader(jdbc).effectiveSettlements(finance,project)).isEmpty();
        assertThat(ordinary()).noneMatch(t->t.key().equals(ordinaryKey(payable)));
        assertThat(cashCount()).containsExactly(1L,0L);
    }

    void partiallyPaidReturnNeedsUnambiguousEvidence() {
        addReturn(movement);
        jdbc.update("INSERT INTO fr_fin_payment(id,payable_id,project_id,company_id,amount_cents,operator_user_id) VALUES (?,?,?,?,900000,?)",
                payment,payable,project,org,finance.userId());
        assertThat(service.detail(finance,movement).canConfirmAdjustment()).isFalse();
        jdbc.update("UPDATE fr_fin_payment SET amount_cents=600000 WHERE id=?",payment);
        jdbc.update("UPDATE fr_eng_material_movement SET quantity=19 WHERE id=?",movement);
        assertThat(service.detail(finance,movement).canConfirmAdjustment()).isFalse();
        jdbc.update("UPDATE fr_eng_material_movement SET quantity=20 WHERE id=?",movement);
        verifiedRefund(refund,null);
        var mixed=service.detail(finance,movement);
        assertThat(mixed.canConfirmAdjustment()).isFalse();
        assertThatThrownBy(()->service.confirm(finance,movement,"mixed",new MaterialReturnResolutionService.Confirmation(
                mixed.snapshot(),0L,"ADJUSTMENT",null,true,"不能拿未分配退款抵余额")))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        jdbc.update("UPDATE fr_fin_refund SET status='已作废',void_reason='核错',voided_at=now() WHERE id=?",refund);
        jdbc.update("UPDATE fr_eng_material SET quantity=80 WHERE id=?",material);
        jdbc.update("UPDATE fr_eng_supply SET quantity=80 WHERE id=?",supply);
        assertThat(service.detail(finance,movement).canConfirmAdjustment()).as("earlier reduction priced only the 80-bag purchase").isFalse();
        jdbc.update("UPDATE fr_eng_material SET quantity=100 WHERE id=?",material);
        jdbc.update("UPDATE fr_eng_supply SET quantity=100 WHERE id=?",supply);
        jdbc.update("UPDATE fr_eng_material_movement SET create_time=now()+interval '1 minute' WHERE id=?",movement);
        assertThat(service.detail(finance,movement).canConfirmAdjustment()).as("term recorded before return").isFalse();
        jdbc.update("UPDATE fr_eng_material_movement SET create_time=now() WHERE id=?",movement);
        addReturn(IdWorker.getId());
        assertThat(service.detail(finance,movement).canConfirmAdjustment()).isFalse();
        assertThat(todoKeys()).hasSize(2);
    }

    void noEffectNeedsTheCurrentExactBalanceAndAnExplicitReason() {
        addReturn(movement);
        assertThat(service.detail(finance,movement).canConfirmNone()).isFalse(); // unaccounted terms reduction
        var adjustment=service.detail(finance,movement);
        assertThat(adjustment.canConfirmAdjustment()).isTrue();
        jdbc.update("DELETE FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=? AND version=1",org,payable);
        jdbc.update("UPDATE fr_fin_payable SET total_cents=1000000 WHERE id=?",payable);
        assertThatThrownBy(()->service.confirm(finance,movement,"stale",
                new MaterialReturnResolutionService.Confirmation(adjustment.snapshot(),0L,"NONE",null,true,"不产生新应付")))
                .isInstanceOf(RuntimeException.class);
        var refreshed=service.detail(finance,movement);
        assertThat(refreshed.canConfirmNone()).isTrue();
        canRegister(false);
        var readonly=service.detail(finance,movement);
        assertThat(readonly.state()).isEqualTo("PENDING_SETTLE");
        assertThat(readonly.canConfirmNone()).isFalse();
        assertThat(readonly.canConfirmAdjustment()).isFalse();
        assertThat(readonly.canSupplementPayment()).isFalse();
        assertThat(readonly.supplementRemainingCents()).isNull();
        assertThat(readonly.refundOptions()).isEmpty();
        assertThat(todoKeys()).isEmpty();
        assertThatThrownBy(()->service.confirm(finance,movement,"read-only",
                new MaterialReturnResolutionService.Confirmation(refreshed.snapshot(),0L,"NONE",null,true,"只读不允许确认")))
                .hasMessageContaining("只能查看退料");
        canRegister(true);
        assertThat(ordinary()).noneMatch(t->t.key().equals(ordinaryKey(payable)));
        service.confirm(finance,movement,"unchanged",new MaterialReturnResolutionService.Confirmation(
                refreshed.snapshot(),0L,"NONE",null,true,"按合同不调整应付，供应商已确认"));
        var closed=service.detail(finance,movement);
        assertThat(closed.state()).isEqualTo("SETTLED");
        assertThat(closed.canReopen()).isTrue();
        canRegister(false);
        assertThat(service.detail(finance,movement).canReopen()).isFalse();
        assertThatThrownBy(()->service.reopen(finance,movement,"read-only-reopen",new MaterialReturnResolutionService.Reopen(
                closed.snapshot(),1L,"只读不允许重新核实"))).hasMessageContaining("只能查看退料");
        canRegister(true);
        assertThat(ordinary()).singleElement().satisfies(t->{
            assertThat(t.key()).isEqualTo(ordinaryKey(payable));
            assertThat(t.amountCents()).isEqualTo(1000000L);
        });
        assertThat(todoKeys()).isEmpty();
        service.reopen(finance,movement,"reopen",new MaterialReturnResolutionService.Reopen(
                closed.snapshot(),1L,"收到更新的供应商材料，重新核实"));
        assertThat(todoKeys()).containsExactly("fr-fin-material-return:"+movement);
        assertThat(cashCount()).containsExactly(0L,0L);
        assertThat(ordinary()).noneMatch(t->t.key().equals(ordinaryKey(payable)));
    }

    void ordinaryPaymentIsPausedOnlyForTheUnresolvedOriginal(){
        addReturn(movement);
        jdbc.update("UPDATE fr_fin_payable SET total_cents=1000000 WHERE id=?",payable);
        jdbc.update("DELETE FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=? AND version=1",org,payable);
        jdbc.update("""
            INSERT INTO fr_fin_payment(id,payable_id,project_id,company_id,amount_cents,operator_user_id)
            VALUES (?,?,?,?,1000000,?)
            """,payment,payable,project,org,finance.userId());
        verifiedRefund(refund,null);
        jdbc.update("UPDATE fr_fin_payable SET status='进行中' WHERE id=?",payable);
        long another=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient)
            VALUES (?,?,?,'engineering',40000,'另一原单')
            """,another,org,project);
        assertThat(todoKeys()).containsExactly("fr-fin-material-return:"+movement);
        assertThat(ordinary()).extracting(TodoItem::key).containsExactly(ordinaryKey(another));

        jdbc.update("UPDATE fr_fin_payable SET total_cents=800000 WHERE id=?",payable);
        jdbc.update("""
            INSERT INTO fr_fin_payable_terms(company_id,payable_id,version,effective_date,total_cents,kind)
            SELECT company_id,payable_id,1,effective_date,800000,'ADJUST'
            FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=? AND version=0
            """,org,payable);
        var row=service.detail(finance,movement);
        service.confirm(finance,movement,"refund-paid-not-due",new MaterialReturnResolutionService.Confirmation(
                row.snapshot(),0L,"REFUND",refund,true,"同一退料与原付款，已核实调减和实退"));
        assertThat(todoKeys()).isEmpty();
        assertThat(ordinary()).extracting(TodoItem::key).containsExactly(ordinaryKey(another));
    }

    void pendingTermsAndReturnEachPreserveTheOtherHold(){
        jdbc.update("DELETE FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=? AND version=1",org,payable);
        jdbc.update("UPDATE fr_fin_payable SET total_cents=1000000 WHERE id=?",payable);
        long another=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient)
            VALUES (?,?,?,'engineering',40000,'另一原单')
            """,another,org,project);
        assertThat(ordinary()).extracting(TodoItem::key).containsExactlyInAnyOrder(ordinaryKey(payable),ordinaryKey(another));

        addReturn(movement);
        setTermsPending(true);
        assertThat(ordinary()).extracting(TodoItem::key).containsExactly(ordinaryKey(another));
        var blocked=service.detail(finance,movement);
        assertThat(blocked.state()).isEqualTo("SOURCE_UNVERIFIED");
        assertThat(blocked.canConfirmNone()).isFalse();
        assertThat(blocked.canConfirmAdjustment()).isFalse();
        assertThat(blocked.canSupplementPayment()).isFalse();
        assertThat(blocked.refundOptions()).isEmpty();
        assertThatThrownBy(()->service.confirm(finance,movement,"terms-pending-return",
                new MaterialReturnResolutionService.Confirmation(blocked.snapshot(),0L,"NONE",null,true,"等新采购金额确认")))
                .hasMessageContaining("暂不结案");
        assertThatThrownBy(()->payments.register(finance,"terms-pending-ordinary-payment",
                new FinPaymentService.PaymentCommand(payable,100,LocalDate.now(BusinessDateGuard.BUSINESS_ZONE),null,null)))
                .hasMessageContaining("待财务重新确认采购金额");
        assertThat(cashCount()).containsExactly(0L,0L);

        // Clearing procurement first cannot re-open ordinary payment while the return remains unresolved.
        setTermsPending(false);
        assertThat(todoKeys()).containsExactly("fr-fin-material-return:"+movement);
        assertThat(ordinary()).extracting(TodoItem::key).containsExactly(ordinaryKey(another));
        var ready=service.detail(finance,movement);
        assertThat(ready.canConfirmNone()).isTrue();
        service.confirm(finance,movement,"confirmed-after-terms",
                new MaterialReturnResolutionService.Confirmation(ready.snapshot(),0L,"NONE",null,true,"供应商确认此笔退料不影响应付"));
        assertThat(ordinary()).extracting(TodoItem::key).containsExactlyInAnyOrder(ordinaryKey(payable),ordinaryKey(another));

        // An already confirmed return cannot resolve a subsequent legitimate procurement re-quote.
        setTermsPending(true);
        assertThat(ordinary()).extracting(TodoItem::key).containsExactly(ordinaryKey(another));
        setTermsPending(false);
        assertThat(service.detail(finance,movement).state()).isEqualTo("SETTLED");
        assertThat(ordinary()).extracting(TodoItem::key).containsExactlyInAnyOrder(ordinaryKey(payable),ordinaryKey(another));
        assertThat(cashCount()).containsExactly(0L,0L);
    }

    void actualPaymentSupplementIsExactAndIdempotent(FinWorkbenchService workbench){
        jdbc.update("DELETE FROM fr_fin_payable_terms WHERE company_id=? AND payable_id=? AND version=1",org,payable);
        jdbc.update("UPDATE fr_fin_payable SET total_cents=1000000 WHERE id=?",payable);
        addReturn(movement);
        var row=service.detail(finance,movement);
        assertThat(row.canSupplementPayment()).isTrue();
        assertThat(row.supplementRemainingCents()).isEqualTo(1000000L);
        var listed=new cn.iocoder.yudao.module.franchise.finance.dal.FinPayableDO().setId(payable)
                .setCompanyId(org).setStage("engineering").setStatus("进行中").setTotalCents(1000000L);
        assertThat(workbench.annotatePayableReviews(org,List.of(listed))).singleElement().satisfies(original->{
            assertThat(original.getMaterialReturnHold()).isTrue();
            assertThat(original.getTotalCents()).isEqualTo(1000000L);
            assertThat(original.getStatus()).isEqualTo("进行中");
        });
        assertThat(workbench.payableTerms(finance,payable)).containsEntry("payableId",Long.toString(payable))
                .containsEntry("materialReturnHold",true);
        LocalDate paidDate=LocalDate.now(BusinessDateGuard.BUSINESS_ZONE).minusDays(1);
        String transaction="return-held-"+payable;
        var actual=new FinPaymentService.PaymentCommand(payable,50000,paidDate,transaction,null,"COMPANY",null,null,"实际公司账户");
        var intent=new FinPaymentService.MaterialReturnSupplement(movement,row.snapshot(),row.version());
        assertThatThrownBy(()->payments.register(finance,"ordinary-old-client",actual))
                .hasMessageContaining("不能普通登记");
        long other=IdWorker.getId();
        jdbc.update("""
            INSERT INTO fr_fin_payable(id,company_id,project_id,stage,total_cents,recipient)
            VALUES (?,?,?,'engineering',40000,'未退料的相邻原单')
            """,other,org,project);
        var unrelated=new FinPaymentService.PaymentCommand(other,100L,paidDate,"other-original-"+other,null);
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(finance,"wrong-payable",unrelated,intent))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThat(payments.register(finance,"ordinary-unrelated-stays-supported",unrelated)).isPositive();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,other)).isEqualTo(1L);
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(finance,"missing-proof",
                new FinPaymentService.PaymentCommand(payable,50000,paidDate,null,null,"COMPANY",null,null,"公司账户"),intent))
                .hasMessageContaining("付款流水号或凭据");
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(finance,"too-long-transaction",
                new FinPaymentService.PaymentCommand(payable,50000,paidDate,"X".repeat(65),null,"COMPANY",null,null,"公司账户"),intent))
                .hasMessageContaining("流水号最多64个字符");
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(finance,"missing-date",
                new FinPaymentService.PaymentCommand(payable,50000,null,transaction,null,"COMPANY",null,null,"公司账户"),intent))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(finance,"exceeds-return-payable",
                new FinPaymentService.PaymentCommand(payable,1000001,paidDate,transaction,null,"COMPANY",null,null,"公司账户"),intent))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        setTermsPending(true);
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(finance,"terms-must-still-be-reviewed",actual,intent))
                .hasMessageContaining("待财务重新确认采购金额");
        setTermsPending(false);
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(finance,"wrong-movement",actual,
                new FinPaymentService.MaterialReturnSupplement(movement+1,row.snapshot(),row.version())))
                .hasMessageContaining("未找到本公司的退料原单");
        var boss=new PostSnapshot(finance.postId(),finance.userId(),org,"store","boss",finance.teamId(),finance.lead(),finance.managedTeamIds());
        for (var method:cn.iocoder.yudao.module.franchise.finance.controller.admin.FinanceController.class.getDeclaredMethods()) {
            if (method.getName().equals("registerMaterialReturnSupplement")) {
                assertThat(method.getAnnotation(org.springframework.web.bind.annotation.PostMapping.class).value())
                        .containsExactly("/payments/material-return-supplements");
                assertThat(method.getAnnotation(org.springframework.security.access.prepost.PreAuthorize.class).value())
                        .contains(FinPermissions.REGISTER);
            }
        }
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(boss,"read-only-boss",actual,intent))
                .hasMessageContaining("不能登记实际付款");
        assertThat(cashCount()).containsExactly(0L,0L);
        long recorded=payments.registerMaterialReturnSupplement(finance,"only-real-paid",actual,intent);
        assertThat(payments.registerMaterialReturnSupplement(finance,"only-real-paid",actual,intent)).isEqualTo(recorded);
        assertThat(payments.registrationResult(finance,"only-real-paid")).containsEntry("paymentId",Long.toString(recorded));
        var cash=jdbc.queryForMap("""
            SELECT payable_id,amount_cents,account_name,transaction_no,pay_date,pending_link_cents
              FROM fr_fin_payment WHERE id=? AND company_id=?
            """,recorded,org);
        assertThat(cash).containsEntry("payable_id",payable).containsEntry("amount_cents",50000L)
                .containsEntry("account_name","实际公司账户").containsEntry("transaction_no",transaction)
                .containsEntry("pay_date",java.sql.Date.valueOf(paidDate)).containsEntry("pending_link_cents",0L);
        String audited=jdbc.queryForObject("""
            SELECT payload::jsonb->'materialReturn'->>'movementId' FROM pf_command_event
              WHERE org_id=? AND aggregate_id=? AND command='fin-payment-register'
            """,String.class,org,recorded);
        assertThat(audited).isEqualTo(Long.toString(movement));
        var remaining=service.detail(finance,movement);
        assertThat(remaining.state()).isEqualTo("PENDING_SETTLE");
        assertThat(remaining.supplementRemainingCents()).isEqualTo(950000L);
        assertThat(todoKeys()).containsExactly("fr-fin-material-return:"+movement);
        assertThat(ordinary()).noneMatch(t->t.key().equals(ordinaryKey(payable)));
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(finance,"same-transfer-new-key",actual,
                new FinPaymentService.MaterialReturnSupplement(movement,remaining.snapshot(),remaining.version())))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,payable)).isEqualTo(1L);
        service.confirm(finance,movement,"close-without-balance-change",
                new MaterialReturnResolutionService.Confirmation(remaining.snapshot(),0L,"NONE",null,true,"退料核实不改变应付"));
        assertThat(service.detail(finance,movement).canSupplementPayment()).isFalse();
        assertThat(workbench.payableTerms(finance,payable)).containsEntry("materialReturnHold",false);
        assertThat(workbench.annotatePayableReviews(org,List.of(listed)).get(0).getMaterialReturnHold()).isFalse();
        assertThat(payments.registerMaterialReturnSupplement(finance,"only-real-paid",actual,intent)).isEqualTo(recorded);
        assertThatThrownBy(()->payments.registerMaterialReturnSupplement(finance,"after-concurrent-confirmation",actual,
                new FinPaymentService.MaterialReturnSupplement(movement,remaining.snapshot(),remaining.version())))
                .isInstanceOf(cn.iocoder.yudao.framework.common.exception.ServiceException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,payable)).isEqualTo(1L);
        assertThat(jdbc.queryForObject("SELECT settlement_status FROM fr_eng_material_movement WHERE id=?",String.class,movement))
                .isEqualTo("PENDING_SETTLE"); // Physical flow is never rewritten.
    }

    private void setTermsPending(boolean pending) {
        int quantity=pending?120:100;
        jdbc.update("UPDATE fr_eng_material SET quantity=? WHERE id=?",quantity,material);
        jdbc.update("UPDATE fr_eng_supply SET quantity=?,status=? WHERE id=?",
                quantity,pending?"PENDING_TERMS":"READY_FINANCE",supply);
    }

    private List<TodoItem> ordinary(){
        return new WorkbenchTodoProvider(mock(FinWorkbenchService.class),jdbc).list(finance).stream()
                .filter(t->t.key().contains(":payable:")).toList();
    }
    private static String ordinaryKey(long id){return "fr-fin-workbench:payable:"+id;}


    private void canRegister(boolean allowed) {
        when(permissions.roleHasPermission(finance.roleCode(),FinPermissions.REGISTER)).thenReturn(allowed);
    }

    private void addReturn(long id) {
        jdbc.update("""
            INSERT INTO fr_eng_material_movement(id,company_id,project_id,material_id,kind,quantity,settlement_status)
            VALUES(?,?,?,?,'RETURN',20,'PENDING_SETTLE')
            """,id,org,project,material);
    }

    private void verifiedRefund(long id,Long replaced) {
        jdbc.update("""
            INSERT INTO fr_fin_refund(id,payment_id,company_id,amount_cents,refund_direction,reason,operator_user_id,date,replaces_id)
            VALUES (?,?,?,200000,'expense','供应商退料',?,?,?)
            """,id,payment,org,finance.userId(),LocalDate.now(BusinessDateGuard.BUSINESS_ZONE),replaced);
    }

    private List<String> todoKeys(){return todos.list(finance).stream().map(TodoItem::key).toList();}
    @SuppressWarnings("unchecked")
    private Object purchaseResult(){
        var rows=(List<Map<String,Object>>)purchases.list(finance,"","ALL",1).get("rows");
        return rows.get(0).get("result");
    }
    private List<Long> cashCount(){
        return List.of(jdbc.queryForObject("SELECT count(*) FROM fr_fin_payment WHERE payable_id=?",Long.class,payable),
                jdbc.queryForObject("SELECT count(*) FROM fr_fin_refund WHERE payment_id=?",Long.class,payment));
    }
}
