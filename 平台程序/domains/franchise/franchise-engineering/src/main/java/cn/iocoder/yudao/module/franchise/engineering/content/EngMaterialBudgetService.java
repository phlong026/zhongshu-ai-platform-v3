package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.framework.common.util.json.JsonUtils;
import cn.iocoder.yudao.module.franchise.api.MaterialBudgetCostPort;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectDO;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.org.FranchiseRoles;
import cn.iocoder.yudao.module.franchise.org.ProjectLedgerVisibility;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.*;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.*;

/** One independent append-only budget stream per project; a budget save must not invalidate the opening form. */
@Service
public class EngMaterialBudgetService {
    private static final String AGGREGATE = "fr-eng-material-budget";
    private final JdbcTemplate jdbc;
    private final EngProjectService projects;
    private final FranchiseCommands commands;
    private final MaterialBudgetCostPort costs;

    public EngMaterialBudgetService(JdbcTemplate jdbc, EngProjectService projects, FranchiseCommands commands,
                                    MaterialBudgetCostPort costs) {
        this.jdbc = jdbc;
        this.projects = projects;
        this.commands = commands;
        this.costs = costs;
    }

    public record Line(String name, String spec, String unit, String quantity, String unitPrice) {
        public Long subtotal() {
            if (quantity.isEmpty() || unitPrice.isEmpty()) return null;
            return new BigDecimal(quantity).multiply(new BigDecimal(unitPrice)).movePointRight(2)
                    .setScale(0, RoundingMode.HALF_UP).longValueExact();
        }
    }
    public record Command(Long revision, String action, List<Line> lines, String reason) {}
    private record Intent(long projectId, long postId, Command command) {}
    private record Event(long revision, String date, String actorId, Command command) {}
    public record Version(long revision, String date, String actorId, String reason, List<Line> lines, long totalCents) {}

    static boolean canRead(PostSnapshot post, FrEngProjectDO project) {
        return FranchiseRoles.atStore(post) && (EngProjectService.isFinanceOrAbove(post)
                || FranchiseRoles.has(post, FranchiseRoles.ENGINEER)
                && (Objects.equals(project.getManagerUserId(), post.userId())
                || Objects.equals(project.getAssignedEngineerUserId(), post.userId())));
    }

    // Cancelled plans are still historical purchases. A new rule must not turn them into another first order.
    static String state(JdbcTemplate jdbc, long company, long project) {
        return jdbc.queryForObject("""
            SELECT CASE
              WHEN last.command='eng-budget-request' THEN 'PENDING'
              WHEN last.command IN ('eng-budget-confirm','eng-budget-approve','eng-budget-reject') THEN 'CONFIRMED'
              WHEN EXISTS(SELECT FROM fr_eng_material WHERE company_id=? AND project_id=?)
                OR EXISTS(SELECT FROM fr_eng_supply WHERE company_id=? AND project_id=?)
                OR EXISTS(SELECT FROM pf_command_event WHERE domain='franchise' AND org_id=?
                  AND aggregate_type='fr-eng-project' AND aggregate_id=? AND command='eng-material-plan') THEN 'LEGACY'
              WHEN last.command='eng-budget-save' THEN 'DRAFT'
              ELSE 'EMPTY' END
            FROM (SELECT 1) anchor LEFT JOIN LATERAL (
                SELECT command FROM pf_command_event
                WHERE domain='franchise' AND org_id=? AND aggregate_type=? AND aggregate_id=?
                ORDER BY revision DESC LIMIT 1
            ) last ON true
            """, String.class, company,project,company,project,company,project,company,AGGREGATE,project);
    }

    private List<Event> events(PostSnapshot post, long id) {
        return jdbc.query("""
            SELECT revision,to_char(occurred_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS date,
                   actor_user_id,payload
            FROM pf_command_event
            WHERE domain='franchise' AND org_id=? AND aggregate_type=? AND aggregate_id=?
            ORDER BY revision
            """, (rs,n) -> new Event(rs.getLong("revision"), rs.getString("date"),
                rs.getString("actor_user_id"), JsonUtils.parseObject(rs.getString("payload"), Intent.class).command()),
                post.orgId(),AGGREGATE,id);
    }

    private static Version version(Event event, Command source) {
        long cents = source.lines().stream().mapToLong(Line::subtotal).sum();
        return new Version(event.revision(),event.date(),event.actorId(),source.reason(),source.lines(),cents);
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Map<String,Object> detail(PostSnapshot post, long id) {
        var project = projects.requireProject(post,id);
        if (!canRead(post,project)) throw exception(ENGINEERING_FORBIDDEN);
        var events = events(post,id);
        String state = state(jdbc,post.orgId(),id);
        boolean manager = ProjectLedgerVisibility.isCurrentManager(post,project.getManagerUserId());
        boolean writable = FranchiseRoles.has(post,FranchiseRoles.ENGINEER) && !"LEGACY".equals(state)
                && !Set.of("DELIVERED","ARCHIVED").contains(project.getStatus());
        var result = new LinkedHashMap<String,Object>();
        result.put("projectId",String.valueOf(id));
        result.put("name",project.getName());
        result.put("projectStatus",project.getStatus());
        result.put("state",state);
        result.put("revision",events.isEmpty()?0:events.get(events.size()-1).revision());
        result.put("canEdit",writable);
        result.put("canReview",writable && manager);
        var versions = new ArrayList<Version>();
        var changes = new ArrayList<Map<String,Object>>();
        Event request = null;
        for (var event : events) {
            var command = event.command();
            switch (command.action()) {
                case "CONFIRM" -> versions.add(version(event,command));
                case "REQUEST" -> request=event;
                case "APPROVE","REJECT" -> {
                    if ("APPROVE".equals(command.action())) versions.add(version(event,request.command()));
                    changes.add(Map.of("request",version(request,request.command()),"action",command.action(),
                            "date",event.date(),"actorId",event.actorId(),"reply",command.reason()));
                    request=null;
                }
            }
        }
        if (request!=null) result.put("request",version(request,request.command()));
        if ("DRAFT".equals(state)) result.put("draft",events.get(events.size()-1).command().lines());
        result.put("versions",versions);
        result.put("changes",changes);
        // A budget editor is not necessarily authorized to see procurement costs.
        boolean showCosts = EngProjectService.isFinanceOrAbove(post)
                || manager && Objects.equals(project.getLedgerViewerUserId(),post.userId())
                && project.getLedgerVisibility()!=null && ProjectLedgerVisibility.COST.contains(project.getLedgerVisibility());
        result.put("canSeeCosts",showCosts);
        if (showCosts && !versions.isEmpty()) result.put("costs",costs.read(post,id));
        return result;
    }

    @Transactional(rollbackFor = Exception.class)
    public long save(PostSnapshot post, long id, Command cmd, String key) {
        if (!FranchiseRoles.atStore(post) || !FranchiseRoles.has(post,FranchiseRoles.ENGINEER))
            throw exception(ENGINEERING_FORBIDDEN);
        var project = projects.lockOwnedProject(post,id,"materials");
        if (cmd==null || cmd.revision()==null || cmd.revision()<0 || cmd.action()==null)
            throw exception(ENGINEERING_INPUT_INVALID,"请重新打开材料预算");
        String action=cmd.action();
        boolean review="APPROVE".equals(action) || "REJECT".equals(action);
        if (review && !ProjectLedgerVisibility.isCurrentManager(post,project.getManagerUserId()))
            throw exception(ENGINEERING_FORBIDDEN);
        key=commands.requireIdempotencyKey(key);
        var intent = new Intent(id,post.postId(),cmd);
        var replay=commands.replayed(post,key,intent);
        if (replay.isPresent()) return replay.get().getRevision();

        String state=state(jdbc,post.orgId(),id);
        long revision=jdbc.queryForObject("""
            SELECT coalesce(max(revision),0) FROM pf_command_event
            WHERE domain='franchise' AND org_id=? AND aggregate_type=? AND aggregate_id=?
            """,Long.class,post.orgId(),AGGREGATE,id);
        if (cmd.revision()!=revision) throw exception(STATE_VERSION_CONFLICT);
        boolean allowed=switch (action) {
            case "SAVE","CONFIRM" -> "EMPTY".equals(state) || "DRAFT".equals(state);
            case "REQUEST" -> "CONFIRMED".equals(state);
            case "APPROVE","REJECT" -> "PENDING".equals(state);
            default -> false;
        };
        if (!allowed) throw exception(ENGINEERING_INPUT_INVALID,"预算状态已变化，请核对原单");
        if (cmd.reason()==null || cmd.reason().length()>200
                || (("REQUEST".equals(action)||"REJECT".equals(action)) && cmd.reason().isBlank()))
            throw exception(ENGINEERING_INPUT_INVALID,"请填写变更或退回原因（200 字以内）");
        if (review) {
            // Approval always selects the locked proposal; the client cannot substitute another amount.
            if (cmd.lines()!=null && !cmd.lines().isEmpty()) throw exception(ENGINEERING_INPUT_INVALID,"变更内容不可替换");
        } else validate(cmd.lines(),"SAVE".equals(action));
        commands.record(post,AGGREGATE,id,revision+1,"eng-budget-"+action.toLowerCase(Locale.ROOT),intent,key);
        return revision+1;
    }

    /** Only use the specific formal quote frozen at acceptance; never the customer's latest quote.
     *  The standard area-based rows use quantity=1, unitText=customer price and are not a materials list. */
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public List<Line> quote(PostSnapshot post,long id) {
        if (!FranchiseRoles.atStore(post) || !FranchiseRoles.has(post,FranchiseRoles.ENGINEER))
            throw exception(ENGINEERING_FORBIDDEN);
        var project=projects.requireOwned(post,id,"materials");
        Long tenant=cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder.getTenantId();
        if (project.getSourceCustomerHandoverId()==null || project.getSaleContractId()==null || tenant==null)
            return List.of();
        var quotes=jdbc.queryForList("""
            SELECT q.items FROM fr_customer_engineering_handover h
            CROSS JOIN LATERAL jsonb_array_elements(h.frozen->'businessMaterials'->'sections') section
            CROSS JOIN LATERAL jsonb_array_elements(section->'entries') entry
            JOIN fr_sale_quote q ON q.id::text=entry->>'value' AND q.company_id=h.company_id
               AND q.customer_id=h.customer_id AND NOT q.deleted
            WHERE h.tenant_id=? AND h.company_id=? AND h.id=? AND h.customer_id=?
              AND h.status='ACCEPTED' AND h.project_id=? AND h.frozen->'paymentPlan'->>'contractId'=?
              AND section->>'code'='QUOTATION' AND section->>'status'='COMPLETED' AND entry->>'label'='报价原单编号'
            """,String.class,tenant,post.orgId(),project.getSourceCustomerHandoverId(),project.getCustomerId(),
                id,String.valueOf(project.getSaleContractId()));
        if (quotes.size()!=1) return List.of();
        var items=JsonUtils.parseTree(quotes.get(0));
        var rows=new ArrayList<Line>();
        for (String group:List.of("main","decor")) {
            for (var row : items.path(group)) {
                if (!"MATERIAL".equals(row.path("kind").asText()) || !"STORE".equals(row.path("payer").asText())
                        || row.has("qtyText") || row.has("unitText")) continue;
                String unit=row.path("unit").asText("").strip(), name=row.path("label").asText("").strip();
                String quantity=row.path("quantity").asText("");
                if (unit.isEmpty() || name.isEmpty() || !decimal(quantity,3,false)) continue;
                rows.add(new Line(name,row.path("spec").asText("").strip(),unit,quantity,""));
            }
        }
        return rows;
    }

    private static void validate(List<Line> lines, boolean draft) {
        if (lines==null || lines.isEmpty() || lines.size()>100)
            throw exception(ENGINEERING_INPUT_INVALID,"请填写 1 至 100 项材料");
        var names=new HashSet<List<String>>();
        long total=0;
        for (var line : lines) {
            if (line==null || !valid(line.name(),100) || line.name().isEmpty() || !valid(line.spec(),200)
                    || !valid(line.unit(),16) || !draft && line.unit().isEmpty())
                throw exception(ENGINEERING_INPUT_INVALID,"请核对材料名称、规格和单位");
            if (!names.add(List.of(line.name(),line.spec(),line.unit())))
                throw exception(ENGINEERING_INPUT_INVALID,"同名同规格同单位材料请合并填写");
            if (!decimal(line.quantity(),3,draft) || !decimal(line.unitPrice(),2,draft))
                throw exception(ENGINEERING_INPUT_INVALID,"请核对数量（最多三位小数）和预算单价（最多两位小数）");
            if (!line.quantity().isEmpty()) EngGuard.requireQuantity(new BigDecimal(line.quantity()));
            if (!line.unitPrice().isEmpty()) EngGuard.requirePositiveCents(new BigDecimal(line.unitPrice()));
            Long subtotal=line.subtotal();
            if (subtotal!=null && (subtotal<=0 || (total+=subtotal)>1_000_000_000_000L))
                throw exception(ENGINEERING_INPUT_INVALID,"预算小计至少 1 分，合计不能超过 100 亿元");
        }
    }

    private static boolean valid(String text,int size) {
        return text!=null && text.length()<=size && text.equals(text.strip());
    }

    private static boolean decimal(String text,int scale,boolean draft) {
        return text!=null && (draft && text.isEmpty() || text.matches("[0-9]{1,9}(\\.[0-9]{1,"+scale+"})?"));
    }
}
