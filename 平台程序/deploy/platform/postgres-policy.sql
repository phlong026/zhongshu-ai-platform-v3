-- Run as platform_owner after migration or restore, before API startup.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, public, pg_temp;
DO $$
DECLARE
    item record;
    allowed regprocedure[] := '{}';
    routine regprocedure;
BEGIN
    IF current_database() <> 'zhongshu_platform_b' OR current_user <> 'platform_owner' THEN
        RAISE EXCEPTION 'B database / migration-owner identity mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('platform_owner', 'platform_app')
               AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
        RAISE EXCEPTION 'B roles have privileged attributes';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = 'platform_app'::regrole) THEN
        RAISE EXCEPTION 'Application role must not inherit another role';
    END IF;
    IF has_database_privilege('platform_app', current_database(), 'CREATE')
       OR has_database_privilege('platform_app', current_database(), 'TEMPORARY')
       OR EXISTS (SELECT 1 FROM pg_database WHERE datallowconn AND datname <> current_database()
                  AND has_database_privilege('platform_app', oid, 'CONNECT')) THEN
        RAISE EXCEPTION 'Application database privileges exceed B CONNECT';
    END IF;
    IF NOT has_schema_privilege('platform_app', 'public', 'USAGE')
       OR EXISTS (SELECT 1 FROM pg_namespace WHERE has_schema_privilege('platform_app', oid, 'CREATE')) THEN
        RAISE EXCEPTION 'Application schema policy mismatch';
    END IF;
    FOR item IN SELECT c.relname, c.relkind, c.relowner FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'S') LOOP
        IF item.relowner <> 'platform_owner'::regrole THEN
            RAISE EXCEPTION 'Object % must belong to platform_owner', item.relname;
        END IF;
        IF item.relname = 'flyway_schema_history' THEN
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM platform_app, PUBLIC', item.relname);
            IF has_table_privilege('platform_app', 'public.flyway_schema_history', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
                RAISE EXCEPTION 'Flyway history must be owner-only';
            END IF;
        ELSIF item.relname = 'fr_fin_flow_version' THEN
            -- 标记随业务表触发器写入，不能允许应用直接更改缓存的失效依据。
            REVOKE ALL ON TABLE public.fr_fin_flow_version FROM platform_app, PUBLIC;
            GRANT SELECT ON TABLE public.fr_fin_flow_version TO platform_app;
            REVOKE ALL ON FUNCTION public.fr_fin_mark_flow_change(), public.fr_fin_install_flow_versions()
                FROM platform_app, PUBLIC;
            -- 逻辑恢复后源库事务号可能领先新库，避免未来同号写入被当作已标记。
            DELETE FROM public.fr_fin_flow_version WHERE writer >= pg_snapshot_xmax(pg_current_snapshot());
            IF NOT has_table_privilege('platform_app', 'public.fr_fin_flow_version', 'SELECT')
               OR has_table_privilege('platform_app', 'public.fr_fin_flow_version', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
                RAISE EXCEPTION 'Flow version table must be read-only for platform_app';
            END IF;
        ELSIF item.relkind = 'S' THEN
            IF NOT has_sequence_privilege('platform_app', format('public.%I', item.relname), 'USAGE')
               OR has_sequence_privilege('platform_app', format('public.%I', item.relname), 'UPDATE') THEN
                RAISE EXCEPTION 'Sequence privilege mismatch: %', item.relname;
            END IF;
        ELSE
            IF NOT (has_table_privilege('platform_app', format('public.%I', item.relname), 'SELECT')
                    AND has_table_privilege('platform_app', format('public.%I', item.relname), 'INSERT')
                    AND has_table_privilege('platform_app', format('public.%I', item.relname), 'UPDATE')
                    AND has_table_privilege('platform_app', format('public.%I', item.relname), 'DELETE'))
               OR has_table_privilege('platform_app', format('public.%I', item.relname), 'TRUNCATE,REFERENCES,TRIGGER') THEN
                RAISE EXCEPTION 'DML privilege mismatch: %', item.relname;
            END IF;
        END IF;
    END LOOP;

    -- pg_restore --no-privileges skips grants. Replay only the migrations in this backup.
    IF to_regclass('public.flyway_schema_history') IS NOT NULL THEN
        IF EXISTS (SELECT FROM public.flyway_schema_history WHERE version = '20261118.992' AND success) THEN
            allowed := allowed || ARRAY[
                'public.fr_fin_refresh_payable(bigint,bigint)'::regprocedure,
                'public.fr_fin_refresh_payment_bills(bigint,bigint,bigint)'::regprocedure,
                'public.fr_fin_payable_fact_changed()'::regprocedure
            ];
        END IF;
        IF EXISTS (SELECT FROM public.flyway_schema_history WHERE version = '20261129.1301' AND success) THEN
            allowed := allowed || ARRAY[
                'public.pf_franchise_directory_project(public.pf_franchise_account,boolean)'::regprocedure,
                'public.pf_store_project(public.pf_franchise_account)'::regprocedure,
                'public.pf_map_matches_city(public.pf_map_region,text,text)'::regprocedure,
                'public.pf_map_name(text)'::regprocedure
            ];
        END IF;
    END IF;
    FOREACH routine IN ARRAY allowed LOOP
        IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = routine AND proowner = 'platform_owner'::regrole
                       AND NOT prosecdef AND prokind = 'f') THEN
            RAISE EXCEPTION 'Unexpected runtime function owner or security mode: %', routine;
        END IF;
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO platform_app', routine);
    END LOOP;
    IF EXISTS (SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
               AND has_function_privilege('platform_app', p.oid, 'EXECUTE')
               AND (p.oid <> ALL(allowed) OR has_function_privilege('public', p.oid, 'EXECUTE')
                    OR has_function_privilege('platform_app', p.oid, 'EXECUTE WITH GRANT OPTION'))) THEN
        RAISE EXCEPTION 'Application function privileges exceed the runtime allowlist';
    END IF;
END $$;
COMMIT;
