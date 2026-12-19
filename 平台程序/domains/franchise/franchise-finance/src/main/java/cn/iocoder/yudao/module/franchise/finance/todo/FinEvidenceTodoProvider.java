package cn.iocoder.yudao.module.franchise.finance.todo;

import cn.iocoder.yudao.module.franchise.finance.FinEvidenceService;
import cn.iocoder.yudao.module.franchise.finance.FinPermissions;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.*;
import org.springframework.stereotype.Component;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Set;

@Component
public class FinEvidenceTodoProvider implements TodoProvider {
    private final FinEvidenceService service;
    private final SystemDirectory permissions;
    public FinEvidenceTodoProvider(FinEvidenceService service,SystemDirectory permissions){this.service=service;this.permissions=permissions;}
    @Override public String domain(){return "fr-fin-evidence";}
    @Override public List<TodoItem> list(PostSnapshot post){
        if(!"store".equals(post.orgType()) || !Set.of("finance","finance-lead").contains(post.roleCode())
            || !permissions.roleHasPermission(post.roleCode(),FinPermissions.QUERY)||!permissions.roleHasPermission(post.roleCode(),FinPermissions.REGISTER))return List.of();
        return service.missing(post).stream().map(o->new TodoItem(domain(),domain()+":"+o.type()+":"+o.id(),
            "补齐"+switch(o.type()){case "receipt"->"收款";case "payment"->"付款";default->"退款";}+"资料 · "+o.name(),
            o.missingNumber()?(o.missingVoucher()?"缺流水号、凭据":"缺流水号"):"缺凭据",Long.valueOf(o.amountCents()),true,null,
            "/pages/admin/finance-desk/index?view=flows&tab=ledger&scope=all&evidence=1&evidenceType="+o.type()+"&evidenceId="+o.id(),
            o.date()==null?null:LocalDate.parse(o.date()).atStartOfDay(ZoneId.of("Asia/Shanghai")).toOffsetDateTime())).toList();
    }
}
