package cn.iocoder.yudao.module.franchise.finance.todo;

import cn.iocoder.yudao.module.franchise.finance.FinProjectAccountingService;
import cn.iocoder.yudao.module.franchise.finance.FinPermissions;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.org.SystemDirectory;
import cn.iocoder.yudao.module.platform.workflow.TodoItem;
import cn.iocoder.yudao.module.platform.workflow.TodoProvider;
import org.springframework.stereotype.Component;
import java.util.List;
import java.util.Set;

@Component
public class ProjectAccountingReviewTodoProvider implements TodoProvider {
    private final FinProjectAccountingService accounting;
    private final SystemDirectory directory;
    public ProjectAccountingReviewTodoProvider(FinProjectAccountingService accounting,SystemDirectory directory){
        this.accounting=accounting;this.directory=directory;
    }
    @Override public String domain(){return "fr-project-accounting-review";}
    @Override public List<TodoItem> list(PostSnapshot post){return items(post,false);}
    @Override public List<TodoItem> listWithReadOnlyNotices(PostSnapshot post){return items(post,true);}
    private List<TodoItem> items(PostSnapshot post,boolean separateNotices){
        if(!"store".equals(post.orgType())||!Set.of("finance","finance-lead").contains(post.roleCode())
            ||!directory.roleHasPermission(post.roleCode(),FinPermissions.QUERY))return List.of();
        return accounting.review(post).stream().filter(r->r.ready()||separateNotices&&r.holdReason()!=null).map(r->r.ready()
            ? new TodoItem(domain(),domain()+":"+r.id(),"复核项目核算 · "+r.name(),"项目核算依据已变化",null,true,null,
                "/pages/admin/accounting/index?projectId="+r.id(),null)
            : new TodoItem(domain(),domain()+":hold:"+r.id(),r.holdReason()+" · "+r.name(),"仅查看已确认原单",null,false,null,
                "/pages/admin/accounting/index?projectId="+r.id()+"&reviewNotice=1",null)).toList();
    }
}
