package cn.iocoder.yudao.module.platform.headquarters;

import cn.iocoder.yudao.module.franchise.api.AssetAccessPort;
import cn.iocoder.yudao.module.franchise.api.HeadquartersDocumentAccessPort.Request;
import cn.iocoder.yudao.module.franchise.api.HeadquartersDocumentAccessPort.Resource;
import cn.iocoder.yudao.module.platform.headquarters.controller.admin.HeadquartersDocumentController;
import cn.iocoder.yudao.module.platform.headquarters.controller.admin.HeadquartersReadController;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/** HTTP shape/verb tests; actual role, tenant and post authorization is exercised by the PostgreSQL suite. */
class HeadquartersReadControllerTest {
    private HeadquartersReadService reads;
    private HeadquartersExportService exports;
    private AssetAccessPort assets;
    private MockMvc mvc;

    @BeforeEach void setup() {
        reads = mock(HeadquartersReadService.class); exports = mock(HeadquartersExportService.class); assets = mock(AssetAccessPort.class);
        mvc = MockMvcBuilders.standaloneSetup(new HeadquartersReadController(reads, exports), new HeadquartersDocumentController(assets)).build();
    }

    @Test void dashboardBindsBrandAndMonthAndExposesOnlyRead() throws Exception {
        var dashboards = mock(HeadquartersDashboardService.class);
        when(dashboards.dashboard(101L, "2026-11")).thenReturn(new HeadquartersDashboardModel.Dashboard(
                true, null, null, null, null, null, List.of(), null));
        var boardMvc = MockMvcBuilders.standaloneSetup(
                new cn.iocoder.yudao.module.platform.headquarters.controller.admin.HeadquartersDashboardController(dashboards)).build();
        boardMvc.perform(get("/platform/headquarters/dashboard").param("brandId","101").param("period","2026-11"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.readOnly").value(true));
        boardMvc.perform(post("/platform/headquarters/dashboard")).andExpect(status().isMethodNotAllowed());
        verify(dashboards).dashboard(101L, "2026-11");
        verifyNoMoreInteractions(dashboards);
    }

    @Test void franchiseRoutesBindFiltersAndLongCompanyIdsWithoutWriteHandlers() throws Exception {
        var franchises=mock(HeadquartersFranchiseService.class);
        var query=new HeadquartersFranchiseModel.Query(101L,"420100","2026-11","%_","USED","SIGNED","SIGNED_AMOUNT",2,10);
        when(franchises.page(query)).thenReturn(new HeadquartersFranchiseModel.Page(
                true,null,"420100","%_","USED","SIGNED","SIGNED_AMOUNT",null,7,2,10,List.of()));
        when(franchises.detail(9007199254740995L,101L,"2026-11")).thenReturn(new HeadquartersFranchiseModel.Detail(
                true,null,null,List.of(),null,null));
        var routes=MockMvcBuilders.standaloneSetup(
                new cn.iocoder.yudao.module.platform.headquarters.controller.admin.HeadquartersFranchiseController(franchises)).build();
        routes.perform(get("/platform/headquarters/franchises").param("brandId","101").param("regionCode","420100")
                        .param("period","2026-11").param("keyword","%_").param("usageStatus","USED").param("signedStatus","SIGNED")
                        .param("sort","SIGNED_AMOUNT").param("pageNo","2").param("pageSize","10"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.readOnly").value(true)).andExpect(jsonPath("$.data.total").value(7));
        routes.perform(get("/platform/headquarters/franchises/9007199254740995").param("brandId","101").param("period","2026-11"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.readOnly").value(true));
        routes.perform(post("/platform/headquarters/franchises")).andExpect(status().isMethodNotAllowed());
        routes.perform(put("/platform/headquarters/franchises/9007199254740995")).andExpect(status().isMethodNotAllowed());
        verify(franchises).page(query);
        verify(franchises).detail(9007199254740995L,101L,"2026-11");
        verifyNoMoreInteractions(franchises);
    }

    @Test void allPageRoutesBindTheSameExplicitBrandCompanyAndPaginationFilters() throws Exception {
        when(reads.page(anyString(), any())).thenReturn(new HeadquartersReadModel.Page(List.of(Map.of("id", "9007199254740999")), 7, 2, 10, true));
        for (String path : List.of("customers", "projects", "finance/receipts", "finance/payables", "finance/payments", "finance/refunds")) {
            mvc.perform(get("/platform/headquarters/" + path).param("brandId", "101").param("companyId", "202")
                    .param("pageNo", "2").param("pageSize", "10").param("keyword", "完整关键词")
                    .param("dateFrom", "2026-11-01").param("dateTo", "2026-11-25"))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.data.readOnly").value(true))
                    .andExpect(jsonPath("$.data.total").value(7)).andExpect(jsonPath("$.data.list[0].id").value("9007199254740999"));
        }
        var filter = ArgumentCaptor.forClass(HeadquartersReadModel.Filter.class);
        verify(reads, times(6)).page(anyString(), filter.capture());
        assertThat(filter.getAllValues()).allSatisfy(value -> {
            assertThat(value.brandId()).isEqualTo(101); assertThat(value.companyId()).isEqualTo(202);
            assertThat(value.keyword()).isEqualTo("完整关键词"); assertThat(value.pageNo()).isEqualTo(2);
            assertThat(value.dateFrom()).isEqualTo(LocalDate.of(2026, 11, 1));
        });
        verify(reads).page(eq("customers"), any()); verify(reads).page(eq("projects"), any()); verify(reads).page(eq("refunds"), any());
    }

    @Test void headquartersBusinessRoutesExposeNoWriteHandlers() throws Exception {
        for (String path : List.of("customers/1", "projects/2", "customers/1/workflow", "finance/receipts/3", "companies/4/ledger")) {
            mvc.perform(post("/platform/headquarters/" + path).contentType("application/json").content("{}"))
                    .andExpect(status().isMethodNotAllowed());
        }
        verifyNoInteractions(reads, exports, assets);
    }

    @Test void exportsReturnOnlyAuditedBytesAsAnUncachedDownload() throws Exception {
        byte[] csv = "\uFEFF品牌,公司\r\n品牌甲,门店甲\r\n".getBytes(StandardCharsets.UTF_8);
        when(exports.export(eq("customers"), any())).thenReturn(csv);
        mvc.perform(post("/platform/headquarters/exports").param("dataset", "customers").param("companyId", "44"))
                .andExpect(status().isOk()).andExpect(content().bytes(csv))
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                .andExpect(header().string("Content-Disposition", "attachment; filename=\"headquarters-customers.csv\""));
        verify(exports).export(eq("customers"), argThat(filter -> Long.valueOf(44).equals(filter.companyId())));
    }

    private void respondWith(String mime, byte[] data) {
        doAnswer(call -> {
            AssetAccessPort.DocumentReader<?> reader = call.getArgument(1);
            return reader.read(new AssetAccessPort.ContentMetadata(mime, "a".repeat(64), data.length),
                    new java.io.ByteArrayInputStream(data));
        }).when(assets).readHeadquartersDocument(any(), any());
    }

    @Test void measurementOriginalsDownloadWithTheAcceptedMimeAndExtension() throws Exception {
        byte[] data = "verified-original".getBytes(StandardCharsets.US_ASCII);
        var formats = Map.of("dwg", "image/vnd.dwg", "dxf", "image/vnd.dxf", "doc", "application/msword",
                "xls", "application/vnd.ms-excel", "docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        for (var format : formats.entrySet()) {
            respondWith(format.getValue(), data);
            mvc.perform(get("/platform/headquarters/customers/1/workflow/MEASUREMENT/assets/9/content"))
                    .andExpect(status().isOk()).andExpect(content().bytes(data))
                    .andExpect(content().contentType(format.getValue()))
                    .andExpect(header().string("Content-Length", Integer.toString(data.length)))
                    .andExpect(header().string("Content-Disposition", "attachment; filename=\"business-document." + format.getKey() + "\""))
                    .andExpect(header().string("X-Content-Type-Options", "nosniff"));
        }
    }

    @Test void documentEndpointsPassBusinessReferencesAndNeverReturnExternalUrls() throws Exception {
        byte[] bytes = "%PDF-1.4\n%%EOF".getBytes(StandardCharsets.US_ASCII);
        respondWith("application/pdf", bytes);
        mvc.perform(get("/platform/headquarters/customers/1/workflow/HOUSE_SELECTION/assets/9/content"))
                .andExpect(status().isOk()).andExpect(content().bytes(bytes))
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                .andExpect(header().doesNotExist("Location"));
        verify(assets).readHeadquartersDocument(eq(new Request(Resource.CUSTOMER, 1, "HOUSE_SELECTION", 9)), any());
        mvc.perform(get("/platform/headquarters/projects/2/documents/7/content")).andExpect(status().isOk());
        verify(assets).readHeadquartersDocument(eq(new Request(Resource.PROJECT, 2, "DOCUMENT", 7)), any());
        mvc.perform(get("/platform/headquarters/projects/2/assets/8/content").param("section", "SITE_RECORD")).andExpect(status().isOk());
        verify(assets).readHeadquartersDocument(eq(new Request(Resource.PROJECT, 2, "SITE_RECORD", 8)), any());
        mvc.perform(get("/platform/headquarters/finance/refunds/4/assets/10/content")).andExpect(status().isOk());
        verify(assets).readHeadquartersDocument(eq(new Request(Resource.REFUND, 4, "VOUCHER", 10)), any());
    }
}
