package cn.iocoder.yudao.module.platform.authz.service;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.framework.common.pojo.PageResult;
import cn.iocoder.yudao.framework.tenant.core.context.TenantContextHolder;
import cn.iocoder.yudao.module.platform.org.FranchiseAccountNaming;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;

import java.util.LinkedHashSet;
import java.util.List;

@Service
public class FranchiseBrandService {
    public record Brand(String id, String name) { }

    // Preserve a single unambiguous account brand for existing map and account consumers.
    static final String ORG_PRIMARY_BRAND_ID = """
            (
                SELECT CASE WHEN COUNT(DISTINCT COALESCE(l.brand_id,b.id))=1
                            THEN MIN(COALESCE(l.brand_id,b.id)) END
                FROM pf_franchise_account fa
                LEFT JOIN pf_store_location l ON l.tenant_id=fa.tenant_id AND l.account_id=fa.account_id
                    AND l.org_id=fa.org_id
                LEFT JOIN pf_map_brand b ON b.tenant_id=fa.tenant_id AND b.name=btrim(fa.brand)
                    AND l.brand_id IS NULL
                WHERE fa.tenant_id=d.tenant_id AND fa.org_id=o.dept_id AND fa.account_type='BOSS'
            )
            """;
    static final String ORG_BRAND_IDS = "SELECT " + ORG_PRIMARY_BRAND_ID + """
            UNION ALL
            SELECT membership.brand_id
            FROM pf_franchise_org_brand membership
            WHERE membership.tenant_id=d.tenant_id AND membership.org_id=o.dept_id
            """;
    static final String ORG_BRAND_FILTER =
            " AND o.org_type='store' AND ? IN (" + ORG_BRAND_IDS + ") ";
    private static final String SEARCH = """
             FROM pf_map_brand WHERE tenant_id=? AND strpos(lower(name),lower(?))>0
            """;
    private static final RowMapper<Brand> BRAND =
            (rs, row) -> new Brand(rs.getString("id"), rs.getString("name"));
    private final JdbcTemplate jdbc;

    public FranchiseBrandService(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public PageResult<Brand> page(String keyword, int pageNo, int pageSize) {
        if (pageNo < 1 || pageNo > 100000 || pageSize < 1 || pageSize > 100) {
            throw new ServiceException(400, "分页参数无效");
        }
        String query = keyword == null ? "" : keyword.strip();
        if (query.length() > 100) throw new ServiceException(400, "搜索内容最多100字");
        long tenant = TenantContextHolder.getRequiredTenantId();
        long total = jdbc.queryForObject("SELECT COUNT(*)" + SEARCH, Long.class, tenant, query);
        var rows = jdbc.query("SELECT id,name" + SEARCH + " ORDER BY name,id LIMIT ? OFFSET ?",
                BRAND, tenant, query, pageSize, (pageNo - 1L) * pageSize);
        return new PageResult<>(rows, total);
    }

    public Brand get(long id) {
        requireValidId(id);
        var rows = jdbc.query("SELECT id,name FROM pf_map_brand WHERE tenant_id=? AND id=?",
                BRAND, TenantContextHolder.getRequiredTenantId(), id);
        if (rows.isEmpty()) throw new ServiceException(404, "品牌不存在");
        return rows.get(0);
    }

    public Brand create(String name) {
        String normalized;
        try {
            normalized = FranchiseAccountNaming.normalizeBrand(name);
        } catch (IllegalArgumentException invalid) {
            throw new ServiceException(400, invalid.getMessage());
        }
        var rows = jdbc.query("""
                INSERT INTO pf_map_brand (tenant_id,name) VALUES (?,?)
                ON CONFLICT (tenant_id,name) DO NOTHING RETURNING id,name
                """, BRAND, TenantContextHolder.getRequiredTenantId(), normalized);
        if (rows.isEmpty()) throw new ServiceException(409, "同名品牌已存在");
        return rows.get(0);
    }

    public static List<Long> parseBrandIds(List<String> brandIds) {
        if (brandIds == null) return List.of();
        if (brandIds.isEmpty() || brandIds.size() > 100) {
            throw new ServiceException(400, "请选择1至100个所属品牌");
        }
        var ids = new LinkedHashSet<Long>();
        for (String value : brandIds) {
            Long id;
            try {
                id = Long.parseLong(value);
            } catch (NumberFormatException e) {
                throw new ServiceException(400, "品牌编号无效");
            }
            requireValidId(id);
            ids.add(id);
        }
        return List.copyOf(ids);
    }

    static void requireValidId(long id) {
        if (id <= 0) throw new ServiceException(400, "品牌编号无效");
    }
}
