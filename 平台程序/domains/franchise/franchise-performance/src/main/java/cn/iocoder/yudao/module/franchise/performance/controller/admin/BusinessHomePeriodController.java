package cn.iocoder.yudao.module.franchise.performance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.performance.content.BusinessHomePeriod;
import cn.iocoder.yudao.module.franchise.performance.content.HomeMetricsService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/home/business-period")
@PreAuthorize("@post.has('franchise:performance:query')")
public class BusinessHomePeriodController {
    private final CurrentPost current;
    private final HomeMetricsService service;

    public BusinessHomePeriodController(CurrentPost current, HomeMetricsService service) {
        this.current = current;
        this.service = service;
    }

    @GetMapping
    public CommonResult<?> home(@RequestParam String range,
                                @RequestParam(defaultValue = "false") boolean includeCurrent) {
        return success(service.businessHome(current.require(), BusinessHomePeriod.current(range), includeCurrent));
    }

    @GetMapping("/metrics/{key}")
    public CommonResult<?> detail(@PathVariable String key, @RequestParam String range, @RequestParam String asOf,
                                  @RequestParam(defaultValue = "1") int page) {
        return success(service.businessDetail(current.require(), BusinessHomePeriod.anchored(range, asOf), key, page));
    }

    @GetMapping("/metrics/customerNet/record")
    public CommonResult<?> record(@RequestParam String range, @RequestParam String asOf,
                                  @RequestParam String type, @RequestParam long id) {
        return success(service.businessCashRecord(current.require(), BusinessHomePeriod.anchored(range, asOf), type, id));
    }
}
