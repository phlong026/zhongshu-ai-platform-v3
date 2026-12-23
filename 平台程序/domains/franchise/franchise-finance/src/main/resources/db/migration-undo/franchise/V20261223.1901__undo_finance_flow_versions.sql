SET LOCAL lock_timeout = '5s';

-- 先切回旧版读取或停止应用。只移除派生标记及其维护逻辑，不回写业务表。
DO $$
DECLARE
    item record;
BEGIN
    FOR item IN SELECT tgrelid::regclass AS rel, tgname FROM pg_trigger
                WHERE tgfoid = to_regprocedure('public.fr_fin_mark_flow_change()')
    LOOP
        EXECUTE format('DROP TRIGGER %I ON %s', item.tgname, item.rel);
    END LOOP;
END;
$$;
DROP FUNCTION IF EXISTS public.fr_fin_install_flow_versions();
DROP FUNCTION IF EXISTS public.fr_fin_mark_flow_change();
DROP TABLE IF EXISTS public.fr_fin_flow_version;
