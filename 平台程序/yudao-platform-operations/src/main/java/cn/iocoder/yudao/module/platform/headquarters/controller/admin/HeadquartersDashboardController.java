package cn.iocoder.yudao.module.platform.headquarters.controller.admin;

import cn.iocoder.yudao.framework.apilog.core.annotation.ApiAccessLog;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.platform.headquarters.HeadquartersDashboardModel.Dashboard;
import cn.iocoder.yudao.module.platform.headquarters.HeadquartersDashboardService;
import io.swagger.v3.oas.annotations.tags.Tag;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@Tag(name="总部 - 加盟商经营看板")
@RestController
@RequestMapping("/platform/headquarters")
@PreAuthorize("isAuthenticated()")
@ConditionalOnProperty(name="platform.legacy-design-bridge.enabled",havingValue="false")
public class HeadquartersDashboardController {
    private final HeadquartersDashboardService service;
    public HeadquartersDashboardController(HeadquartersDashboardService service) { this.service = service; }

    @GetMapping("/dashboard")
    @ApiAccessLog(requestEnable=false,responseEnable=false)
    public CommonResult<Dashboard> dashboard(@RequestParam(required=false) Long brandId,
                                             @RequestParam(required=false) String period) {
        return success(service.dashboard(brandId, period));
    }
}
