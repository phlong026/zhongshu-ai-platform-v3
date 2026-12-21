package cn.iocoder.yudao.module.franchise.engineering.content;

import cn.iocoder.yudao.module.franchise.api.EngineeringPort;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngDocumentDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngDocumentMapper;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectDO;
import cn.iocoder.yudao.module.franchise.engineering.dal.FrEngProjectMapper;
import cn.iocoder.yudao.module.franchise.org.FranchiseCommands;
import cn.iocoder.yudao.module.platform.org.PostSnapshot;
import cn.iocoder.yudao.module.platform.test.TestPostgres;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

class CustomerHandoverProjectTest {
    @Test void refreshVerifiesTheSignedContractAndRetainsEngineeringDocuments() {
        // The production handover now takes a PostgreSQL transaction-scoped name lock.
        // Use the same disposable database factory as the repository's PG tests, not an H2 lock stub.
        try (var pg = TestPostgres.database("postgres:17-alpine")) {
            pg.start();
            var dataSource = new DriverManagerDataSource(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword());
            var tx = new TransactionTemplate(new DataSourceTransactionManager(dataSource));
            var db = new JdbcTemplate(dataSource);
            db.execute("CREATE TABLE fr_eng_project(id BIGINT,company_id BIGINT,customer_id BIGINT,sale_contract_id BIGINT,drawing_version VARCHAR,revision BIGINT,update_time TIMESTAMP)");
            db.execute("CREATE TABLE fr_sale_contract(id BIGINT,company_id BIGINT,customer_id BIGINT,status VARCHAR,deleted BOOLEAN)");
            db.execute("CREATE TABLE fr_eng_document(company_id BIGINT,project_id BIGINT,file_ref VARCHAR,kind VARCHAR)");
            db.update("INSERT INTO fr_eng_project VALUES(4,1,2,3,'V1',1,CURRENT_TIMESTAMP)");
            db.update("INSERT INTO fr_sale_contract VALUES(3,1,2,'SIGNED',false)");
            db.update("INSERT INTO fr_eng_document VALUES(1,4,'original','DOCUMENT'),(1,4,'previous','CUSTOMER_HANDOVER')");
            var projects=mock(FrEngProjectMapper.class);
            var project=new FrEngProjectDO().setId(4L).setCompanyId(1L).setCustomerId(2L).setSaleContractId(3L)
                    .setSourceCustomerHandoverId(5L).setManagerUserId(7L).setSourceType(FrEngProjectDO.SOURCE_MANUAL).setRevision(1L);
            when(projects.selectByCustomerHandover(1,5)).thenReturn(List.of(project));
            when(projects.lockById(4)).thenReturn(project);
            when(projects.updateByRevision(eq(4L), anyLong(), any())).thenAnswer(invocation ->
                    db.update("UPDATE fr_eng_project SET revision=revision+1,update_time=CURRENT_TIMESTAMP WHERE id=? AND revision=?",
                            new Object[]{invocation.getArgument(0), invocation.getArgument(1)}));
            var docs=mock(FrEngDocumentMapper.class);
            when(docs.insert(any(FrEngDocumentDO.class))).thenAnswer(invocation -> {
                FrEngDocumentDO row=invocation.getArgument(0);
                return db.update("INSERT INTO fr_eng_document VALUES(?,?,?,?)",row.getCompanyId(),row.getProjectId(),row.getFileRef(),row.getKind());
            });
            var service=new EngProjectService(projects,docs,null,null,null,null,null,mock(FranchiseCommands.class),null,db,null);
            var port=new EngineeringPortImpl(service);
            var post=new PostSnapshot(10L,7L,1L,"store","engineer",null,false,Set.of());
            var command=new EngineeringPort.HandoverProject(5L,2L,"李先生","武汉","",null,2,7L,"V2","",
                    List.of(new EngineeringPort.HandoverDocument("报价原件.pdf","1101","CUSTOMER_HANDOVER","V2")),"",3L,"V2");
            for (int attempt = 0; attempt < 2; attempt++) {
                Long projectId = tx.execute(status -> {
                    assertThat(db.queryForObject("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted", Integer.class)).isZero();
                    long received = port.receiveFromCustomerHandover(post,command);
                    assertThat(db.queryForObject("SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted", Integer.class)).isEqualTo(1);
                    return received;
                });
                assertThat(projectId).isEqualTo(4L);
            }
            assertThat(db.queryForList("SELECT file_ref FROM fr_eng_document",String.class)).containsExactlyInAnyOrder("original","1101");
            assertThat(db.queryForObject("SELECT revision FROM fr_eng_project WHERE id=4",Long.class)).isEqualTo(3L);
            db.update("UPDATE fr_sale_contract SET status='VOIDED' WHERE id=3");
            assertThatThrownBy(()->tx.execute(status -> port.receiveFromCustomerHandover(post,command))).hasMessageContaining("已签正式施工合同");
            assertThat(db.queryForList("SELECT file_ref FROM fr_eng_document",String.class)).containsExactlyInAnyOrder("original","1101");
            assertThat(db.queryForObject("SELECT revision FROM fr_eng_project WHERE id=4",Long.class)).isEqualTo(3L);
            verify(projects,never()).selectByCommission(anyLong(),anyLong());
        }
    }
}
