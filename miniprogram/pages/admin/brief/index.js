/**
 * 老板 · 月度经营简报（P1 批6）。
 *
 * 口径（后端 PerfOperatingService / PerfOperatingController 实证）：
 * - 当月=实时简报：GET /franchise/performance/operating/analytics?period=YYYY-MM，直读不落快照；
 * - 历史月可归档：POST /franchise/performance/operating/snapshot（服务端仅允许过去月，008）；
 *   同月数据修订后再次归档 → version+1 且 supersedes 指向上一版本；签名未变 → 002（不生成新版本）；
 * - 快照列表：GET /franchise/performance/operating/snapshots?period=（version/supersedes/asOf/note）。
 *
 * 数据整形在同包的 model.js，本页负责取数与交互。
 */
const PP = require('../../../utils/platform-performance');
const Brief = require('./model');
const http = require('../../../api/http');
const apiScope = require('../../../utils/api-scope');
const denied = error => error?.postInvalid || [error?.code, error?.statusCode, error?.status].some(code => [401, 403, 1103000002].includes(Number(code)));

Page({
  data: {
    ready: false,
    error: '',
    period: '',
    periodLabel: '',
    latestPeriod: '',
    brief: null,
    refreshing: false,
    lastSuccess: '',
    archiveBusy: false,
    archiveNotice: '',
    archiveError: ''
  },

  onLoad(options = {}) {
    const period = Brief.validPeriod(options.period) ? String(options.period) : PP.currentPeriod();
    this.setData({ period, periodLabel: Brief.periodLabel(period), latestPeriod: PP.currentPeriod() });
  },

  onShow() {
    this._hidden = false;
    const latestPeriod = PP.currentPeriod();
    if (this.data.latestPeriod !== latestPeriod) this.setData({ latestPeriod });
    // P2-2：无在途归档时统一解除 busy（换岗/会话变化后回到页面不残留 loading）
    if (!this._archivePending && this.data.archiveBusy) this.setData({ archiveBusy: false });
    return this.load();
  },
  onHide() {
    this._hidden = true;
    this._load = null;
    if (this._frozen) {
      // 仅保留这一页的选择键，不在后台保留可回显的归档金额。
      this._source = null;
      this.setData({ ready:false, brief:null, lastSuccess:'' });
    }
  },
  onUnload() { this.onHide(); },

  /** P2-1：异步回调上下文校验（月份 + 岗位 + 会话代次三者同时一致才允许写 UI） */
  stillHere(context) {
    if (!context || this._hidden || context.scope !== apiScope()) return false;
    if (this.data.period !== context.period) return false;
    if (context.session !== http.sessionGeneration()) return false;
    return context.postKey === String((PP.apiPost() || {}).postId || '');
  },

  clearSource() {
    this._frozen = null;
    this._source = null;
    this._snapshotKey = null;
    this._snapshotPeriod = '';
    this.setData({ ready:false, brief:null, lastSuccess:'', archiveNotice:'', archiveError:'' });
  },
  currentSource() {
    if (this._hidden || this.data.refreshing || this.data.archiveBusy) return null;
    if (!PP.online() || !this.stillHere(this._source?.context)) {
      this.clearSource();
      return null;
    }
    return this._source;
  },
  openSnapshot(e) {
    const source = this.currentSource();
    if (!source) return;
    const id = String(e.currentTarget.dataset.id);
    const rows = source.snapshots.filter(row=>String(row.id)===id);
    if (rows.length!==1) return;
    this._frozen = { context:source.context, id, version:rows[0].version };
    this.setData({brief:Brief.archivedBrief(source,rows[0]),lastSuccess:'',archiveNotice:'',archiveError:''});
  },
  showLive() {
    if (this.data.brief?.mode !== 'frozen' || !this.currentSource()) return;
    // 当前身份和月份未变，保留失联归档的幂等键；只退出回看。
    this._frozen = null;
    return this.load();
  },
  retry() {
    return this.load();
  },
  cashLedger() {
    if (this.data.brief?.mode!=='frozen' && this.currentSource()) require('../../../utils/page-navigation').open('/pages/admin/cash-ledger/index?period=' + encodeURIComponent(this.data.period));
  },

  async load() {
    if (this.data.period > PP.currentPeriod()) {
      this._load = null;
      this.clearSource();
      this.setData({ refreshing:false, error:'该月份尚未开始，请选择当月或更早月份' });
      return;
    }
    if (!PP.online()) {
      this.clearSource();
      this.setData({ ready: false, refreshing: false, lastSuccess: '', error: '请先登录后端账号', brief: null });
      return;
    }
    const frozen = this._frozen;
    if (frozen && !this.stillHere(frozen.context)) {
      this.clearSource();
      this.setData({ refreshing:false, error:'身份已变化，已退出原归档，请重新加载当前岗位数据' });
      return;
    }
    const period = this.data.period, scope = apiScope(), request = this._load = {};
    const context = {scope, period, session:http.sessionGeneration(), postKey:String((PP.apiPost()||{}).postId||'')};
    const identity = JSON.stringify(context);
    if (this._identity !== identity) {
      this._identity = identity;
      this.clearSource();
      this.setData({ ready: false, brief: null, lastSuccess: '' });
    }
    this.setData({ error: '', refreshing: true });
    const [analytics, snapshots] = await Promise.allSettled([
      frozen ? null : PP.api.operating.analytics(period), PP.api.operating.snapshots(period)
    ]);
    if (this._hidden || this._load !== request || period !== this.data.period) return;
    if (!this.stillHere(context) || [analytics, snapshots].some(result => denied(result.reason))) {
      this.clearSource();
      this.setData({ ready: false, refreshing: false, brief: null, lastSuccess: '', error: '当前身份无法查看经营简报' });
      return;
    }
    const updated = !frozen && analytics.status === 'fulfilled' && Brief.matchesPeriod(analytics.value, period) && Brief.readableAmounts(analytics.value);
    const snapshotsReady = snapshots.status === 'fulfilled' && snapshots.value?.period===period
      && Array.isArray(snapshots.value.snapshots) && snapshots.value.snapshots.every(row=>row&&row.id!=null);
    this._source = {context,period,currentPeriod:PP.currentPeriod(),operating:updated ? analytics.value : null,
      snapshots:snapshotsReady ? snapshots.value.snapshots : [],snapshotsStatus:snapshotsReady?'ready':'error'};
    let brief;
    if (frozen) {
      const rows = this._source.snapshots.filter(row=>String(row.id)===frozen.id);
      const exact = rows.length===1 && String(rows[0].version)===String(frozen.version);
      brief = Brief.archivedBrief(this._source, exact ? rows[0] : { version:frozen.version });
      if (!exact) brief.degradedText = snapshotsReady
        ? '原归档编号或版本不一致，待核。未使用实时金额。'
        : '原归档加载失败，请重试。未使用实时金额。';
    } else {
      brief = Brief.briefView(this._source);
    }
    this.setData({ ready:true, refreshing:false, error:'',
      lastSuccess:updated ? new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '',
      brief });
  },

  month(e) {
    const period = String((e && e.detail && e.detail.value) || '');
    if (!Brief.validPeriod(period)) return;
    if (period !== this.data.period) this._frozen = null;
    this.setData({
      period,
      periodLabel: Brief.periodLabel(period),
      brief: null,
      ready: false,
      // 旧月份的挂起归档不再属于当前页：解除 busy，回调由 stillHere 丢弃
      archiveBusy: false,
      archiveNotice: '',
      archiveError: ''
    });
    return this.load();
  },

  /** P2-2：上下文已变化的迟到回调释放 busy（仅当没有更新的归档接管） */
  dropArchiveBusy(seq) {
    if (this._archiveSeq !== seq) return;
    if (this.data.archiveBusy) this.setData({ archiveBusy: false });
  },

  /** 归档快照：二次确认 + 可选备注（后端只允许过去月；当月按钮已禁用） */
  archive() {
    const brief = this.data.brief;
    const source = this.currentSource();
    if (!source || !source.operating || !brief || brief.archive.disabled || this.data.archiveBusy || this.data.refreshing || this.data.error) return;
    if (!PP.online()) return this.setData({ archiveError: '请先登录后端账号' });
    const period = this.data.period;
    wx.showModal({
      title: '归档经营快照',
      content: '按 ' + brief.periodLabel + ' 的实时口径生成快照；已有快照且数据有修订时生成新版本（version+1）。',
      editable: true,
      placeholderText: '归档备注（可选，200 字以内）',
      success: res => {
        if (!res.confirm || this._source !== source || this.data.brief?.mode==='frozen' || this.currentSource()!==source) return;
        const note = String(res.content || '').trim();
        if (note.length > 200) return this.setData({ archiveError: '归档备注请控制在 200 字以内' });
        this.setData({ archiveBusy: true, archiveError: '', archiveNotice: '' });
        const seq = this._archiveSeq = (this._archiveSeq || 0) + 1;
        this._archivePending = seq;
        // 粘性幂等键：同一次归档重试复用（后端重放返回同结果，签名未变报 002）
        if (!this._snapshotKey || this._snapshotPeriod !== period) {
          this._snapshotKey = 'brief-snap-' + period + '-' + Date.now();
          this._snapshotPeriod = period;
        }
        // P2-1：发出时冻结上下文；回调写 UI 前校验月份/岗位/会话代次，任一变化即静默丢弃
        const context = {
          period,
          postKey: String((PP.apiPost() || {}).postId || ''),
          session: http.sessionGeneration(), scope: apiScope()
        };
        PP.api.operating.snapshot(period, note, this._snapshotKey)
          .then(() => {
            if (this._archivePending === seq) this._archivePending = 0;
            // r3：更新的归档（B）已接管时，A 的迟到响应完全丢弃——不得清 B 的 busy / 写提示
            if (seq !== this._archiveSeq) return;
            if (!this.stillHere(context)) { this.dropArchiveBusy(seq); return; } // 换月/换岗/退出：静默丢弃并释放 busy
            this._snapshotKey = null;
            this._snapshotPeriod = '';
            this.setData({ archiveBusy: false, archiveNotice: '已归档 ' + brief.periodLabel + ' 快照' });
            wx.showToast({ title: '快照已归档', icon: 'none' });
            this.load();
          })
          .catch(err => {
            if (this._archivePending === seq) this._archivePending = 0;
            if (seq !== this._archiveSeq) return; // r3：同上，失败分支同样不得干预新归档
            if (!this.stillHere(context)) { this.dropArchiveBusy(seq); return; }
            this.setData({ archiveBusy: false, archiveError: Brief.archiveErrorText(err) });
          });
      }
    });
  }
});
