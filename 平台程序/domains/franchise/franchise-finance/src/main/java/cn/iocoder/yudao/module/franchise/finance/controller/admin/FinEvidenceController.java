package cn.iocoder.yudao.module.franchise.finance.controller.admin;

import cn.iocoder.yudao.framework.common.pojo.CommonResult;
import cn.iocoder.yudao.module.franchise.finance.FinEvidenceService;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;
import static cn.iocoder.yudao.framework.common.pojo.CommonResult.success;

@RestController
@RequestMapping("/franchise/finance/evidence/{type}/{id}")
@PreAuthorize("@post.has('franchise:fin:query') && @post.has('franchise:fin:register')")
public class FinEvidenceController {
    private final FinEvidenceService service;
    private final CurrentPost current;
    public FinEvidenceController(FinEvidenceService service,CurrentPost current){this.service=service;this.current=current;}
    @GetMapping public CommonResult<?> original(@PathVariable String type,@PathVariable long id){
        return success(service.original(current.require(),type,id));
    }
    @GetMapping("/receipt") public CommonResult<Boolean> accepted(@PathVariable String type,@PathVariable long id,@RequestParam String key){
        return success(service.accepted(current.require(),type,id,key));
    }
    @PostMapping public CommonResult<?> fill(@PathVariable String type,@PathVariable long id,@RequestHeader("Idempotency-Key") String key,
                                             @RequestBody FinEvidenceService.Fill fields){
        service.fill(current.require(),type,id,key,fields);return success(true);
    }
}
