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
    public CommonResult<Map<String,Object>> overview(@RequestParam String period) {
        return success(cash.overview(current.require(),period));
    }

    @GetMapping("/profit-review")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<Map<String,Object>> profitReview(@RequestParam String period,
            @RequestParam(defaultValue = "1") int pageNo, @RequestParam(defaultValue = "5") int pageSize) {
        return success(cash.profitReview(current.require(),period,pageNo,pageSize));
    }

    @GetMapping("/cash-entries")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<FinCashOverviewService.CashPage> entries(@RequestParam String period,
            @RequestParam(defaultValue = "ALL") String groupKey,
            @RequestParam(defaultValue = "1") int pageNo, @RequestParam(defaultValue = "30") int pageSize) {
        return success(cash.entries(current.require(),period,groupKey,pageNo,pageSize));
    }

    @GetMapping("/cash-record")
    @PreAuthorize("@post.has('" + FinPermissions.QUERY + "')")
    public CommonResult<Map<String,Object>> record(@RequestParam String period,@RequestParam String type,
            @RequestParam long id,@RequestParam(defaultValue="false") boolean undated) {
        return success(cash.record(current.require(),period,type,id,undated));
    }
}
