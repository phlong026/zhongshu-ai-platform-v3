package cn.iocoder.yudao.module.franchise.sales;

import org.junit.jupiter.api.Test;
import java.util.List;
import static org.assertj.core.api.Assertions.*;

class PaymentPlanRulesTest {
    private PaymentPlanRules.Input ratio(int bps) { return new PaymentPlanRules.Input(null,"按比例付款",null,bps,null,"MANUAL",null); }
    private PaymentPlanRules.Input amount(long cents) { return new PaymentPlanRules.Input(null,"节点付款",cents,null,null,"MANUAL",null); }

    @Test void finalRowAbsorbsOnlyTheCentRemainder() {
        var rows=PaymentPlanRules.normalize(10001,List.of(ratio(3333),ratio(3333),ratio(3334)));
        assertThat(rows).extracting(PaymentPlanRules.Stage::amountCents).containsExactly(3333L,3333L,3335L);
        assertThat(rows.stream().mapToLong(PaymentPlanRules.Stage::amountCents).sum()).isEqualTo(10001);
    }
    @Test void supportsTwoThreeAndFiveStagesWithoutPrescribedRatios() {
        for(int count:List.of(2,3,5)) {
            var input=java.util.stream.IntStream.range(0,count).mapToObj(i -> amount(10001)).toList();
            assertThat(PaymentPlanRules.normalize(10001L*count,input)).hasSize(count);
        }
    }
    @Test void rejectsInvalidTotalsMixedInputsAndMissingTriggers() {
        assertThatThrownBy(() -> PaymentPlanRules.normalize(10001,List.of(ratio(2000),ratio(7000)))).hasMessageContaining("100%");
        assertThatThrownBy(() -> PaymentPlanRules.normalize(10001,List.of(ratio(5000),amount(5000)))).hasMessageContaining("比例");
        assertThatThrownBy(() -> PaymentPlanRules.normalize(10001,List.of(amount(5000),amount(5000)))).hasMessageContaining("之和");
        assertThatThrownBy(() -> PaymentPlanRules.normalize(10001,List.of(new PaymentPlanRules.Input(null,"日期付款",10001L,null,null,"DATE",null)))).hasMessageContaining("到期条件");
        assertThatThrownBy(() -> PaymentPlanRules.normalize(10001,List.of(new PaymentPlanRules.Input(null,"节点付款",10001L,null,null,"NODE_COMPLETED",null)))).hasMessageContaining("到期条件");
        assertThatThrownBy(() -> PaymentPlanRules.normalize(1,List.of(ratio(5000),ratio(5000)))).hasMessageContaining("大于 0");
    }
    @Test void rejectsRepeatedStableIdsAndTooManyNodes() {
        var one=new PaymentPlanRules.Input(7L,"节点",500L,null,null,"MANUAL",null);
        assertThatThrownBy(() -> PaymentPlanRules.normalize(1000,List.of(one,one))).hasMessageContaining("编号");
        assertThatThrownBy(() -> PaymentPlanRules.normalize(21000,java.util.Collections.nCopies(21,amount(1000)))).hasMessageContaining("20");
    }
    @Test void legacyTriggersRequireAnExistingNodeIdentity() {
        assertThat(PaymentPlanRules.normalize(1000,List.of(new PaymentPlanRules.Input(7L,"原封顶款",1000L,null,null,"LEGACY_TOPPING",null))))
                .extracting(PaymentPlanRules.Stage::trigger).containsExactly("LEGACY_TOPPING");
        assertThatThrownBy(()->PaymentPlanRules.normalize(1000,List.of(new PaymentPlanRules.Input(null,"新节点",1000L,null,null,"LEGACY_TOPPING",null))))
                .hasMessageContaining("到期条件");
    }

    @Test void constructionMilestonesAreAgreedWithoutInventingDateOrNodeIndex() {
        var plan = PaymentPlanRules.normalize(120000, List.of(
                new PaymentPlanRules.Input(null, "合同签约", null, 3000, null, "ON_SIGN", null),
                new PaymentPlanRules.Input(null, "工程开工", null, 1000, null, "ON_START", null),
                new PaymentPlanRules.Input(null, "主体封顶", null, 3000, null, "ON_TOPPING", null),
                new PaymentPlanRules.Input(null, "整房交付", null, 3000, null, "ON_FINISH", null)));
        assertThat(plan).extracting(PaymentPlanRules.Stage::trigger)
                .containsExactly("ON_SIGN", "ON_START", "ON_TOPPING", "ON_FINISH");
        assertThat(plan).extracting(PaymentPlanRules.Stage::amountCents).containsExactly(36000L, 12000L, 36000L, 36000L);
        assertThat(plan).extracting(PaymentPlanRules.Stage::afterDelivery).containsExactly(false, false, false, true);
        assertThat(plan).allSatisfy(stage -> {
            assertThat(stage.nodeIndex()).isNull();
            assertThat(stage.dueDate()).isNull();
            assertThat(cn.iocoder.yudao.module.franchise.api.SaleContractQueryPort.hasAgreedDueCondition(
                    stage.trigger(), stage.nodeIndex(), stage.dueDate())).isTrue();
        });
    }

    @Test void eventPaymentCannotPretendToBeAnArbitraryNodeOrDeliveryTerm() {
        for (String trigger : List.of("ON_START", "ON_TOPPING")) {
            assertThatThrownBy(() -> PaymentPlanRules.normalize(1000, List.of(
                    new PaymentPlanRules.Input(null, "工程付款", 1000L, null, null, trigger, 2))))
                    .hasMessageContaining("到期条件");
            assertThatThrownBy(() -> PaymentPlanRules.normalize(1000, List.of(
                    new PaymentPlanRules.Input(null, "工程付款", 1000L, null, null, trigger, null, true))))
                    .hasMessageContaining("交付后支付");
        }
    }
}
