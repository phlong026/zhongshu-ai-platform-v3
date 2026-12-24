package cn.iocoder.yudao.module.franchise.sales;

import cn.iocoder.yudao.module.franchise.sales.controller.admin.SalesController;
import cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import com.fasterxml.jackson.databind.SerializationFeature;
import org.junit.jupiter.api.Test;
import org.springframework.http.converter.json.Jackson2ObjectMapperBuilder;

import java.time.LocalDate;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SaleContractEvidenceReceiptTest {
    @Test void signingAndEvidenceCorrectionReturnIsoDateWithTimestampSerializationEnabled() throws Exception {
        var service = mock(SaleContractService.class);
        var currentPost = mock(CurrentPost.class);
        var post = new PostSnapshot(1L, 2L, 3L, "store", "sales", null, false, Set.of());
        when(currentPost.require()).thenReturn(post);
        var controller = new SalesController(null, null, service, null, null, null, currentPost, null);
        var date = LocalDate.of(2026, 12, 24);
        long assetId = 9007199254740999L;
        var signed = new SaleContractDO().setId(91L).setRevision(2L).setStatus("SIGNED")
                .setSignedDate(date).setAssetId(assetId);
        var correction = new SaleContractService.EvidenceCommand(date.minusDays(1), assetId, "更正签订日期", 2L);
        var corrected = new SaleContractDO().setId(91L).setRevision(3L).setStatus("SIGNED")
                .setSignedDate(date.minusDays(1)).setAssetId(assetId);
        when(service.sign(post, 91L, new SaleContractService.SignCommand(date, assetId), 1L, "test-sign"))
                .thenReturn(signed);
        when(service.supplementEvidence(post, 91L, correction, "test-evidence"))
                .thenReturn(corrected);
        var mapper = new Jackson2ObjectMapperBuilder()
                .featuresToEnable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS).build();

        var signedResponse = controller.sign(91L, new SalesController.ContractActionReq(date, assetId, null, 1L), "test-sign");
        var signJson = mapper.readTree(mapper.writeValueAsString(signedResponse)).path("data");
        assertThat(signJson.path("signedDate").isTextual()).isTrue();
        assertThat(signJson.path("signedDate").asText()).isEqualTo("2026-12-24");
        assertThat(signJson.path("assetId").asText()).isEqualTo(Long.toString(assetId));
        assertThat(signJson.path("status").asText()).isEqualTo("SIGNED");
        assertThat(signJson.path("revision").asLong()).isEqualTo(2L);

        var correctedResponse = controller.supplementEvidence(91L, correction, "test-evidence");
        var correctionJson = mapper.readTree(mapper.writeValueAsString(correctedResponse)).path("data");
        assertThat(correctionJson.path("signedDate").isTextual()).isTrue();
        assertThat(correctionJson.path("signedDate").asText()).isEqualTo("2026-12-23");
        assertThat(correctionJson.path("revision").asLong()).isEqualTo(3L);
    }
}
