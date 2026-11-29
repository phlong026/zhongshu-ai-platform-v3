package cn.iocoder.yudao.module.platform.headquarters;

import cn.iocoder.yudao.framework.common.exception.ServiceException;
import cn.iocoder.yudao.module.platform.authz.service.FranchiseRegionCatalog;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.util.*;
import java.util.stream.Collectors;

import static cn.iocoder.yudao.module.platform.headquarters.HeadquartersDashboardService.*;
import static cn.iocoder.yudao.module.platform.headquarters.HeadquartersDashboardModel.*;
import static cn.iocoder.yudao.module.platform.headquarters.HeadquartersFranchiseModel.*;

/**
 * HQ-03. Read the same active store universe and month facts as HQ-02.
 * Sorting, summary, filtering and slicing operate on the complete authorized set of aggregate rows.
 * No customers, documents, employee accounts or other raw business records leave this service.
 */
@Service
@ConditionalOnProperty(name="platform.legacy-design-bridge.enabled", havingValue="false")
public class HeadquartersFranchiseService {
    private final HeadquartersDashboardService dashboard;
    private final HeadquartersReadGuard guard;
    private final NamedParameterJdbcTemplate jdbc;
    private final FranchiseRegionCatalog catalog;

    public HeadquartersFranchiseService(HeadquartersDashboardService dashboard, HeadquartersReadGuard guard,
                                        JdbcTemplate jdbc, FranchiseRegionCatalog catalog) {
        this.dashboard=dashboard; this.guard=guard; this.jdbc=new NamedParameterJdbcTemplate(jdbc); this.catalog=catalog;
    }

    record Directory(String brandId, String status, String province, String city, List<String> codes) {}
    record RegionFact(Region region, Set<String> matches) {}
    record Filters(String regionCode, String keyword, String usageStatus, String signedStatus,
                   String sort, int pageNo, int pageSize) {}

    @Transactional(readOnly=true, isolation=Isolation.REPEATABLE_READ)
    public Page page(Query query) {
        return pageAt(query, LocalDate.now(HeadquartersUsageFacts.BUSINESS_ZONE));
    }

    Page pageAt(Query query, LocalDate asOf) {
        var actor=dashboard.requireAdmin();
        var filters=filters(query);
        var windows=windows(query.period(),asOf);
        var currentWindow=windows.get(5);
        var regions=regionCatalog();
        if (!filters.regionCode().isEmpty() && !regions.containsKey(filters.regionCode())) throw invalid("行政区域不存在");
        var stores=dashboard.stores(actor,query.brandId());
        var locations=locations(actor,stores,regions);
        var base=stores.stream()
                .filter(s -> filters.regionCode().isEmpty() || locations.get(s.id()).matches().contains(filters.regionCode()))
                .filter(s -> s.name().toLowerCase(Locale.ROOT).contains(filters.keyword().toLowerCase(Locale.ROOT)))
                .toList();
        var ids=ids(base);
        var current=dashboard.monthFacts(actor,ids,currentWindow);
        var previous=dashboard.monthFacts(actor,ids,windows.get(4));
        var selected=base.stream()
                .filter(s -> switch(filters.usageStatus()) {
                    case "USED" -> current.usage().containsKey(s.id());
                    case "NO_OBSERVED_USAGE" -> !current.usage().containsKey(s.id());
                    default -> true;
                })
                .filter(s -> switch(filters.signedStatus()) {
                    case "SIGNED" -> current.forStore(s.id()).contracts()>0;
                    case "UNSIGNED" -> current.forStore(s.id()).contracts()==0;
                    default -> true;
                })
                .sorted(order(current,filters.sort())).toList();
        long offset=(long)(filters.pageNo()-1)*filters.pageSize();
        var list=selected.stream().skip(offset).limit(filters.pageSize())
                .map(s -> new Row(row(s,current,previous),locations.get(s.id()).region())).toList();
        var summary=new Summary(base.size(),observed(current.used(),!base.isEmpty()),current.used(),
                current.used()==0 && !base.isEmpty()?null:ratio(current.used(),base.size()),
                current.signed(),ratio(current.signed(),base.size()),
                base.stream().filter(s -> !"RESOLVED".equals(locations.get(s.id()).region().state())).count(),
                "UNVERIFIED");
        // Recheck every store contributing to the summary, not just this page.
        guard.requireCompanies(actor,ids);
        return new Page(true,scope(query.brandId(),base,currentWindow,asOf),filters.regionCode(),filters.keyword(),
                filters.usageStatus(),filters.signedStatus(),filters.sort(),summary,selected.size(),
                filters.pageNo(),filters.pageSize(),list);
    }

    @Transactional(readOnly=true, isolation=Isolation.REPEATABLE_READ)
    public Detail detail(long companyId, Long brandId, String period) {
        return detailAt(companyId,brandId,period,LocalDate.now(HeadquartersUsageFacts.BUSINESS_ZONE));
    }

    Detail detailAt(long companyId, Long brandId, String period, LocalDate asOf) {
        var actor=dashboard.requireAdmin();
        if(companyId<=0) throw invalid("加盟商编号无效");
        var windows=windows(period,asOf);
        var currentWindow=windows.get(5);
        var store=dashboard.stores(actor,brandId).stream().filter(s -> s.id()==companyId).findFirst()
                .orElseThrow(HeadquartersReadGuard::missing);
        var selected=List.of(store); var ids=Set.of(companyId);
        var location=locations(actor,selected,regionCatalog()).get(companyId).region();
        var facts=windows.stream().map(w -> dashboard.monthFacts(actor,ids,w)).toList();
        var current=facts.get(5); var previous=facts.get(4);
        var engineering=dashboard.engineering(actor,ids,currentWindow,asOf);
        var projects=new Engineering(observed(engineering.building(),engineering.missingBuilding()>0),
                engineering.building(),observed(engineering.started(),engineering.missingStart()>0),
                engineering.started(),observed(engineering.completed(),engineering.missingCompletion()>0),engineering.completed());
        List<TrendPoint> trend=new ArrayList<>();
        for(int i=0;i<windows.size();i++) {
            var w=windows.get(i); long n=facts.get(i).forStore(companyId).customers();
            trend.add(new TrendPoint(w.month().toString(),w.from().toString(),w.through().toString(),
                    n,n,"RECORDED_CUSTOMERS"));
        }
        var quality=new DataQuality("UNVERIFIED",true,
                SERVICES.stream().map(s -> new ServiceCoverage(s,coverageStatus(s),null)).toList(),
                "RESOLVED".equals(store.brandState())?0:1,engineering.missingStart(),engineering.missingCompletion(),
                "CURRENT_ACTIVE_STORE_AND_BRAND_SCOPE","CURRENT_VALID_SIGNED_CONTRACTS","NO_VERIFIED_TEST_STORE_CLASSIFIER");
        guard.requireCompanies(actor,ids);
        return new Detail(true,scope(brandId,selected,currentWindow,asOf),new Row(row(store,current,previous),location),
                List.copyOf(trend),projects,quality);
    }

    private static Scope scope(Long brandId,List<Store> stores,Window w,LocalDate asOf) {
        return new Scope(brandId==null?null:brandId.toString(),w.month().toString(),w.from().toString(),
                w.through().toString(),asOf.toString(),stores.size(),
                stores.stream().map(Store::brandId).filter(Objects::nonNull).distinct().count(),
                "ACTIVE_STORE_ORGANIZATIONS");
    }

    static Comparator<Store> order(MonthFacts facts,String sort) {
        Comparator<Store> customers=Comparator.<Store>comparingLong(s -> facts.forStore(s.id()).customers()).reversed();
        Comparator<Store> contracts=Comparator.<Store>comparingLong(s -> facts.forStore(s.id()).contracts()).reversed();
        Comparator<Store> amount=Comparator.comparing((Store s) -> facts.forStore(s.id()).amount(),Comparator.reverseOrder());
        return switch(sort) {
            case "SIGNED_CONTRACTS" -> contracts.thenComparing(amount).thenComparing(customers).thenComparing(ID_ORDER);
            case "SIGNED_AMOUNT" -> amount.thenComparing(customers).thenComparing(ID_ORDER);
            default -> customers.thenComparing(amount).thenComparing(ID_ORDER);
        };
    }

    static Filters filters(Query q) {
        if(q==null || q.pageNo()<1 || q.pageNo()>100000 || q.pageSize()<1 || q.pageSize()>100)
            throw invalid("分页参数无效");
        String keyword=clean(q.keyword()), region=clean(q.regionCode());
        if(keyword.length()>100 || (!region.isEmpty() && !region.matches("[0-9]{6}"))) throw invalid("筛选参数无效");
        return new Filters(region,keyword,choice(q.usageStatus(),"ALL",Set.of("ALL","USED","NO_OBSERVED_USAGE")),
                choice(q.signedStatus(),"ALL",Set.of("ALL","SIGNED","UNSIGNED")),
                choice(q.sort(),"NEW_CUSTOMERS",Set.of("NEW_CUSTOMERS","SIGNED_CONTRACTS","SIGNED_AMOUNT")),
                q.pageNo(),q.pageSize());
    }

    private static String choice(String raw,String fallback,Set<String> allowed) {
        String value=clean(raw);
        if(value.isEmpty()) return fallback;
        if(!allowed.contains(value)) throw invalid("筛选或排序参数无效");
        return value;
    }
    private static String clean(String value) { return value==null?"":value.trim(); }
    private static ServiceException invalid(String message) { return new ServiceException(400,message); }

    private Map<String,FranchiseRegionCatalog.Region> regionCatalog() {
        return catalog.all().stream().collect(Collectors.toMap(FranchiseRegionCatalog.Region::code,r -> r));
    }

    private Map<Long,RegionFact> locations(HeadquartersReadGuard.Actor actor,List<Store> stores,
                                          Map<String,FranchiseRegionCatalog.Region> regions) {
        if(stores.isEmpty()) return Map.of();
        Map<Long,Directory> directory=new HashMap<>();
        jdbc.query("""
                SELECT d.org_id,d.brand_id::text AS brand_id,d.match_status,d.province_code,d.city_code,r.region_code
                FROM pf_franchise_directory d
                LEFT JOIN pf_franchise_directory_region r ON r.tenant_id=d.tenant_id AND r.record_id=d.id
                WHERE d.tenant_id=:tenant AND d.active AND d.record_type='FRANCHISE' AND d.org_id IN (:ids)
                ORDER BY d.org_id,r.region_code
                """,new MapSqlParameterSource("tenant",actor.tenantId()).addValue("ids",ids(stores)),rs -> {
            long org=rs.getLong("org_id");
            var d=directory.get(org);
            if(d==null) {
                d=new Directory(rs.getString("brand_id"),rs.getString("match_status"),rs.getString("province_code"),
                        rs.getString("city_code"),new ArrayList<>());
                directory.put(org,d);
            }
            String code=rs.getString("region_code");
            if(code!=null) d.codes().add(code);
        });
        Map<Long,RegionFact> result=new HashMap<>();
        for(var store:stores) result.put(store.id(),resolveRegion(store,directory.get(store.id()),regions));
        return result;
    }

    /** Directory codes are authoritative; an explicit parent is not proof of any child. */
    static RegionFact resolveRegion(Store store,Directory d,Map<String,FranchiseRegionCatalog.Region> catalog) {
        if(!"RESOLVED".equals(store.brandState())) return unknownRegion(store.brandState());
        if(d==null) return unknownRegion("UNASSIGNED");
        if(!Objects.equals(store.brandId(),d.brandId())) return unknownRegion("CONFLICT");
        String province=clean(d.province()),city=clean(d.city());
        if(!province.isEmpty() && (!catalog.containsKey(province) || !"province".equals(catalog.get(province).level())))
            return unknownRegion("CONFLICT");
        if(!city.isEmpty() && (!catalog.containsKey(city) || !"city".equals(catalog.get(city).level())
                || (!province.isEmpty() && !province.equals(catalog.get(city).provinceCode()))))
            return unknownRegion("CONFLICT");
        var explicit=new LinkedHashSet<String>(d.codes());
        for(String code:explicit) {
            var r=catalog.get(code);
            if(r==null || (!province.isEmpty() && !province.equals(r.provinceCode()))
                    || (!city.isEmpty() && !city.equals(r.cityCode()))) return unknownRegion("CONFLICT");
        }
        var known=new LinkedHashSet<>(explicit);
        if(!province.isEmpty()) known.add(province);
        if(!city.isEmpty()) known.add(city);
        if(known.isEmpty()) return unknownRegion("UNRESOLVED");
        var matched=new LinkedHashSet<>(known);
        for(String code:known) {
            String parent=catalog.get(code).parentCode();
            while(parent!=null && !parent.isBlank() && catalog.containsKey(parent) && matched.add(parent))
                parent=catalog.get(parent).parentCode();
        }
        var pn=new TreeSet<String>(); var cn=new TreeSet<String>(); var dn=new TreeSet<String>();
        for(String code:matched) {
            var r=catalog.get(code);
            switch(r.level()) {
                case "province" -> pn.add(r.name());
                case "city" -> cn.add(r.name());
                case "district" -> dn.add(r.name());
                default -> {}
            }
        }
        String state="RESOLVED".equals(d.status()) && !dn.isEmpty()?"RESOLVED":"PARTIAL";
        return new RegionFact(new Region(state,String.join("、",pn),String.join("、",cn),String.join("、",dn),
                List.copyOf(explicit)),Set.copyOf(matched));
    }
    private static RegionFact unknownRegion(String state) {
        return new RegionFact(new Region(state,null,null,null,List.of()),Set.of());
    }
}
