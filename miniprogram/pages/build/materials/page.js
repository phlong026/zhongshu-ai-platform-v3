const http = require('../../../api/http');
const auth = require('../../../api/auth');
const P = require('../../../utils/platform-engineering');
const { materialReceiptText, materialTermsMissingText } = require('../material-flow/entry');
const Hub = require('../project-home');
const scope = require('../workspace-scope');
const { routeValue } = require('../../../utils/view-container');

const pageSize = 20;
const projectStatuses = {'在建':'IN_PROGRESS', '待开工':'PENDING_START', '待交付':'READY_DELIVER',
  '已交付':'DELIVERED', '已归档':'ARCHIVED', '待接收':'PENDING_ACCEPT'};
const canRead = () => {
  const post = http.token() && auth.currentApiPost();
  return post && (!Array.isArray(post.permissions) || post.permissions.includes('franchise:engineering:query'));
};
const tabs = counts => P.materialBuckets(counts);

module.exports = {
  data: { materialState:'pending', materialTabs:tabs(), materialRows:[], materialPage:0,
    materialMore:false, materialLoading:false, materialError:'', materialKeyword:'', materialProjectFilter:'' },
  clearMaterials() {
    this.stopMaterialRead();
    this.setData({ ...module.exports.data });
  },
  denyMaterials() {
    this.clearMaterials();
    this.setData({ materialError:'当前岗位无权查看工程材料' });
  },
  stopMaterialRead() {
    this.__materialRequest = null;
    this.setData({ materialLoading:false });
  },
  applyMaterialEntry(options) {
    const filter = routeValue(options.filter || '');
    if (this.data.materialProjectFilter === filter && !this.data.materialKeyword) return;
    this.setData({ materialProjectFilter:filter, materialKeyword:'' });
    this.resetMaterialRows();
  },
  selectMaterialState(e) {
    const state = e.currentTarget.dataset.state;
    if (state === this.data.materialState || !tabs().some(tab => tab.key === state)) return;
    this.setData({ materialState:state });
    this.resetMaterialRows();
    return this.loadMaterials();
  },
  searchMaterials(e) {
    const keyword = e.detail.value.trim();
    if (keyword === this.data.materialKeyword) return;
    this.setData({ materialKeyword:keyword });
    this.resetMaterialRows();
    return this.loadMaterials();
  },
  clearMaterialFilter() {
    this.setData({ materialProjectFilter:'' });
    this.resetMaterialRows();
    return this.loadMaterials();
  },
  resetMaterialRows() {
    this.stopMaterialRead();
    this.setData({ materialRows:[], materialPage:0, materialMore:false, materialError:'' });
  },
  showMaterialPanel() {
    if (!canRead() || (!this.data.materialLoading && (!this.data.materialPage || this.__materialsNeedRefresh))) return this.loadMaterials();
  },
  moreMaterials() {
    if (this.data.materialMore && !this.data.materialLoading) return this.loadMaterials(true);
  },
  async loadMaterials(append = false) {
    append = append === true;
    if (this.data.workspaceView !== 'materials') return;
    if (!canRead()) return this.denyMaterials();
    const request = {};
    this.__materialRequest = request;
    const identity = scope(), sessionAlive = http.sessionGuard();
    const alive = () => this.__materialRequest === request && this.__workspaceVisible
      && this.data.workspaceView === 'materials' && sessionAlive() && scope() === identity && canRead();
    const { materialPage, materialState, materialKeyword, materialProjectFilter } = this.data;
    const rows = append ? this.data.materialRows.slice() : [];
    const seen = new Set(rows.map(row => row.supplyId));
    const first = append ? materialPage + 1 : 1;
    const last = append ? first : Math.max(1, materialPage);
    this.setData({ materialLoading:true, materialError:'' });
    try {
      let counts, more, loaded;
      for (let page = first; page <= last; page++) {
        const result = await http.get('/franchise/engineering/materials/page', { state:materialState, page, pageSize,
          projectStatus:projectStatuses[materialProjectFilter], keyword:materialKeyword });
        if (!alive()) {
          if (this.__materialRequest === request && this.__workspaceVisible) {
            if (canRead()) this.syncWorkspaceScope();
            else this.denyMaterials();
          }
          return;
        }
        if (!Array.isArray(result?.items) || !result.counts) throw Error('未收到材料状态清单');
        counts = result.counts;
        loaded = page;
        more = result.hasMore === true;
        for (const item of result.items) {
          const supplyId = String(item.supplyId);
          if (seen.has(supplyId)) continue;
          seen.add(supplyId);
          rows.push({ ...item, supplyId, receiptText:materialReceiptText(item),
            termsMissingText:materialTermsMissingText(item.termsMissing),
            nodeStartDate:P.dateOf(item.nodeStartDate), expectedArrivalDate:P.dateOf(item.expectedArrivalDate),
            url:Hub.url(String(item.projectId), 'material', { planId:String(item.materialPlanId),
              homeSupply:supplyId, materialId:String(item.materialId) }) });
        }
        if (!more) break;
      }
      this.__materialsNeedRefresh = false;
      this.setData({ materialRows:rows, materialTabs:tabs(counts), materialPage:loaded, materialMore:more });
    } catch (error) {
      if (this.__materialRequest !== request || !this.__workspaceVisible) return;
      if (scope() !== identity) return this.syncWorkspaceScope();
      if (!canRead() || error?.postInvalid || [401,403,1103000002].includes(Number(error?.code ?? error?.statusCode))) {
        this.clearMaterials();
      }
      this.setData({ materialError:P.errorText(error) });
    } finally {
      if (this.__materialRequest === request) this.stopMaterialRead();
    }
  },
  openMaterial(e) {
    if (!canRead()) return this.loadMaterials();
    const row = this.data.materialRows.find(item => item.supplyId === e.currentTarget.dataset.id);
    if (row) require('../../../utils/page-navigation').open(row.url);
  }
};
