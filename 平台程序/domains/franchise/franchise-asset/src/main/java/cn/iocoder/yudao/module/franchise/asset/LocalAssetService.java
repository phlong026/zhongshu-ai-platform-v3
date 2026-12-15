package cn.iocoder.yudao.module.franchise.asset;

import cn.hutool.core.util.IdUtil;
import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.api.AssetAccessPort;
import cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort;
import cn.iocoder.yudao.module.franchise.api.CommissionDeliverableAccessPort;
import cn.iocoder.yudao.module.franchise.api.CommissionDeliverableAccessPort.Slot;
import cn.iocoder.yudao.module.franchise.api.CustomerHandoverMaterialAccessPort;
import cn.iocoder.yudao.module.franchise.api.HeadquartersDocumentAccessPort;
import cn.iocoder.yudao.module.franchise.api.EngineeringDocumentAccessPort;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Lazy;
import org.springframework.lang.Nullable;
import cn.iocoder.yudao.module.platform.authz.CurrentPost;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;

import static cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.RESOURCE_FORBIDDEN;
import static cn.iocoder.yudao.framework.common.exception.util.ServiceExceptionUtil.exception;

/** B 自有资产：短事务领取/固化，事务外读取扫描；验证 token 对结果发布做 fencing。 */
@Service
@Slf4j
@ConditionalOnProperty(name = "platform.legacy-design-bridge.enabled", havingValue = "false")
public class LocalAssetService implements AssetAccessPort {
    private static final long UPLOAD_TTL = 900;
    private static final long DOWNLOAD_TTL = 300;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Map<String, Long> MAX_BYTES = Map.of(
            "FIN_VOUCHER", 20L << 20, "ENG_DRAWING", 30L << 20, "ENG_SITE_PHOTO", 10L << 20,
            "CONTRACT_ATTACHMENT", 20L << 20, "CONTENT_ASSET", 50L << 20, "DESIGN_REFERENCE", 20L << 20, "DESIGN_DELIVERABLE", 20L << 20,
            "BUSINESS_DOCUMENT", 300L << 20);
    private final AssetSpool spool = new AssetSpool(java.nio.file.Path.of(System.getProperty("platform.asset.spool-dir",
            java.nio.file.Path.of(System.getProperty("user.home"),".zhongshu","asset-spool").toString())),
            Long.getLong("platform.asset.spool-max-bytes",768L << 20));
    private final DocumentUploadParts parts = new DocumentUploadParts(spool);

    @org.springframework.scheduling.annotation.Scheduled(fixedDelay = 60_000)
    public void expireDocumentUploads() {
        parts.discardBefore(System.currentTimeMillis() - DocumentUploadParts.IDLE_MILLIS);
    }

    @jakarta.annotation.PreDestroy
    void releaseDocumentUploads() { parts.discardBefore(Long.MAX_VALUE); }

    @jakarta.annotation.PostConstruct
    void recoverSpool() throws java.io.IOException { spool.recover(); }

    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final ObjectStoragePort storage;
    private final AssetContentScanner scanner;
    private final ContentMediaNormalizer mediaNormalizer = new ContentMediaNormalizer();
    private final CurrentPost posts;
    private final StoreServiceAccountPort accounts;
    private final CommissionDeliverableAccessPort deliverables;
    private java.util.List<cn.iocoder.yudao.module.franchise.api.AssetVisibilityPort> visibilityPolicies = java.util.List.of();
    private cn.iocoder.yudao.module.franchise.api.CustomerWorkflowAssetScopePort workflowScopes;
    private CustomerHandoverMaterialAccessPort customerHandovers;
    private HeadquartersDocumentAccessPort headquartersDocuments;
    private EngineeringDocumentAccessPort projectDocuments;

    @Autowired(required = false)
    public void setProjectDocuments(EngineeringDocumentAccessPort scope) { projectDocuments = scope; }

    @Autowired(required = false)
    public void setHeadquartersDocuments(HeadquartersDocumentAccessPort access) {
        this.headquartersDocuments = access;
    }

    private cn.iocoder.yudao.module.franchise.api.ContractDocumentAccessPort contractScopes;

    @Autowired(required = false)
    public void setContractScopes(cn.iocoder.yudao.module.franchise.api.ContractDocumentAccessPort scopes) {
        this.contractScopes = scopes;
    }

    @Autowired(required = false)
    public void setWorkflowScopes(cn.iocoder.yudao.module.franchise.api.CustomerWorkflowAssetScopePort scopes) {
        this.workflowScopes = scopes;
    }

    @Autowired(required = false)
    public void setCustomerHandovers(@Lazy CustomerHandoverMaterialAccessPort scopes) {
        this.customerHandovers = scopes;
    }

    @Autowired(required = false)
    public void setVisibilityPolicies(java.util.List<cn.iocoder.yudao.module.franchise.api.AssetVisibilityPort> policies) {
        this.visibilityPolicies = java.util.List.copyOf(policies);
    }

    public LocalAssetService(DataSource dataSource, PlatformTransactionManager transactions,
                             ObjectStoragePort storage, AssetContentScanner scanner,
                             CurrentPost posts, StoreServiceAccountPort accounts) {
        this(dataSource, transactions, storage, scanner, posts, accounts, null);
    }

    @Autowired
    public LocalAssetService(DataSource dataSource, PlatformTransactionManager transactions,
                             ObjectStoragePort storage, AssetContentScanner scanner,
                             CurrentPost posts, StoreServiceAccountPort accounts,
                             @Nullable CommissionDeliverableAccessPort deliverables) {
        this.deliverables = deliverables;
        this.jdbc = new JdbcTemplate(dataSource);
        this.tx = new TransactionTemplate(transactions);
        this.tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.storage = storage;
        this.scanner = scanner;
        this.posts = posts;
        this.accounts = accounts;
    }

    private record Asset(long id, long tenant, long org, long account, long user, long post,
                         String type, String mime, long size, String sha, String uploadKey,
                         String objectKey, String status, String reason, String validationToken,
                         long acceptedSize, String acceptedSha) {
        String contentMime() { return "CONTENT_ASSET".equals(type) ? ContentMediaNormalizer.outputMime(mime) : mime; }
    }
    public record DownloadContent(byte[] bytes, String mimeType) { }

    @Override
    public UploadTicketView createUploadTicket(Actor actor, String type, String mime, long size, String sha) {
        long tenant = authorize(actor);
        requireUpload(actor,type,null);
        if (!mimeAllowed(type, mime) || size <= 0 || size > MAX_BYTES.getOrDefault(type, 0L)
                || !isSha256(sha)) throw invalid("上传类型、大小或 SHA-256 无效");
        long id = IdUtil.getSnowflakeNextId();
        String token = token();
        String key = "franchise/" + tenant + "/" + actor.orgId() + "/uploads/" + id + extension(mime);
        boolean chunked = "BUSINESS_DOCUMENT".equals(type) && size > DocumentUploadParts.PART_BYTES;
        long ttl = chunked ? 3600 : UPLOAD_TTL;
        String storageUrl = chunked ? null : storage.presignUploadUrl(key, ttl);
        boolean proxy = chunked || storageUrl.startsWith("local://");
        db("issue-upload", id, () -> tx.execute(status -> {
            jdbc.update("INSERT INTO fr_asset (id,tenant_id,org_id,service_account_id,creator_user_id,creator_post_id,"
                            + "asset_type,declared_mime,size_bytes,sha256,upload_key) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                    id, tenant, actor.orgId(), actor.serviceAccountId(), actor.userId(), actor.postId(),
                    type, mime, size, sha.toLowerCase(java.util.Locale.ROOT), key);
            jdbc.update("INSERT INTO fr_asset_upload_ticket (token_hash,asset_id,tenant_id,org_id,user_id,post_id,expires_at,upload_mode)"
                            + " VALUES (?,?,?,?,?,?,?,?)", hash(token), id, tenant, actor.orgId(), actor.userId(), actor.postId(),
                    Timestamp.from(Instant.now().plusSeconds(ttl)), proxy ? "PROXY" : "DIRECT");
            return null;
        }));
        return new UploadTicketView(id, proxy
                ? "/admin-api/franchise/assets/" + id + "/content?token=" + token : storageUrl);
    }

    @Override
    public long importContentImage(Actor actor, byte[] bytes, String mimeType) {
        long tenant = authorize(actor);
        requireChannel(actor, "CONTENT_ASSET");
        if (bytes == null || bytes.length == 0 || bytes.length > (10 << 20)
                || !Set.of("image/png", "image/jpeg").contains(mimeType)) throw invalid("生成封面图片格式或大小无效");
        // The grant stays inside this method; generated bytes use exactly the regular completion scanner.
        var ticket = createUploadTicket(actor, "CONTENT_ASSET", mimeType, bytes.length, hash(bytes));
        Asset asset = owned(tenant, actor, ticket.assetId());
        try (var reservation = spool.reserve(bytes.length); var file = reservation.file()) {
            file.copy(new java.io.ByteArrayInputStream(bytes), bytes.length);
            storage.putObject(asset.uploadKey(), file.path);
            db("import-image", asset.id(), () -> jdbc.update("UPDATE fr_asset_upload_ticket SET consumed_at=CURRENT_TIMESTAMP,"
                    + "completed_at=CURRENT_TIMESTAMP WHERE asset_id=? AND tenant_id=? AND org_id=? AND user_id=? AND post_id=?",
                    asset.id(), tenant, actor.orgId(), actor.userId(), actor.postId()));
        } catch (IOException error) {
            throw invalid("生成封面保存暂未完成，请重试");
        }
        var result = completeUpload(actor, asset.id());
        if ("REJECTED".equals(result.uploadStatus()))
            throw new AssetAccessPort.ContentRejectedException("生成封面未通过图片校验，请重新选择封面");
        if (!"ACCEPTED".equals(result.uploadStatus())) throw invalid("生成封面校验暂未完成，请继续核对");
        return asset.id();
    }

    public void receiveUpload(Actor actor, long id, String token, InputStream input) {
        receive(actor, id, token, null, input);
    }

    public void receiveUploadPart(Actor actor, long id, String token, long offset, InputStream input) {
        receive(actor, id, token, offset, input);
    }

    private void receive(Actor actor, long id, String token, Long offset, InputStream input) {
        long tenant = authorize(actor);
        Asset asset = owned(tenant, actor, id);
        requireUpload(actor,asset.type(),asset);
        if (!"PENDING".equals(asset.status())) throw exception(RESOURCE_FORBIDDEN);
        if (!validUploadTicket(tenant, actor, id, token)) throw exception(RESOURCE_FORBIDDEN);
        try {
            if (offset != null) {
                if (!"BUSINESS_DOCUMENT".equals(asset.type())) throw invalid("该资料不支持分块上传");
                try (var complete = parts.append(id, asset.size(), offset, input)) {
                    if (complete != null) publishUpload(actor, asset, token, complete.file, complete.file.integrity(asset.size()));
                }
            } else {
                try (var reservation = spool.reserve(asset.size()); var file = reservation.file()) {
                    publishUpload(actor, asset, token, file, file.copy(input, asset.size()));
                }
            }
        } catch (AssetSpool.CapacityBusy e) {
            throw invalid("暂存空间繁忙，请使用原上传票据重试");
        } catch (IOException e) {
            log.warn("B asset upload read failed tenant={} org={} asset={} error={}", tenant, actor.orgId(), id, e.getClass().getSimpleName());
            throw invalid("上传读取失败，请重新申请票据");
        }
    }

    // Both paths must verify the complete bytes before competing to consume the one-use ticket.
    private void publishUpload(Actor actor, Asset asset, String token, AssetUploadFile file, AssetUploadFile.Integrity received) {
        long id = asset.id();
        long tenant = asset.tenant();
        if (received.size() != asset.size() || !asset.sha().equals(received.sha())) throw invalid("上传大小或摘要不匹配");
        int consumed = db("consume-upload", id, () -> jdbc.update("UPDATE fr_asset_upload_ticket SET consumed_at=CURRENT_TIMESTAMP"
                        + " WHERE token_hash=? AND asset_id=? AND tenant_id=? AND org_id=? AND user_id=? AND post_id=?"
                        + " AND upload_mode='PROXY' AND consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP", hash(token), id, tenant,
                actor.orgId(), actor.userId(), actor.postId()));
        if (consumed != 1) throw exception(RESOURCE_FORBIDDEN);
        try {
            storage.putObject(asset.uploadKey(), file.path);
            db("finish-upload", id, () -> jdbc.update("UPDATE fr_asset_upload_ticket SET completed_at=CURRENT_TIMESTAMP"
                    + " WHERE token_hash=? AND asset_id=? AND tenant_id=? AND org_id=? AND consumed_at IS NOT NULL",
                    hash(token), id, tenant, actor.orgId()));
        } catch (RuntimeException e) {
            log.warn("B asset upload write failed tenant={} org={} asset={} error={}", tenant, actor.orgId(), id, e.getClass().getSimpleName());
            // 写入失败不把未就绪字节送进完整性审查。重试仍必须原票据、原操作者且未过期。
            db("release-upload", id, () -> jdbc.update("UPDATE fr_asset_upload_ticket SET consumed_at=NULL"
                    + " WHERE token_hash=? AND asset_id=? AND tenant_id=? AND org_id=? AND completed_at IS NULL",
                    hash(token), id, tenant, actor.orgId()));
            throw invalid("对象写入失败，请重试上传");
        }
    }

    private boolean validUploadTicket(long tenant, Actor actor, long id, String token) {
        if (token == null || token.length() != 64) return false;
        return db("check-upload-ticket", id, () -> jdbc.queryForObject("SELECT count(*) FROM fr_asset_upload_ticket"
                        + " WHERE token_hash=? AND asset_id=? AND tenant_id=? AND org_id=? AND user_id=? AND post_id=?"
                        + " AND upload_mode='PROXY' AND consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP", Integer.class,
                hash(token), id, tenant, actor.orgId(), actor.userId(), actor.postId())) == 1;
    }

    @Override
    public AssetCompleted completeUpload(Actor actor, long id) {
        long tenant = authorize(actor);
        Asset original = owned(tenant, actor, id);
        requireUpload(actor,original.type(),original);
        if ("ACCEPTED".equals(original.status()) || "REJECTED".equals(original.status())) return completed(original);
        String validation = UUID.randomUUID().toString();
        int claimed = db("claim-validation", id, () -> tx.execute(status -> {
            int updated = jdbc.update("UPDATE fr_asset SET upload_status='VALIDATING',validation_token=?,validation_started_at=CURRENT_TIMESTAMP,"
                            + "update_time=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND org_id=? AND deleted=FALSE AND "
                            + "(upload_status='PENDING' OR (upload_status='VALIDATING' AND validation_started_at<?))"
                            + " AND EXISTS (SELECT 1 FROM fr_asset_upload_ticket t WHERE t.asset_id=fr_asset.id"
                            + " AND t.tenant_id=fr_asset.tenant_id AND t.org_id=fr_asset.org_id"
                            + " AND ((t.upload_mode='PROXY' AND t.completed_at IS NOT NULL)"
                            + " OR (t.upload_mode='DIRECT' AND (t.consumed_at IS NOT NULL OR t.expires_at>CURRENT_TIMESTAMP))))",
                    validation, id, tenant, actor.orgId(), Timestamp.from(Instant.now().minusSeconds(600)));
            if (updated == 1) jdbc.update("UPDATE fr_asset_upload_ticket SET consumed_at=COALESCE(consumed_at,CURRENT_TIMESTAMP)"
                    + " WHERE asset_id=? AND tenant_id=? AND org_id=?", id, tenant, actor.orgId());
            return updated;
        }));
        if (claimed != 1) {
            Asset current = owned(tenant, actor, id);
            if (Set.of("VALIDATING", "ACCEPTED", "REJECTED").contains(current.status())) return completed(current);
            throw invalid("资产尚未上传完成，请重试");
        }
        // DWG/DXF use image/vnd.* but must retain the original drawing, without an ImageIO output reservation.
        boolean image = Set.of("image/jpeg", "image/png").contains(original.mime());
        boolean media = "CONTENT_ASSET".equals(original.type());
        boolean normalize = image || media;
        long outputLimit = normalize ? MAX_BYTES.get(original.type()) : 0;
        boolean heif = Set.of("image/heic", "image/heif", "image/avif").contains(original.mime());
        boolean checkingUpload = true;
        try (var reservation=spool.reserve(original.size()+outputLimit*(heif ? 2 : 1)+(media ? 4L << 20 : 0));
             var raw=reservation.file(); var sanitized=normalize ? reservation.file() : null) {
            String rejection = null;
            AssetUploadFile.Integrity verified = null;
            if (!storage.hasSize(original.uploadKey(), original.size())) rejection = "SIZE_MISMATCH";
            if (rejection == null) {
                try (var input = storage.getObject(original.uploadKey())) {
                    verified = raw.copy(input, original.size());
                }
                if (verified.size() != original.size()) rejection = "SIZE_MISMATCH";
                else if (!original.sha().equals(verified.sha())) rejection = "SHA256_MISMATCH";
            }
            checkingUpload = false;
            if (rejection == null) rejection = media
                    ? mediaNormalizer.normalize(original.mime(), raw.path, sanitized.path, outputLimit, scanner)
                    : scanner.scan(original.mime(), raw.path, image ? sanitized.path : null, outputLimit);
            if (rejection == null && normalize) {
                long limit = MAX_BYTES.get(original.type());
                verified = sanitized.integrity(limit);
                if (verified.size() > limit) rejection = "SANITIZED_SIZE_LIMIT";
            }
            String acceptedKey = null;
            if (rejection == null) {
                acceptedKey = "franchise/" + tenant + "/" + actor.orgId() + "/accepted/" + id + "/" + validation + extension(original.contentMime());
                storage.putObject(acceptedKey, normalize ? sanitized.path : raw.path);
            }
            String finalReason = truncate(rejection, 1024);
            String finalScan = rejection == null ? "PASSED:integrity,magic,pixel,metadata,malware-marker" : truncate(rejection, 2048);
            String finalKey = acceptedKey;
            AssetUploadFile.Integrity accepted = verified;
            String finalStatus = rejection == null ? "ACCEPTED" : "REJECTED";
            int changed = db("finish-validation", id, () -> tx.execute(status -> {
                int updated = jdbc.update("UPDATE fr_asset SET upload_status=?,object_key=?,accepted_size_bytes=?,accepted_sha256=?,"
                                + "rejected_reason=?,scan_result=?,validation_token=NULL,update_time=CURRENT_TIMESTAMP"
                                + " WHERE id=? AND tenant_id=? AND org_id=? AND upload_status='VALIDATING' AND validation_token=?",
                        finalStatus, finalKey, finalKey == null ? null : accepted.size(), finalKey == null ? null : accepted.sha(),
                        finalReason, finalScan, id, tenant, actor.orgId(), validation);
                if (updated == 1) jdbc.update("UPDATE fr_asset_upload_ticket SET consumed_at=COALESCE(consumed_at,CURRENT_TIMESTAMP)"
                        + " WHERE asset_id=? AND tenant_id=? AND org_id=?", id, tenant, actor.orgId());
                return updated;
            }));
            if (changed != 1) throw invalid("校验已被新的处理接管，请重新读取状态");
            if (rejection != null) log.warn("B asset rejected tenant={} org={} asset={} reason={}", tenant, actor.orgId(), id, finalReason);
            return new AssetCompleted(id, finalStatus, finalReason);
        } catch (IOException | RuntimeException e) {
            boolean missing = checkingUpload && e instanceof ObjectStorageException storageError
                    && storageError.reason() == ObjectStorageException.Reason.NOT_FOUND;
            log.warn("B asset validation failed tenant={} org={} asset={} error={}", tenant, actor.orgId(), id, e.getClass().getSimpleName());
            db("release-validation", id, () -> tx.execute(status -> {
                int released = jdbc.update("""
                        UPDATE fr_asset SET upload_status='PENDING',validation_token=NULL,update_time=CURRENT_TIMESTAMP
                        WHERE id=? AND tenant_id=? AND org_id=? AND upload_status='VALIDATING' AND validation_token=?
                        """, id, tenant, actor.orgId(), validation);
                if (released == 1 && missing) {
                    // Undo only this validation's first claim so an absent PUT cannot extend the signed ticket's expiry.
                    jdbc.update("""
                            UPDATE fr_asset_upload_ticket SET consumed_at=NULL
                            WHERE asset_id=? AND tenant_id=? AND org_id=? AND upload_mode='DIRECT'
                              AND consumed_at=(SELECT validation_started_at FROM fr_asset WHERE id=?)
                            """, id, tenant, actor.orgId(), id);
                }
                return released;
            }));
            if (missing) throw invalid("资产尚未上传完成，请重试");
            throw invalid(e instanceof IOException && e.getMessage() != null && e.getMessage().startsWith("媒体")
                    ? e.getMessage() : "资产校验暂未完成，请重试");
        }
    }

    @Override
    public DownloadUrlView createDownloadUrl(Actor actor, long id) {
        long tenant = authorize(actor);
        Asset asset = accepted(tenant, actor, id);
        requireChannel(actor, asset.type());
        String refs = genericProjectReferences(asset);
        String token = issueDownload(tenant, actor, id, refs);
        return new DownloadUrlView("/admin-api/franchise/assets/" + id + "/content?token=" + token,
                Instant.now().plusSeconds(DOWNLOAD_TTL).toEpochMilli());
    }

    @Override
    public DownloadUrlView createProjectDownloadUrl(Actor actor, long projectId, long assetId) {
        long tenant = authorize(actor);
        var file = projectFile(tenant, actor, projectId, assetId);
        String token = token();
        Instant expires = Instant.now().plusSeconds(DOWNLOAD_TTL);
        db("issue-project-document", assetId, () -> jdbc.update("""
                INSERT INTO fr_asset_download_ticket(token_hash,asset_id,tenant_id,org_id,user_id,post_id,expires_at,scope_project_id,scope_contract_id)
                VALUES (?,?,?,?,?,?,?,?,?)
                """, hash(token), assetId, tenant, actor.orgId(), actor.userId(), actor.postId(), Timestamp.from(expires), projectId, file.contractId()));
        return new DownloadUrlView("/admin-api/franchise/assets/" + assetId + "/content?token=" + token, expires.toEpochMilli());
    }

    private record ProjectFile(Asset asset, Long contractId) {}

    @Override public boolean canReadProjectDocument(Actor actor, long projectId, long assetId, boolean signedContract) {
        try {
            var file = projectFile(authorize(actor), actor, projectId, assetId);
            return !signedContract || file.contractId() != null;
        } catch (ServiceException error) {
            if (RESOURCE_FORBIDDEN.getCode().equals(error.getCode())) return false;
            throw error;
        }
    }

    private Asset currentProjectFile(long tenant, Actor actor, long projectId, long id, Long contractId) {
        var file = projectFile(tenant, actor, projectId, id);
        if (!java.util.Objects.equals(file.contractId(), contractId)) throw exception(RESOURCE_FORBIDDEN);
        return file.asset();
    }

    private ProjectFile projectFile(long tenant, Actor actor, long projectId, long assetId) {
        if (projectDocuments == null) throw exception(RESOURCE_FORBIDDEN);
        Asset asset = accepted(tenant, actor, assetId);
        var reference = db("authorize-project-document", assetId,
                () -> projectDocuments.requireProjectFile(posts.require(), projectId, assetId));
        if (reference.contractId() != null) {
            if (contractScopes == null || !"CONTRACT_ATTACHMENT".equals(asset.type())) throw exception(RESOURCE_FORBIDDEN);
            contractScopes.requireFrozenReference(posts.require(), reference.customerId(), reference.contractId(), assetId);
        } else {
            // An explicitly filed attachment retains its customer ACL even when its engineering role differs from sales.
            // An authorized finance reader may open this exact project settlement proof, not the drawing channel.
            String role = posts.require().roleCode();
            boolean settlementFinance = reference.settlementUploader() != null
                    && reference.settlementUploader() == asset.user()
                    && "ENG_DRAWING".equals(asset.type())
                    && ("finance".equals(role) || "finance-lead".equals(role));
            if (!settlementFinance && (!reference.projectContract() || !"CONTRACT_ATTACHMENT".equals(asset.type()))) {
                requireChannel(actor, asset.type());
            }
            requireContractAssetVisibility(asset);
        }
        return new ProjectFile(asset, reference.contractId());
    }

    private String genericProjectReferences(Asset asset) {
        requireContractAssetVisibility(asset);
        if (projectDocuments == null) {
            if (Set.of("ENG_DRAWING", "ENG_SITE_PHOTO").contains(asset.type())) throw exception(RESOURCE_FORBIDDEN);
            return null;
        }
        var references = db("authorize-legacy-project-document", asset.id(),
                () -> projectDocuments.readableLegacyProjects(posts.require(), asset.id()));
        return references.isEmpty() ? null : hash(references.toString());
    }

    @Override
    public DownloadUrlView createContractDownloadUrl(Actor actor, long contractId, long assetId) {
        long tenant = authorize(actor);
        Asset asset = accepted(tenant, actor, assetId);
        requireContractScope(contractId, asset);
        requireChannel(actor, asset.type());
        String token = token();
        db("issue-contract-download", assetId, () -> jdbc.update("INSERT INTO fr_asset_download_ticket"
                        + " (token_hash,asset_id,tenant_id,org_id,user_id,post_id,expires_at,scope_contract_id)"
                        + " VALUES (?,?,?,?,?,?,?,?)", hash(token), assetId, tenant, actor.orgId(), actor.userId(), actor.postId(),
                Timestamp.from(Instant.now().plusSeconds(DOWNLOAD_TTL)), contractId));
        return new DownloadUrlView("/admin-api/franchise/assets/" + assetId + "/content?token=" + token,
                Instant.now().plusSeconds(DOWNLOAD_TTL).toEpochMilli());
    }

    private void requireContractScope(long contractId, Asset asset) {
        if (contractScopes == null || !"CONTRACT_ATTACHMENT".equals(asset.type())) throw exception(RESOURCE_FORBIDDEN);
        contractScopes.requireReadable(posts.require(), contractId, asset.id());
    }
    private void requireContractAssetVisibility(Asset asset) {
        if (!"CONTRACT_ATTACHMENT".equals(asset.type())) return;
        if (contractScopes == null) throw exception(RESOURCE_FORBIDDEN);
        contractScopes.requireAssetReadable(posts.require(), asset.id());
    }

    @Override
    public DownloadUrlView createWorkflowDownloadUrl(Actor actor, long customerId, String stepCode, long assetId) {
        long tenant = authorize(actor);
        requireWorkflowScope(customerId, stepCode, assetId);
        requireWorkflowType(accepted(tenant, actor, assetId));
        String token = token();
        db("issue-workflow-download", assetId, () -> jdbc.update("INSERT INTO fr_asset_download_ticket"
                        + " (token_hash,asset_id,tenant_id,org_id,user_id,post_id,expires_at,scope_customer_id,scope_workflow_step)"
                        + " VALUES (?,?,?,?,?,?,?,?,?)", hash(token), assetId, tenant, actor.orgId(), actor.userId(), actor.postId(),
                Timestamp.from(Instant.now().plusSeconds(DOWNLOAD_TTL)), customerId, stepCode));
        return new DownloadUrlView("/admin-api/franchise/assets/" + assetId + "/content?token=" + token,
                Instant.now().plusSeconds(DOWNLOAD_TTL).toEpochMilli());
    }

    private void requireWorkflowScope(long customerId, String step, long assetId) {
        if (workflowScopes == null) throw exception(RESOURCE_FORBIDDEN);
        workflowScopes.requireReadable(posts.require(), customerId, step, assetId);
    }
    private void requireWorkflowType(Asset asset) {
        if (!java.util.Set.of("BUSINESS_DOCUMENT", "DESIGN_REFERENCE").contains(asset.type())) throw exception(RESOURCE_FORBIDDEN);
    }

    @Override
    public DownloadUrlView createCommissionDownloadUrl(Actor actor, long commissionId, int dispatchSeq, Slot slot) {
        long tenant = authorize(actor);
        var ref = requireScope(commissionId, dispatchSeq, slot);
        scopedAsset(tenant, actor, ref);
        return issuePacketTicket(tenant, actor, ref.assetId(), ref.ownerOrgId(), commissionId, dispatchSeq, slot.name());
    }

    @Override
    public DownloadUrlView createHandoverMaterialDownloadUrl(Actor actor, long commissionId, int version, String stepCode, long assetId) {
        long tenant = authorize(actor);
        materialAsset(tenant, actor, new MaterialScope(MaterialSource.COMMISSION, commissionId, version, stepCode), assetId);
        return issuePacketTicket(tenant, actor, assetId, actor.orgId(), commissionId, version, "MAT:" + stepCode);
    }

    @Override
    public DownloadUrlView createCustomerHandoverMaterialDownloadUrl(Actor actor, long customerId, int version, String stepCode, long assetId) {
        long tenant = authorize(actor);
        materialAsset(tenant, actor, new MaterialScope(MaterialSource.CUSTOMER, customerId, version, stepCode), assetId);
        String token = token();
        Instant expiry = Instant.now().plusSeconds(DOWNLOAD_TTL);
        db("issue-customer-handover-ticket", assetId, () -> jdbc.update("INSERT INTO fr_asset_download_ticket"
                        + " (token_hash,asset_id,tenant_id,org_id,user_id,post_id,expires_at,scope_customer_id,scope_workflow_step,scope_handover_version)"
                        + " VALUES (?,?,?,?,?,?,?,?,?,?)", hash(token), assetId, tenant, actor.orgId(), actor.userId(), actor.postId(),
                Timestamp.from(expiry), customerId, stepCode, version));
        return new DownloadUrlView("/admin-api/franchise/assets/" + assetId + "/content?token=" + token, expiry.toEpochMilli());
    }

    private DownloadUrlView issuePacketTicket(long tenant, Actor actor, long assetId, long ownerOrgId,
                                               long commissionId, int version, String slot) {
        String token = token();
        Instant expiry = Instant.now().plusSeconds(DOWNLOAD_TTL);
        db("issue-scoped-download", assetId, () -> jdbc.update("INSERT INTO fr_asset_download_ticket"
                        + " (token_hash,asset_id,tenant_id,org_id,user_id,post_id,expires_at,owner_org_id,"
                        + "scope_commission_id,scope_dispatch_seq,scope_slot) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                hash(token), assetId, tenant, actor.orgId(), actor.userId(), actor.postId(), Timestamp.from(expiry),
                ownerOrgId, commissionId, version, slot));
        return new DownloadUrlView("/admin-api/franchise/assets/" + assetId + "/content?token=" + token, expiry.toEpochMilli());
    }

    private enum MaterialSource { CUSTOMER, COMMISSION }
    private record MaterialScope(MaterialSource source, long id, int version, String step) {}

    private Asset materialAsset(long tenant, Actor actor, MaterialScope scope, long id) {
        if (scope.id() <= 0 || scope.version() <= 0 || id <= 0 || scope.step() == null) throw exception(RESOURCE_FORBIDDEN);
        String step = scope.step();
        if (scope.source() == MaterialSource.CUSTOMER) {
            if (customerHandovers == null) throw exception(RESOURCE_FORBIDDEN);
            customerHandovers.requireBusinessMaterial(posts.require(), scope.id(), scope.version(), step, id);
        } else {
            if (deliverables == null) throw exception(RESOURCE_FORBIDDEN);
            deliverables.requireBusinessMaterial(posts.require(), scope.id(), scope.version(), step, id);
        }
        Asset asset = loadOwned(tenant, actor.orgId(), actor.serviceAccountId(), id);
        if (asset == null || !"ACCEPTED".equals(asset.status()) || asset.objectKey() == null
                || asset.acceptedSize() <= 0 || !isSha256(asset.acceptedSha())) throw exception(RESOURCE_FORBIDDEN);
        if ("CONTRACT".equals(step)) {
            if (!"CONTRACT_ATTACHMENT".equals(asset.type())) throw exception(RESOURCE_FORBIDDEN);
        } else if ("ENTRUST".equals(step)) {
            if (!"BUSINESS_DOCUMENT".equals(asset.type())) throw exception(RESOURCE_FORBIDDEN);
        } else requireWorkflowType(asset);
        return asset;
    }

    private CommissionDeliverableAccessPort.DeliverableRef requireScope(long commissionId, int dispatchSeq, Slot slot) {
        if (deliverables == null || slot == null || dispatchSeq <= 0) throw exception(RESOURCE_FORBIDDEN);
        var ref = deliverables.requireReadable(posts.require(), commissionId, dispatchSeq, slot);
        if (ref == null || ref.commissionId() != commissionId || ref.dispatchSeq() != dispatchSeq || ref.slot() != slot)
            throw exception(RESOURCE_FORBIDDEN);
        return ref;
    }

    private Asset scopedAsset(long tenant, Actor consumer, CommissionDeliverableAccessPort.DeliverableRef ref) {
        // owner 仅取自服务端清单。当前 consumer 已授权，不能用伪造 owner 调用 authorize。
        long ownerAccount;
        try {
            // 本组织解析器绑定当前员工组织。属主来自已授权的持久化清单，只读恢复其现有映射，不切岗或建号。
            ownerAccount = accounts.requireExistingServiceAccountForTask(tenant, ref.ownerOrgId());
        } catch (StoreServiceAccountPort.ServiceAccountInactiveException inactive) {
            throw exception(RESOURCE_FORBIDDEN);
        }
        var owner = new Actor(ref.ownerOrgId(), ownerAccount, consumer.userId(), consumer.postId());
        Asset asset;
        if (ref.slot().external()) {
            // The customer may not be readable through CRM by the designated engineer. Only the persisted packet grant
            // supplies this owner; generic BUSINESS_DOCUMENT reads still go through CustomerWorkflowAssetPolicy.
            asset = loadOwned(tenant, ref.ownerOrgId(), ownerAccount, ref.assetId());
            if (asset == null || !"ACCEPTED".equals(asset.status()) || asset.objectKey() == null
                    || asset.acceptedSize() <= 0 || !isSha256(asset.acceptedSha())) throw exception(RESOURCE_FORBIDDEN);
        } else asset = accepted(tenant, owner, ref.assetId());
        String type = ref.slot().external() ? "BUSINESS_DOCUMENT"
                : ref.slot() == Slot.CONFIRMATION ? "CONTRACT_ATTACHMENT" : "DESIGN_DELIVERABLE";
        if (!type.equals(asset.type())) throw exception(RESOURCE_FORBIDDEN);
        return asset;
    }

    public DownloadContent readDownload(Actor actor, long id, String token) {
        return readDownload(actor, id, token, (metadata, input) ->
                new DownloadContent(readBytes(input, metadata.sizeBytes()), metadata.mimeType()));
    }

    public <T> T readDownload(Actor actor, long id, String token, DocumentReader<T> reader) {
        long tenant = authorize(actor);
        if (token == null || token.length() != 64) throw exception(RESOURCE_FORBIDDEN);
        var tickets = db("read-download-scope", id, () -> jdbc.queryForList("SELECT scope_project_refs_hash,scope_project_id,owner_org_id,scope_commission_id,scope_dispatch_seq,scope_slot,scope_customer_id,scope_workflow_step,scope_contract_id,scope_handover_version"
                        + " FROM fr_asset_download_ticket WHERE token_hash=? AND asset_id=? AND tenant_id=? AND org_id=?"
                        + " AND user_id=? AND post_id=? AND consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP",
                hash(token), id, tenant, actor.orgId(), actor.userId(), actor.postId()));
        if (tickets.size() != 1) throw exception(RESOURCE_FORBIDDEN);
        var ticket = tickets.get(0);
        String projectRefs = (String) ticket.get("scope_project_refs_hash");
        Long projectId = ticket.get("scope_project_id") instanceof Number n ? n.longValue() : null;
        Long commissionId = ticket.get("scope_commission_id") instanceof Number n ? n.longValue() : null;
        Long customerId = ticket.get("scope_customer_id") instanceof Number n ? n.longValue() : null;
        Long contractId = ticket.get("scope_contract_id") instanceof Number n ? n.longValue() : null;
        String workflowStep = (String) ticket.get("scope_workflow_step");
        String slot = (String) ticket.get("scope_slot");
        String materialStep = slot != null && slot.startsWith("MAT:") ? slot.substring(4) : null;
        int version = ticket.get("scope_dispatch_seq") instanceof Number n ? n.intValue() : 0;
        CommissionDeliverableAccessPort.DeliverableRef ref = null;
        MaterialScope material = null;
        if (ticket.get("scope_handover_version") instanceof Number directVersion) {
            if (customerId == null || commissionId != null || contractId != null) throw exception(RESOURCE_FORBIDDEN);
            material = new MaterialScope(MaterialSource.CUSTOMER, customerId, directVersion.intValue(), workflowStep);
        } else if (materialStep != null) {
            if (commissionId == null || !(ticket.get("owner_org_id") instanceof Number owner) || owner.longValue() != actor.orgId())
                throw exception(RESOURCE_FORBIDDEN);
            material = new MaterialScope(MaterialSource.COMMISSION, commissionId, version, materialStep);
        }
        Asset asset;
        if (projectId != null) {
            asset = currentProjectFile(tenant, actor, projectId, id, contractId);
        } else if (material != null) {
            asset = materialAsset(tenant, actor, material, id);
        } else if (commissionId == null) {
            asset = accepted(tenant, actor, id);
            requireDownloadScope(actor, asset, customerId, workflowStep, contractId, projectRefs);
        } else {
            ref = requireScope(commissionId, version, Slot.valueOf(slot));
            if (ref.assetId() != id || ref.ownerOrgId() != ((Number) ticket.get("owner_org_id")).longValue())
                throw exception(RESOURCE_FORBIDDEN);
            asset = scopedAsset(tenant, actor, ref);
        }
        consumeDownload(tenant, actor, id, token);
        var grant = ref;
        var handover = material;
        return readSnapshot(asset, "资料与已校验内容不一致", (metadata, input) -> {
            authorize(actor);
            // Ownership, references and signing roles can change during the object-storage read.
            Asset current;
            if (projectId != null || handover != null) {
                current = projectId != null ? currentProjectFile(tenant, actor, projectId, id, contractId)
                        : materialAsset(tenant, actor, handover, id);
            } else if (grant == null) {
                current = accepted(tenant, actor, id);
                requireDownloadScope(actor, current, customerId, workflowStep, contractId, projectRefs);
            } else {
                var confirmed = requireScope(grant.commissionId(), grant.dispatchSeq(), grant.slot());
                if (!grant.equals(confirmed)) throw exception(RESOURCE_FORBIDDEN);
                current = scopedAsset(tenant, actor, confirmed);
            }
            requireSameSnapshot(asset, current);
            return reader.read(metadata, input);
        });
    }

    @Override
    public ReferenceContent readHeadquartersDocument(HeadquartersDocumentAccessPort.Request request) {
        return readHeadquartersDocument(request, (metadata, input) ->
                new ReferenceContent(readBytes(input, metadata.sizeBytes()), metadata.mimeType(), metadata.sha256()));
    }

    /** Does not issue a transferable URL, create a service account, or impersonate a store post. */
    @Override
    public <T> T readHeadquartersDocument(HeadquartersDocumentAccessPort.Request request, DocumentReader<T> reader) {
        if (headquartersDocuments == null) throw exception(RESOURCE_FORBIDDEN);
        var scope = headquartersDocuments.requireReadable(request);
        Asset asset = headquartersAsset(scope);
        return readSnapshot(asset, "资料内容与审核摘要不一致", (metadata, input) -> {
            var currentScope = headquartersDocuments.requireReadable(request);
            if (!scope.equals(currentScope)) throw exception(RESOURCE_FORBIDDEN);
            requireSameSnapshot(asset, headquartersAsset(currentScope));
            return reader.read(metadata, input);
        });
    }

    private static void requireSameSnapshot(Asset original, Asset current) {
        if (!original.objectKey().equals(current.objectKey()) || original.acceptedSize() != current.acceptedSize()
                || !original.acceptedSha().equals(current.acceptedSha()) || !original.contentMime().equals(current.contentMime()))
            throw exception(RESOURCE_FORBIDDEN);
    }

    /** Verify one bounded, private snapshot before writing headers or any bytes to the caller. */
    private <T> T readSnapshot(Asset asset, String mismatch, DocumentReader<T> reader) {
        long size = asset.acceptedSize();
        if (size <= 0 || size > MAX_BYTES.getOrDefault(asset.type(), 0L) || !isSha256(asset.acceptedSha())) throw invalid(mismatch);
        try (var reservation = spool.reserve(size); var snapshot = reservation.file()) {
            try (InputStream input = storage.getObject(asset.objectKey())) {
                var bytes = snapshot.copy(input, size);
                if (bytes.size() != size || !asset.acceptedSha().equals(bytes.sha())) throw invalid(mismatch);
            }
            try (InputStream input = java.nio.file.Files.newInputStream(snapshot.path)) {
                return reader.read(new ContentMetadata(asset.contentMime(), asset.acceptedSha(), size), input);
            }
        } catch (IOException | ObjectStorageException error) {
            log.warn("B asset download failed tenant={} org={} asset={} error={}", asset.tenant(), asset.org(), asset.id(),
                    error.getClass().getSimpleName());
            throw invalid("资料读取失败，请重试");
        }
    }

    // Compatibility for internal byte-array callers. HTTP downloads use the bounded stream directly.
    private static byte[] readBytes(InputStream input, long size) throws IOException {
        byte[] bytes = new byte[Math.toIntExact(size)];
        new java.io.DataInputStream(input).readFully(bytes);
        return bytes;
    }

    private Asset headquartersAsset(HeadquartersDocumentAccessPort.Scope scope) {
        var current = posts.require();
        if (scope == null || scope.tenantId() != tenant() || scope.readerUserId() != current.userId()
                || scope.readerPostId() != current.postId() || scope.headquartersOrgId() != current.orgId()
                || !"headquarters".equals(current.orgType())
                || !Set.of("hq-admin", "finance", "finance-lead").contains(current.roleCode())) throw exception(RESOURCE_FORBIDDEN);
        long account = accounts.requireExistingServiceAccountForTask(scope.tenantId(), scope.ownerOrgId());
        Asset asset = loadOwned(scope.tenantId(), scope.ownerOrgId(), account, scope.assetId());
        if (asset == null || !"ACCEPTED".equals(asset.status()) || asset.objectKey() == null
                || !scope.allowedTypes().contains(asset.type()) || !MAX_BYTES.containsKey(asset.type())
                || "CONTENT_ASSET".equals(asset.type()) || asset.acceptedSize() <= 0
                || asset.acceptedSize() > MAX_BYTES.get(asset.type())) throw exception(RESOURCE_FORBIDDEN);
        return asset;
    }

    private void requireDownloadScope(Actor actor, Asset asset, Long customerId, String workflowStep, Long contractId, String projectRefs) {
        if (contractId != null) {
            requireChannel(actor, asset.type()); requireContractScope(contractId, asset);
        } else if (customerId != null) {
            requireWorkflowScope(customerId, workflowStep, asset.id()); requireWorkflowType(asset);
        } else {
            requireChannel(actor, asset.type());
            if (!java.util.Objects.equals(projectRefs, genericProjectReferences(asset))) throw exception(RESOURCE_FORBIDDEN);
        }
    }

    @Override
    public ReferenceContent readDesignReference(Actor actor, long id) {
        long tenant = authorize(actor);
        Asset asset = accepted(tenant, actor, id);
        requireChannel(actor, asset.type());
        if (!"DESIGN_REFERENCE".equals(asset.type())) throw exception(RESOURCE_FORBIDDEN);
        try (InputStream input = storage.getObject(asset.objectKey())) {
            byte[] bytes = input.readNBytes((20 << 20) + 1);
            var facts = db("read-reference-integrity", id, () -> jdbc.queryForMap(
                    "SELECT accepted_size_bytes,accepted_sha256 FROM fr_asset WHERE id=? AND tenant_id=? AND org_id=? AND deleted=FALSE",
                    id, tenant, actor.orgId()));
            if (bytes.length == 0 || bytes.length > (20 << 20)
                    || !(facts.get("accepted_size_bytes") instanceof Number size) || size.longValue() != bytes.length
                    || !hash(bytes).equals(facts.get("accepted_sha256"))) throw invalid("参考图内容与审核摘要不一致");
            // 在对象读取之后重验，停用、切岗或删除不能借已开始的读取绕过。
            accepted(authorize(actor), actor, id);
            return new ReferenceContent(bytes, asset.mime(), hash(bytes));
        } catch (IOException e) {
            log.warn("B reference read failed tenant={} org={} asset={}", tenant, actor.orgId(), id, e);
            throw invalid("参考图读取失败，请重试");
        } catch (RuntimeException e) {
            if (e instanceof ServiceException) throw e;
            log.warn("B reference storage read failed tenant={} org={} asset={}", tenant, actor.orgId(), id, e);
            throw invalid("参考图读取失败，请重试");
        }
    }

    @Override
    public DownloadUrlView createTaskDownloadUrl(long orgId, long id, String requiredType) {
        // 定时任务没有员工会话；租户仅从持久化组织目录恢复，不能由客户端指定。
        var tenants = db("task-owner", id, () -> jdbc.queryForList(
                "SELECT d.tenant_id FROM pf_org_unit u JOIN system_dept d ON d.id=u.dept_id"
                        + " WHERE u.dept_id=? AND u.org_id=? AND u.kind='ORG' AND u.status='ACTIVE'"
                        + " AND d.status=0 AND d.deleted=0", Long.class, orgId, orgId));
        if (tenants.size() != 1) throw exception(RESOURCE_FORBIDDEN);
        long tenant = tenants.get(0);
        Long activeTenant = TenantContextHolder.getTenantId();
        if (activeTenant != null && activeTenant != tenant) throw exception(RESOURCE_FORBIDDEN);
        long account = accounts.requireExistingServiceAccountForTask(tenant, orgId);
        return serviceDownload(tenant, orgId, account, id, requiredType);
    }

    @Override
    public DownloadUrlView createServiceDownloadUrl(long orgId, long account, long id, String requiredType) {
        long tenant = tenant();
        if (accounts.requireExistingServiceAccountForTask(tenant, orgId) != account) throw exception(RESOURCE_FORBIDDEN);
        return serviceDownload(tenant, orgId, account, id, requiredType);
    }

    private DownloadUrlView serviceDownload(long tenant, long orgId, long account, long id, String requiredType) {
        if (!"CONTENT_ASSET".equals(requiredType)) throw exception(RESOURCE_FORBIDDEN);
        Actor service = new Actor(orgId, account, 0, 0);
        Asset asset = accepted(tenant, service, id);
        if (!requiredType.equals(asset.type())) throw exception(RESOURCE_FORBIDDEN);
        String url = storage.presignDownloadUrl(asset.objectKey(), DOWNLOAD_TTL);
        if (url.startsWith("local://")) throw invalid("外部内容服务需要配置 B 私有对象存储");
        String token = issueDownload(tenant, service, id, null);
        consumeDownload(tenant, service, id, token);
        return new DownloadUrlView(url, Instant.now().plusSeconds(DOWNLOAD_TTL).toEpochMilli());
    }

    private String issueDownload(long tenant, Actor actor, long id, String projectRefs) {
        String token = token();
        db("issue-download", id, () -> jdbc.update("INSERT INTO fr_asset_download_ticket"
                        + " (token_hash,asset_id,tenant_id,org_id,user_id,post_id,expires_at,scope_project_refs_hash) VALUES (?,?,?,?,?,?,?,?)",
                hash(token), id, tenant, actor.orgId(), actor.userId(), actor.postId(), Timestamp.from(Instant.now().plusSeconds(DOWNLOAD_TTL)), projectRefs));
        return token;
    }

    private void consumeDownload(long tenant, Actor actor, long id, String token) {
        if (token == null || token.length() != 64) throw exception(RESOURCE_FORBIDDEN);
        int updated = db("consume-download", id, () -> jdbc.update("UPDATE fr_asset_download_ticket SET consumed_at=CURRENT_TIMESTAMP"
                        + " WHERE token_hash=? AND asset_id=? AND tenant_id=? AND org_id=? AND user_id=? AND post_id=?"
                        + " AND consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP", hash(token), id, tenant,
                actor.orgId(), actor.userId(), actor.postId()));
        if (updated != 1) throw exception(RESOURCE_FORBIDDEN);
    }

    @Override public ContentMetadata contentMetadata(Actor actor, long id) {
        long tenant = authorize(actor);
        Asset row = accepted(tenant, actor, id);
        requireChannel(actor, row.type());
        if (!"CONTENT_ASSET".equals(row.type())) throw exception(RESOURCE_FORBIDDEN);
        return new ContentMetadata(row.contentMime(), row.acceptedSha(), row.acceptedSize());
    }

    @Override public ContentMedia readContentMedia(Actor actor, long id) {
        long tenant = authorize(actor);
        Asset asset = accepted(tenant, actor, id);
        requireChannel(actor, asset.type());
        if (!"CONTENT_ASSET".equals(asset.type()) || asset.user() != actor.userId()) throw exception(RESOURCE_FORBIDDEN);
        long limit = MAX_BYTES.get("CONTENT_ASSET");
        try (var reservation = spool.reserve(limit + 1024 * 1024); var file = reservation.file(); var probe = reservation.file();
             var input = storage.getObject(asset.objectKey())) {
            var integrity = file.copy(input, limit);
            if (integrity.size() != asset.acceptedSize() || !integrity.sha().equals(asset.acceptedSha()))
                throw invalid("素材内容与已校验摘要不一致，请重新上传");
            var facts = mediaNormalizer.inspect(file.path, probe.path);
            accepted(authorize(actor), actor, id);
            return new ContentMedia(java.nio.file.Files.readAllBytes(file.path), asset.contentMime(), integrity.sha(),
                    facts.duration(), facts.width(), facts.height());
        } catch (IOException error) {
            throw invalid("媒体读取或解码暂不可用，请重试");
        }
    }

    @Override public String assetTypeOf(Actor actor, long id) {
        Asset row = load(authorize(actor), actor, id);
        return row == null ? null : row.type();
    }

    @Override public boolean validateReference(Actor actor, long id, Set<String> types) {
        Asset row = load(authorize(actor), actor, id);
        return row != null && "ACCEPTED".equals(row.status()) && types.contains(row.type());
    }

    @Override public boolean legacyReferenceAllowed(Actor actor, long id) {
        authorize(actor);
        // 跨租户或被删除的同 ID 也不能通过历史财务路径复活。
        return db("legacy-collision-check", id, () -> jdbc.queryForObject("SELECT count(*) FROM fr_asset WHERE id=?", Integer.class, id)) == 0;
    }

    private long authorize(Actor actor) {
        var post = posts.require();
        if (actor == null || actor.orgId() != post.orgId() || actor.userId() != post.userId()
                || actor.postId() != post.postId() || accounts.requireServiceAccount(actor.orgId()) != actor.serviceAccountId()) {
            throw exception(RESOURCE_FORBIDDEN);
        }
        return tenant();
    }

    @Override public boolean isOwnAcceptedUpload(Actor actor,long id,String type) {
        Asset row=load(authorize(actor),actor,id);
        return row!=null && row.user()==actor.userId() && row.post()==actor.postId()
                && "ACCEPTED".equals(row.status()) && type.equals(row.type());
    }
    private void requireUpload(Actor actor,String type,Asset existing) {
        if (AssetAccessService.engineeringVoucher(type,posts.require().roleCode())) {
            if (existing!=null && (existing.user()!=actor.userId() || existing.post()!=actor.postId())) throw exception(RESOURCE_FORBIDDEN);
            return;
        }
        requireChannel(actor,type);
    }

    private void requireChannel(Actor actor, String type) {
        if (!MAX_BYTES.containsKey(type) || !AssetAccessService.channelAllowed(type, posts.require().roleCode())) throw exception(RESOURCE_FORBIDDEN);
    }

    private static long tenant() {
        Long id = TenantContextHolder.getTenantId();
        if (id == null || id < 0) throw exception(RESOURCE_FORBIDDEN);
        return id;
    }

    private Asset accepted(long tenant, Actor actor, long id) {
        Asset row = owned(tenant, actor, id);
        if (!"ACCEPTED".equals(row.status()) || row.objectKey() == null) throw exception(RESOURCE_FORBIDDEN);
        return row;
    }

    private Asset owned(long tenant, Actor actor, long id) {
        Asset row = load(tenant, actor, id);
        if (row == null) throw exception(RESOURCE_FORBIDDEN);
        return row;
    }

    private Asset load(long tenant, Actor actor, long id) {
        Asset row = loadOwned(tenant, actor.orgId(), actor.serviceAccountId(), id);
        if (row != null) {
            var policies = visibilityPolicies.stream().filter(policy -> policy.supports(row.type())).toList();
            // Without the customer policy, a shared company service account must not expose private documents.
            if ("BUSINESS_DOCUMENT".equals(row.type()) && policies.isEmpty()) throw exception(RESOURCE_FORBIDDEN);
            var resource = new cn.iocoder.yudao.module.franchise.api.AssetVisibilityPort.Resource(id, row.type(), row.user());
            for (var policy : policies) policy.requireReadable(tenant, actor, resource);
        }
        return row;
    }

    /** Raw owner lookup stays private; ordinary reads or a freshly verified persisted business grant may use it. */
    private Asset loadOwned(long tenant, long org, long account, long id) {
        return db("load", id, () -> jdbc.query("SELECT * FROM fr_asset WHERE id=? AND tenant_id=? AND org_id=?"
                        + " AND service_account_id=? AND deleted=FALSE", (rs, i) -> new Asset(rs.getLong("id"), rs.getLong("tenant_id"),
                        rs.getLong("org_id"), rs.getLong("service_account_id"), rs.getLong("creator_user_id"), rs.getLong("creator_post_id"),
                        rs.getString("asset_type"), rs.getString("declared_mime"), rs.getLong("size_bytes"), rs.getString("sha256"),
                        rs.getString("upload_key"), rs.getString("object_key"), rs.getString("upload_status"), rs.getString("rejected_reason"),
                        rs.getString("validation_token"), rs.getLong("accepted_size_bytes"), rs.getString("accepted_sha256")),
                id, tenant, org, account).stream().findFirst().orElse(null));
    }

    private <T> T db(String operation, long id, Supplier<T> action) {
        try { return action.get(); }
        catch (DataAccessException e) {
            log.error("B asset database failed operation={} tenant={} asset={} error={}", operation, TenantContextHolder.getTenantId(), id, e.getClass().getSimpleName());
            throw invalid("资产数据暂不可用");
        }
    }

    private static boolean mimeAllowed(String type, String mime) {
        if (mime == null || type == null) return false;
        boolean imageOrPdf = Set.of("image/jpeg", "image/png", "application/pdf").contains(mime);
        return switch (type) {
            case "FIN_VOUCHER", "ENG_DRAWING", "CONTRACT_ATTACHMENT", "DESIGN_DELIVERABLE" -> imageOrPdf;
            case "BUSINESS_DOCUMENT" -> imageOrPdf || BusinessDocumentFormat.forMime(mime) != null;
            case "ENG_SITE_PHOTO", "DESIGN_REFERENCE" -> Set.of("image/jpeg", "image/png").contains(mime);
            case "CONTENT_ASSET" -> ContentMediaNormalizer.supported(mime);
            default -> false;
        };
    }

    private static boolean isSha256(String sha) {
        if (sha == null || sha.length() != 64) return false;
        for (int i = 0; i < sha.length(); i++) if (Character.digit(sha.charAt(i), 16) < 0) return false;
        return true;
    }

    private static String extension(String mime) {
        return switch (mime) {
            case "image/jpeg" -> ".jpg"; case "image/png" -> ".png"; case "application/pdf" -> ".pdf";
            case "audio/mpeg" -> ".mp3"; case "video/mp4" -> ".mp4";
            default -> {
                var document = BusinessDocumentFormat.forMime(mime);
                if (document != null) yield document.extension;
                String suffix = ContentMediaNormalizer.inputExtension(mime);
                if (suffix == null) throw invalid("类型不支持");
                yield suffix;
            }
        };
    }
    private static String token() { byte[] bytes = new byte[32]; RANDOM.nextBytes(bytes); return HexFormat.of().formatHex(bytes); }
    private static String hash(String value) { return hash(value.getBytes(StandardCharsets.UTF_8)); }
    private static String hash(byte[] value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value)); }
        catch (NoSuchAlgorithmException e) { throw new IllegalStateException("SHA-256 unavailable", e); }
    }
    private static String truncate(String value, int size) { return value == null ? null : value.substring(0, Math.min(value.length(), size)); }
    private static ServiceException invalid(String message) { return new ServiceException(1_071_000_001, message); }
    private static AssetCompleted completed(Asset asset) { return new AssetCompleted(asset.id(), asset.status(), asset.reason()); }

    // 无上下文的旧入口仅属于融合 adapter；B 不能把任意 accountId 当成租户/组织授权。
    @Override public UploadTicketView createUploadTicket(long account, String type, String mime, long size, String sha) { throw exception(RESOURCE_FORBIDDEN); }
    @Override public AssetCompleted completeUpload(long account, long id) { throw exception(RESOURCE_FORBIDDEN); }
    @Override public DownloadUrlView createDownloadUrl(long account, long id) { throw exception(RESOURCE_FORBIDDEN); }
    @Override public String assetTypeOf(long account, long id) { throw exception(RESOURCE_FORBIDDEN); }
    @Override public boolean validateReference(long account, long id) { throw exception(RESOURCE_FORBIDDEN); }
}
