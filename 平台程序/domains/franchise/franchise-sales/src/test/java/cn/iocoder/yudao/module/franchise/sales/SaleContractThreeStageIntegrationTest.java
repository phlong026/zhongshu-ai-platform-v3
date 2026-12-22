package cn.iocoder.yudao.module.franchise.sales;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.franchise.api.BusinessReceiptPort;
import cn.iocoder.yudao.module.franchise.api.SignedCustomerQuery;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.franchise.sales.controller.admin.SalesController;
import cn.iocoder.yudao.module.franchise.sales.dal.SaleContractDO;
import cn.iocoder.yudao.module.franchise.sales.dal.SalePaymentStageDO;
import cn.iocoder.yudao.module.franchise.test.FranchiseFixture.Store;
import cn.iocoder.yudao.module.franchise.test.FranchisePgIntegrationTest;
import cn.iocoder.yudao.module.platform.command.CommandLogImpl;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import jakarta.annotation.Resource;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;

import static cn.iocoder.yudao.module.franchise.org.FranchiseRoles.BOSS;
import static cn.iocoder.yudao.module.franchise.org.FranchiseRoles.SALES;
import static cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.*;
import static cn.iocoder.yudao.module.franchise.test.FranchiseAssertions.assertError;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * M06-T04 统一建房合同三期总闸（Testcontainers PG）：
 * 1. 三期创建——Σ三期=合同总额；签订后>0；基础完成后/封顶后允许 0=未约定（期行全建，不发明固定比例）；
 *    同 C 唯一活跃合同守卫（作废后方可重签）。
 * 2. 分笔核销——每笔金额≤期剩余可收额（正常归单限额）；一笔 receipt 至多归一期；
 *    PENDING→OPEN→SETTLED 状态推进；收满后拒绝；0 元拒绝；未签订拒绝。
 * 3. stageSummary 统一视图契约——各期约定额/累计分笔/余额/状态（M06-T02 双端与 M10 统计引用冻结）。
 * 存量两期迁移映射（first→SIGN_AFTER/tail→CAP_DONE/PAID→SETTLED/旧 paid_receipt_id→分笔行）
 * 由 V20261104.812 迁移承担，测试库随 Flyway 执行，旧值行在新 CHECK 下不可再造——映射正确性
 * 由迁移语句审查+undo 对称性覆盖（登记边界）。
 */
@Import({SaleContractService.class, SaleRequirementService.class, SaleQuoteService.class,
        SalesAccess.class, FranchiseCommands.class, CommandLogImpl.class,
        SaleContractThreeStageIntegrationTest.Config.class})
class SaleContractThreeStageIntegrationTest extends FranchisePgIntegrationTest {

    @TestConfiguration
    static class Config {
        /** 内部专用收款入口的真实实现（finance 域）；手工 REST 不放宽 */
        @Bean
        BusinessReceiptPort businessReceiptPort(JdbcTemplate jdbc) {
            return new cn.iocoder.yudao.module.franchise.test.BusinessReceiptPortTestStub(jdbc);
        }

        /** Payment tests use one accepted contract fixture; the evidence suite runs real scanning and assets. */
        @Bean
        cn.iocoder.yudao.module.franchise.api.AssetAccessPort assetAccessPort() {
            var port = org.mockito.Mockito.mock(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.class);
            org.mockito.Mockito.when(port.validateReference(org.mockito.ArgumentMatchers.any(cn.iocoder.yudao.module.franchise.api.AssetAccessPort.Actor.class),
                    org.mockito.ArgumentMatchers.eq(9001L), org.mockito.ArgumentMatchers.eq(java.util.Set.of("CONTRACT_ATTACHMENT")))).thenReturn(true);
            return port;
        }

        @Bean
        cn.iocoder.yudao.module.franchise.api.StoreServiceAccountPort storeServiceAccountPort() {
            return orgId -> orgId;
        }

        @Bean
        cn.iocoder.yudao.module.franchise.api.AssetEvidenceQueryPort assetEvidenceQueryPort() {
            return (tenant, ids, types) -> ids.contains(9001L) && types.contains("CONTRACT_ATTACHMENT")
                    ? java.util.Map.of(9001L, tenant) : java.util.Map.of();
        }

        /** SalesAccess 客户组织校验桩：jdbc 直查（客户存在且同组织即过——CustomerAccess 语义的组织部分） */
        @Bean
        cn.iocoder.yudao.module.franchise.api.CustomerSchemePort customerSchemePort(JdbcTemplate jdbc) {
            return new cn.iocoder.yudao.module.franchise.api.CustomerSchemePort() {
                @Override
                public void requireAccessible(PostSnapshot post, long customerId) {
                    Integer count = jdbc.queryForObject(
                            "SELECT COUNT(*) FROM fr_customer WHERE id = ? AND company_id = ?",
                            Integer.class, customerId, post.orgId());
                    if (count == null || count == 0) {
                        throw new ServiceException(
                                cn.iocoder.yudao.module.franchise.sales.enums.FranchiseSalesErrorCodes.REFERENCE_INVALID);
                    }
                }

                @Override
                public SchemeSaved saveScheme(PostSnapshot post, long customerId, SchemeSave command) {
                    throw new UnsupportedOperationException("本测试不触达方案回写");
                }

                @Override
                public void requireWritable(PostSnapshot post, long customerId) {
                    requireAccessible(post, customerId);
                }

                @Override
                public java.util.List<Long> listDesignProjectIds(PostSnapshot post, long customerId) {
                    return java.util.List.of();
                }

                @Override
                public CustomerBrief getCustomerBrief(PostSnapshot post, long customerId) {
                    return new CustomerBrief(customerId, "陈先生", "");
                }

                @Override
                public SchemeSnapshot getSchemeSnapshot(PostSnapshot post, long schemeId) {
                    return null;
                }

                @Override
                public SchemeSnapshot promoteToFormal(PostSnapshot post, long schemeId, String idempotencyKey) {
                    throw new UnsupportedOperationException("本测试不触达方案升级");
                }
            };
        }
    }

    private static final AtomicLong PHONES = new AtomicLong(19_000_000_000L + System.nanoTime() % 800_000_000L);

    @Resource
    private SaleContractService contracts;
    @Resource
    private SignedCustomerQuery signedCustomers;
    @Resource
    private JdbcTemplate jdbc;
    @Resource private org.springframework.transaction.PlatformTransactionManager transactions;

    private Store store;
    private PostSnapshot salesA1;
    private PostSnapshot boss;
    private PostSnapshot finance;

    @BeforeEach
    void organization() {
        store = fixture.store();
        jdbc.update("INSERT INTO system_dept(id,name,status,deleted,tenant_id) VALUES(?,'合同回款测试',0,0,?) ON CONFLICT(id) DO UPDATE SET tenant_id=EXCLUDED.tenant_id", store.orgId(), store.orgId());
        TenantContextHolder.setTenantId(store.orgId());
        salesA1 = fixture.post(store.orgId(), SALES, store.salesTeamA());
        boss = fixture.post(store.orgId(), BOSS, null);
        finance = fixture.post(store.orgId(), "finance", null);
        // Only the engineering read contract is needed in the isolated sales module suite.
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_project(id bigint primary key,company_id bigint,customer_id bigint,source_commission_id bigint,sale_contract_id bigint)");
        jdbc.execute("ALTER TABLE fr_eng_project ADD COLUMN IF NOT EXISTS name text");
    }

    @AfterEach void clearTenant() { TenantContextHolder.clear(); }

    @Test
    void findsOnlyRequestedSignedCustomersInTheCompany() {
        long signed = newCustomer();
        long draft = newCustomer();
        var signedContract = as(salesA1, () -> contracts.create(salesA1, contract(signed, 100000, 100000, 0, 0), idem()));
        as(salesA1, () -> contracts.sign(salesA1, signedContract.getId(),
                new SaleContractService.SignCommand(java.time.LocalDate.now(), 9001L), revisionOf(signedContract.getId()), idem()));
        as(salesA1, () -> contracts.create(salesA1, contract(draft, 100000, 100000, 0, 0), idem()));

        assertThat(as(salesA1, () -> signedCustomers.signedCustomers(store.orgId(), List.of(signed, draft))))
                .containsExactly(signed);
        assertThat(as(salesA1, () -> signedCustomers.signedCustomers(store.orgId(), List.of()))).isEmpty();
        assertThat(as(salesA1, () -> signedCustomers.signedCustomers(store.orgId(), List.of(draft)))).isEmpty();
        long otherCompany = fixture.store().orgId();
        assertThat(as(salesA1, () -> signedCustomers.signedCustomers(otherCompany, List.of(signed)))).isEmpty();

        jdbc.update("UPDATE fr_sale_contract SET deleted = true WHERE id = ?", signedContract.getId());
        assertThat(as(salesA1, () -> signedCustomers.signedCustomers(store.orgId(), List.of(signed)))).isEmpty();
    }

    @Test
    void depositAllocationUsesTheExistingReceiptOnly(){
        long customerId=newCustomer();var c=as(salesA1,()->contracts.create(salesA1,contract(customerId,100000,100000,0,0),idem()));
        as(salesA1,()->contracts.sign(salesA1,c.getId(),new SaleContractService.SignCommand(java.time.LocalDate.now(),9001L),revisionOf(c.getId()),idem()));
        long receipt=PHONES.incrementAndGet();
        jdbc.update("INSERT INTO fr_fin_receipt(id,company_id,source_type,name,amount_cents,status,received_date,revision_version,registrar_user_id) VALUES(?,?,'manual','前期定金',20000,'已登记',CURRENT_DATE,1,?)",receipt,finance.orgId(),finance.userId());
        String key=idem();long stage=stageIdOf(c.getId(),"SIGN_AFTER");
        as(finance,()->{contracts.allocateReceipt(finance,stage,receipt,key);return true;});
        as(finance,()->{contracts.allocateReceipt(finance,stage,receipt,key);return true;});
        assertThat(contracts.stageCollected(finance,stage)).isEqualTo(20000);
        assertThat(jdbc.queryForObject("SELECT source_type FROM fr_fin_receipt WHERE id=?",String.class,receipt)).isEqualTo("business");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,finance.orgId())).isEqualTo(1);
    }

    @Test
    void returnedDeclarationCannotBeConfirmedAndCanBeResubmitted(){
        long customerId=newCustomer();var c=as(salesA1,()->contracts.create(salesA1,contract(customerId,100000,100000,0,0),idem()));
        as(salesA1,()->contracts.sign(salesA1,c.getId(),new SaleContractService.SignCommand(java.time.LocalDate.now(),9001L),revisionOf(c.getId()),idem()));
        long stage=stageIdOf(c.getId(),"SIGN_AFTER");var cmd=new SaleContractService.CollectCommand(10000,"bank",txn(),java.time.LocalDate.now(),9002L,"公司对公户");
        long declaration=((Number)as(salesA1,()->contracts.collect(salesA1,stage,cmd,idem())).get("declarationId")).longValue();
        contracts.returnDeclaration(finance,declaration,"补充实际到账信息",idem());
        assertThat(contracts.contractCollectionDeclarations(salesA1,c.getId())).hasSize(1);
        assertThat(contracts.contractCollectionDeclarations(salesA1,c.getId()).get(0))
                .containsEntry("return_reason","补充实际到账信息").containsEntry("account_name","公司对公户").containsEntry("method","bank");
        assertThat(contracts.contractCollectionDeclarations(finance,c.getId())).isEmpty();
        assertThatThrownBy(()->contracts.confirmDeclaration(finance,declaration,idem())).isInstanceOf(ServiceException.class);
        as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,stage,cmd,idem(),declaration));
        assertThat(declarationStatus(declaration)).isEqualTo("SUPERSEDED");
        assertThat(contracts.stageCollected(finance,stage)).isZero();
    }

    @Test
    void exactCashResubmissionPreservesOtherReturnedCashAndItsOriginalFacts() throws Exception {
        var c=signedDeclarationContract();
        long stage=stageIdOf(c.getId(),"SIGN_AFTER");
        var original=new SaleContractService.CollectCommand(10000,"cash",null,java.time.LocalDate.now(),null,"原现金账户");
        long first=declareAsSales(stage,original);
        long second=declareAsSales(stage,original);
        contracts.returnDeclaration(finance,first,"原第一笔原因",idem());
        contracts.returnDeclaration(finance,second,"原第二笔原因",idem());

        // A released client without an original ID can still submit and retry, but never closes either original.
        String legacyKey=idem();
        var legacy=as(salesA1,()->contracts.collect(salesA1,stage,original,legacyKey));
        assertThat(as(salesA1,()->contracts.collect(salesA1,stage,original,legacyKey)))
                .containsEntry("declarationId",legacy.get("declarationId")).containsEntry("replayed",true);
        assertThat(declarationStatus(first)).isEqualTo("RETURNED");
        assertThat(declarationStatus(second)).isEqualTo("RETURNED");

        var controller=new SalesController(null,null,contracts,null,null,null,currentPost,null);
        var mvc=org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(controller).build();
        var corrected=new SaleContractService.CollectCommand(12000,"cash",null,original.receivedDate(),null,"已补充账户");
        String key=idem();
        var route="/franchise/sales/stages/"+stage+"/collection-declarations/"+second+"/resubmit";
        var payload=cn.iocoder.yudao.framework.common.util.json.JsonUtils.toJsonString(corrected);
        currentPost.use(salesA1);
        long replacement;
        try {
            var request=org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(route)
                    .header("Idempotency-Key",key).contentType("application/json").content(payload);
            var reply=mvc.perform(request).andReturn().getResponse();
            assertThat(reply.getStatus()).isEqualTo(200);
            var body=cn.iocoder.yudao.framework.common.util.json.JsonUtils.parseTree(reply.getContentAsString()).path("data");
            replacement=Long.parseLong(body.path("declarationId").asText());
            assertThat(body.path("replayed").asBoolean()).isFalse();
        } finally { currentPost.clear(); }
        assertThat(replacement).isNotEqualTo(first).isNotEqualTo(second);
        assertThat(as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,stage,corrected,key,second)))
                .containsEntry("declarationId",replacement).containsEntry("replayed",true);
        assertThatThrownBy(()->as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,stage,corrected,key,first)))
                .isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,stage,corrected,idem(),second)))
                .isInstanceOf(ServiceException.class);
        assertThat(declarationStatus(first)).isEqualTo("RETURNED");
        assertThat(jdbc.queryForMap("SELECT status,amount_cents,account_name,return_reason FROM fr_sale_collection_declaration WHERE id=?",second))
                .containsEntry("status","SUPERSEDED").containsEntry("amount_cents",10000L)
                .containsEntry("account_name","原现金账户").containsEntry("return_reason","原第二笔原因");
        assertThat(jdbc.queryForMap("SELECT status,amount_cents,account_name,receipt_id FROM fr_sale_collection_declaration WHERE id=?",replacement))
                .containsEntry("status","PENDING").containsEntry("amount_cents",12000L)
                .containsEntry("account_name","已补充账户").containsEntry("receipt_id",null);
        assertThat(contracts.collectionDeclarations(finance)).extracting(r->r.get("id"))
                .containsExactlyInAnyOrder(Long.toString(replacement),String.valueOf(legacy.get("declarationId")));
        assertThat(jdbc.queryForObject("""
                SELECT payload::jsonb->>'replacementDeclarationId' FROM pf_command_event
                WHERE org_id=? AND aggregate_id=? AND command='sale-collection-declare'
                """,String.class,salesA1.orgId(),replacement)).isEqualTo(Long.toString(second));
        assertThat(contracts.stageCollected(finance,stage)).isZero();
    }

    @Test
    void resubmissionRejectsPendingWrongStageWrongOwnerWrongOrganizationAndVoidedContract() {
        var c=signedDeclarationContract();
        long stage=stageIdOf(c.getId(),"SIGN_AFTER");
        long anotherStage=stageIdOf(c.getId(),"BASE_DONE");
        var cash=new SaleContractService.CollectCommand(10000,"cash",null,java.time.LocalDate.now());
        long id=declareAsSales(stage,cash);
        assertError(()->as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,stage,cash,idem(),id)),REFERENCE_INVALID);
        contracts.returnDeclaration(finance,id,"需要核对",idem());
        assertError(()->as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,anotherStage,cash,idem(),id)),REFERENCE_INVALID);
        var otherSubmitter=fixture.post(store.orgId(),SALES,store.salesTeamA());
        assertThat(otherSubmitter.userId()).isNotEqualTo(salesA1.userId());
        assertError(()->as(otherSubmitter,()->contracts.resubmitCollectionDeclaration(otherSubmitter,stage,cash,idem(),id)),REFERENCE_INVALID);
        assertError(()->as(finance,()->contracts.resubmitCollectionDeclaration(finance,stage,cash,idem(),id)),REFERENCE_INVALID);
        var otherStore=fixture.store();
        var otherCompany=fixture.post(otherStore.orgId(),SALES,otherStore.salesTeamA());
        assertError(()->as(otherCompany,()->contracts.resubmitCollectionDeclaration(otherCompany,stage,cash,idem(),id)),STAGE_ALREADY_PAID);
        jdbc.update("UPDATE fr_sale_contract SET status='VOIDED' WHERE id=?",c.getId());
        assertError(()->as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,stage,cash,idem(),id)),CONTRACT_NOT_SIGNED);
        assertThat(declarationStatus(id)).isEqualTo("RETURNED");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_collection_declaration WHERE stage_id=?",Long.class,stage)).isEqualTo(1);
    }

    private SaleContractDO signedDeclarationContract() {
        var c=as(salesA1,()->contracts.create(salesA1,contract(newCustomer(),100000,60000,40000,0),idem()));
        as(salesA1,()->contracts.sign(salesA1,c.getId(),new SaleContractService.SignCommand(java.time.LocalDate.now(),9001L),
                revisionOf(c.getId()),idem()));
        return c;
    }

    private long declareAsSales(long stage,SaleContractService.CollectCommand command) {
        return ((Number)as(salesA1,()->contracts.collect(salesA1,stage,command,idem())).get("declarationId")).longValue();
    }

    private String declarationStatus(long declarationId) {
        return jdbc.queryForObject("SELECT status FROM fr_sale_collection_declaration WHERE id=?",String.class,declarationId);
    }

    @Test
    void pendingDeclarationBlocksContractVoidEvenForAnotherOperatorAndAfterReplacement() {
        var c = signedDeclarationContract();
        long stage = stageIdOf(c.getId(),"SIGN_AFTER");
        long revision = revisionOf(c.getId());
        var claim = new SaleContractService.CollectCommand(10000,"bank",txn(),java.time.LocalDate.now(),9002L,"对公户");
        long first = declareAsSales(stage,claim);
        String key = idem();
        assertThatThrownBy(()->as(boss,()->contracts.void_(boss,c.getId(),"调整",revision,key)))
                .isInstanceOf(ServiceException.class).hasMessageContaining("请财务核对原单");
        assertThat(revisionOf(c.getId())).isEqualTo(revision);
        assertThat(contracts.stageCollected(finance,stage)).isZero();
        assertThat(declarationStatus(first)).isEqualTo("PENDING");
        var other = signedDeclarationContract();
        assertThat(as(salesA1,()->contracts.void_(salesA1,other.getId(),"调整",revisionOf(other.getId()),idem()))
                .getStatus()).isEqualTo("VOIDED");
        contracts.returnDeclaration(finance,first,"请补充",idem());
        var replacement = as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,stage,claim,idem(),first));
        long next = ((Number)replacement.get("declarationId")).longValue();
        assertThatThrownBy(()->as(boss,()->contracts.void_(boss,c.getId(),"调整",revision,key)))
                .isInstanceOf(ServiceException.class).hasMessageContaining("请财务核对原单");
        assertThat(jdbc.queryForMap("SELECT status,return_reason,voucher_file_id FROM fr_sale_collection_declaration WHERE id=?",first))
                .containsEntry("status","SUPERSEDED").containsEntry("return_reason","请补充").containsEntry("voucher_file_id",9002L);
        contracts.returnDeclaration(finance,next,"未到账",idem());
        assertThat(as(boss,()->contracts.void_(boss,c.getId(),"调整",revision,key)).getStatus()).isEqualTo("VOIDED");
        assertThat(jdbc.queryForMap("SELECT status,return_reason,voucher_file_id FROM fr_sale_collection_declaration WHERE id=?",next))
                .containsEntry("status","RETURNED").containsEntry("return_reason","未到账").containsEntry("voucher_file_id",9002L);
    }

    @Test
    void legacyVoidedPendingDeclarationStaysTraceableForFinanceWithoutAutoCrediting() {
        var c = signedDeclarationContract();
        long stage = stageIdOf(c.getId(),"SIGN_AFTER");
        long id = declareAsSales(stage,new SaleContractService.CollectCommand(10000,"bank",txn(),java.time.LocalDate.now(),9003L,"原账户"));
        jdbc.update("UPDATE fr_sale_contract SET status='VOIDED' WHERE id=?",c.getId());
        jdbc.update("UPDATE fr_sale_payment_stage SET deleted=true WHERE id=?",stage);
        assertThat(contracts.collectionDeclarations(finance)).singleElement().satisfies(row->assertThat(row)
                .containsEntry("contract_voided",true).containsEntry("voucher_file_id","9003")
                .containsEntry("contract_id",c.getId().toString()).containsEntry("id",Long.toString(id)));
        var directory = org.mockito.Mockito.mock(cn.iocoder.yudao.module.platform.org.SystemDirectory.class);
        org.mockito.Mockito.when(directory.roleHasPermission(org.mockito.ArgumentMatchers.eq("finance"),
                org.mockito.ArgumentMatchers.anyString())).thenReturn(true);
        var todos = new CollectionDeclarationTodoProvider(jdbc,directory);
        assertThat(todos.list(finance)).singleElement().satisfies(todo->{
            assertThat(todo.title()).contains("原合同已作废");
            assertThat(todo.appPath()).endsWith("messageObject="+id);
        });
        assertThatThrownBy(()->as(finance,()->contracts.confirmDeclaration(finance,id,idem())))
                .isInstanceOf(ServiceException.class).hasMessageContaining("原合同已作废");
        assertThat(declarationStatus(id)).isEqualTo("PENDING");
        contracts.returnDeclaration(finance,id,"已核对未到账",idem());
        assertThat(todos.list(finance)).isEmpty();
        assertThat(jdbc.queryForMap("SELECT status,return_reason,voucher_file_id,receipt_id FROM fr_sale_collection_declaration WHERE id=?",id))
                .containsEntry("status","RETURNED").containsEntry("return_reason","已核对未到账")
                .containsEntry("voucher_file_id",9003L).containsEntry("receipt_id",null);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM fr_fin_receipt WHERE company_id=?",Long.class,store.orgId())).isZero();
    }

    @Test
    void contractVoidRacingWithFinanceConfirmationDoesNotDeadlockOrReverseTheReceipt() throws Exception {
        var c = signedDeclarationContract();
        long stage = stageIdOf(c.getId(),"SIGN_AFTER");
        long id = declareAsSales(stage,new SaleContractService.CollectCommand(10000,"cash",null,java.time.LocalDate.now(),null,"现金"));
        long revision = revisionOf(c.getId());
        var pool = java.util.concurrent.Executors.newSingleThreadExecutor();
        try {
            // Finance holds the declaration and waits on the contract. Void must not wait back on the declaration.
            var confirm = new org.springframework.transaction.support.TransactionTemplate(transactions).execute(tx->{
                jdbc.queryForMap("SELECT id FROM fr_sale_contract WHERE id=? FOR UPDATE",c.getId());
                Integer blocker = jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class);
                var result = pool.submit(()->{
                    TenantContextHolder.setTenantId(store.orgId());
                    try { return as(finance,()->contracts.confirmDeclaration(finance,id,idem())); }
                    finally { TenantContextHolder.clear(); }
                });
                org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(6)).until(()->Boolean.TRUE.equals(jdbc.queryForObject(
                        "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE ?=ANY(pg_blocking_pids(pid)))",Boolean.class,blocker)));
                assertThatThrownBy(()->contracts.void_(boss,c.getId(),"调整",revision,idem()))
                        .isInstanceOf(ServiceException.class).hasMessageContaining("请财务核对原单");
                tx.setRollbackOnly();
                return result;
            });
            long receipt = ((Number)confirm.get(10,java.util.concurrent.TimeUnit.SECONDS).get("receiptId")).longValue();
            assertThat(as(boss,()->contracts.void_(boss,c.getId(),"调整",revision,idem())).getStatus()).isEqualTo("VOIDED");
            assertThat(jdbc.queryForMap("SELECT status,receipt_id FROM fr_sale_collection_declaration WHERE id=?",id))
                    .containsEntry("status","CONFIRMED").containsEntry("receipt_id",receipt);
            assertThat(contracts.stageCollected(finance,stage)).isEqualTo(10000L);
        } finally { pool.shutdownNow(); }
    }

    @Test
    void salesDeclarationDoesNotCollectUntilFinanceConfirms(){
        long customerId=newCustomer();
        var c=as(salesA1,()->contracts.create(salesA1,contract(customerId,100000,100000,0,0),idem()));
        as(salesA1,()->contracts.sign(salesA1,c.getId(),new SaleContractService.SignCommand(java.time.LocalDate.now(),9001L),revisionOf(c.getId()),idem()));
        long stage=stageIdOf(c.getId(),"SIGN_AFTER");String key=idem();
        var cmd=new SaleContractService.CollectCommand(50000,"bank",txn(),java.time.LocalDate.now(),9002L,"公司银行");
        var declaration=as(salesA1,()->contracts.collect(salesA1,stage,cmd,key));
        assertThat(declaration.get("stageStatus")).isEqualTo("PENDING_CONFIRMATION");
        assertThat(contracts.stageCollected(finance,stage)).isZero();
        assertThat(as(salesA1,()->contracts.collect(salesA1,stage,cmd,key)).get("declarationId")).isEqualTo(declaration.get("declarationId"));
        long id=((Number)declaration.get("declarationId")).longValue();
        var pending=contracts.collectionDeclarations(finance).stream().filter(r->String.valueOf(id).equals(r.get("id"))).findFirst().orElseThrow();
        assertThat(pending.get("customer_name")).isEqualTo("陈先生");
        assertThat(pending.get("customer_id")).isEqualTo(String.valueOf(customerId));
        assertThat(pending.get("account_name")).isEqualTo("公司银行");
        assertThat(pending.get("transaction_no")).isEqualTo(cmd.transactionNo());
        assertThat(pending.get("project_id")).isNull();
        assertThat(contracts.financialStages(finance)).anySatisfy(r->{
            assertThat(r.get("id")).isEqualTo(String.valueOf(stage));
            assertThat(r.get("customer_id")).isEqualTo(String.valueOf(customerId));
            assertThat(r.get("customer_name")).isEqualTo("陈先生");
            assertThat(r.get("contract_id")).isNotNull();
            assertThat(r.get("plan_version")).isNotNull();
            assertThat(r.get("can_collect")).isEqualTo(true);
        });
        String confirmationKey=idem();
        as(finance,()->contracts.confirmDeclaration(finance,id,confirmationKey));
        assertThat(contracts.collectionRegistrationResult(finance,stage,confirmationKey)).containsEntry("state","NOT_REGISTERED");
        assertThat(contracts.stageCollected(finance,stage)).isEqualTo(50000);
        as(finance,()->contracts.confirmDeclaration(finance,id,idem()));
        assertThat(contracts.stageCollected(finance,stage)).isEqualTo(50000);
    }

    @Test
    void engineeringDeclarationKeepsTheExactOriginalProject() {
        long customerId=newCustomer();
        var contract=as(salesA1,()->contracts.create(salesA1,contract(customerId,100000,100000,0,0),idem()));
        as(salesA1,()->contracts.sign(salesA1,contract.getId(),
                new SaleContractService.SignCommand(java.time.LocalDate.now(),9001L),revisionOf(contract.getId()),idem()));
        long stage=stageIdOf(contract.getId(),"SIGN_AFTER");
        var engineer=fixture.post(store.orgId(),"engineer",store.engineeringTeam());
        var declaration=as(engineer,()->contracts.declareCollection(engineer,stage,
                new SaleContractService.CollectCommand(10000,"bank",txn(),java.time.LocalDate.now(),9002L,null),idem()));
        long id=((Number)declaration.get("declarationId")).longValue();
        long project=com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        long other=project+1;
        jdbc.update("INSERT INTO fr_eng_project(id,company_id,customer_id,sale_contract_id,name) VALUES(?,?,?,?,?),(?,?,?,?,?)",
                project,store.orgId(),customerId,null,"原历史工程",
                other,store.orgId(),customerId,contract.getId(),"同合同候选工程");
        insertEngineeringDeclarationEvent(id,1,engineer,project);
        var pending=contracts.collectionDeclarations(finance).stream()
                .filter(row->String.valueOf(id).equals(row.get("id"))).findFirst().orElseThrow();
        assertThat(pending).containsEntry("project_id",String.valueOf(project))
                .containsEntry("project_name","原历史工程");
        var confirmation=new SaleContractService.DeclarationConfirmation("公司银行","bank");
        var confirmed=as(finance,()->contracts.confirmDeclaration(finance,id,confirmation,idem()));
        assertThat(jdbc.queryForObject("SELECT project_id FROM fr_fin_receipt WHERE id=?",
                Long.class,confirmed.get("receiptId"))).isEqualTo(project);

        var conflict=as(engineer,()->contracts.declareCollection(engineer,stage,
                new SaleContractService.CollectCommand(10000,"bank",txn(),java.time.LocalDate.now(),9003L,null),idem()));
        long ambiguous=((Number)conflict.get("declarationId")).longValue();
        insertEngineeringDeclarationEvent(ambiguous,1,engineer,project);
        insertEngineeringDeclarationEvent(ambiguous,2,engineer,other);
        assertThatThrownBy(()->as(finance,()->contracts.confirmDeclaration(finance,ambiguous,confirmation,idem())))
                .isInstanceOf(ServiceException.class).hasMessageContaining("工程申报来源");
        assertThat(contracts.stageCollected(finance,stage)).isEqualTo(10000);
    }

    private void insertEngineeringDeclarationEvent(long id,long revision,PostSnapshot actor,long projectId) {
        // 手工补入的工程事件使用负主键，避开业务命令在同一毫秒生成的正主键。
        long fixtureEventId = -com.baomidou.mybatisplus.core.toolkit.IdWorker.getId();
        jdbc.update("""
            INSERT INTO pf_command_event(id,domain,aggregate_type,aggregate_id,revision,command,org_id,
              actor_user_id,actor_post_id,actor_role_code,payload,payload_hash)
            SELECT ?,'franchise','fr-eng-project',d.id,?,'eng-collection-declare',d.company_id,?,?,?,
                   jsonb_build_object('projectId',?,'stageId',s.id,'stage',s.stage,'planVersion',s.plan_version,
                                      'amountCents',d.amount_cents)::text,repeat('a',64)
            FROM fr_sale_collection_declaration d JOIN fr_sale_payment_stage s ON s.id=d.stage_id
            WHERE d.id=?
            """,fixtureEventId,revision,actor.userId(),
                actor.postId(),actor.roleCode(),projectId,id);
    }

    @Test
    void legacyChangeCannotCreateAnAfterDeliveryTailOrDuplicateReceipts(){
        long customerId=newCustomer();var c=as(salesA1,()->contracts.create(salesA1,contract(customerId,100000,100000,0,0),idem()));
        as(salesA1,()->contracts.sign(salesA1,c.getId(),new SaleContractService.SignCommand(java.time.LocalDate.now(),9001L),revisionOf(c.getId()),idem()));
        var proposed=new SaleContractService.ContractChange(80000,0,0,30000,java.time.LocalDate.now().plusMonths(1),"业主提交变更");
        assertThatThrownBy(()->contracts.changeAmounts(finance,c.getId(),proposed,idem())).hasMessageContaining("付款计划已锁定");
        assertThat(contracts.financialStages(finance)).noneMatch(r->"tail".equals(r.get("stage")));
        assertThat(jdbc.queryForObject("SELECT total_cents FROM fr_sale_contract WHERE id=?",Long.class,c.getId())).isEqualTo(100000);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fr_sale_stage_receipt WHERE contract_id=?",Long.class,c.getId())).isZero();
        assertThat(contracts.paymentPlanHistory(finance,c.getId())).hasSize(1);
    }

    // ========== 三期创建 ==========

    @Test
    void createsContractWithThreeStagesSummingToTotal() {
        long customerId = newCustomer();
        // 总额 68 万：签约后 40 万、基础完成后 18 万、封顶后 10 万（合同约定，非固定比例）
        SaleContractDO created = as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 68_000_000L, 40_000_000L, 18_000_000L, 10_000_000L), idem()));

        assertThat(created.getStatus()).isEqualTo(SaleContractDO.STATUS_WAIT_SIGN);
        var summary = as(salesA1, () -> contracts.stageSummary(salesA1, created.getId()));
        assertThat(summary).hasSize(3);
        assertThat(summary).extracting(r -> r.get("stage"))
                .containsExactly("SIGN_AFTER", "BASE_DONE", "CAP_DONE");
        assertThat(summary).extracting(r -> ((Number) r.get("amountCents")).longValue())
                .containsExactly(40_000_000L, 18_000_000L, 10_000_000L);
        // 全部未收：累计 0、余额=约定额
        assertThat(summary).allSatisfy(r -> {
            assertThat(((Number) r.get("collectedCents")).longValue()).isZero();
            assertThat(((Number) r.get("balanceCents")).longValue()).isEqualTo(((Number) r.get("amountCents")).longValue());
        });
    }

    @Test
    void allowsZeroAmountStagesAsUnagreed() {
        long customerId = newCustomer();
        // 封顶后 0=未约定（合同约定无此期款）：期行照建、余额 0
        SaleContractDO created = as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 50_000_000L, 30_000_000L, 20_000_000L, 0L), idem()));

        var summary = as(salesA1, () -> contracts.stageSummary(salesA1, created.getId()));
        assertThat(summary).extracting(r -> r.get("stage")).contains("CAP_DONE");
        assertThat(summary.stream().filter(r -> "CAP_DONE".equals(r.get("stage"))).findFirst().orElseThrow())
                .satisfies(r -> {
                    assertThat(((Number) r.get("amountCents")).longValue()).isZero();
                    assertThat(((Number) r.get("balanceCents")).longValue()).isZero();
                });
    }

    @Test
    void rejectsStageSumNotEqualToTotal() {
        long customerId = newCustomer();
        // Σ三期(40+18+10=68)≠总额(70)：拒绝，不落任何行
        assertError(() -> as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 70_000_000L, 40_000_000L, 18_000_000L, 10_000_000L), idem())),
                CONTRACT_DUPLICATE);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM fr_sale_contract WHERE customer_id = ?", Long.class, customerId)).isZero();
    }

    @Test
    void keepsOneActiveContractPerCustomer() {
        long customerId = newCustomer();
        as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 68_000_000L, 40_000_000L, 18_000_000L, 10_000_000L), idem()));
        // 同 C 唯一活跃合同：重复创建拒绝（作废后方可重签）
        assertError(() -> as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 68_000_000L, 40_000_000L, 18_000_000L, 10_000_000L), idem())),
                CONTRACT_DUPLICATE);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM fr_sale_contract WHERE customer_id = ?", Long.class, customerId)).isEqualTo(1);
    }

    // ========== 分笔核销 ==========

    @Test
    void collectsStageInTwoInstallmentsUntilSettled() {
        long customerId = newCustomer();
        SaleContractDO created = as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 68_000_000L, 40_000_000L, 18_000_000L, 10_000_000L), idem()));
        as(salesA1, () -> contracts.sign(salesA1, created.getId(),
                new SaleContractService.SignCommand(java.time.LocalDate.now(), 9001L),
                        revisionOf(created.getId()), idem()));
        long signStageId = stageIdOf(created.getId(), "SIGN_AFTER");

        // 第一笔 25 万：PENDING→OPEN
        var first = as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(25_000_000L, "bank", txn(), java.time.LocalDate.now()), idem()));
        assertThat(first.get("stageStatus")).isEqualTo("OPEN");
        assertThat(((Number) first.get("collectedCents")).longValue()).isEqualTo(25_000_000L);

        // 第二笔 15 万收满：→SETTLED
        var second = as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(15_000_000L, "bank", txn(), java.time.LocalDate.now()), idem()));
        assertThat(second.get("stageStatus")).isEqualTo("SETTLED");

        // 分笔关联两行、一笔 receipt 至多归一期；期状态 SETTLED
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM fr_sale_stage_receipt WHERE stage_id = ?", Long.class, signStageId)).isEqualTo(2);
        assertThat(stageStatus(created.getId(), "SIGN_AFTER")).isEqualTo("SETTLED");
        // 三期各一 receipt：finance 侧两行资金事实
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM fr_fin_receipt WHERE source_ref LIKE 'sale:' || ? || ':%'",
                Long.class, created.getId())).isEqualTo(2);
    }

    @Test
    void rejectsInstallmentExceedingStageBalance() {
        long customerId = newCustomer();
        SaleContractDO created = as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 68_000_000L, 40_000_000L, 18_000_000L, 10_000_000L), idem()));
        as(salesA1, () -> contracts.sign(salesA1, created.getId(),
                new SaleContractService.SignCommand(java.time.LocalDate.now(), 9001L),
                        revisionOf(created.getId()), idem()));
        long signStageId = stageIdOf(created.getId(), "SIGN_AFTER");

        // 首笔 30 万后，第二笔 11 万超剩余 10 万 → 拒绝且不落资金/关联行
        as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(30_000_000L, "bank", txn(), java.time.LocalDate.now()), idem()));
        assertError(() -> as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(11_000_000L, "bank", txn(), java.time.LocalDate.now()), idem())),
                STAGE_AMOUNT_EXCEED);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM fr_sale_stage_receipt WHERE stage_id = ?", Long.class, signStageId)).isEqualTo(1);
        assertThat(stageStatus(created.getId(), "SIGN_AFTER")).isEqualTo("OPEN");
    }

    @Test
    void rejectsZeroOrNegativeInstallmentAndUnsignedContract() {
        long customerId = newCustomer();
        SaleContractDO created = as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 68_000_000L, 40_000_000L, 18_000_000L, 10_000_000L), idem()));
        long signStageId = stageIdOf(created.getId(), "SIGN_AFTER");
        // 0 元拒绝（STAGE_AMOUNT_INVALID 先于未签订校验——实现顺序：金额校验在 requireSIGNED 前）
        assertError(() -> as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(0L, "bank", txn(), java.time.LocalDate.now()), idem())),
                STAGE_AMOUNT_INVALID);
        // 未签订拒绝（WAIT_SIGN 不可核销——M06-T02 语义前置）
        assertError(() -> as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(10_000_000L, "bank", txn(), java.time.LocalDate.now()), idem())),
                CONTRACT_NOT_SIGNED);
        assertThat(stageStatus(created.getId(), "SIGN_AFTER")).isEqualTo("PENDING");
    }

    @Test
    void settledStageRejectsFurtherInstallments() {
        long customerId = newCustomer();
        SaleContractDO created = as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 30_000_000L, 30_000_000L, 0L, 0L), idem()));
        as(salesA1, () -> contracts.sign(salesA1, created.getId(),
                new SaleContractService.SignCommand(java.time.LocalDate.now(), 9001L),
                        revisionOf(created.getId()), idem()));
        long signStageId = stageIdOf(created.getId(), "SIGN_AFTER");
        // 一次收满 → SETTLED
        as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(30_000_000L, "bank", txn(), java.time.LocalDate.now()), idem()));
        // 再收 → 拒绝（收满），且不产生新资金行
        assertError(() -> as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(1_000_000L, "bank", txn(), java.time.LocalDate.now()), idem())),
                STAGE_ALREADY_PAID);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM fr_sale_stage_receipt WHERE stage_id = ?", Long.class, signStageId)).isEqualTo(1);
    }

    private com.fasterxml.jackson.databind.JsonNode declarationResult(PostSnapshot actor,long stage,String key) throws Exception {
        var controller = new SalesController(null,null,contracts,null,null,null,currentPost,null);
        var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.standaloneSetup(controller).build();
        currentPost.use(actor);
        try {
            var response = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                    .get("/franchise/sales/stages/"+stage+"/collection-declarations/registration-result")
                    .param("key",key)).andReturn().getResponse();
            assertThat(response.getStatus()).as("sales declaration original-key lookup").isEqualTo(200);
            return cn.iocoder.yudao.framework.common.util.json.JsonUtils.parseTree(response.getContentAsString()).path("data");
        } finally {
            currentPost.clear();
        }
    }

    @Test
    void declarationLookupKeepsDistinctCashPaymentsAndUsesOnlyTheOriginalActorPostAndStage() throws Exception {
        var contract = signedDeclarationContract();
        long stage = stageIdOf(contract.getId(),"SIGN_AFTER");
        String key = idem();
        var cash = new SaleContractService.CollectCommand(10000,"cash",null,java.time.LocalDate.now(),null,"公司现金");
        assertThat(declarationResult(salesA1,stage,key).path("state").asText()).isEqualTo("NOT_REGISTERED");
        var first = as(salesA1,()->contracts.collect(salesA1,stage,cash,key));
        var found = declarationResult(salesA1,stage,key);
        assertThat(found.path("declarationId").textValue()).isEqualTo(first.get("declarationId").toString());
        assertThat(found.path("state").textValue()).isEqualTo("PENDING");
        assertThat(found.size()).isEqualTo(2);
        assertThat(as(salesA1,()->contracts.collect(salesA1,stage,cash,key)))
                .containsEntry("declarationId",first.get("declarationId")).containsEntry("replayed",true);
        var next = declareAsSales(stage,cash);
        assertThat(next).isNotEqualTo(((Number)first.get("declarationId")).longValue());
        assertThat(contracts.collectionDeclarations(finance)).hasSize(2);
        assertThat(contracts.stageCollected(finance,stage)).isZero();
        var changedPost = new PostSnapshot(salesA1.postId()+1,salesA1.userId(),salesA1.orgId(),"store",
                "sales",salesA1.teamId(),false,java.util.Set.of());
        for (var actor : List.of(changedPost,boss,fixture.post(fixture.store().orgId(),BOSS,null))) {
            assertThat(declarationResult(actor,stage,key).has("declarationId")).isFalse();
        }
        assertThat(declarationResult(salesA1,stageIdOf(contract.getId(),"BASE_DONE"),key).has("declarationId")).isFalse();
        long id = ((Number)first.get("declarationId")).longValue();
        contracts.returnDeclaration(finance,id,"请补充",idem());
        assertThat(declarationResult(salesA1,stage,key).path("state").asText()).isEqualTo("RETURNED");
        String replacementKey = idem();
        var replacement = as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,stage,cash,replacementKey,id));
        assertThat(declarationResult(salesA1,stage,key).path("state").asText()).isEqualTo("SUPERSEDED");
        assertThat(declarationResult(salesA1,stage,replacementKey).path("declarationId").asText())
                .isEqualTo(replacement.get("declarationId").toString());
        as(finance,()->contracts.confirmDeclaration(finance,((Number)replacement.get("declarationId")).longValue(),idem()));
        assertThat(declarationResult(salesA1,stage,replacementKey).path("state").asText()).isEqualTo("CONFIRMED");
        assertThat(contracts.stageCollected(finance,stage)).isEqualTo(10000L);
    }

    @Test
    void originalCommandCannotBeReplayedOrReboundAcrossPostsOfOneSalesUser() {
        long stage=stageIdOf(signedDeclarationContract().getId(),"SIGN_AFTER");
        var changed=new PostSnapshot(salesA1.postId()+1,salesA1.userId(),salesA1.orgId(),"store",
                "sales",salesA1.teamId(),false,java.util.Set.of());
        String key=idem();
        var cmd=new SaleContractService.CollectCommand(10000,"bank",txn(),java.time.LocalDate.now(),null,"公司账户");
        var first=as(salesA1,()->contracts.collect(salesA1,stage,cmd,key));
        assertThatThrownBy(()->as(changed,()->contracts.collect(changed,stage,cmd,key))).isInstanceOf(ServiceException.class);
        assertThatThrownBy(()->as(changed,()->contracts.collect(changed,stage,cmd,idem()))).isInstanceOf(ServiceException.class);
        assertThat(as(salesA1,()->contracts.collect(salesA1,stage,cmd,key)))
                .containsEntry("declarationId",first.get("declarationId")).containsEntry("replayed",true);
        assertThat(contracts.collectionDeclarations(finance)).hasSize(1);
        assertThat(contracts.stageCollected(finance,stage)).isZero();
    }

    @Test
    void differentDestinationCannotBindOrMaskTheOriginalBankDeclaration() {
        long stage=stageIdOf(signedDeclarationContract().getId(),"SIGN_AFTER");
        String transfer=txn(),nextKey=idem();
        var original=new SaleContractService.CollectCommand(10000,"bank",transfer,java.time.LocalDate.now(),null,null);
        long id=declareAsSales(stage,original);
        var different=new SaleContractService.CollectCommand(10000,"bank",transfer,java.time.LocalDate.now(),null,"另一账户");
        assertThatThrownBy(()->as(salesA1,()->contracts.collect(salesA1,stage,different,nextKey)))
                .isInstanceOf(ServiceException.class);
        assertThat(contracts.declarationRegistrationResult(salesA1,stage,nextKey)).containsEntry("state","NOT_REGISTERED");
        var legacyBlank=new SaleContractService.CollectCommand(10000,"bank",transfer,java.time.LocalDate.now(),null,"  ");
        assertThat(as(salesA1,()->contracts.collect(salesA1,stage,legacyBlank,nextKey)))
                .containsEntry("declarationId",id).containsEntry("replayed",true);
        assertThat(contracts.collectionDeclarations(finance)).hasSize(1);
        assertThat(contracts.stageCollected(finance,stage)).isZero();
    }

    @Test
    void concurrentLegacyEvidenceRetriesRememberTheirOriginalAfterReturnAndReplacement() throws Exception {
        long stage=stageIdOf(signedDeclarationContract().getId(),"SIGN_AFTER");
        var cmd=new SaleContractService.CollectCommand(10000,"bank",txn(),java.time.LocalDate.now(),null,"公司账户");
        String original=idem(),alias=idem(),other=idem();
        long id=((Number)as(salesA1,()->contracts.collect(salesA1,stage,cmd,original)).get("declarationId")).longValue();
        var pool=java.util.concurrent.Executors.newFixedThreadPool(3);
        var start=new java.util.concurrent.CyclicBarrier(3);
        try {
            var replies=List.of(alias,other,alias).stream().map(key->pool.submit(()->{
                TenantContextHolder.setTenantId(store.orgId());
                try {
                    start.await(8,java.util.concurrent.TimeUnit.SECONDS);
                    return as(salesA1,()->contracts.collect(salesA1,stage,cmd,key));
                }finally{TenantContextHolder.clear();}
            })).toList();
            for(var reply:replies) assertThat(reply.get(15,java.util.concurrent.TimeUnit.SECONDS))
                    .containsEntry("declarationId",id).containsEntry("replayed",true);
        }finally{pool.shutdownNow();}
        assertThat(contracts.collectionDeclarations(finance)).hasSize(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM pf_command_event WHERE aggregate_id=? AND command='sale-collection-declare'",Integer.class,id)).isOne();
        contracts.returnDeclaration(finance,id,"核对原单",idem());
        for (var key:List.of(original,alias,other)) {
            assertThat(contracts.declarationRegistrationResult(salesA1,stage,key))
                    .containsEntry("declarationId",String.valueOf(id)).containsEntry("state","RETURNED");
            assertThat(as(salesA1,()->contracts.collect(salesA1,stage,cmd,key)))
                    .containsEntry("declarationId",id).containsEntry("replayed",true);
        }
        assertThat(contracts.collectionDeclarations(finance)).isEmpty();
        var replacement=as(salesA1,()->contracts.resubmitCollectionDeclaration(salesA1,stage,cmd,idem(),id));
        assertThat(replacement.get("declarationId")).isNotEqualTo(id);
        assertThat(contracts.declarationRegistrationResult(salesA1,stage,alias))
                .containsEntry("declarationId",String.valueOf(id)).containsEntry("state","SUPERSEDED");
        assertThat(contracts.collectionDeclarations(finance)).hasSize(1);
        assertThat(contracts.stageCollected(finance,stage)).isZero();
    }

    @Test
    void declarationLookupWaitsForOriginalCashCommandCommit() throws Exception {
        long stage = stageIdOf(signedDeclarationContract().getId(),"SIGN_AFTER");
        String key = idem();
        var written = new java.util.concurrent.CountDownLatch(1);
        var release = new java.util.concurrent.CountDownLatch(1);
        var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            var first = pool.submit(()->{
                TenantContextHolder.setTenantId(store.orgId());
                try {
                    return new org.springframework.transaction.support.TransactionTemplate(transactions).execute(tx->{
                        var result = as(salesA1,()->contracts.collect(salesA1,stage,
                                new SaleContractService.CollectCommand(10000,"cash",null,java.time.LocalDate.now()),key));
                        written.countDown();
                        try {
                            if(!release.await(12,java.util.concurrent.TimeUnit.SECONDS))throw new AssertionError("commit timeout");
                        } catch(InterruptedException ex) { Thread.currentThread().interrupt();throw new RuntimeException(ex); }
                        return result;
                    });
                } finally { TenantContextHolder.clear(); }
            });
            assertThat(written.await(8,java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            var lookup = pool.submit(()->declarationResult(salesA1,stage,key));
            org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(5)).until(()->Boolean.TRUE.equals(jdbc.queryForObject(
                    "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted)",Boolean.class)));
            assertThat(lookup.isDone()).isFalse();
            release.countDown();
            assertThat(lookup.get().path("declarationId").asText()).isEqualTo(first.get().get("declarationId").toString());
            assertThat(contracts.collectionDeclarations(finance)).hasSize(1);
            assertThat(contracts.stageCollected(finance,stage)).isZero();
        } finally { release.countDown(); pool.shutdownNow(); }
    }

    @Test
    void directCollectionResultWaitsForTheOriginalTransaction() throws Exception {
        var contract=as(salesA1,()->contracts.create(salesA1,contract(newCustomer(),100000,100000,0,0),idem()));
        as(salesA1,()->contracts.sign(salesA1,contract.getId(),new SaleContractService.SignCommand(java.time.LocalDate.now(),9001L),revisionOf(contract.getId()),idem()));
        long stage=stageIdOf(contract.getId(),"SIGN_AFTER");String key=idem();
        var written=new java.util.concurrent.CountDownLatch(1);var commit=new java.util.concurrent.CountDownLatch(1);
        var pool=java.util.concurrent.Executors.newFixedThreadPool(2);currentPost.use(finance);
        try {
            var registration=pool.submit(()->{
                TenantContextHolder.setTenantId(store.orgId());
                try{return new org.springframework.transaction.support.TransactionTemplate(transactions).execute(tx->{
                    var result=contracts.collect(finance,stage,new SaleContractService.CollectCommand(10000,"bank",txn(),java.time.LocalDate.now()),key);
                    written.countDown();
                    try{if(!commit.await(8,java.util.concurrent.TimeUnit.SECONDS))throw new AssertionError("commit was not released");}
                    catch(InterruptedException interrupted){Thread.currentThread().interrupt();throw new RuntimeException(interrupted);}
                    return result;
                });}finally{TenantContextHolder.clear();}
            });
            assertThat(written.await(8,java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            var lookup=pool.submit(()->contracts.collectionRegistrationResult(finance,stage,key));
            org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(5)).until(()->Boolean.TRUE.equals(jdbc.queryForObject(
                    "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted)",Boolean.class)));
            assertThat(lookup.isDone()).isFalse();commit.countDown();
            var result=registration.get(10,java.util.concurrent.TimeUnit.SECONDS);
            assertThat(lookup.get(10,java.util.concurrent.TimeUnit.SECONDS)).containsEntry("receiptId",String.valueOf(result.get("receiptId")));
        }finally{commit.countDown();pool.shutdownNow();}
    }

    @Test
    void idempotentReplayReturnsSameReceiptForSameKeyAndContent() {
        long customerId = newCustomer();
        SaleContractDO created = as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 68_000_000L, 40_000_000L, 18_000_000L, 10_000_000L), idem()));
        as(salesA1, () -> contracts.sign(salesA1, created.getId(),
                new SaleContractService.SignCommand(java.time.LocalDate.now(), 9001L),
                revisionOf(created.getId()), idem()));
        long signStageId = stageIdOf(created.getId(), "SIGN_AFTER");
        String key = idem();
        var cmd = new SaleContractService.CollectCommand(25_000_000L, "bank", txn(), java.time.LocalDate.now());

        assertThat(contracts.collectionRegistrationResult(finance,signStageId,key)).containsEntry("state","NOT_REGISTERED");
        var first = as(finance, () -> contracts.collect(finance, signStageId, cmd, key));
        assertThat(contracts.collectionRegistrationResult(finance,signStageId,key))
                .containsEntry("receiptId",String.valueOf(first.get("receiptId")));
        assertThat(contracts.collectionRegistrationResult(finance,stageIdOf(created.getId(),"BASE_DONE"),key))
                .containsEntry("state","NOT_REGISTERED");
        var anotherPost=new PostSnapshot(finance.postId()+1,finance.userId(),finance.orgId(),finance.orgType(),finance.roleCode(),null,false,java.util.Set.of());
        assertThat(contracts.collectionRegistrationResult(anotherPost,signStageId,key)).containsEntry("state","NOT_REGISTERED");
        assertThatThrownBy(()->contracts.collectionRegistrationResult(salesA1,signStageId,key)).isInstanceOf(ServiceException.class);
        // 同键同内容重试：返回同一 receiptId（R1 P1：replay/record 规范化输入一致）
        var retry = as(finance, () -> contracts.collect(finance, signStageId, cmd, key));
        assertThat(retry.get("replayed")).isEqualTo(true);
        assertThat(((Number) retry.get("receiptId")).longValue())
                .isEqualTo(((Number) first.get("receiptId")).longValue());
        // 同键异内容：键复用拒绝（金额不同）
        var mutated = new SaleContractService.CollectCommand(26_000_000L, "bank", txn(), java.time.LocalDate.now());
        assertThatThrownBy(() -> as(finance, () -> contracts.collect(finance, signStageId, mutated, key)))
                .isInstanceOf(ServiceException.class)
                .extracting(e -> ((ServiceException) e).getCode())
                .isEqualTo(cn.iocoder.yudao.framework.common.exception.ZhongshuErrorCodeConstants.IDEMPOTENCY_KEY_REUSED.getCode());
        // 资金事实仍只有一笔
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM fr_sale_stage_receipt WHERE stage_id = ?", Long.class, signStageId)).isEqualTo(1);
    }

    @Test
    void refundReducesNetAndReopensStageForBackfill() {
        // M09-T03/R2：退款后净额 < 期额 → SETTLED 期恢复补收（SETTLED 保持，不违反 CHECK）；
        // stageSummary 四列对账（gross/refunded/net/remaining）
        long customerId = newCustomer();
        SaleContractDO created = as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 30_000_000L, 30_000_000L, 0L, 0L), idem()));
        as(salesA1, () -> contracts.sign(salesA1, created.getId(),
                new SaleContractService.SignCommand(java.time.LocalDate.now(), 9001L),
                revisionOf(created.getId()), idem()));
        long signStageId = stageIdOf(created.getId(), "SIGN_AFTER");
        as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(30_000_000L, "bank", txn(), java.time.LocalDate.now()), idem()));
        assertThat(stageStatus(created.getId(), "SIGN_AFTER")).isEqualTo("SETTLED");

        // 退款 1000 万（fr_fin_refund 行预置，关联该分笔 receipt；status=已核实）
        Long receiptId = jdbc.queryForObject(
                "SELECT receipt_id FROM fr_sale_stage_receipt WHERE stage_id = ? LIMIT 1", Long.class, signStageId);
        jdbc.update("INSERT INTO fr_fin_refund (id, receipt_id, company_id, amount_cents, status, reason, "
                        + "operator_user_id, create_time) VALUES (?, ?, ?, 10000000, '已核实', '金额误录', 99, now())",
                PHONES.incrementAndGet(), receiptId, store.orgId());

        // 净口径：stageCollected = 3000 万 - 1000 万 = 2000 万 < 期额 3000 万 → SETTLED 恢复可补收
        // R3 P2：分两笔补收——首笔后断言仍 SETTLED 且 paid_* 保持原值（检出 wasSettled 删除故障：
        // 若删，首笔后转 OPEN 违反 paid_* 非空 CHECK 直接报错，测试即红）
        long firstBackfill = 5_000_000L;
        var backfill1 = as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(firstBackfill, "bank", txn(), java.time.LocalDate.now()), idem()));
        assertThat(backfill1.get("stageStatus")).isEqualTo("SETTLED"); // 首笔补收后仍 SETTLED（wasSettled 路径）
        assertThat(jdbc.queryForObject("SELECT status FROM fr_sale_payment_stage WHERE id = ?",
                String.class, signStageId)).isEqualTo("SETTLED");
        // 分笔态 SETTLED 行 paid_* 恒 NULL（存量整期核销行才冻结保留 paid_*——分笔协议不写，误写即检）
        assertThat(jdbc.queryForObject(
                "SELECT paid_receipt_id IS NULL FROM fr_sale_payment_stage WHERE id = ?", Boolean.class, signStageId))
                .isTrue();

        // 第二笔补收后净累计=期额（补收完成）
        long secondBackfill = 5_000_000L;
        var backfill2 = as(finance, () -> contracts.collect(finance, signStageId,
                new SaleContractService.CollectCommand(secondBackfill, "bank", txn(), java.time.LocalDate.now()), idem()));
        assertThat(backfill2.get("stageStatus")).isEqualTo("SETTLED");
        // 净累计核对：3000 万（净）+500 万+500 万 = 4000 万？——净口径=毛额-退款：毛 4000 万-退款 1000 万=3000 万=期额
        Long net = jdbc.queryForObject(
                "SELECT COALESCE(SUM(r.amount_cents),0) - COALESCE((SELECT SUM(g.amount_cents) FROM fr_fin_refund g "
                        + "JOIN fr_sale_stage_receipt r2 ON r2.receipt_id = g.receipt_id WHERE r2.stage_id = ? "
                        + "AND g.status = '已核实' AND g.replaced_by_id IS NULL),0) "
                        + "FROM fr_sale_stage_receipt r WHERE r.stage_id = ?", Long.class, signStageId, signStageId);
        assertThat(net).isEqualTo(30_000_000L);

        // 四列对账：gross=4000 万/refunded=1000 万/net=3000 万/remaining=0
        var summary = as(salesA1, () -> contracts.stageSummary(salesA1, created.getId()));
        var signRow = summary.stream().filter(r -> "SIGN_AFTER".equals(r.get("stage"))).findFirst().orElseThrow();
        System.out.println("[DBG-keys] " + signRow.keySet());
        assertThat(((Number) signRow.get("grossCents")).longValue()).isEqualTo(40_000_000L);
        assertThat(((Number) signRow.get("refundedCents")).longValue()).isEqualTo(10_000_000L);
        assertThat(((Number) signRow.get("collectedCents")).longValue()).isEqualTo(30_000_000L);
        assertThat(((Number) signRow.get("balanceCents")).longValue()).isZero();
    }


    @Test
    void crossCompanyRefundReferenceCannotReduceAnotherCompanyStageNet() {
        long customerId=newCustomer();
        SaleContractDO created=as(salesA1,()->contracts.create(salesA1,
                contract(customerId,30_000_000L,30_000_000L,0L,0L),idem()));
        as(salesA1,()->contracts.sign(salesA1,created.getId(),
                new SaleContractService.SignCommand(java.time.LocalDate.now(),9001L),
                revisionOf(created.getId()),idem()));
        long stage=stageIdOf(created.getId(),"SIGN_AFTER");
        as(finance,()->contracts.collect(finance,stage,
                new SaleContractService.CollectCommand(30_000_000L,"bank",txn(),java.time.LocalDate.now()),idem()));
        long receipt=jdbc.queryForObject("SELECT receipt_id FROM fr_sale_stage_receipt WHERE company_id=? AND stage_id=?",
                Long.class,store.orgId(),stage);
        long otherCompany=PHONES.incrementAndGet();
        jdbc.update("""
                INSERT INTO fr_fin_refund(id,receipt_id,company_id,amount_cents,status,reason,
                    operator_user_id,refund_direction,date,create_time)
                VALUES (?,?,?,10000000,'已核实','跨公司错误引用',?,'client',CURRENT_DATE,now())
                """,PHONES.incrementAndGet(),receipt,otherCompany,finance.userId());

        assertThat(contracts.stageCollected(finance,stage)).isEqualTo(30_000_000L);
        var summary=contracts.stageSummary(finance,created.getId()).stream()
                .filter(row->"SIGN_AFTER".equals(row.get("stage"))).findFirst().orElseThrow();
        assertThat(((Number)summary.get("grossCents")).longValue()).isEqualTo(30_000_000L);
        assertThat(((Number)summary.get("refundedCents")).longValue()).isZero();
        assertThat(((Number)summary.get("collectedCents")).longValue()).isEqualTo(30_000_000L);
        var financial=contracts.financialStages(finance).stream()
                .filter(row->Long.toString(stage).equals(row.get("id"))).findFirst().orElseThrow();
        assertThat(((Number)financial.get("collected_cents")).longValue()).isEqualTo(30_000_000L);
    }

    @Test
    void collectionCapabilityRequiresEachRealPermissionOfTheCurrentFinancePost() {
        var directory=org.mockito.Mockito.mock(cn.iocoder.yudao.module.platform.org.SystemDirectory.class);
        String role=finance.roleCode();
        var permissions=java.util.List.of("franchise:fin:query","franchise:fin:register","franchise:sale:collect");
        for(String missing:permissions){
            for(String permission:permissions)
                org.mockito.Mockito.when(directory.roleHasPermission(role,permission)).thenReturn(!missing.equals(permission));
            assertThat(SaleContractService.canRegisterFinancialStage(finance,directory)).isFalse();
        }
        for(String permission:permissions)org.mockito.Mockito.when(directory.roleHasPermission(role,permission)).thenReturn(true);
        assertThat(SaleContractService.canRegisterFinancialStage(finance,directory)).isTrue();
        for(String permission:permissions)
            org.mockito.Mockito.when(directory.roleHasPermission(salesA1.roleCode(),permission)).thenReturn(true);
        assertThat(SaleContractService.canRegisterFinancialStage(salesA1,directory)).isFalse();
    }

    // ========== 统一视图契约 ==========

    @Test
    void summaryReflectsCollectedAndBalanceAcrossStages() {
        long customerId = newCustomer();
        SaleContractDO created = as(salesA1, () -> contracts.create(salesA1, contract(
                customerId, 68_000_000L, 40_000_000L, 18_000_000L, 10_000_000L), idem()));
        as(salesA1, () -> contracts.sign(salesA1, created.getId(),
                new SaleContractService.SignCommand(java.time.LocalDate.now(), 9001L),
                        revisionOf(created.getId()), idem()));
        as(finance, () -> contracts.collect(finance, stageIdOf(created.getId(), "SIGN_AFTER"),
                new SaleContractService.CollectCommand(25_000_000L, "bank", txn(), java.time.LocalDate.now()), idem()));

        var summary = as(boss, () -> contracts.stageSummary(boss, created.getId()));
        var signRow = summary.stream().filter(r -> "SIGN_AFTER".equals(r.get("stage"))).findFirst().orElseThrow();
        assertThat(((Number) signRow.get("collectedCents")).longValue()).isEqualTo(25_000_000L);
        assertThat(((Number) signRow.get("balanceCents")).longValue()).isEqualTo(15_000_000L);
        assertThat(signRow.get("status")).isEqualTo("OPEN");
        assertThat(signRow.get("label")).isEqualTo("签约后");
        // 全合同累计=Σ期累计（统一实收账口径：销售/工程共用，不重复计）
        long totalCollected = summary.stream()
                .mapToLong(r -> ((Number) r.get("collectedCents")).longValue()).sum();
        assertThat(totalCollected).isEqualTo(25_000_000L);
    }

    // ========== 辅助 ==========

    private SaleContractService.ContractCommand contract(long customerId, long total, long signAfter,
                                                         long baseDone, long capDone) {
        return new SaleContractService.ContractCommand(customerId, total, signAfter, baseDone, capDone,
                java.time.LocalDate.now(), null, requirementOf(customerId));
    }

    /** 需求前置：合同创建必须挂客户需求（requirementId）——每客户插一条 version=1 */
    private long requirementOf(long customerId) {
        jdbc.update("INSERT INTO fr_sale_requirement (id, company_id, customer_id, author_user_id, version, note) "
                        + "VALUES (?, ?, ?, ?, 1, '两层乡墅新建需求') ON CONFLICT DO NOTHING",
                PHONES.incrementAndGet(), store.orgId(), customerId, salesA1.userId());
        return jdbc.queryForObject(
                "SELECT id FROM fr_sale_requirement WHERE customer_id = ? LIMIT 1", Long.class, customerId);
    }

    private long newCustomer() {
        long id = PHONES.incrementAndGet();
        jdbc.update("INSERT INTO fr_customer (id, company_id, owner_user_id, name, phone, source, status, create_time, update_time) "
                        + "VALUES (?, ?, ?, '陈先生', ?, '视频号咨询', 'REGISTERED', now(), now())",
                id, store.orgId(), salesA1.userId(), String.valueOf(PHONES.incrementAndGet()));
        return id;
    }

    /** MP insert 不回填 DB 默认值：revision 从库读（sign 乐观锁入参） */
    private long revisionOf(long contractId) {
        return jdbc.queryForObject("SELECT revision FROM fr_sale_contract WHERE id = ?", Long.class, contractId);
    }

    private long stageIdOf(long contractId, String stage) {
        return jdbc.queryForObject(
                "SELECT id FROM fr_sale_payment_stage WHERE contract_id = ? AND stage = ?",
                Long.class, contractId, stage);
    }

    private String stageStatus(long contractId, String stage) {
        return jdbc.queryForObject(
                "SELECT status FROM fr_sale_payment_stage WHERE contract_id = ? AND stage = ?",
                String.class, contractId, stage);
    }

    private <T> T as(PostSnapshot post, java.util.function.Supplier<T> action) {
        currentPost.use(post);
        try {
            return action.get();
        } finally {
            currentPost.clear();
        }
    }

    private static String idem() {
        return "idem-" + PHONES.incrementAndGet();
    }

    private static String txn() {
        return "TXN" + PHONES.incrementAndGet();
    }
}
