const test = require('node:test');
const assert = require('node:assert/strict');
const { readSnapshot, readRegions, mapView, searchRegions, searchBrands } = require('../miniprogram/pages/account/store-map/model');

// Synthetic records only. District coordinates are the checked-in pf_map_region centers.
const regions = [
  { code:'420000', name:'湖北省', level:'province', parentCode:'', provinceCode:'420000', provinceName:'湖北省' },
  { code:'420100', name:'武汉市', level:'city', parentCode:'420000', provinceCode:'420000', provinceName:'湖北省', cityCode:'420100', cityName:'武汉市' },
  { code:'420115', name:'江夏区', level:'district', parentCode:'420100', provinceCode:'420000', provinceName:'湖北省', cityCode:'420100', cityName:'武汉市', districtCode:'420115', districtName:'江夏区', longitude:114.313961, latitude:30.349045 },
  { code:'420116', name:'黄陂区', level:'district', parentCode:'420100', provinceCode:'420000', provinceName:'湖北省', cityCode:'420100', cityName:'武汉市', districtCode:'420116', districtName:'黄陂区', longitude:114.374025, latitude:30.874155 },
  { code:'420117', name:'新洲区', level:'district', parentCode:'420100', provinceCode:'420000', provinceName:'湖北省', cityCode:'420100', cityName:'武汉市', districtCode:'420117', districtName:'新洲区', longitude:114.802108, latitude:30.842149 },
  { code:'110000', name:'北京市', level:'province', parentCode:'', provinceCode:'110000', provinceName:'北京市' },
  { code:'110101', name:'东城区', level:'district', parentCode:'110000', provinceCode:'110000', provinceName:'北京市', cityCode:'', cityName:'', districtCode:'110101', districtName:'东城区', longitude:116.418757, latitude:39.917544 }
];
const brands = [{id:'a',name:'测试甲',color:'#965528'},{id:'b',name:'测试乙',color:'#197262'},{id:'c',name:'测试丙',color:'#4467A0'}];
const record = (id,brandId='a',codes=['420115'],type='FRANCHISE') => ({ id, name:'验收记录'+id, brandId, brandName:brands.find(b=>b.id===brandId).name, brandColor:brands.find(b=>b.id===brandId).color, recordType:type, originalRegionText:codes.join('、'), matchStatus:'RESOLVED', regionCodes:codes, provinceCode:'420000', cityCode:'420100', linkedOrgId:'' });
const fixture = (extra=[]) => {
  const records=[record('one','a',['420115','420116']),record('two','b'),record('coverage','b',['420115'],'COVERAGE'),...extra];
  return {schemaVersion:2,publicProjectionVersion:1,scope:'all',brandId:'',brandName:'',brands,records,points:records.flatMap(r=>r.regionCodes.map(code=>{
    const region=regions.find(n=>n.code===code);
    return region?.level==='district'?{id:r.id+':'+code,recordId:r.id,regionCode:code,longitude:region.longitude,latitude:region.latitude,locationPrecision:'district'}:null;
  }).filter(Boolean))};
};
const hq={orgType:'headquarters',roleCode:'finance'};
const county={province:'420000',city:'420100',district:'420115'};

test('仅总部管理员与财务接收全品牌快照；加盟商拒绝跨品牌记录、点位和品牌目录',()=>{
  const source=fixture();
  assert.equal(readSnapshot(source,hq).admin,true);
  for (const roleCode of ['hq-admin','finance','finance-lead']) assert.equal(readSnapshot(source,{orgType:'headquarters',roleCode}).admin,true);
  for (const roleCode of ['boss','sales','design-admin','operations','']) assert.throws(()=>readSnapshot(source,{orgType:'headquarters',roleCode}));
  assert.throws(()=>readSnapshot(source,{orgType:'store',brandId:'a'}));
  const own={...source,scope:'brand',brandId:'a',brandName:'测试甲',brands:[brands[0]],records:[source.records[0]],points:source.points.filter(p=>p.recordId==='one')};
  assert.equal(readSnapshot(own,{orgType:'store',brandId:'a'}).records.length,1);
  assert.throws(()=>readSnapshot({...own,records:source.records},{orgType:'store',brandId:'a'}));
  assert.throws(()=>readSnapshot({...own,brands},{orgType:'store',brandId:'a'}));
  assert.throws(()=>readSnapshot({...own,points:source.points},{orgType:'store',brandId:'a'}));
});

test('多县同加盟商只算一家，覆盖记录只算条，覆盖县按行政区去重',()=>{
  const snapshot=readSnapshot(fixture(),hq),catalog=readRegions(regions);
  const view=mapView(snapshot,{},catalog);
  assert.deepEqual(view.overview,{franchiseCount:2,coverageRecordCount:1,districtCount:2});
  assert.equal(view.summary.franchiseCount,2);
  assert.equal(view.summary.coverageRecordCount,1);
  assert.equal(view.summary.districtCount,2);
  assert.equal(view.rows.length,3);
});

test('地图白名单丢弃人员、账号、业务关联与原始导入文本，只保留公开地址',()=>{
  const source=fixture();
  Object.assign(source.records[0],{publicAddress:'江夏大道 18 号',ownerName:'保密姓名',phone:'13800138000',
    contactName:'保密联系人',loginName:'private-login',linkedOrgId:'private-org',originalRegionText:'保密导入原文',customerCount:99});
  Object.assign(source.points[0],{ownerName:'保密姓名',linkedOrgId:'private-org'});
  const snapshot=readSnapshot(source,hq),view=mapView(snapshot,{keyword:'江夏大道'},readRegions(regions));
  assert.equal(view.rows.length,1);assert.equal(view.rows[0].id,'one');
  assert.equal(view.rows[0].publicAddress,'江夏大道 18 号');
  const json=JSON.stringify({snapshot,view});
  for (const value of ['保密姓名','13800138000','保密联系人','private-login','private-org','保密导入原文',
    'ownerName','phone','contactName','loginName','linkedOrgId','originalRegionText','customerCount']) assert(!json.includes(value),value);
  assert.equal(mapView(snapshot,{keyword:'保密导入原文'},readRegions(regions)).rows.length,0);
});

test('旧 V2 无隐私标记时不显示或搜索 name 内老板姓名，使用标准行政区回退',()=>{
  const source=fixture();delete source.publicProjectionVersion;
  Object.assign(source.records[0],{name:'老板姓名张三 13800138000',publicAddress:'未知旧字段私有地址',originalRegionText:'私有原始区域'});
  const snapshot=readSnapshot(source,hq),catalog=readRegions(regions),view=mapView(snapshot,county,catalog);
  assert.match(view.rows[0].name,/测试甲 · 湖北省 · 武汉市 · 江夏区/);
  assert.match(view.rows[0].name,/门店$/);
  for (const value of ['老板姓名','13800138000','未知旧字段私有地址','私有原始区域']) {
    assert(!JSON.stringify({snapshot,view}).includes(value));
    assert.equal(mapView(snapshot,{keyword:value},catalog).rows.length,0);
  }
});

test('同县所有品牌和覆盖记录保留、同坐标合并不移动中心，零家品牌仍可见',()=>{
  const view=mapView(readSnapshot(fixture(),hq),county,readRegions(regions));
  assert.equal(view.summary.franchiseCount,2);
  assert.equal(view.summary.coverageRecordCount,1);
  assert.equal(view.summary.brandCount,2);
  assert.equal(view.markers.length,1);
  assert.equal(view.markers[0].longitude,114.313961);
  assert.equal(view.markers[0].latitude,30.349045);
  assert.deepEqual(new Set(view.markers[0].storeIds),new Set(['one','two','coverage']));
  assert.equal(view.brandCounts.find(b=>b.id==='c').franchiseCount,0);
  assert.equal(new Set(view.rows.map(r=>r.color)).size,2);
  assert.equal(view.markers[0].customCallout.display,'ALWAYS');
  assert.deepEqual(view.markers[0].brands.map(({id,color,franchiseCount,coverageRecordCount})=>({id,color,franchiseCount,coverageRecordCount})),[
    {id:'a',color:brands[0].color,franchiseCount:1,coverageRecordCount:0},
    {id:'b',color:brands[1].color,franchiseCount:1,coverageRecordCount:1}
  ]);
});

test('完整目录让零记录县可选且状态只说暂无已登记；名称筛选不改区域存在结论',()=>{
  const snapshot=readSnapshot(fixture(),hq),catalog=readRegions(regions);
  const empty=mapView(snapshot,{...county,district:'420117'},catalog);
  assert(empty.pickers[2].choices.some(c=>c.id==='420117'));
  assert.equal(empty.summary.status,'empty');
  assert.equal(empty.summary.statusText,'暂无已登记加盟商');
  const search=mapView(snapshot,{...county,keyword:'不存在的验收名称'},catalog);
  assert.equal(search.summary.status,'registered');
  assert.equal(search.summary.franchiseCount,2);
  assert.equal(search.rows.length,0);
});

test('明确上级但县待确认的记录不能变成假县落点或空白招商结论',()=>{
  const uncertain={...record('uncertain','a',['420100']),matchStatus:'PARTIAL',originalRegionText:'武汉片区'};
  const view=mapView(readSnapshot(fixture([uncertain]),hq),{...county,district:'420117'},readRegions(regions));
  assert.equal(view.summary.status,'pending');
  assert.equal(view.summary.franchiseCount,0);
  assert.equal(view.summary.pendingCount,1);
  assert.equal(view.markers.length,0);
  assert.equal(view.rows[0].originalRegionText,undefined);
  assert.equal(view.rows[0].regionText,'湖北省 · 武汉市');
  const direct=readRegions([...regions,{code:'429004',name:'仙桃市',level:'district',parentCode:'420000',provinceCode:'420000',provinceName:'湖北省',cityCode:'',districtCode:'429004',districtName:'仙桃市'}]);
  const outside=mapView(readSnapshot(fixture([uncertain]),hq),{province:'420000',district:'429004'},direct);
  assert.equal(outside.summary.status,'empty','明确武汉市的待确认资料不扩张到同省直辖县');
});

test('覆盖记录不能标成加盟商一家；省下直辖县可直接选择',()=>{
  const source=fixture();source.records=source.records.filter(r=>r.recordType==='COVERAGE');source.points=source.points.filter(p=>p.recordId==='coverage');
  const view=mapView(readSnapshot(source,hq),county,readRegions(regions));
  assert.equal(view.summary.statusText,'已有覆盖记录');
  assert.equal(view.summary.franchiseCount,0);
  const direct=mapView(readSnapshot(fixture(),hq),{province:'110000'},readRegions(regions));
  assert.equal(direct.pickers[1].disabled,true);
  assert.equal(direct.pickers[2].disabled,false);
  assert(direct.pickers[2].choices.some(n=>n.id==='110101'));
  assert.equal(searchRegions(readRegions(regions),'武汉江夏')[0].code,'420115');
});

test('无效坐标不会制造落点；V2不回落旧stores虚构数据',()=>{
  const source=fixture();source.points=source.points.map(p=>({...p,latitude:999}));source.stores=[{id:'not-used',brandId:'a'}];
  const view=mapView(readSnapshot(source,hq),county,readRegions(regions));
  assert.equal(view.markers.length,0);
  assert.equal(view.rows.length,3);
  assert(view.rows.every(r=>r.id!=='not-used'));
});

test('旧版精确地址坐标只按独立区划目录转换为县中心，没有可信县中心时不落点',()=>{
  const old={scope:'all',stores:[{id:'legacy',name:'旧版测试',brandId:'a',brandName:'测试甲',brandColor:brands[0].color,
    provinceCode:'420000',cityCode:'420100',districtCode:'420116',provinceName:'湖北省',cityName:'武汉市',districtName:'黄陂区',
    longitude:114.123456,latitude:30.123456,locationPrecision:'exact'}]};
  const snapshot=readSnapshot(old,hq),view=mapView(snapshot,{},readRegions(regions));
  assert.equal(view.markers[0].longitude,114.374025);assert.equal(view.markers[0].latitude,30.874155);
  assert.equal(view.points[0].locationPrecision,'district');
  assert.equal(mapView(snapshot,{}).markers.length,0);
});

test('省市无中心且零记录时，使用下属真实县中心定位视野，不生成门店点',()=>{
  const view=mapView(readSnapshot({...fixture(),records:[],points:[]},hq),{province:'420000',city:'420100'},readRegions(regions));
  assert.equal(view.markers.length,0);assert.equal(view.summary.status,'empty');
  assert.equal(view.fitPoints.length,3);
  assert.deepEqual(view.fitPoints[0],{longitude:114.313961,latitude:30.349045});
  assert.deepEqual(view.center,view.fitPoints[0]);
});

test('品牌色以后端色值优先，缺失时知名品牌用指定色、其余品牌按 id 稳定取色',()=>{
  const noColor=fixture().brands.map(({color,...brand})=>brand);
  const source={...fixture(),brands:noColor,records:[],points:[]};
  const colors=readSnapshot(source,hq).brands.map(row=>row.color);
  for (const value of colors) assert.match(value,/^#[0-9a-f]{6}$/i);
  assert.equal(new Set(colors).size,colors.length,'色板散列不应让 a/b/c 同色');
  assert.deepEqual(readSnapshot({...source},hq).brands.map(row=>row.color),colors,'同一品牌 id 必须稳定同色');
  const named=readSnapshot({...fixture(),brands:[{id:'x',name:'墅达人'},{id:'y',name:'金宅子'},{id:'z',name:'未知品牌'}],records:[],points:[]},hq).brands;
  assert.equal(named[0].color,'#e64340');
  assert.equal(named[1].color,'#d9a013');
  assert.match(named[2].color,/^#[0-9a-f]{6}$/i);
  assert.equal(readSnapshot(fixture(),hq).brands[0].color,'#965528','后端有效色值不被色板覆盖');
});

test('单品牌点位图钉随品牌色，混合点位保持灰色图钉；品牌搜索支持子串',()=>{
  const catalog=readRegions(regions);
  const namedBrands=[{id:'a',name:'墅达人'},{id:'b',name:'测试乙'}];
  const rec=(id,brandId,codes=['420115'])=>({...record(id,brandId,codes),brandColor:undefined,
    brandName:namedBrands.find(b=>b.id===brandId).name});
  const point=(id,recordId,code,lng,lat)=>({id,recordId,regionCode:code,longitude:lng,latitude:lat,locationPrecision:'district'});
  const source={schemaVersion:2,publicProjectionVersion:1,scope:'all',brandId:'',brandName:'',brands:namedBrands,
    records:[rec('one','a'),rec('two','b',['420116'])],
    points:[point('p1','one','420115',114.313961,30.349045),point('p2','two','420116',114.374025,30.874155)]};
  const snapshot=readSnapshot(source,hq);
  assert.equal(snapshot.records[0].color,'#e64340');
  const view=mapView(snapshot,{},catalog);
  const markerOne=view.markers.find(m=>m.storeIds.includes('one'));
  const markerTwo=view.markers.find(m=>m.storeIds.includes('two'));
  assert.equal(markerOne.iconPath,'/pages/account/store-map/pin-red.png');
  assert.equal(markerOne.pinColor,'#e64340');
  assert.equal(markerTwo.iconPath,'/pages/account/store-map/pin-gold.png','测试乙 按 id 散列落到金色');
  const mixed={...source,records:[rec('one','a'),rec('two','b')],
    points:[point('p1','one','420115',114.313961,30.349045),point('p2','two','420115',114.313961,30.349045)]};
  const mixedView=mapView(readSnapshot(mixed,hq),{},catalog);
  assert.equal(mixedView.markers.length,1);
  assert.equal(mixedView.markers[0].iconPath,'/pages/account/store-map/pin.jpg');
  assert.deepEqual(searchBrands(snapshot,'达人').map(b=>({id:b.id,name:b.name,count:b.count})),[{id:'a',name:'墅达人',count:1}]);
  assert.equal(searchBrands(snapshot,'').length,0);
  assert.equal(searchBrands(snapshot,'不存在的品牌').length,0);
});

const flush=async()=>{for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));};
async function openMap({manual=false,source=fixture(),post={postId:'hq-map',userId:7,orgId:'hq',orgType:'headquarters',roleCode:'finance'}}={}) {
  const {connect}=require('./role-page-runtime.cjs');
  const runtime=await connect(),auth=require('../miniprogram/api/auth');
  auth.saveLogin({accessToken:'map-test-session',userId:7});
  auth.savePosts([post]);
  auth.switchPost(post.postId);
  const network=[],fits=[];
  wx.request=options=>{
    const url=new URL(options.url).pathname.replace('/admin-api','');
    network.push({url,options});
    if(!manual)setImmediate(()=>options.success({statusCode:200,data:{code:0,data:url.endsWith('/regions')?regions:source}}));
  };
  wx.createMapContext=()=>({includePoints:options=>{fits.push(options);options.success?.();},getScale:options=>options.success({scale:9})});
  await runtime.callWxMethod('navigateTo',{url:'/pages/account/store-map/index'});await flush();
  const nativeMap=await (await runtime.currentPage()).$('map');if(nativeMap)await nativeMap.trigger('updated',{});
  return {runtime,auth,page:getCurrentPages().at(-1),network,fits};
}

test('真实地图页面展示公开地址，Page 数据与搜索不保留原始联系人资料',async()=>{
  const source=fixture();
  Object.assign(source.records[0],{publicAddress:'公开门店大道 18 号',ownerName:'隐藏老板',phone:'13900139000',originalRegionText:'隐藏老板 13900139000'});
  const {page,runtime}=await openMap({source});
  const screen=await runtime.currentPage();
  assert.match(await (await screen.$('.record-address')).text(),/公开门店大道 18 号/);
  assert(!JSON.stringify(page.data).includes('隐藏老板'));assert(!JSON.stringify(page.snapshot).includes('13900139000'));
  page.searchInput({detail:{value:'公开门店大道'}});page.searchName();assert.equal(page.data.rows.length,1);
  page.searchInput({detail:{value:'隐藏老板'}});page.searchName();assert.equal(page.data.rows.length,0);
});

test('加盟商与总部地图隐藏顶部范围横条，保留各自的统计、筛选和品牌图例',async()=>{
  const source=fixture(), brand=source.brands[0];
  const own={
    ...source,scope:'brand',brandId:brand.id,brandName:brand.name,brands:[brand],
    records:source.records.filter(row=>row.brandId===brand.id),
    points:source.points.filter(point=>source.records.some(row=>row.id===point.recordId&&row.brandId===brand.id))
  };
  for(const admin of [false,true]){
    const options=admin?{}:{source:own,post:{postId:'store-map',userId:7,orgId:'store',orgType:'store',roleCode:'boss',brandId:brand.id}};
    const {runtime,page}=await openMap(options);
    const screen=await runtime.currentPage();
    assert.equal(page.data.admin,admin);
    assert.equal(await screen.$('.scope'),null);
    assert.match(await (await screen.$('.map-overview')).text(),admin?/加盟商总数/:/本品牌加盟商/);
    assert.equal(!!await screen.$('.brand-filter'),admin);
    assert.equal(!!await screen.$('.map-legend'),admin);
    assert.equal(!!await screen.$('.brand-list'),admin);
    const zoomIn=await screen.$('.zoom-actions [data-delta="1"]');
    const zoomOut=await screen.$('.zoom-actions [data-delta="-1"]');
    assert.ok(zoomIn&&zoomOut);
    const before=page.data.scale;
    await zoomIn.tap();
    assert.notEqual(page.data.scale,before);
    assert.equal(page.data.scale,10);
  }
});

test('真实Page地区优先搜索和品牌切换保留区县；setData不包含全国目录；图钉名单可恢复',async()=>{
  const {page,runtime}=await openMap();
  assert.equal(page.data.error,'');
  assert.equal(page.data.pickers[2].choices.length,1);
  page.searchInput({detail:{value:'武汉江夏'}});
  const screen=await runtime.currentPage();
  await (await screen.$('.search-result')).tap();
  assert.equal(page.filters.district,'420115');
  page.changeBrand({detail:{value:2},currentTarget:{dataset:{}}});
  assert.equal(page.filters.district,'420115');
  assert.equal(page.data.summary.franchiseCount,1);
  assert.equal(page.data.summary.coverageRecordCount,1);
  assert(!JSON.stringify(page.data).includes('东城区'));
  page.changeBrand({currentTarget:{dataset:{id:''}}});
  page.selectMarker({detail:{markerId:1}});
  assert.equal(page.data.pinned,true);assert.equal(page.data.total,3);
  page.showAll();assert.equal(page.data.pinned,false);
  page.searchInput({detail:{value:'验收记录two'}});page.searchName();
  assert.equal(page.data.rows.length,1);
  assert.equal(page.data.summary.franchiseCount,2,'名称搜索不能把区域真实登记数改小');
});

test('地图和地区目录加载失败可重试，隐藏/重开后迟到的旧快照不回写',async()=>{
  const {page,network}=await openMap({manual:true});
  page.onHide();page.onShow();
  const reply=(entry,data)=>entry.options.success({statusCode:200,data:{code:0,data}});
  reply(network[2],fixture());reply(network[3],regions);await flush();
  assert.equal(page.data.overview.franchiseCount,2);
  reply(network[0],{...fixture(),records:[]});reply(network[1],[]);await flush();
  assert.equal(page.data.overview.franchiseCount,2);
  const retry=page.load();network[5].options.fail({errMsg:'目录请求失败'});reply(network[4],fixture());await retry;
  assert.match(page.data.error,/目录请求失败/);assert.equal(page.data.rows.length,0);
});

test('同县点位先显示家数，点击后展示品牌明细及该点名单',async()=>{
  const {page,runtime}=await openMap();
  page.applyRegion('420115');page.renderMap(true);
  const screen=await runtime.currentPage(),callout=await screen.$('.county-callout'),caption=await callout.text();
  assert.equal(caption.trim(),'2');
  assert.equal(page.data.callouts[0].brands.length,2);
  await callout.tap();assert.equal(page.data.pinned,true);assert.equal(page.data.rows.length,3);
  const detail=await (await screen.$('.callout-detail')).text();
  assert.match(detail,/测试甲/);assert.match(detail,/测试乙/);assert.match(detail,/1条覆盖记录/);
});

test('名称搜索跨所选县找出全范围记录，点击跨县加盟商定位所有真实县中心并高亮',async()=>{
  const {page,runtime,fits}=await openMap();
  page.applyRegion('420117');page.renderMap(true);
  assert.equal(page.data.summary.status,'empty');
  page.searchInput({detail:{value:'验收记录one'}});page.searchName();
  assert.deepEqual(page.data.rows.map(row=>row.id),['one']);
  assert.equal(page.data.markers.length,2);
  assert.ok(page.data.markers.every(marker=>marker.customCallout.display==='BYCLICK' && marker.width>1));
  assert.ok(page.data.callouts.every(row=>!row.showCount));
  assert.equal(page.data.summary.status,'empty','行政区结论仍属于明确选中的新洲区');
  page.toggleRecord({currentTarget:{dataset:{id:'one'}}});
  await (await (await runtime.currentPage()).$('map')).trigger('updated',{});
  assert.equal(page.data.expandedId,'one');assert.equal(page.data.callouts.filter(row=>row.selected).length,2);
  assert.ok(page.data.markers.every(marker=>marker.customCallout.display==='ALWAYS'));
  assert.equal(page.data.rows[0].districtCount,2);assert.match(page.data.focusNote,/2 个覆盖区县/);
  assert.deepEqual(fits.at(-1).points,[{longitude:114.313961,latitude:30.349045},{longitude:114.374025,latitude:30.874155}]);
  assert.equal(page.data.latitude,30.349045);
});

test('点击只有宽泛地区的待确认资料不生成坐标；单县记录定位到真实县中心',async()=>{
  const pending={...record('pending','a',['420100']),matchStatus:'PARTIAL',originalRegionText:'武汉片区'};
  const {page,fits}=await openMap({source:fixture([pending])});
  page.searchInput({detail:{value:'验收记录pending'}});page.searchName();
  const before=fits.length,center=[page.data.longitude,page.data.latitude];
  page.toggleRecord({currentTarget:{dataset:{id:'pending'}}});
  assert.equal(fits.length,before);assert.deepEqual([page.data.longitude,page.data.latitude],center);
  assert.equal(page.data.markers.length,0);assert.match(page.data.focusNote,/待确认/);
  page.searchInput({detail:{value:'验收记录two'}});page.searchName();page.toggleRecord({currentTarget:{dataset:{id:'two'}}});
  assert.equal(page.data.longitude,114.313961);assert.equal(page.data.latitude,30.349045);
  assert.match(page.data.focusNote,/江夏区中心/);assert.equal(page.data.callouts[0].selected,true);
});

test('点县气泡后展开唯一门店，拖动地图时列表和已展开项不丢失',async()=>{
  const source=fixture(Array.from({length:31},(_,i)=>record('first-'+i)).concat(record('only','a',['420117'])));
  source.records=source.records.slice(3);
  const ids=new Set(source.records.map(r=>r.id));
  source.points=source.points.filter(p=>ids.has(p.recordId));
  const {page,runtime}=await openMap({source});
  const screen=await runtime.currentPage();
  await (await screen.$('map')).trigger('markertap',{markerId:2});
  assert.deepEqual(page.data.rows.map(row=>row.id),['only']);
  assert.equal(page.data.markers.find(marker=>marker.id===2).customCallout.display,'ALWAYS');
  const scrolls=[]; wx.pageScrollTo=options=>scrolls.push(options);
  await (await screen.$('.store')).tap();
  assert.deepEqual(scrolls,[],'只移动地图镜头，页面不从展开的资料跳走');
  assert.equal(page.data.expandedId,'only');assert(page.data.pinned);
  assert.deepEqual(page.data.rows.map(row=>row.id),['only']);
  await (await screen.$('map')).trigger('regionchange',{type:'end'});
  assert(await screen.$('.record-detail'),'拖动地图后也应保留已展开的选定点资料');
  assert.deepEqual(page.data.rows.map(row=>row.id),['only'],'移动镜头不等于关闭点位资料');
  assert.equal(page.data.expandedId,'only');
  await (await screen.$('.list-head button')).tap();
  assert.equal(page.data.pinned,false);
  assert.equal(page.data.expandedId,'');
  assert.equal(page.data.total,32);
});

test('加载第31条后可展开和收起；换品牌时清除旧点与旧分页',async()=>{
  const {page,runtime}=await openMap({source:fixture(Array.from({length:31},(_,i)=>record('new-'+i)))});
  const screen=await runtime.currentPage();
  await (await screen.$('.county-callout')).tap();
  assert.equal(page.data.rows.length,30);
  await (await screen.$('.more')).tap();
  const id=page.data.rows[30].id;
  await (await screen.$('.store[data-id="'+id+'"]')).tap();
  assert.equal(page.data.rows[30].id,id);
  assert.equal(page.data.expandedId,id);
  await (await screen.$('.store[data-id="'+id+'"]')).tap();
  assert.equal(page.data.expandedId,'');assert.equal(page.data.rows[30].id,id);
  page.changeBrand({currentTarget:{dataset:{id:'b'}}});
  assert.equal(page.data.pinned,false);
  assert.equal(page.data.expandedId,'');
  assert(page.data.rows.every(row=>row.brandId==='b'));
});

test('地区总数和跨地区名称匹配数分别显示；清空查询后保留地区统计',async()=>{
  const {page,runtime}=await openMap({source:fixture(Array.from({length:30},(_,i)=>record('extra-'+i)))});
  const screen=await runtime.currentPage();
  page.searchInput({detail:{value:'验收记录two'}});page.searchName();
  assert.equal(page.data.summary.franchiseCount,32);
  assert.equal(page.data.summary.coverageRecordCount,1);
  assert.equal(page.data.searchMatchCount,1);
  assert.equal(page.data.markers.length,1);
  assert.match(await (await screen.$('.query-note')).text(),/跨地区.*匹配 1 条资料/);
  page.searchInput({detail:{value:'没有这条记录'}});page.searchName();
  assert.match(await (await screen.$('.query-note')).text(),/匹配 0 条资料/);
  page.clearSearch();
  assert.equal(await screen.$('.query-note'),null);
  assert.equal(page.data.summary.franchiseCount,32);
});

test('省市覆盖资料只提示待确认，不扩成县点、视野统计或第二家门店',()=>{
  const city={...record('city-cover','a',['420100'],'COVERAGE'),matchStatus:'PARTIAL'};
  const outside={...record('other-province','a',['110000'],'COVERAGE'),provinceCode:'110000',cityCode:'',matchStatus:'PARTIAL'};
  const fixtureData=fixture([city,outside]);
  // Same persisted directory ID twice must not double either count or marker.
  fixtureData.records.push({...fixtureData.records[0]});
  const snapshot=readSnapshot(fixtureData,hq),catalog=readRegions(regions);
  const view=mapView(snapshot,county,catalog);
  assert.equal(view.upperCoverageLabel,'武汉市 · 区县待确认 1 条');
  assert.equal(view.summary.franchiseCount,2);
  assert.equal(view.summary.coverageRecordCount,1);
  assert.equal(view.rows.find(row=>row.id==='city-cover').upperCoverageLabel,'武汉市');
  assert.equal(view.markers.length,1);
  assert(!view.markers[0].storeIds.includes('city-cover'));
  assert.equal(mapView(snapshot,{...county,keyword:'武汉'},catalog).rows.find(row=>row.id==='city-cover').upperCoverageLabel,'武汉市');
});

test('经明确确认的全市覆盖可查到下辖县，一条统计且不产生县点',()=>{
  const city={...record('verified-area','a',['420100'],'COVERAGE'),matchStatus:'PARTIAL',wholeAreaCoverage:true};
  const snapshot=readSnapshot(fixture([city]),hq),catalog=readRegions(regions);
  const view=mapView(snapshot,county,catalog);
  assert.equal(view.upperCoverageLabel,'武汉市 · 已确认全域覆盖 1 条');
  assert.equal(view.summary.franchiseCount,2);
  assert.equal(view.summary.coverageRecordCount,2);
  assert.equal(view.summary.pendingCount,0);
  assert.equal(view.rows.find(row=>row.id==='verified-area').wholeAreaCoverage,true);
  assert.deepEqual(view.markers.flatMap(marker=>marker.storeIds).sort(),['coverage','one','two']);
  const outside=mapView(snapshot,{province:'110000',district:'110101'},catalog);
  assert(!outside.rows.some(row=>row.id==='verified-area'));
  assert.equal(mapView(snapshot,{},catalog).summary.coverageRecordCount,2);
});

test('同一筛选内省级和市级待确认资料都计入提示，仍各自标明原地区',()=>{
  const province={...record('province-draft','a',['420000'],'COVERAGE'),cityCode:'',matchStatus:'PARTIAL'};
  const city={...record('city-draft','a',['420100'],'COVERAGE'),matchStatus:'PARTIAL'};
  const whole={...record('confirmed-area','a',['420100'],'COVERAGE'),matchStatus:'PARTIAL',wholeAreaCoverage:true};
  const snapshot=readSnapshot(fixture([province,city,city,whole]),hq),catalog=readRegions(regions);
  for(const filters of [{province:county.province},{province:county.province,city:county.city},county]){
    const view=mapView(snapshot,filters,catalog);
    assert.equal(view.summary.pendingCount,2);
    assert.match(view.upperCoverageLabel,/已确认全域覆盖 1 条；另有 2 条省市覆盖资料待确认区县/);
    assert.deepEqual(view.rows.filter(row=>row.pending).map(row=>row.upperCoverageLabel).sort(),['武汉市','湖北省']);
    assert.equal(view.summary.franchiseCount,2);
    assert(!view.markers.flatMap(marker=>marker.storeIds).some(id=>['province-draft','city-draft','confirmed-area'].includes(id)));
  }
});

test('历史地图 SQL 和生成器已停用，不能将区域覆盖资料批量写为加盟商', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const source = name => readFileSync(join(__dirname, 'franchise-map-import', name), 'utf8');
  const sql = source('import.sql');
  const generator = source('gen-import-sql.py');
  assert.match(sql, /RAISE EXCEPTION/i);
  assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|COPY|MERGE|TRUNCATE|COMMIT)\b/i);
  assert.match(generator, /raise SystemExit\(/);
  assert.doesNotMatch(generator, /pf_franchise_directory|INSERT INTO|TENANT_ID/i);
});

test('离线地址清洗只输出覆盖核对资料，不再生成加盟商户数或覆盖历史文件', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const converter = readFileSync(join(__dirname, 'franchise-map-import', 'convert.py'), 'utf8');
  assert.match(converter, /"recordType":\s*"COVERAGE"/);
  assert.doesNotMatch(converter, /每行=一家加盟商|条加盟商|franchise-import-data\.(?:csv|json)/);
});
