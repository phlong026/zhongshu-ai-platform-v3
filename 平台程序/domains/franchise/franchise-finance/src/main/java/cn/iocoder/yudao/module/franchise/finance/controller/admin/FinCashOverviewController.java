package cn.iocoder.yudao.module.franchise.finance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.finance.FinCashOverviewService;
import cn.iocoder.yudao.module.franchise.finance.FinPermissions;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/finance/workbench")
public class FinCashOverviewController {
    private final FinCashOverviewService cash;
    private final CurrentPost current;

    public FinCashOverviewController(FinCashOverviewService cash, CurrentPost current) {
        this.cash = cash;
        this.current = current;
    }

    @GetMapping("/cash-overview")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<Map<String,Object>> overview(@RequestParam String period,
            @RequestParam(required=false) String range,@RequestParam(required=false) String asOf,
            @RequestParam(required=false) String rangeView) {
        return success(cash.overview(current.require(),period,range,asOf,rangeView));
    }

    @GetMapping("/profit-review")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<Map<String,Object>> profitReview(@RequestParam String period,
            @RequestParam(defaultValue = "1") int pageNo, @RequestParam(defaultValue = "5") int pageSize,
            @RequestParam(required=false) String range,@RequestParam(required=false) String asOf) {
        return success(cash.profitReview(current.require(),period,pageNo,pageSize,range,asOf));
    }

    @GetMapping("/cash-entries")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<?> entries(@RequestParam String period,
            @RequestParam(defaultValue = "ALL") String groupKey,
            @RequestParam(defaultValue = "1") int pageNo, @RequestParam(defaultValue = "30") int pageSize,
            @RequestParam(required=false) String range,@RequestParam(required=false) String asOf,
            @RequestParam(required=false) String rangeView,
            @RequestParam(defaultValue="false") boolean countOnly) {
        var post=current.require();
        if (countOnly) return success(cash.rangedEntryCount(post,period,groupKey,pageNo,pageSize,range,asOf,rangeView));
        if (rangeView!=null) return success(cash.rangedEntries(post,period,groupKey,pageNo,pageSize,range,asOf,rangeView));
        return range==null&&asOf==null?success(cash.entries(post,period,groupKey,pageNo,pageSize)):
                success(cash.ownerEntries(post,period,groupKey,pageNo,pageSize,range,asOf));
    }

    @GetMapping("/cash-record")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<Map<String,Object>> record(@RequestParam String period,@RequestParam String type,
            @RequestParam long id,@RequestParam(defaultValue="false") boolean undated,
            @RequestParam(required=false) String range,@RequestParam(required=false) String asOf,
            @RequestParam(required=false) String rangeView) {
        return success(cash.record(current.require(),period,type,id,undated,range,asOf,rangeView));
    }
}
