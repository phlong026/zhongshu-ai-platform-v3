package cn.iocoder.yudao.module.franchise.performance.controller.admin;
import cn.iocoder.yudao.module.franchise.api.ReceivableReadView;
import cn.iocoder.yudao.module.franchise.api.HomeCalendarRange;
import cn.iocoder.yudao.module.franchise.performance.content.HomeMetricsService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.performance.enums.FranchisePerformanceErrorCodes.PERF_INPUT_INVALID;

@RestController
@RequestMapping("/franchise/home")
@PreAuthorize("@post.has('franchise:performance:query')")
public class HomeMetricsController {
    private final CurrentPost current;private final HomeMetricsService service;
    public HomeMetricsController(CurrentPost current,HomeMetricsService service){this.current=current;this.service=service;}
    @GetMapping
    public CommonResult<?> home(@RequestParam String role,@RequestParam String period,
            @RequestParam(value="department",required=false) String department,
            @RequestParam(value=ReceivableReadView.PARAMETER,required=false) String readView) {
        return success(service.home(current.require(),role,period,ReceivableReadView.verified(readView),department));
    }

    @GetMapping("/metrics/{key}")
    public CommonResult<?> detail(@PathVariable String key,@RequestParam String role,@RequestParam String period,
            @RequestParam(defaultValue="1") int page,
            @RequestParam(value=ReceivableReadView.PARAMETER,required=false) String readView) {
        return success(service.detail(current.require(),role,period,key,page,ReceivableReadView.verified(readView)));
    }

    @GetMapping("/metrics/{key}/record")
    public CommonResult<?> record(@PathVariable String key, @RequestParam String role, @RequestParam String period,
                                  @RequestParam String type, @RequestParam long id) {
        return success(service.financialRecord(current.require(), role, period, key, type, id));
    }
    @GetMapping("/finance-period")
    public CommonResult<?> financePeriod(@RequestParam String range,@RequestParam String asOf,
            @RequestParam(defaultValue="true") boolean includeCurrent,
            @RequestParam(value=ReceivableReadView.PARAMETER,required=false) String readView) {
        return success(service.financePeriodHome(current.require(),financeWindow(range,asOf),includeCurrent,ReceivableReadView.verified(readView)));
    }

    @GetMapping("/finance-period/metrics/{key}")
    public CommonResult<?> financePeriodDetail(@PathVariable String key,@RequestParam String range,@RequestParam String asOf,
            @RequestParam(defaultValue="1") int page) {
        return success(service.financePeriodDetail(current.require(),financeWindow(range,asOf),key,page));
    }

    @GetMapping("/finance-period/metrics/{key}/record")
    public CommonResult<?> financePeriodRecord(@PathVariable String key,@RequestParam String range,@RequestParam String asOf,
            @RequestParam String type,@RequestParam long id) {
        return success(service.financePeriodRecord(current.require(),financeWindow(range,asOf),key,type,id));
    }

    private static HomeCalendarRange financeWindow(String range,String asOf) {
        try { return HomeCalendarRange.at(range,asOf,HomeCalendarRange.today()); }
        catch (IllegalArgumentException ex) { throw exception(PERF_INPUT_INVALID,"统计期间无效"); }
    }
}
