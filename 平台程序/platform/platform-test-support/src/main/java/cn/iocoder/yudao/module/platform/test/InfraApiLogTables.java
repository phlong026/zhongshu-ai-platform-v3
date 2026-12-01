package cn.iocoder.yudao.module.platform.test;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.Statement;

/**
 * 测试引导补齐：在只加载 {@code classpath:db/migration/platform} 的契约测试库中，
 * 预先创建 infra 访问/异常日志两张表。
 *
 * <p>背景（Codex 评审 2026-12-01）：主线迁移 V20261201.007 会
 * {@code ALTER TABLE infra_api_access_log / infra_api_error_log}，而这两张表只由
 * 引导库导入（A：sql/postgresql/ruoyi-vue-pro.sql；B：platform-bootstrap/V20260904.001）
 * 创建，不在任何 Flyway location 内。契约测试每例清库、只跑 Flyway 迁移，迁移走到 .007 即失败。
 * 本助手在调用 Flyway 之前按 B bootstrap 的同一定义建表（{@code IF NOT EXISTS}）：
 * 在 A/B 生产库与完整引导库中是空操作，只在纯 Flyway 测试库生效。
 *
 * <p>表定义来源：yudao-platform-server 的 platform-bootstrap/V20260904.001__platform_system_infra.sql。
 * 若底座定义变更，需同步本文件。
 */
public final class InfraApiLogTables {

    private static final String[] DDL = {
            """
            CREATE TABLE IF NOT EXISTS infra_api_access_log (
                id int8 NOT NULL,
                trace_id varchar(64) NOT NULL DEFAULT '',
                user_id int8 NOT NULL DEFAULT 0,
                user_type int2 NOT NULL DEFAULT 0,
                application_name varchar(50) NOT NULL,
                request_method varchar(16) NOT NULL DEFAULT '',
                request_url varchar(255) NOT NULL DEFAULT '',
                request_params text NULL,
                response_body text NULL,
                user_ip varchar(50) NOT NULL,
                user_agent varchar(512) NOT NULL,
                operate_module varchar(50) NULL DEFAULT NULL,
                operate_name varchar(50) NULL DEFAULT NULL,
                operate_type int2 NULL DEFAULT 0,
                begin_time timestamp NOT NULL,
                end_time timestamp NOT NULL,
                duration int4 NOT NULL,
                result_code int4 NOT NULL DEFAULT 0,
                result_msg varchar(512) NULL DEFAULT '',
                creator varchar(64) NULL DEFAULT '',
                create_time timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updater varchar(64) NULL DEFAULT '',
                update_time timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted int2 NOT NULL DEFAULT 0,
                tenant_id int8 NOT NULL DEFAULT 0,
                CONSTRAINT pk_infra_api_access_log PRIMARY KEY (id)
            )
            """,
            """
            CREATE TABLE IF NOT EXISTS infra_api_error_log (
                id int8 NOT NULL,
                trace_id varchar(64) NOT NULL,
                user_id int8 NOT NULL DEFAULT 0,
                user_type int2 NOT NULL DEFAULT 0,
                application_name varchar(50) NOT NULL,
                request_method varchar(16) NOT NULL,
                request_url varchar(255) NOT NULL,
                request_params varchar(8000) NOT NULL,
                user_ip varchar(50) NOT NULL,
                user_agent varchar(512) NOT NULL,
                exception_time timestamp NOT NULL,
                exception_name varchar(128) NOT NULL DEFAULT '',
                exception_message text NOT NULL,
                exception_root_cause_message text NOT NULL,
                exception_stack_trace text NOT NULL,
                exception_class_name varchar(512) NOT NULL,
                exception_file_name varchar(512) NOT NULL,
                exception_method_name varchar(512) NOT NULL,
                exception_line_number int4 NOT NULL,
                process_status int2 NOT NULL,
                process_time timestamp NULL DEFAULT NULL,
                process_user_id int4 NULL DEFAULT 0,
                creator varchar(64) NULL DEFAULT '',
                create_time timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updater varchar(64) NULL DEFAULT '',
                update_time timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                deleted int2 NOT NULL DEFAULT 0,
                tenant_id int8 NOT NULL DEFAULT 0,
                CONSTRAINT pk_infra_api_error_log PRIMARY KEY (id)
            )
            """
    };

    private InfraApiLogTables() {
    }

    /** 在执行 Flyway 迁移之前调用；幂等。 */
    public static void ensure(DataSource dataSource) {
        try (Connection connection = dataSource.getConnection();
             Statement statement = connection.createStatement()) {
            for (String sql : DDL) {
                statement.execute(sql);
            }
        } catch (Exception failure) {
            throw new IllegalStateException("预创建 infra 日志表失败（契约测试引导）", failure);
        }
    }

}
