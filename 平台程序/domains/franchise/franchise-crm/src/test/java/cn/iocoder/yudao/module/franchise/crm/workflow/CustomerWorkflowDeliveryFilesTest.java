package cn.iocoder.yudao.module.franchise.crm.workflow;

import cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.Attachment;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class CustomerWorkflowDeliveryFilesTest {
    private final Attachment design=new Attachment("1","方案 A.pdf");
    private final Attachment quote=new Attachment("2","正式报价.pdf");

    @Test void libraryReferenceCanAccompanyAConfirmedExternalDesignButCannotReplaceIt() {
        var fields=Map.<String,Object>of("confirmed",true,"referenceCaseId","321");
        var originals=CustomerWorkflowRules.deliveryFiles(fields,List.of(design),Map.of(),List.of(quote));
        assertThat(originals.design()).containsExactly(design);
        assertThat(originals.quote()).containsExactly(quote);
        assertThat(originals.missing()).isEmpty();
        assertThat(CustomerWorkflowRules.deliveryFiles(fields,List.of(),Map.of(),List.of(quote)).design()).isEmpty();
        assertThat(CustomerWorkflowRules.deliveryFiles(Map.of("confirmed",true,"selectionMode","EXTERNAL_CUSTOM"),List.of(design),
                Map.of(),List.of(quote)).design()).isEmpty();
    }
    @Test void linkedQuoteUsesDesignatedOriginalAndNeverCountsOneFileTwice() {
        var files=CustomerWorkflowRules.deliveryFiles(Map.of("confirmed",true),List.of(design),
                Map.of("quoteId","9"),List.of(quote));
        assertThat(files.quote()).isEmpty();
        files=CustomerWorkflowRules.deliveryFiles(Map.of(),List.of(),Map.of("designFileAssetId","1","quoteFileAssetId","2","quoteId","9"),List.of());
        assertThat(files.missing()).isEmpty();
        files=CustomerWorkflowRules.deliveryFiles(Map.of("confirmed",true),List.of(design),Map.of(),List.of(design));
        assertThat(files.quote()).isEmpty();
    }
    @Test void externalQuoteUsesDesignatedOriginalAndFallsBackOnlyWhenMissing() {
        var scheme=Map.<String,Object>of("confirmed",true);
        var explicit=Map.<String,Object>of("quoteFileAssetId","2","quoteFileName","正式报价.pdf");
        var screenshot=new Attachment("3","沟通截图.jpg");
        assertThat(CustomerWorkflowRules.deliveryFiles(scheme,List.of(design),explicit,List.of()).quote())
                .containsExactly(quote);
        assertThat(CustomerWorkflowRules.deliveryFiles(scheme,List.of(design),explicit,List.of(screenshot)).quote())
                .containsExactly(quote);
        assertThat(CustomerWorkflowRules.deliveryFiles(scheme,List.of(design),Map.of(),List.of(quote)).quote())
                .containsExactly(quote);
        assertThat(CustomerWorkflowRules.deliveryFiles(scheme,List.of(design),Map.of("quoteFileAssetId","1"),List.of(screenshot)).quote())
                .isEmpty();
    }
}
