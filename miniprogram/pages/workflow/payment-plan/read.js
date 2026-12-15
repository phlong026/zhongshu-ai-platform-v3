const http = require('../../../api/http');
const auth = require('../../../api/auth');
const scope = require('../../../utils/api-scope');
const api = require('./api');
const model = require('./model');
const { downloadTicketFile } = require('../../../utils/b-asset-download');

const authorized = post => post?.orgType === 'store' && ['boss', 'owner', 'finance', 'finance-lead'].includes(post.roleCode)
  && String(post.postId) === String(http.currentPostId());

Page({
  data: { showIds: false, record: null, stageId: '', loading: false, error: '', fileError: '' },
  onLoad(options = {}) {
    this.contractId = model.id(options.contractId);
    this.stageId = model.id(options.stageId);
    this.invalidStage = !!options.stageId && !this.stageId;
  },
  onShow() { this.visible = true; return this.load(); },
  onHide() { this.visible = false; this.request = null; this.setData({ record: null, loading: false, fileError: '' }); },
  onUnload() { this.onHide(); },
  active(request) { return this.visible && this.request === request && request.scope === scope() && authorized(auth.currentApiPost()); },
  async load() {
    if (!this.visible) return;
    const post = auth.currentApiPost(), savedScope = scope();
    if (!this.contractId || this.invalidStage) return this.setData({ record: null, loading: false, error: '原合同或期次编号无效' });
    if (!savedScope || !authorized(post)) return this.setData({ record: null, loading: false, error: '当前工作身份无权查看合同' });
    const request = this.request = { scope: savedScope };
    this.setData({ showIds: false, record: null, loading: true, error: '', fileError: '' });
    try {
      const response = await api.get(this.contractId);
      if (!this.active(request)) return;
      const contract = model.detail(response, this.contractId, String(post.orgId));
      if (contract.status !== 'SIGNED') throw Error('当前无法核实有效的已签合同');
      const rows = model.preview(contract.form).rows;
      this.setData({ stageId: this.stageId, record: { id: contract.contractId, name: contract.customerName, date: contract.form.signedDate,
        total: contract.totalText, version: contract.planVersion, assetId: contract.assetId, rows,
        stageMissing: !!this.stageId && !rows.some(row => row.stageId === this.stageId) }, loading: false });
    } catch (error) {
      if (this.active(request)) this.setData({ loading: false, error: error?.msg || error?.message || '合同或期次读取失败' });
    } finally {
      if (this.request === request && !this.active(request)) this.setData({ record: null, loading: false, error: '工作身份已变化，请重新加载' });
    }
  },
  toggleIds() {
    if (this.data.record && this.active(this.request)) this.setData({ showIds: !this.data.showIds });
  },
  async openFile() {
    const request = this.request, record = this.data.record;
    const alive = () => !!request && this.active(request) && this.data.record === record;
    if (!record?.assetId || !alive()) return;
    this.setData({ fileError: '' });
    try {
      const ticket = await http.post('/franchise/sales/contracts/' + record.id + '/assets/' + record.assetId + '/download-tickets');
      if (!alive()) return;
      const file = await downloadTicketFile({ http, downloadUrl: ticket.downloadUrl, alive, label: '合同原件' });
      if (!alive()) return;
      if (/^image\//i.test(file.contentType)) wx.previewImage({ urls: [file.tempFilePath] });
      else wx.openDocument({ filePath: file.tempFilePath, fileType: 'pdf', showMenu: true });
    } catch (error) {
      if (alive()) this.setData({ fileError: error?.msg || error?.message || '合同原件读取失败' });
    }
  }
});
