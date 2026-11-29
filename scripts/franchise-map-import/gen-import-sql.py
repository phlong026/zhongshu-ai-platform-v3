# -*- coding: utf-8 -*-
"""由 franchise-import-data.json 生成幂等导入 SQL（线上 pf_map_brand / pf_franchise_directory）。

约定（与存量数据对齐）:
  - tenant_id=1（总部租户）；合家美宅复用现有品牌行，其余 3 个品牌 ON CONFLICT 幂等新增。
  - record_type=FRANCHISE；有区县挂接 -> RESOLVED，否则 UNRESOLVED（省/市级，不落点）。
  - 区划码补零到 6 位；直辖市 city_code 留空（沿用存量惯例）。
  - source_key = excel:加盟数据20261129:<品牌>:<序号>，(tenant_id, source_key) 唯一防重跑。
  - id 用 gen_random_uuid()；account_id/org_id 置空（Excel 导入不关联账户）。

用法: python -I gen-import-sql.py > import.sql
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "franchise-import-data.json"
TENANT_ID = 1
SOURCE_BASE = "excel:加盟数据20261129"
NEW_BRANDS = ["别墅先生", "墅达人", "金宅子", "合家美宅"]


def q(v):
    return "'" + str(v).replace("'", "''") + "'"


def pad(code, digits):
    code = str(code or "")
    return code.ljust(digits, "0") if code else None


def main():
    data = json.loads(DATA.read_text(encoding="utf-8"))
    lines = [
        "-- 加盟数据导入 (生成于 %s)" % data["generatedAt"],
        "-- 口径: %s" % data["calibers"],
        "BEGIN;",
        "",
        "-- 1) 品牌（合家美宅已存在则跳过）",
    ]
    for name in NEW_BRANDS:
        lines.append(
            "INSERT INTO pf_map_brand (tenant_id, name) VALUES (%d, %s) ON CONFLICT (tenant_id, name) DO NOTHING;"
            % (TENANT_ID, q(name))
        )
    lines.append("")

    n_records = n_regions = 0
    for r in data["records"]:
        brand = r["brand"]
        raw = (r["rawAddress"] or "").strip()
        if r["unresolved"] and not r["areas"]:
            raise SystemExit("存在未匹配记录: %s #%s %s" % (brand, r["seq"], raw))
        districts = [a for a in r["areas"] if a["level"] == "district"]
        first = r["areas"][0]
        province_code = pad(first["provinceCode"], 6)
        if first["level"] == "city" or districts:
            # 直辖市沿用存量惯例: city_code 留空
            if first["province"] not in ("北京市", "上海市", "天津市", "重庆市"):
                city_code = pad(first.get("cityCode"), 6) if first.get("cityCode") else None
            else:
                city_code = None
        else:
            city_code = None
        status = "RESOLVED" if districts else "UNRESOLVED"
        name = "%s-%s" % (brand, raw)
        assert len(name) <= 128, name
        assert len(raw) <= 500, raw
        source_key = "%s:%s:%s" % (SOURCE_BASE, brand, r["seq"])
        region_codes = sorted({a["districtCode"] for a in districts})
        if not region_codes and r["areas"] and r["areas"][0]["level"] == "district":
            raise SystemExit("区县级无码: %s #%s" % (brand, r["seq"]))

        stmt = (
            "WITH ins AS (INSERT INTO pf_franchise_directory "
            "(id, tenant_id, brand_id, name, record_type, original_region_text, match_status, "
            "province_code, city_code, source_key, source_sheet, source_row, source_cell, "
            "version, active, created_by) VALUES (gen_random_uuid()::text, %d, "
            "(SELECT id FROM pf_map_brand WHERE tenant_id=%d AND name=%s), %s, 'FRANCHISE', %s, %s, "
            "%s, %s, %s, 'Sheet1', %s, %s, 0, true, 0) "
            "ON CONFLICT (tenant_id, source_key) DO NOTHING RETURNING id) "
            % (
                TENANT_ID, TENANT_ID, q(brand), q(name), q(raw), q(status),
                q(province_code) if province_code else "NULL",
                q(city_code) if city_code else "NULL",
                q(source_key), r["sourceRow"], q(r["sourceCell"]),
            )
        )
        if region_codes:
            vals = ", ".join("(%s)" % q(c) for c in region_codes)
            lines.append(stmt)
            lines.append(
                "INSERT INTO pf_franchise_directory_region (tenant_id, record_id, region_code) "
                "SELECT %d, ins.id, v.code FROM ins, (VALUES %s) AS v(code);" % (TENANT_ID, vals)
            )
            n_regions += len(region_codes)
        else:
            # 无区县挂接（省/市级 UNRESOLVED）：普通 INSERT 即可，CTE 后必须跟查询
            lines.append(
                "INSERT INTO pf_franchise_directory "
                "(id, tenant_id, brand_id, name, record_type, original_region_text, match_status, "
                "province_code, city_code, source_key, source_sheet, source_row, source_cell, "
                "version, active, created_by) VALUES (gen_random_uuid()::text, %d, "
                "(SELECT id FROM pf_map_brand WHERE tenant_id=%d AND name=%s), %s, 'FRANCHISE', %s, %s, "
                "%s, %s, %s, 'Sheet1', %s, %s, 0, true, 0) "
                "ON CONFLICT (tenant_id, source_key) DO NOTHING;"
                % (
                    TENANT_ID, TENANT_ID, q(brand), q(name), q(raw), q(status),
                    q(province_code) if province_code else "NULL",
                    q(city_code) if city_code else "NULL",
                    q(source_key), r["sourceRow"], q(r["sourceCell"]),
                )
            )
        n_records += 1

    lines += [
        "",
        "-- 2) 校验（事务内不提交则回滚）",
        "SELECT b.name, count(d.id) AS directory_rows FROM pf_map_brand b "
        "LEFT JOIN pf_franchise_directory d ON d.tenant_id=b.tenant_id AND d.brand_id=b.id "
        "AND d.source_key LIKE %s GROUP BY b.name ORDER BY b.name;" % q(SOURCE_BASE + ":%"),
        "SELECT count(*) AS region_rows FROM pf_franchise_directory_region r "
        "JOIN pf_franchise_directory d ON d.tenant_id=r.tenant_id AND d.id=r.record_id "
        "WHERE d.source_key LIKE %s;" % q(SOURCE_BASE + ":%"),
        "COMMIT;",
        "",
    ]
    sys.stdout.reconfigure(encoding="utf-8")
    print("/* 期待: %d 条记录, %d 个区县挂接 */" % (n_records, n_regions))
    print("\n".join(lines))


if __name__ == "__main__":
    main()
