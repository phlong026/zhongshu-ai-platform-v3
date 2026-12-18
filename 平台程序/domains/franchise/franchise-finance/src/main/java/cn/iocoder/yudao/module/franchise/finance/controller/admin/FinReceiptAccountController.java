package cn.iocoder.yudao.module.franchise.finance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.finance.FinReceiptAccountService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import com.fasterxml.jackson.annotation.JsonProperty;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import java.util.Map;
import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/finance/workbench/receipt-accounts")
@PreAuthorize("@post.has('franchise:fin:register')")
public class FinReceiptAccountController {
    private final FinReceiptAccountService service;
    private final CurrentPost current;
    public FinReceiptAccountController(FinReceiptAccountService service,CurrentPost current){
        this.service=service; this.current=current;
    }
    public record Create(String name) {}
    public record Preference(@JsonProperty(value="accountId",required=true) String accountId) {}
    @GetMapping
    public CommonResult<FinReceiptAccountService.Directory> list(){return success(service.list(current.require()));}
    @PostMapping
    public CommonResult<?> create(@RequestHeader("Idempotency-Key") String key,@RequestBody Create request){
        return success(Map.of("id",service.add(current.require(),key,request.name())));
    }
    @PostMapping("/{id}/disable")
    public CommonResult<Boolean> disable(@RequestHeader("Idempotency-Key") String key,@PathVariable String id){
        service.disable(current.require(),key,id);return success(true);
    }
    @PutMapping("/default")
    public CommonResult<Boolean> setDefault(@RequestHeader("Idempotency-Key") String key,@RequestBody Preference request){
        service.setDefault(current.require(),key,request.accountId());return success(true);
    }
}
