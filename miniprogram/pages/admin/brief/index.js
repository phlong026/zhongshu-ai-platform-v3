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
const knownArchiveRejection = error => {
  const code = Number(error?.data?.code ?? error?.code ?? error?.statusCode);
  return Number.isSafeInteger(code) && ((code >= 400 && code < 500) || code >= 1000000);
};
function validSnapshotList(value, period) {
  if (value?.period !== period || !Array.isArray(value.snapshots)) return false;
  const ids = new Set(), versions = new Set();
  return value.snapshots.every(row => {
    if (!Brief.snapshotMatchesMonth(row, period) || !['string', 'number'].includes(typeof row.id)) return false;
    if (typeof row.id === 'number' && !Number.isSafeInteger(row.id)) return false;
    const id = String(row.id), version = Number(row.version);
    if (!/^[1-9]\d*$/.test(id) || !['number','string'].includes(typeof row.version) ||
        !/^[1-9]\d*$/.test(String(row.version)) || !Number.isSafeInteger(version) || ids.has(id) || versions.has(version)) return false;
    ids.add(id); versions.add(version);
    return true;
  });
}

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
    archiveRetry: false,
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
    this._archiveAttempt = null;
    this.setData({ ready:false, brief:null, lastSuccess:'', archiveRetry:false, archiveNotice:'', archiveError:'' });
  },
  currentSource() {
    if (this._hidden || this.data.refreshing || this.data.archiveBusy || this._source?.request !== this._load) return null;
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
    this.setData({brief:Brief.archivedBrief(source,rows[0]),lastSuccess:'',archiveRetry:false,archiveNotice:'',archiveError:''});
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
    const snapshotsReady = snapshots.status === 'fulfilled' && snapshots.value?.period === period &&
      Array.isArray(snapshots.value.snapshots) && snapshots.value.snapshots.every(row=>row&&row.id!=null);
    this._source = {context,request,period,currentPeriod:PP.currentPeriod(),operating:updated ? analytics.value : null,
      snapshots:snapshotsReady ? snapshots.value.snapshots : [],snapshotsStatus:snapshotsReady?'ready':'error',
      archiveListVerified:snapshotsReady && validSnapshotList(snapshots.value, period)};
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
      archiveRetry:!frozen && !this._archivePending && this.stillHere(this._archiveAttempt?.context),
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
      archiveRetry: false,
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

  newArchiveAllowed(source) {
    const brief = this.data.brief;
    return !!source?.context.scope && source.archiveListVerified && !!source.operating &&
      brief?.mode === 'archive' && !brief.archive.disabled && !this.data.error && !this._archiveAttempt;
  },

  archive() {
    const source = this.currentSource();
    if (!this.newArchiveAllowed(source)) return;
    const brief = this.data.brief;
    const latest = brief.snapshots.rows[0]?.versionText;
    wx.showModal({
      title: '归档经营快照',
      content: '按 ' + brief.periodLabel + ' 的实时口径归档。' + (latest
        ? '已有 ' + latest + '；只有数据有修订才生成下一版本，旧版本保留。'
        : '已核实该月没有快照，本次将生成首版。'),
      editable: true,
      placeholderText: '归档备注（可选，200 字以内）',
      success: res => {
        if (!res.confirm || this.currentSource() !== source || !this.newArchiveAllowed(source)) return;
        const note = String(res.content || '').trim();
        if (note.length > 200) return this.setData({ archiveError: '归档备注请控制在 200 字以内' });
        const key = 'brief-snap-' + source.period + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
        const attempt = this._archiveAttempt = { context:source.context, key, note };
        this.sendArchive(attempt, brief.periodLabel);
      }
    });
  },

  retryArchive() {
    const source = this.currentSource(), attempt = this._archiveAttempt;
    if (!source || !this.data.archiveRetry || this.data.brief?.mode !== 'archive' || !this.stillHere(attempt?.context)) return;
    wx.showModal({
      title: '重试上一笔归档',
      content: '上一笔归档没有收到明确结果。只重提同一原请求，不改备注，不另开一笔。',
      success: res => {
        if (!res.confirm || this.currentSource() !== source || this._archiveAttempt !== attempt ||
            this.data.brief?.mode !== 'archive' || !this.stillHere(attempt.context)) return;
        this.sendArchive(attempt, this.data.brief.periodLabel);
      }
    });
  },

  sendArchive(attempt, periodLabel) {
    this.setData({ archiveBusy:true, archiveRetry:false, archiveError:'', archiveNotice:'' });
    const seq = this._archiveSeq = (this._archiveSeq || 0) + 1;
    this._archivePending = seq;
    PP.api.operating.snapshot(attempt.context.period, attempt.note, attempt.key)
      .then(() => {
        if (this._archivePending === seq) this._archivePending = 0;
        if (seq !== this._archiveSeq) return;
        if (this._archiveAttempt !== attempt || !this.stillHere(attempt.context)) { this.dropArchiveBusy(seq); return; }
        this._archiveAttempt = null;
        this.setData({ archiveBusy:false, archiveNotice:'已归档 ' + periodLabel + ' 快照' });
        wx.showToast({ title:'快照已归档', icon:'none' });
        this.load();
      })
      .catch(err => {
        if (this._archivePending === seq) this._archivePending = 0;
        if (seq !== this._archiveSeq) return;
        if (this._archiveAttempt !== attempt || !this.stillHere(attempt.context)) { this.dropArchiveBusy(seq); return; }
        if (denied(err)) {
          this.clearSource();
          this.setData({ archiveBusy:false, refreshing:false, error:'当前身份无法归档经营简报' });
        } else if (knownArchiveRejection(err)) {
          // A definitive server rejection resolves the original attempt but may
          // reveal an intervening archive. Ask for a fresh list before any new write.
          this._archiveAttempt = null;
          this._source = { ...this._source, snapshotsStatus:'error', snapshots:[], archiveListVerified:false };
          this.setData({ archiveBusy:false, archiveRetry:false, brief:Brief.briefView(this._source), archiveError:Brief.archiveErrorText(err) });
        } else {
          this.setData({ archiveBusy:false, archiveRetry:true, archiveError:'归档结果待核。可重试同一笔，不会另开请求。' });
        }
      });
  }
});
