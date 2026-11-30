package cn.iocoder.yudao.module.platform.operations.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.framework.common.pojo.PageResult;
import cn.iocoder.yudao.module.platform.operations.OrganizationCustomers;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpHeaders;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/platform/org/directory/{orgId}/customers")
@PreAuthorize("@ss.hasPermission('platform:org:onboard') && @ss.hasRole('super_admin')")
@ConditionalOnProperty(name = "platform.legacy-design-bridge.enabled", havingValue = "false")
@Tag(name = "平台组织管理 - 加盟商客户资料")
public class OrganizationCustomersController {

    private final OrganizationCustomers customers;

    public OrganizationCustomersController(OrganizationCustomers customers) {
        this.customers = customers;
    }

    @GetMapping
    @Operation(summary = "按加盟商查询客户或业主资料")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<PageResult<OrganizationCustomers.Row>> page(
            @PathVariable("orgId") long orgId,
            @RequestParam(defaultValue = "") String keyword,
            @RequestParam(defaultValue = "1") int pageNo,
            @RequestParam(defaultValue = "20") int pageSize,
            HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        return success(customers.page(orgId, keyword, pageNo, pageSize));
    }

    @PutMapping("/{id}")
    @Operation(summary = "更正客户姓名、微信号和资料摘要")
    @ApiAccessLog(requestEnable = false, responseEnable = false)
    public CommonResult<OrganizationCustomers.Row> update(
            @PathVariable("orgId") long orgId,
            @PathVariable("id") long id,
            @RequestBody OrganizationCustomers.Update input,
            HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "private, no-store");
        return success(customers.update(orgId, id, input));
    }
}
