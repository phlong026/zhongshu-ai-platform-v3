const http = require('../../../api/http');
const P = require('../../../utils/platform-engineering');
const { materialReceiptText, materialTermsMissingText, materialBuckets, canOpenMaterialPlan } = require('../material-flow/entry');
const Hub = require('../project-home');
const scope = require('../workspace-scope');
const { routeValue } = require('../../../utils/view-container');

const pageSize = 20;
const refreshLimit = 2;
const tabs = (counts, allSupported = true) => {
  const groups = materialBuckets(counts);
  const all = {key:'all',label:'全部',count:groups.reduce((sum,group)=>sum+group.count,0)};
  return allSupported ? [all, ...groups] : groups;
};
const canCreate = () => !!http.token() && canOpenMaterialPlan(require('../../../api/auth').currentApiPost());
const empty = { materialRows:[], materialPage:0, materialMore:false, materialFirstPageOnly:false,
  materialPageUnavailable:false, materialAppendError:'', materialLoadedCount:0, materialTotalCount:0 };
const projectStatuses = {'在建':'IN_PROGRESS', '待开工':'PENDING_START', '待交付':'READY_DELIVER',
  '已交付':'DELIVERED', '已归档':'ARCHIVED', '待接收':'PENDING_ACCEPT'};
const loginRequired = '请先登录后查看工程材料';
const readDenied = error => error?.postInvalid || [error?.code, error?.statusCode]
  .some(code => [401, 403, 1103000002].includes(Number(code)));
const validCounts = counts => materialBuckets().every(({key}) => {
  const value = counts?.[key];
  return (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)))
    && Number.isSafeInteger(Number(value)) && Number(value) >= 0;
});

module.exports = {
  data: { ...empty, materialState:'pending', materialAllSupported:null, materialTabs:tabs(),
    materialLoading:false, materialError:'', materialKeyword:'', materialSearchValue:'', materialProjectFilter:'', materialPlanCreateAvailable:false },
  forgetMaterialPositions() {
    this.cancelWorkspaceScroll?.();
    for (const [key, pos] of Object.entries(this.__workspaceScroll || {})) {
      if (pos.view === 'materials') delete this.__workspaceScroll[key];
    }
  },
  clearMaterials() {
    this.forgetMaterialPositions();
    this.stopMaterialRead();
    this.__materialRevision = '';
    this.setData({ ...module.exports.data });
  },
  cancelMaterialSearch() {
    if (!this.__materialSearch) return;
    clearTimeout(this.__materialSearch.timer);
    this.__materialSearch = null;
  },
  stopMaterialRead() {
    this.cancelMaterialSearch();
    this.__materialRequest = null;
    this.setData({ materialLoading:false });
  },
  applyMaterialEntry(options) {
    const filter = routeValue(options.filter || '');
    if (this.data.materialProjectFilter === filter && !this.data.materialSearchValue) return;
    this.setData({ materialProjectFilter:filter, materialKeyword:'', materialSearchValue:'' });
    this.resetMaterialRows();
  },
  selectMaterialState(e) {
    const state = e.currentTarget.dataset.state;
    if ((state === this.data.materialState && this.data.materialPage > 0 && !this.data.materialError)
      || (state === 'all' && this.data.materialAllSupported === false)
      || !this.data.materialTabs.some(tab => tab.key === state)) return;
    this.setData({ materialState:state });
    this.resetMaterialRows();
    return this.loadMaterials();
  },
  updateMaterialSearch(value, debounce) {
    this.syncWorkspaceScope();
    if (!this.__workspaceVisible || this.data.workspaceView !== 'materials' || !http.token()) return;
    const keyword = value.trim();
    if (this.data.materialSearchValue !== value) this.setData({materialSearchValue:value});
    if (keyword === this.data.materialKeyword) {
      if (!debounce && this.__materialSearch) return this.__materialSearch.run();
      return;
    }
    // Invalidate the previous response now, before the 250ms input delay.
    this.setData({materialKeyword:keyword});
    this.resetMaterialRows();
    if (!debounce) return this.loadMaterials();
    const identity = scope();
    const job = this.__materialSearch = {run:() => {
      if (this.__materialSearch !== job) return;
      this.cancelMaterialSearch();
      if (identity !== scope() || !this.__workspaceVisible || this.data.workspaceView !== 'materials') return;
      return this.loadMaterials();
    }};
    job.timer = setTimeout(job.run,250);
  },
  inputMaterialSearch(e) { return this.updateMaterialSearch(String(e.detail.value ?? ''),true); },
  searchMaterials(e) { return this.updateMaterialSearch(String(e.detail.value ?? ''),false); },
  clearMaterialSearch() { return this.updateMaterialSearch('',false); },
  openNewMaterialPlan() {
    this.syncWorkspaceScope();
    if (!this.__workspaceVisible || this.data.workspaceView !== 'materials' || !this.data.materialPlanCreateAvailable || !canCreate()) return;
    require('../../../utils/page-navigation').open('/pages/build/projects/index?destination=material-plan');
  },
  clearMaterialFilter() {
    this.setData({ materialProjectFilter:'' });
    this.resetMaterialRows();
    return this.loadMaterials();
  },
  resetMaterialRows() {
    this.stopMaterialRead();
    this.__materialRevision = '';
    this.setData({ ...empty, materialTabs:tabs(undefined, this.data.materialAllSupported !== false), materialError:'' });
    if (this.data.workspaceView === 'materials') this.restoreWorkspaceScroll?.();
  },
  showMaterialPanel() {
    if (!this.__materialSearch && !this.data.materialLoading && (!this.data.materialPage || this.__materialsNeedRefresh)) return this.loadMaterials();
  },
  moreMaterials() {
    if (this.data.materialMore && !this.data.materialLoading) return this.loadMaterials(true);
  },
  retryMaterials() {
    this.syncWorkspaceScope();
    if (!this.data.materialLoading) return this.loadMaterials(!!this.data.materialAppendError);
  },
  async loadMaterials(append = false) {
    if (!this.__workspaceVisible || this.data.workspaceView !== 'materials') return;
    this.syncWorkspaceScope();
    this.cancelMaterialSearch();
    append = append === true && this.data.materialMore;
    if (!http.token()) {
      this.clearMaterials();
      this.setData({ materialError:loginRequired });
      return;
    }
    // posts/mine projects map capabilities. The material endpoint authorizes its own reads.
    const request = { touch:this.__scrollTouch };
    this.__materialRequest = request;
    const identity = scope();
    const alive = () => {
      if (this.__materialRequest !== request || !this.__workspaceVisible || this.data.workspaceView !== 'materials') return false;
      if (scope() === identity && http.token()) return true;
      this.syncWorkspaceScope();
      this.setData({materialError:http.token() ? '工作身份已变化，请重新加载材料' : loginRequired});
      return false;
    };
    const { materialPage, materialState, materialKeyword, materialProjectFilter } = this.data;
    const projectStatus = Object.prototype.hasOwnProperty.call(projectStatuses, materialProjectFilter)
      ? projectStatuses[materialProjectFilter] : '';
    const currentRevision = materialPage ? this.__materialRevision : '';
    let mayRetain = !!currentRevision && !append;
    // Normal refresh stays at two pages. Only a real bookmark for this
    // filter can extend it, never beyond the depth previously read.
    const mark = this.__workspaceScroll?.[this.workspaceKey()];
    const depth = mark?.id ? mark.pages || 1 : 1;
    const budget = Math.max(depth, Math.min(Math.max(1, materialPage), refreshLimit));
    let first = append ? materialPage + 1 : 1;
    let last = append ? first : budget;
    this.setData({ materialLoading:true, materialError:'', materialPageUnavailable:false });
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const rows = first > 1 ? this.data.materialRows.slice() : [];
        const seen = new Set(rows.map(row => row.supplyId));
        let revision = first > 1 ? currentRevision : '';
        for (let page = first; page <= last; page++) {
          const result = await http.get('/franchise/engineering/materials/page', { state:materialState, page, pageSize,
            ...(projectStatus ? {projectStatus} : {}), keyword:materialKeyword }, {includeHttpStatus:true});
          if (!alive()) return;
          if (!Array.isArray(result?.items) || !validCounts(result.counts)) throw Error('未收到材料状态清单');
          const materialPlanCreateAvailable = canCreate();
          const nextRevision = typeof result.revision === 'string' ? result.revision : '';
          if (page > 1 && (!nextRevision || nextRevision !== revision)) break;
          if (!attempt && page === 1 && currentRevision) {
            if (nextRevision === currentRevision) {
              this.__materialsNeedRefresh = false;
              if (this.data.materialPlanCreateAvailable !== materialPlanCreateAvailable) this.setData({materialPlanCreateAvailable});
              // The same snapshot still has the same failed continuation after returning from a detail.
              if (this.data.materialAppendError) this.setData({materialError:this.data.materialAppendError});
              return;
            }
            // Still visible until the replacement is complete, but no longer safe to retain on error.
            mayRetain = false;
          }
          revision = nextRevision;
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
          const hasMore = result.hasMore === true;
          const totalCount = tabs(result.counts).find(tab => tab.key === materialState)?.count ?? rows.length;
          const more = hasMore && !!revision;
          // Keep the rows below a page-end anchor, or native scrolling clamps it.
          if (page === last || !more) {
            this.__materialsNeedRefresh = false;
            this.__materialRevision = revision;
            const allSupported = materialState === 'all' ? true : this.data.materialAllSupported !== false;
            this.setData({ materialRows:rows, materialAllSupported:allSupported,
              materialTabs:tabs(result.counts, allSupported), materialPage:page,
              materialMore:more, materialFirstPageOnly:hasMore && !revision, materialAppendError:'',
              materialLoadedCount:rows.length, materialTotalCount:totalCount, materialPlanCreateAvailable });
            if (first === 1 && request.touch === this.__scrollTouch) this.restoreWorkspaceScroll?.(true);
            return;
          }
        }
        // Discard every page of the interrupted read before the single bounded restart.
        append = false;
        mayRetain = false;
        first = 1;
        last = Math.max(depth, refreshLimit);
      }
      throw Error('材料清单正在变化，请重试');
    } catch (error) {
      if (!alive()) return;
      const outdatedAll = materialState === 'all' && Number(error?.code) === 1115000001
        && String(error?.msg ?? error?.message ?? '').includes('材料状态或页码无效');
      const message = outdatedAll ? '当前后端暂不支持「全部」，已为你隐藏该筛选项。' : P.errorText(error);
      if (readDenied(error)) {
        this.clearMaterials();
      } else if (error?.statusCode === 404) {
        this.forgetMaterialPositions();
        this.resetMaterialRows();
        this.setData({materialPageUnavailable:true,materialPlanCreateAvailable:false});
        return;
      } else if (outdatedAll) {
        this.setData({ materialAllSupported:false, materialState:'pending' });
        this.resetMaterialRows();
      } else if (append && this.data.materialPage) {
        this.setData({materialAppendError:message});
      } else if (mayRetain && (error?.retryable || Number(error?.code) === -1
        || error?.statusCode >= 500 && error?.statusCode < 600)) {
        this.setData({materialError:'当前为上次结果，更新未完成：' + message});
        return;
      } else this.resetMaterialRows();
      this.setData({ materialError:message });
    } finally {
      if (this.__materialRequest === request) this.stopMaterialRead();
    }
  },
  openProjectsForMaterials() {
    this.syncWorkspaceScope();
    if (!this.__workspaceVisible || this.data.workspaceView !== 'materials'
      || !this.data.materialPageUnavailable || !http.token()) return;
    if (!this.switchWorkspaceTab({key:'projects'})) {
      require('../../../utils/page-navigation').open('/pages/build/projects/index?view=projects');
    }
  },
  openMaterial(e) {
    this.syncWorkspaceScope();
    if (!this.__workspaceVisible || this.data.workspaceView !== 'materials') return;
    if (!http.token()) return this.loadMaterials();
    const row = this.data.materialRows.find(item => item.supplyId === e.currentTarget.dataset.id);
    if (row) require('../../../utils/page-navigation').open(row.url);
  }
};
