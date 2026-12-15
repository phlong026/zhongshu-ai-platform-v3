# -*- coding: utf-8 -*-
"""品牌区域 Excel -> 离线覆盖核对资料（非开户、非入库文件）。

用法:
    python -I convert.py <加盟数据.xlsx>

输入: 四个品牌并排的统计表（别墅先生 / 墅达人 / 金宅子 / 合家美宅），地址为自由文本。
输出: coverage-review.json / coverage-review.csv，并打印清洗统计。

地址解析规则:
  1. 识别省前缀（含「河北邯郸市」这类省略「省」的写法）。
  2. 识别市（允许省略「市」字，如「永州江华县」）。
  3. 区县按 、，＋+ 拆分（如「团风县、黄州区」「平桥区+浉河区」）。
  4. 「XX大区」/「（大区）」标记为 isRegionalHub，省级大区落省中心。
  5. 省直辖县级市（仙桃/潜江/天门/济源等）按区县级落点。
  6. 无省份前缀时先全国唯一匹配市/区县，再退到省份提示列。
"""
import csv
import json
import re
import sys
from datetime import datetime
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent
REGION_FILE = ROOT / "vendor" / "pca-code.json"

# 四个品牌块的列布局（0 基）：序号 / 省份 / 地址
BRANDS = [
    {"name": "别墅先生", "seq": 0, "prov": 1, "addr": 2},
    {"name": "墅达人", "seq": 5, "prov": 6, "addr": 7},
    {"name": "金宅子", "seq": 10, "prov": 11, "addr": 12},
    # 合家美宅: P 组序号(15) / Q 省份(16) / R 序号(17) / S 地址(18)
    {"name": "合家美宅", "seq": 17, "prov": 16, "addr": 18},
]

MUNICIPALITIES = {"北京市", "上海市", "天津市", "重庆市"}
DIRECT_ADMIN_CHILD = re.compile(r"^(省|自治区)直辖县级行政区划$")
SEG_SPLIT = re.compile(r"[、，＋+]")
DIST_SUFFIXES = ("自治县", "自治旗", "林区", "矿区", "特区", "新区", "市", "县", "区")

# 2020 年行政区划变更产生的新码 -> 后端 pf_map_region 坐标库现用码（按区县名核对过）
CODE_REMAP = {
    "320613": "320602",  # 崇川区（港闸并入后新码） -> 后端崇川区码
    "320614": "320684",  # 海门区（撤市设区新码） -> 后端海门区码
    "421088": "421023",  # 监利市（撤县设市新码） -> 后端监利市码
}


def cell(v):
    return "" if v is None else str(v).strip()


# ---------------------------------------------------------------- 行政区索引
def build_index(dataset):
    provinces, alias_to_prov = {}, {}
    for p in dataset:
        pcode, pname = p["code"], p["name"]
        alias = pname
        for suf in ("特别行政区", "维吾尔自治区", "回族自治区", "壮族自治区", "自治区", "省", "市"):
            if alias.endswith(suf):
                alias = alias[: -len(suf)]
                break
        node = {
            "name": pname, "code": pcode,
            "cities": {}, "city_alias": {}, "districts": {},
        }
        provinces[pcode] = node
        alias_to_prov[pname] = pcode
        alias_to_prov.setdefault(alias, pcode)

        municipal = pname in MUNICIPALITIES
        if municipal:
            node["cities"][pname] = None
            node["city_alias"][alias] = pname
        for c in p.get("children", []):
            cname, ccode = c["name"], c["code"]
            if municipal or DIRECT_ADMIN_CHILD.match(cname):
                # 直辖市与省直辖县级市：子级直接挂省下
                for d in c.get("children", []):
                    node["districts"][d["name"]] = {
                        "name": d["name"], "code": CODE_REMAP.get(d["code"], d["code"]),
                        "prov": pname, "provCode": pcode,
                        "city": pname if municipal else None,
                        "cityCode": ccode if municipal else None,
                    }
                continue
            node["cities"][cname] = ccode
            calias = cname
            for suf in ("自治州", "地区", "盟", "市"):
                if calias.endswith(suf):
                    calias = calias[: -len(suf)]
                    break
            node["city_alias"].setdefault(calias, cname)
            for d in c.get("children", []):
                node["districts"][d["name"]] = {
                    "name": d["name"], "code": CODE_REMAP.get(d["code"], d["code"]),
                    "prov": pname, "provCode": pcode,
                    "city": cname, "cityCode": ccode,
                }
    return provinces, alias_to_prov


def build_global_lookup(provinces):
    district_index, city_index = {}, {}
    for pcode, p in provinces.items():
        for cname, ccode in p["cities"].items():
            city_index.setdefault(cname, []).append((pcode, ccode))
        for dname, d in p["districts"].items():
            district_index.setdefault(dname, []).append((pcode, d))
    return district_index, city_index


# ---------------------------------------------------------------- 匹配辅助
def match_province_prefix(text, alias_to_prov):
    """从文本开头匹配省（全名或别名），返回 (省code, 消耗长度) 或 None。"""
    best = None
    for name in alias_to_prov:
        if text.startswith(name) and (best is None or len(name) > len(best)):
            best = name
    if best:
        return alias_to_prov[best], len(best)
    return None


def match_city_at_start(text, prov):
    """在文本开头匹配市名（全名优先，其次省略后缀的别名）。"""
    if not text:
        return None, 0
    for name in sorted(prov["cities"], key=len, reverse=True):
        if text.startswith(name):
            return {"city": name, "cityCode": prov["cities"][name]}, len(name)
    for alias in sorted(prov["city_alias"], key=len, reverse=True):
        if alias and text.startswith(alias):
            cname = prov["city_alias"][alias]
            return {"city": cname, "cityCode": prov["cities"].get(cname)}, len(alias)
    return None, 0


def city_area(prov, city, cityCode):
    return {"level": "city", "province": prov["name"], "provinceCode": prov["code"],
            "city": city, "cityCode": cityCode, "district": None, "districtCode": None}


def _district_area(d):
    return {"level": "district",
            "province": d["prov"], "provinceCode": d["provCode"],
            "city": d["city"], "cityCode": d["cityCode"],
            "district": d["name"], "districtCode": d["code"]}


def find_district(token, prov, ctx_city, district_index):
    """区县匹配：精确（市内 -> 省内 -> 全国唯一）-> 前缀模糊（如 江华县→江华瑶族自治县）。"""
    token = token.strip()
    if not token:
        return None
    attempts = [token]
    for suf in DIST_SUFFIXES:
        if token.endswith(suf) and len(token) > len(suf):
            attempts.append(token[: -len(suf)])
    for attempt in attempts:
        if prov:
            if ctx_city:
                for d in prov["districts"].values():
                    if d["city"] == ctx_city and d["name"] == attempt:
                        return d
            for d in prov["districts"].values():
                if d["name"] == attempt:
                    return d
        hits = district_index.get(attempt, [])
        if len(hits) == 1:
            return hits[0][1]
        if len(hits) > 1 and prov:
            in_prov = [d for pc, d in hits if pc == prov["code"]]
            if len(in_prov) == 1:
                return in_prov[0]
    # 前缀模糊：去后缀后的短名在市内/省内/全国唯一命中
    for attempt in attempts[1:]:
        if len(attempt) < 2:
            continue
        if prov:
            if ctx_city:
                in_city = [d for d in prov["districts"].values()
                           if d["city"] == ctx_city and d["name"].startswith(attempt)]
                if len(in_city) == 1:
                    return in_city[0]
            in_prov = [d for d in prov["districts"].values() if d["name"].startswith(attempt)]
            if len(in_prov) == 1:
                return in_prov[0]
        g = [d for ds in district_index.values() for _, d in ds if d["name"].startswith(attempt)]
        if len(g) == 1:
            return g[0]
    return None


# ---------------------------------------------------------------- 单条解析
def resolve_entry(raw, hint_pcode, provinces, alias_to_prov, district_index, city_index):
    out = {"areas": [], "unresolved": [], "isRegionalHub": False, "note": None}
    text = raw.strip()

    # 括号注记：大区标记 + 其他备注（如「光谷」）
    kept = []
    for a in re.findall(r"[（(]([^（）()]*)[)）]", text):
        if "大区" in a:
            out["isRegionalHub"] = True
        else:
            kept.append(a)
    text = re.sub(r"[（(][^（）()]*[)）]", "", text).strip()
    if kept:
        out["note"] = "注记: " + "、".join(kept)

    def note_add(msg):
        out["note"] = (out["note"] + "; " if out["note"] else "") + msg

    if not text:
        # 合家美宅北京/天津这类只有地区名的行
        if hint_pcode and provinces[hint_pcode]["name"] in MUNICIPALITIES:
            p = provinces[hint_pcode]
            out["areas"].append(city_area(p, p["name"], None))
            return out
        out["unresolved"].append(raw)
        return out

    # 「XX大区」整条省级大区
    if text.endswith("大区"):
        pcode = alias_to_prov.get(text[:-2])
        if pcode:
            out["isRegionalHub"] = True
            p = provinces[pcode]
            out["areas"].append({"level": "province", "province": p["name"], "provinceCode": pcode,
                                 "city": None, "cityCode": None, "district": None, "districtCode": None})
            return out

    prov_pcode, prov_len = match_province_prefix(text, alias_to_prov) or (None, 0)
    prov = provinces[prov_pcode] if prov_pcode else None
    ctx_city = None
    if prov:
        rest = text[prov_len:]
    else:
        rest = text
        # 无省份前缀：全国唯一市前缀 -> 全国唯一区县 -> 省级提示
        cands = sorted(((cname, hits) for cname, hits in city_index.items() if rest.startswith(cname)),
                       key=lambda x: -len(x[0]))
        for cname, hits in cands:
            if len(hits) != 1:
                continue
            pcode, ccode = hits[0]
            prov = provinces[pcode]
            rest = rest[len(cname):]
            if not rest:
                out["areas"].append(city_area(prov, cname, ccode))
                return out
            ctx_city = cname
            break
        if prov is None:
            d = find_district(rest, None, None, district_index)
            if d:
                out["areas"].append(_district_area(d))
                return out
            if hint_pcode:
                prov = provinces[hint_pcode]
            else:
                out["unresolved"].append(raw)
                return out

    p = prov
    segments = [s.strip() for s in SEG_SPLIT.split(rest) if s.strip()]
    for i, seg in enumerate(segments):
        if ctx_city is None:
            cinfo, clen = match_city_at_start(seg, p)
            if cinfo and clen == len(seg):  # 整段就是市名
                out["areas"].append(city_area(p, cinfo["city"], cinfo["cityCode"]))
                ctx_city = cinfo["city"]
                continue
            if cinfo:
                ctx_city = cinfo["city"]
                seg = seg[clen:]
        d = find_district(seg, p, ctx_city, district_index)
        if d:
            out["areas"].append(_district_area(d))
            continue
        cinfo, clen = match_city_at_start(seg, p)
        if cinfo:
            out["areas"].append(city_area(p, cinfo["city"], cinfo["cityCode"]))
            ctx_city = cinfo["city"]
            extra = seg[clen:].strip()
            if extra:
                note_add(f"未识别细分区: {extra}")
            continue
        if ctx_city:  # 兜底：落市中心
            out["areas"].append(city_area(p, ctx_city, None))
            note_add(f"细分区未匹配，落市: {seg}")
        else:
            out["unresolved"].append(f"{raw} -> {seg}")

    if not out["areas"] and not out["unresolved"]:
        # 只有省市、无区县
        cinfo, clen = match_city_at_start(rest, p)
        if cinfo and clen == len(rest):
            out["areas"].append(city_area(p, cinfo["city"], cinfo["cityCode"]))
        elif p["name"] in MUNICIPALITIES:
            out["areas"].append(city_area(p, p["name"], None))
        else:
            out["areas"].append({"level": "province", "province": p["name"], "provinceCode": p["code"],
                                 "city": None, "cityCode": None, "district": None, "districtCode": None})
    return out


# ---------------------------------------------------------------- 主流程
def main():
    xlsx_path = sys.argv[1]
    dataset = json.loads(REGION_FILE.read_text(encoding="utf-8"))
    provinces, alias_to_prov = build_index(dataset)
    district_index, city_index = build_global_lookup(provinces)

    wb = openpyxl.load_workbook(xlsx_path, read_only=True, data_only=True)
    ws = wb["Sheet1"]
    rows = list(ws.iter_rows(values_only=True))

    records = []
    missing_addresses = 0
    stats = {b["name"]: {"records": 0, "areas": 0, "district": 0, "city": 0, "province": 0, "hub": 0} for b in BRANDS}
    for block in BRANDS:
        hint = None  # 省份列向下填充
        for ri, row in enumerate(rows, 1):
            if ri <= 2:
                continue
            seq_v, prov_v, addr_v = cell(row[block["seq"]]), cell(row[block["prov"]]), cell(row[block["addr"]])
            if prov_v:
                hint = alias_to_prov.get(prov_v) or next(
                    (pc for name, pc in alias_to_prov.items() if name.startswith(prov_v)), hint)
            if not seq_v and not addr_v:
                continue
            if not addr_v:
                # A province hint is not evidence of coverage when the source address is blank.
                missing_addresses += 1
                continue
            res = resolve_entry(addr_v, hint, provinces, alias_to_prov, district_index, city_index)
            st = stats[block["name"]]
            st["records"] += 1
            st["areas"] += len(res["areas"])
            for a in res["areas"]:
                st[a["level"]] += 1
            if res["isRegionalHub"]:
                st["hub"] += 1
            records.append({
                "brand": block["name"],
                "seq": seq_v,
                "recordType": "COVERAGE",
                "rawAddress": addr_v,
                "sourceRow": ri,
                "sourceCell": chr(ord("A") + block["addr"]) + str(ri),
                "isRegionalHub": res["isRegionalHub"],
                "note": res["note"],
                "areas": res["areas"],
                "unresolved": res["unresolved"],
            })

    payload = {
        "generatedAt": datetime.now().isoformat(timespec="seconds"),
        "sourceFile": Path(xlsx_path).name,
        "regionDataset": "modood/Administrative-divisions-of-China pca-code.json (GB/T 2260 六位区划码)",
        "calibers": "仅供核对的品牌区域覆盖资料（COVERAGE），非加盟商档案；区县匹配和大区标记不代表门店或开户资格",
        "brands": [{"name": b["name"], **stats[b["name"]]} for b in BRANDS],
        "records": records,
    }
    out_json = ROOT / "coverage-review.json"
    out_csv = ROOT / "coverage-review.csv"
    out_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    with open(out_csv, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["记录类型", "品牌", "序号", "原文地址", "落点级别", "省", "市", "区县", "大区标记", "备注"])
        for r in records:
            if r["unresolved"] and not r["areas"]:
                w.writerow([r["recordType"], r["brand"], r["seq"], r["rawAddress"], "未匹配", "", "", "", r["isRegionalHub"], ";".join(r["unresolved"])])
            for a in r["areas"]:
                w.writerow([r["recordType"], r["brand"], r["seq"], r["rawAddress"], a["level"], a["province"], a["city"] or "",
                            a["district"] or "", r["isRegionalHub"], r["note"] or ""])

    total_rec = total_area = total_unres = 0
    print("=" * 62)
    for b in payload["brands"]:
        total_rec += b["records"]
        total_area += b["areas"]
        print(f"{b['name']}: {b['records']} 条 -> 区县级 {b['district']} / 市级 {b['city']} / "
              f"省级大区 {b['province']}（大区标记 {b['hub']} 条）")
    for r in records:
        total_unres += len(r["unresolved"])
    print("-" * 62)
    print(f"合计: {total_rec} 条覆盖资料, {total_area} 个候选区域, 未匹配 {total_unres} 条, 跳过空地址 {missing_addresses} 条")
    if total_unres:
        print("未匹配明细:")
        for r in records:
            for u in r["unresolved"]:
                print(f"  [{r['brand']} #{r['seq']}] {u}")
    print("=" * 62)
    print(f"输出: {out_json.name} / {out_csv.name}")


if __name__ == "__main__":
    main()
