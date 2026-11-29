#!/bin/sh
set -eu

platform_dir=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
migrations="$platform_dir/platform/platform-org/src/main/resources/db/migration/pf"
bootstrap="$platform_dir/yudao-platform-server/src/main/resources/db/migration/platform-bootstrap"
database=franchise_acl_test
image=${FRANCHISE_ACL_TEST_IMAGE:-postgres:16.15-bookworm}
container=$(docker run --detach --rm --pull never --network none \
    --env POSTGRES_HOST_AUTH_METHOD=trust --env POSTGRES_DB="$database" "$image")
trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
trap 'exit 1' HUP INT TERM

attempt=0
until docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres -d "$database"; do
    attempt=$((attempt + 1))
    if [ "$attempt" -eq 30 ]; then
        docker logs "$container"
        exit 1
    fi
    sleep 1
done

sql() {
    role=$1
    shift
    docker exec -i --env PGOPTIONS='-c client_min_messages=warning' "$container" \
        psql -Xq -v ON_ERROR_STOP=1 -U "$role" -d "$database" "$@"
}

# Match postgres-init.sh's owner/runtime split without using any deployment credentials.
sql postgres <<'SQL'
CREATE ROLE platform_owner LOGIN;
CREATE ROLE platform_app LOGIN NOINHERIT;
ALTER DATABASE franchise_acl_test OWNER TO platform_owner;
REVOKE ALL ON DATABASE franchise_acl_test FROM PUBLIC;
GRANT CONNECT ON DATABASE franchise_acl_test TO platform_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO platform_owner;
GRANT USAGE ON SCHEMA public TO platform_app;
ALTER DEFAULT PRIVILEGES FOR ROLE platform_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO platform_app;
ALTER DEFAULT PRIVILEGES FOR ROLE platform_owner IN SCHEMA public GRANT USAGE ON SEQUENCES TO platform_app;
ALTER DEFAULT PRIVILEGES FOR ROLE platform_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
SQL
for migration in \
    "$bootstrap/V20260904.001__platform_system_infra.sql" \
    "$migrations/V20261022.702__pf_org.sql" \
    "$migrations/V20261115.710__pf_franchise_account.sql" \
    "$migrations/V20261118.988__franchise_store_map.sql" \
    "$migrations/V20261118.989__franchise_district_centers.sql" \
    "$migrations/V20261124.991__franchise_directory.sql"; do
    sql platform_owner < "$migration" >/dev/null
done
sql platform_owner <<'SQL'
INSERT INTO pf_org_type (code, domain, name) VALUES ('store','fixture','门店');
INSERT INTO pf_org_unit (dept_id, kind, org_id, org_type) VALUES (99,'ORG',99,'store');
SQL

open_store() {
    sql platform_app -v VERBOSITY=terse <<'SQL'
INSERT INTO pf_franchise_account (
    account_id, tenant_id, org_id, user_id, login_name, org_name, owner_name,
    brand, province, city, area, area_pinyin, owner_pinyin, created_by
) VALUES (
    'fixture-account', 1, 99, 199, 'fengcheng-fixture', '江西省丰城市加盟商', '林予山',
    '合家美宅', '江西省', '宜春市', '丰城南区', 'fengchengnan', 'linyushan', 299
);
SQL
}

expect_denied() {
    if failure=$(open_store 2>&1); then
        echo "Expected runtime execute denial for $1" >&2
        exit 1
    fi
    case "$failure" in
        *"permission denied for function $1") ;;
        *) printf '%s\n' "$failure" >&2; exit 1 ;;
    esac
    echo "PASS: reproduced missing runtime grant for $1"
}

expect_denied pf_store_project
# Older installations can already have the map grants while missing the directory grant.
sql platform_owner <<'SQL'
GRANT EXECUTE ON FUNCTION pf_store_project(pf_franchise_account),
    pf_map_matches_city(pf_map_region,text,text), pf_map_name(text) TO platform_app;
SQL
expect_denied pf_franchise_directory_project
sql platform_owner <<'SQL'
REVOKE EXECUTE ON FUNCTION pf_store_project(pf_franchise_account),
    pf_map_matches_city(pf_map_region,text,text), pf_map_name(text) FROM platform_app;
SQL

sql platform_owner < "$migrations/V20261129.1301__franchise_directory_runtime_grants.sql"
open_store
sql platform_app <<'SQL'
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pf_franchise_directory WHERE tenant_id=1 AND org_id=99
          AND account_id='fixture-account' AND match_status='UNRESOLVED'
    ) THEN
        RAISE EXCEPTION 'Runtime account insert did not project the directory row';
    END IF;
END $$;
UPDATE pf_franchise_account a SET map_district_code=r.code FROM pf_map_region r
WHERE a.tenant_id=1 AND a.account_id='fixture-account' AND r.code='360981'
  AND pf_map_matches_city(r,a.province,a.city);
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pf_franchise_directory d
        JOIN pf_franchise_directory_region region ON region.record_id=d.id AND region.tenant_id=d.tenant_id
        JOIN pf_store_location location ON location.account_id=d.account_id AND location.region_code=region.region_code
        WHERE d.tenant_id=1 AND d.org_id=99 AND d.match_status='RESOLVED'
          AND d.source_key='account:fixture-account' AND region.region_code='360981'
    ) THEN
        RAISE EXCEPTION 'Runtime district update did not synchronize directory and map projections';
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
        WHERE p.oid IN (
            'public.pf_franchise_directory_project(public.pf_franchise_account,boolean)'::regprocedure,
            'public.pf_store_project(public.pf_franchise_account)'::regprocedure,
            'public.pf_map_matches_city(public.pf_map_region,text,text)'::regprocedure,
            'public.pf_map_name(text)'::regprocedure
        ) AND acl.grantee=0 AND acl.privilege_type='EXECUTE'
    ) THEN
        RAISE EXCEPTION 'PUBLIC can execute a franchise projection helper';
    END IF;
END $$;
SQL
echo 'PASS: runtime account insert and district update; projection helpers remain private'
