package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.hutool.core.util.StrUtil;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngPlanNodeMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngSiteRecordDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngSiteRecordMapper;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.command.dal.CommandEventDO;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;

import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;
import static cn.iocoder.yudao.module.franchise.engineering.enums.FranchiseEngineeringErrorCodes.*;

/**
 * 现场记录：普通记录（note+多图资产）与更正（原值入 corrections；completion 记录不可在此更正，
 * 走节点更正——蓝本 site-correct :81）。前置=已实际开工。
 */
@Service
public class EngSiteRecordService {

    public static final String AGGREGATE = "fr-eng-project";
    private static final String SITE_COMMAND = "eng-site-record";

    private final EngProjectService projectService;
    private final FrEngPlanNodeMapper planNodes;
    private final FrEngSiteRecordMapper siteRecords;
    private final FranchiseCommands commands;
    private final org.springframework.jdbc.core.JdbcTemplate jdbcTemplate;
    private final EngPlanService planService; // M07-T04 批次#36：现场凭据域侧校验复用（同包）

    public EngSiteRecordService(EngProjectService projectService, FrEngPlanNodeMapper planNodes,
                                FrEngSiteRecordMapper siteRecords, FranchiseCommands commands,
                                org.springframework.jdbc.core.JdbcTemplate jdbcTemplate,
                                EngPlanService planService) {
        this.projectService = projectService;
        this.planNodes = planNodes;
        this.siteRecords = siteRecords;
        this.commands = commands;
        this.jdbcTemplate = jdbcTemplate;
        this.planService = planService;
    }

    public record SiteRecordCommand(Long nodeId, LocalDate occurredAt, String note, List<Long> fileAssetIds) {
    }

    public record CorrectCommand(String note, List<Long> fileAssetIds, String reason) {
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> create(PostSnapshot post, long projectId, SiteRecordCommand cmd, String idempotencyKey) {
        // Lock the same project row as node start before checking either side of the date chain.
        FrEngProjectDO project = projectService.lockOwnedProject(post, projectId, "site");
        // 重放输入=落账输入（评审十三 P1-3）：nodeId+note 两处同形
        Map<String, Object> payload = Map.of("nodeId", cmd.nodeId() == null ? "" : cmd.nodeId(),
                "note", StrUtil.nullToEmpty(cmd.note()));
        var replayed = commands.replayed(post, idempotencyKey, payload);
        if (replayed.isPresent()) {
            CommandEventDO event = replayed.get();
            requireReceiptScope(post, projectId, event);
            return createdResult(post, projectId, linkedRecord(post, projectId, cmd.nodeId(), event.getId()).orElse(null));
        }
        if (project.getActualStartAt() == null || StrUtil.isBlank(cmd.note())
                || cmd.fileAssetIds() == null || cmd.fileAssetIds().isEmpty() || cmd.fileAssetIds().size() > 9) {
            throw exception(ENGINEERING_INPUT_INVALID, "请在实际开工后填写现场记录并添加 1 至 9 张照片");
        }
        // M07-T04 批次#36：现场照片逐张域侧校验（假 ID/跨组织/未 ACCEPTED/类型不符全拒）
        for (Long assetId : cmd.fileAssetIds()) {
            planService.requireValidAsset(post, assetId,
                    java.util.Set.of("ENG_SITE_PHOTO"), "现场");
        }
        LocalDate date = cmd.occurredAt() == null ? LocalDate.now() : cmd.occurredAt();
        if (date.isAfter(LocalDate.now())) {
            throw exception(ENGINEERING_INPUT_INVALID, "现场记录日期不能晚于今天");
        }
        if (cmd.nodeId() == null) {
            if (date.isBefore(project.getActualStartAt())) {
                throw exception(ENGINEERING_INPUT_INVALID, "现场记录日期不能早于工程实际开工日期");
            }
        } else {
            FrEngPlanNodeDO node = planNodes.selectByProject(post.orgId(), projectId).stream()
                    .filter(n -> cmd.nodeId().equals(n.getId())).findFirst()
                    .orElseThrow(() -> exception(ENGINEERING_INPUT_INVALID, "请选择本项目的施工节点"));
            if (EngGuard.isBeforeNodeStart(node, date)) {
                throw exception(ENGINEERING_INPUT_INVALID, "现场记录日期不能早于节点实际开始日期");
            }
        }
        // R2 P1-6：10 列对 10 值表达式（HEAD 既有错位——FALSE 落 note 位、绑定数不符必执行失败）
        long recordId = cn.hutool.core.util.IdUtil.getSnowflakeNextId();
        jdbcTemplate.update("INSERT INTO fr_eng_site_record (id, company_id, project_id, node_id, "
                        + "occurred_at, note, completion, file_asset_ids, author_user_id, create_time) "
                        + "VALUES (?,?,?,?,?,?,FALSE,CAST(? AS jsonb),?,now())",
                recordId, post.orgId(), projectId, cmd.nodeId(),
                date, StrUtil.trim(cmd.note()),
                EngPlanService.JsonList.of(cmd.fileAssetIds().toArray()), post.userId());
        long revision = projectService.bumpRevision(post, project);
        commands.record(post, AGGREGATE, projectId, revision, SITE_COMMAND, payload, idempotencyKey);
        commands.previous(post, idempotencyKey, SITE_COMMAND, projectId).ifPresent(event -> {
            requireReceiptScope(post, projectId, event);
            // A competing write that reached the same event must not commit a second record,
            // even if the other binary does not yet write the new receipt link.
            if (!Objects.equals(event.getRevision(), revision)) {
                throw exception(cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT);
            }
            try {
                jdbcTemplate.update("UPDATE fr_eng_site_record SET request_event_id=? WHERE id=? AND company_id=?",
                        event.getId(), recordId, post.orgId());
            } catch (org.springframework.dao.DuplicateKeyException duplicateReceipt) {
                throw exception(cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.STATE_VERSION_CONFLICT);
            }
        });
        return createdResult(post, projectId, recordId);
    }

    /** Read only: NO_RECEIPT is not an acknowledgement that an in-flight attempt failed. */
    @Transactional(readOnly = true)
    public Map<String, Object> receipt(PostSnapshot post, long projectId, Long nodeId, String idempotencyKey) {
        EngGuard.requireOwner(projectService.requireProject(post, projectId), post.userId());
        var previous = commands.previous(post, idempotencyKey, SITE_COMMAND, projectId);
        if (previous.isEmpty()) return Map.of("state", "NO_RECEIPT");
        requireReceiptScope(post, projectId, previous.get());
        return linkedRecord(post, projectId, nodeId, previous.get().getId())
                .<Map<String, Object>>map(id -> Map.of("state", "SAVED", "recordId", Long.toString(id)))
                .orElseGet(() -> Map.of("state", "NO_RECEIPT"));
    }

    private void requireReceiptScope(PostSnapshot post, long projectId, CommandEventDO event) {
        if (!SITE_COMMAND.equals(event.getCommand()) || !AGGREGATE.equals(event.getAggregateType())
                || !Objects.equals(event.getAggregateId(), projectId) || !Objects.equals(event.getOrgId(), post.orgId())
                || !Objects.equals(event.getActorUserId(), post.userId()) || !Objects.equals(event.getActorPostId(), post.postId())) {
            throw exception(ENGINEERING_INPUT_INVALID, "现场记录不存在或无权核对");
        }
    }

    private Optional<Long> linkedRecord(PostSnapshot post, long projectId, Long nodeId, long eventId) {
        return jdbcTemplate.queryForList("SELECT id FROM fr_eng_site_record WHERE request_event_id=? "
                + "AND company_id=? AND project_id=? AND author_user_id=? AND completion=FALSE "
                + "AND (CAST(? AS BIGINT) IS NULL OR node_id=?)",
                Long.class, eventId, post.orgId(), projectId, post.userId(), nodeId, nodeId).stream().findFirst();
    }

    private Map<String, Object> createdResult(PostSnapshot post, long projectId, Long recordId) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("records", list(post, projectId));
        if (recordId != null) out.put("createdId", Long.toString(recordId));
        return out;
    }

    @Transactional(rollbackFor = Exception.class)
    public Map<String, Object> correct(PostSnapshot post, long recordId, CorrectCommand cmd, String idempotencyKey) {
        FrEngSiteRecordDO record = siteRecords.selectById(recordId);
        if (record == null || record.getCompanyId() != post.orgId()) {
            throw exception(ENGINEERING_INPUT_INVALID, "现场记录不存在");
        }
        projectService.requireOwned(post, record.getProjectId(), "site");
        var replayed = commands.replayed(post, idempotencyKey, Map.of("recordId", recordId));
        if (replayed.isPresent()) {
            return Map.of("records", list(post, record.getProjectId()));
        }
        if (Boolean.TRUE.equals(record.getCompletion())) {
            throw exception(ENGINEERING_INPUT_INVALID, "这是节点完成记录，请在本节点完成记录中更正");
        }
        if (StrUtil.isBlank(cmd.reason()) || StrUtil.isBlank(cmd.note())) {
            throw exception(ENGINEERING_INPUT_INVALID, "请填写更正原因和现场情况");
        }
        String corrections = EngPlanService.JsonList.append(record.getCorrections(), Map.of(
                "note", StrUtil.nullToEmpty(record.getNote()), "reason", cmd.reason(),
                "date", LocalDate.now().toString(), "actorUserId", post.userId()));
        // M07-T04 批次#36：更正补传照片同样逐张域侧校验（旁路封堵——与 node-correct 同口径）
        if (cmd.fileAssetIds() != null && !cmd.fileAssetIds().isEmpty()) {
            for (Long assetId : cmd.fileAssetIds()) {
                planService.requireValidAsset(post, assetId,
                        java.util.Set.of("ENG_SITE_PHOTO"), "现场更正");
            }
            jdbcTemplate.update("UPDATE fr_eng_site_record SET note = ?, corrections = CAST(? AS jsonb), "
                            + "file_asset_ids = CAST(? AS jsonb) WHERE id = ? AND company_id = ?",
                    StrUtil.trim(cmd.note()), corrections,
                    EngPlanService.JsonList.of(cmd.fileAssetIds().toArray()), recordId, post.orgId());
        } else {
            jdbcTemplate.update("UPDATE fr_eng_site_record SET note = ?, corrections = CAST(? AS jsonb) "
                    + "WHERE id = ? AND company_id = ?", StrUtil.trim(cmd.note()), corrections, recordId, post.orgId());
        }
        commands.record(post, AGGREGATE, record.getProjectId(),
                projectService.bumpRevision(post, projectService.requireProject(post, record.getProjectId())),
                "eng-site-correct",
                Map.of("recordId", recordId), idempotencyKey);
        return Map.of("records", list(post, record.getProjectId()));
    }

    public List<Map<String, Object>> list(PostSnapshot post, long projectId) {
        projectService.requireProject(post, projectId);
        List<Map<String, Object>> rows = new ArrayList<>();
        for (FrEngSiteRecordDO r : siteRecords.selectByProject(post.orgId(), projectId)) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", r.getId());
            row.put("nodeId", r.getNodeId());
            row.put("occurredAt", r.getOccurredAt());
            row.put("note", r.getNote());
            row.put("completion", r.getCompletion());
            row.put("result", r.getResult());
            row.put("reviewMode", r.getReviewMode());
            row.put("fileAssetIds", r.getFileAssetIds());
            row.put("corrections", r.getCorrections());
            rows.add(row);
        }
        return rows;
    }
}
