package cn.iocoder.yudao.module.platform.headquarters.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.franchise.api.AssetAccessPort;
import cn.iocoder.yudao.module.franchise.api.HeadquartersDocumentAccessPort.Request;
import cn.iocoder.yudao.module.franchise.api.HeadquartersDocumentAccessPort.Resource;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/platform/headquarters")
@PreAuthorize("isAuthenticated()")
@ConditionalOnProperty(name = "platform.legacy-design-bridge.enabled", havingValue = "false")
public class HeadquartersDocumentController {
    private final AssetAccessPort assets;
    public HeadquartersDocumentController(AssetAccessPort assets) { this.assets = assets; }

    @GetMapping("/customers/{id}/workflow/{step}/assets/{asset}/content")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public void customer(@PathVariable long id, @PathVariable String step, @PathVariable long asset, HttpServletResponse response) {
        cn.iocoder.yudao.module.franchise.crm.workflow.CustomerWorkflowModel.Step.parse(step);
        content(response, new Request(Resource.CUSTOMER, id, step, asset));
    }

    @GetMapping("/projects/{id}/documents/{document}/content")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public void document(@PathVariable long id, @PathVariable long document, HttpServletResponse response) {
        content(response, new Request(Resource.PROJECT, id, "DOCUMENT", document));
    }

    @GetMapping("/projects/{id}/assets/{asset}/content")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public void project(@PathVariable long id, @PathVariable long asset, @RequestParam String section, HttpServletResponse response) {
        content(response, new Request(Resource.PROJECT, id, section, asset));
    }

    @GetMapping("/finance/{kind}/{id}/assets/{asset}/content")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public void voucher(@PathVariable String kind, @PathVariable long id, @PathVariable long asset, HttpServletResponse response) {
        Resource resource = switch (kind) {
            case "receipts" -> Resource.RECEIPT;
            case "payments" -> Resource.PAYMENT;
            case "refunds" -> Resource.REFUND;
            default -> throw new ServiceException(400, "财务资料类别无效");
        };
        content(response, new Request(resource, id, "VOUCHER", asset));
    }

    private void content(HttpServletResponse response, Request request) {
        assets.readHeadquartersDocument(request, (file, input) ->
                write(response, "business-document." + extension(file.mimeType()), file, input));
    }

    static String extension(String mime) {
        return switch (mime) {
            case "image/jpeg" -> "jpg";
            case "image/png" -> "png";
            case "application/pdf" -> "pdf";
            case "image/vnd.dwg" -> "dwg";
            case "image/vnd.dxf" -> "dxf";
            case "application/msword" -> "doc";
            case "application/vnd.ms-excel" -> "xls";
            case "application/vnd.openxmlformats-officedocument.wordprocessingml.document" -> "docx";
            case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" -> "xlsx";
            default -> throw new ServiceException(400, "资料格式暂不支持预览");
        };
    }

    static long write(HttpServletResponse response, String filename, AssetAccessPort.ContentMetadata file,
                      java.io.InputStream input) throws java.io.IOException {
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Pragma", "no-cache");
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Content-Disposition", "attachment; filename=\"" + filename + "\"");
        response.setContentType(file.mimeType());
        response.setContentLengthLong(file.sizeBytes());
        return input.transferTo(response.getOutputStream());
    }
}
