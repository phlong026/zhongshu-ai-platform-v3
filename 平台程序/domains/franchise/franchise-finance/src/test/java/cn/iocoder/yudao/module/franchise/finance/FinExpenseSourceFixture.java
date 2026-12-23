package cn.iocoder.yudao.module.franchise.finance;

import org.springframework.jdbc.core.JdbcTemplate;

/** Cross-domain table contract for the standalone finance test reactor. */
final class FinExpenseSourceFixture {
    private FinExpenseSourceFixture() { }

    static void install(JdbcTemplate jdbc) {
        jdbc.execute("""
            CREATE TABLE IF NOT EXISTS fr_eng_expense(
              id bigint PRIMARY KEY,company_id bigint NOT NULL,project_id bigint NOT NULL,name varchar(100) NOT NULL,
              purpose varchar(32) NOT NULL,amount_cents bigint NOT NULL,payable_id bigint,status varchar(16) NOT NULL DEFAULT 'REGISTERED',
              note varchar(500),author_user_id bigint NOT NULL,create_time timestamptz NOT NULL DEFAULT now(),update_time timestamptz NOT NULL DEFAULT now())
            """);
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_material(id bigint primary key,company_id bigint,name text)");
        jdbc.execute("ALTER TABLE fr_eng_material ADD COLUMN IF NOT EXISTS project_id bigint, ADD COLUMN IF NOT EXISTS status text");
        jdbc.execute("""
            CREATE TABLE IF NOT EXISTS fr_eng_material_movement(
              id bigint PRIMARY KEY,company_id bigint,project_id bigint,material_id bigint,kind text,settlement_status text)
            """);
        jdbc.execute("CREATE TABLE IF NOT EXISTS fr_eng_supply(id bigint primary key,company_id bigint,project_id bigint,payable_id bigint,material_id bigint)");
        jdbc.execute("""
            ALTER TABLE fr_eng_supply
              ADD COLUMN IF NOT EXISTS terms_at timestamptz,
              ADD COLUMN IF NOT EXISTS create_time timestamptz DEFAULT now(),
              ADD COLUMN IF NOT EXISTS quantity decimal DEFAULT 0,
              ADD COLUMN IF NOT EXISTS unit_price_cents bigint DEFAULT 0,
              ADD COLUMN IF NOT EXISTS freight_cents bigint DEFAULT 0,
              ADD COLUMN IF NOT EXISTS supplier text,
              ADD COLUMN IF NOT EXISTS payer text,
              ADD COLUMN IF NOT EXISTS status text DEFAULT 'READY_FINANCE'
            """);
        jdbc.execute("SELECT public.fr_fin_install_flow_versions()");
    }
}
