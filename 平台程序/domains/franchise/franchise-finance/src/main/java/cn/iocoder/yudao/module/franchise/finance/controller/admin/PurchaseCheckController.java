package cn.iocoder.yudao.module.franchise.finance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.finance.PurchaseCheckService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/finance/purchases")
public class PurchaseCheckController {
    private final CurrentPost current;
    private final PurchaseCheckService service;
    public PurchaseCheckController(CurrentPost current,PurchaseCheckService service){this.current=current;this.service=service;}

    @GetMapping @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> list(@RequestParam(defaultValue="")String query,@RequestParam(defaultValue="TODO")String state,
                                @RequestParam(defaultValue="1")int page) {
        return success(service.list(current.require(),query,state,page));
    }
    @GetMapping("/{id}") @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> history(@PathVariable long id){return success(service.history(current.require(),id));}
    @PostMapping("/{id}/check") @PreAuthorize("@post.has('franchise:fin:query')")
    public CommonResult<?> check(@PathVariable long id,@RequestBody PurchaseCheckService.Check cmd) {
        service.check(current.require(),id,cmd);
        return success(true);
    }
    @PostMapping("/allocate") @PreAuthorize("@post.has('franchise:fin:register')")
    public CommonResult<?> allocate(@RequestHeader("Idempotency-Key")String key,@RequestBody PurchaseCheckService.Transfer cmd) {
        return success(service.allocate(current.require(),cmd,key));
    }
}
