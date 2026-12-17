const http = require('../../api/http');
const api = require('./api');
const session = require('./session');
const { MIME_BY_EXT } = require('../../utils/business-document');
const { MAX_DOWNLOAD_BYTES, TOO_LARGE } = require('../../utils/b-asset-download');
const MAX_FILE = 32 * 1024 * 1024;
const MAX_EXPORT = 48 * 1024 * 1024;
const stale = () => ({ silent: true, message: '身份或页面已变化，请重新打开文件' });
const headers = () => ({ Authorization: 'Bearer ' + http.token(), 'tenant-id': http.tenantId(), 'X-Post-Id': http.currentPostId() });
function ensure(page, ticket) { if (!session.alive(page, ticket) || ticket.fileEpoch !== undefined && ticket.fileEpoch !== page._fileEpoch) throw stale(); }
async function authorize(page, ticket) {
  ensure(page, ticket);
  const context = await api.context();
  ensure(page, ticket); // Do not replace the active company directory with a superseded authorization response.
  if (!session.context(page, ticket, context)) throw stale();
  return context;
}
function remove(filePath) {
  if (!filePath) return;
  try { wx.getFileSystemManager().unlinkSync(filePath); } catch (_) { /* A temporary file may already have been released by WeChat. */ }
}
function own(page, filePath) {
  if (!page._hqFiles) page._hqFiles = new Set();
  page._hqFiles.add(filePath);
}
function cleanup(page) {
  for (const filePath of page._hqFiles || []) {
    // The native picker can hide or resume the page before it has read this file.
    if (filePath === page._hqSharing?.path) continue;
    remove(filePath); page._hqFiles.delete(filePath);
  }
}
function cancel(page) {
  const task = page._hqFileTask; page._hqFileTask = null;
  if (task && typeof task.abort === 'function') task.abort();
}
function contentType(header) {
  const key = Object.keys(header || {}).find(name => name.toLowerCase() === 'content-type');
  return key ? String(header[key]).split(';')[0].trim().toLowerCase() : '';
}
function bytes(data) {
  if (data instanceof ArrayBuffer || Object.prototype.toString.call(data) === '[object ArrayBuffer]') return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw Error('服务端未返回文件内容');
}
function responseError(data, status) {
  let body;
  try {
    const input = bytes(data).slice(0, 4096);
    body = JSON.parse(decodeURIComponent(Array.from(input, b => '%' + b.toString(16).padStart(2, '0')).join('')));
  } catch (_) { /* A binary or oversized error is reported by status only. */ }
  return { code: body?.code || status, postInvalid: Number(body?.code) === 1103000002, message: body?.msg || '文件读取失败，请重新加载后重试' };
}
function localPath(value) {
  const path = String(value || ''), root = wx.env && wx.env.USER_DATA_PATH;
  if (!path || !(path.startsWith('wxfile://') || path.startsWith('http://tmp/') || root && path.startsWith(root + '/'))) throw Error('下载文件路径无效');
  return path;
}
function verifyFile(path, mime, business) {
  const fs = wx.getFileSystemManager(), size = fs.statSync(path).size;
  if (!Number.isSafeInteger(size) || size <= 0) throw Error('附件为空，请联系资料上传人');
  if (size > MAX_DOWNLOAD_BYTES) throw Error(TOO_LARGE);
  if (!business && size > MAX_FILE) throw Error('附件超过 32 MB，请联系资料上传人');
  const prefix = bytes(fs.readFileSync(path, undefined, 0, Math.min(size, 4096)));
  if (mime.includes('json') || [123, 91].includes(prefix[0])) throw responseError(prefix, 400);
  const pdf = prefix[0] === 37 && prefix[1] === 80 && prefix[2] === 68 && prefix[3] === 70 && prefix[4] === 45;
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => prefix[index] === value);
  const jpeg = prefix[0] === 255 && prefix[1] === 216 && prefix[2] === 255;
  if (mime === MIME_BY_EXT.pdf && pdf) return 'pdf';
  if (mime === MIME_BY_EXT.png && png || mime === MIME_BY_EXT.jpg && jpeg) return 'image';
  if (business) {
    // 总部只读，不能调用业务端含保存和转发操作的 CAD 入口。
    if (mime === MIME_BY_EXT.dwg || mime === MIME_BY_EXT.dxf) throw Error('微信无法直接预览 CAD 图纸，请联系资料上传人核对原件');
    const ole = [208,207,17,224,161,177,26,225].every((value, index) => prefix[index] === value);
    const zip = [80,75,3,4].every((value, index) => prefix[index] === value);
    const type = (ole ? ['doc','xls'] : zip ? ['docx','xlsx'] : []).find(ext => MIME_BY_EXT[ext] === mime);
    if (type) return type;
  }
  throw Error('附件格式校验未通过，请联系资料上传人');
}
async function download(page, action, ticket) {
  const path = api.attachmentPath(action);
  const business = (action.type === 'workflow' && action.step !== 'CONTRACT') || action.type === 'document' || action.type === 'external';
  await authorize(page, ticket);
  return new Promise((resolve, reject) => {
    let mime = '';
    const task = wx.downloadFile({ url: http.base() + path, header: headers(), timeout: 120000,
      success(response) {
        let filePath;
        try {
          filePath = localPath(response.tempFilePath); own(page, filePath); ensure(page, ticket);
          if (response.statusCode !== 200) {
            const fs = wx.getFileSystemManager(), size = fs.statSync(filePath).size;
            throw responseError(fs.readFileSync(filePath, undefined, 0, Math.min(size, 4096)), response.statusCode);
          }
          const type = verifyFile(filePath, mime || contentType(response.header), business);
          ensure(page, ticket); resolve({ path: filePath, type });
        } catch (error) { if (filePath) remove(filePath); reject(error); }
      },
      fail(error) {
        const reason = String(error?.errMsg || '').toLowerCase();
        const tooLarge = (reason.includes('exceed') && reason.includes('size'))
          || reason.includes('too large') || reason.includes('200mb') || reason.includes('200 mb');
        reject(session.alive(page, ticket) ? Error(tooLarge ? TOO_LARGE : '附件下载失败，请重试') : stale());
      }
    });
    page._hqFileTask = task;
    task?.onHeadersReceived?.(response => {
      mime = contentType(response.header);
      const length = Object.entries(response.header || {}).find(([key]) => key.toLowerCase() === 'content-length');
      if (Number(length?.[1]) > MAX_DOWNLOAD_BYTES) {
        reject(Error(TOO_LARGE));
        task.abort?.();
      }
    });
  });
}
async function preview(page, action, ticket) {
  const file = await download(page, action, ticket); ensure(page, ticket);
  return new Promise((resolve, reject) => {
    const callbacks = { success: resolve, fail: () => reject(Error('文件已下载，但微信未能打开，请重试')) };
    if (file.type === 'image') wx.previewImage({ current: file.path, urls: [file.path], ...callbacks });
    else wx.openDocument({ filePath: file.path, fileType: file.type, showMenu: false, ...callbacks });
  });
}
function exportScope(context, filters) {
  if (!Array.isArray(context.companies) || !Array.isArray(context.brands)) throw { code: 403, message: '公司授权范围不完整，请重新进入工作台' };
  const brands = new Map(context.brands.map(row => [api.id(row.id), row.name]));
  const companies = context.companies.filter(row => (!filters.companyId || String(row.id) === filters.companyId)
    && (!filters.brandId || row.brandState === 'RESOLVED' && String(row.brandId) === filters.brandId)).map(row => {
    const brandId = row.brandId == null || row.brandId === '' ? '' : api.id(row.brandId);
    // The server exports the raw directory labels, not the UI's "未关联品牌". Older contexts
    // may omit brandName, but a resolved brand can still be identified by its directory ID.
    const brandName = row.brandName === undefined && row.brandState === 'RESOLVED' ? brands.get(brandId) : row.brandName;
    return { id: api.id(row.id), brandId, brandState: row.brandState || '', brandName: String(brandName ?? ''), name: String(row.name ?? '') };
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const selected = companies.find(row => row.id === filters.companyId);
  if (filters.companyId && !selected || filters.brandId && !brands.has(filters.brandId)) {
    throw { code: 403, message: '公司或品牌范围已变化，请重新进入工作台' };
  }
  const company = selected ? selected.name || '未命名公司' : '全部公司';
  const brand = filters.brandId ? brands.get(filters.brandId) || '未命名品牌' : '全部品牌';
  return { company, brand, pairs: companies.map(row => [row.brandName, row.name]), key: JSON.stringify([brand, companies]) };
}
function review(context, dataset, filters, total) {
  if (total > 50000) return null;
  const scope = exportScope(context, filters), title = require('./model').title(dataset);
  const code = filters.companyId ? require('../../utils/export-store-code')(context.tenantId, filters.companyId) : '';
  const from = filters.dateFrom, to = filters.dateTo;
  const period = from || to ? (from || '不限') + ' 至 ' + (to || '不限') : '全部期间';
  const content = [
    scope.brand + ' · ' + scope.company + (code ? '（' + code + '）' : ''), period,
    title + ' · 共 ' + total + ' 条', filters.status && '状态：' + filters.status, filters.keyword && '已按关键词筛选',
    ['receipts', 'payments'].includes(dataset) && '原单可能包含内部互转，不代表对外净收支。'
  ].filter(Boolean).join('\n');
  const name = ['总部' + title + '记录', code, (from || to) && period, total + '条'].filter(Boolean).join('-') + '.csv';
  return { path: api.exportPath(dataset, filters), scope, dataset, filters, total, content, name };
}
function confirmExport(query) {
  return new Promise((resolve, reject) => wx.showModal({
    title: '确认导出范围', content: query.content, confirmText: '生成文件',
    success: result => resolve(result.confirm === true), fail: () => reject(Error('未能确认导出范围，请重试'))
  }));
}
async function verifyScope(page, ticket, query) {
  const now = exportScope(await authorize(page, ticket), query.filters);
  if (now.key !== query.scope.key) throw { code: 403, message: '公司范围已变化，请重新查询后导出' };
  ensure(page, ticket);
}
async function exportCsv(page, query, ticket) {
  const { path, name } = query;
  await verifyScope(page, ticket, query); ensure(page, ticket);
  const response = await new Promise((resolve, reject) => {
    page._hqFileTask = wx.request({ url: http.base() + path, method: 'POST', header: headers(), responseType: 'arraybuffer', timeout: 120000,
      success: resolve, fail: () => reject(Error('导出请求未完成，请重试')) });
  });
  ensure(page, ticket);
  const data = bytes(response.data);
  if (response.statusCode !== 200 || contentType(response.header) !== 'text/csv') throw responseError(data, response.statusCode);
  if (data.length < 3 || data.length > MAX_EXPORT || data[0] !== 239 || data[1] !== 187 || data[2] !== 191) throw Error('导出文件格式或大小无效，请缩小筛选范围');
  await verifyScope(page, ticket, query); ensure(page, ticket);
  await require('./verify-export')(data, query, () => ensure(page, ticket));
  ensure(page, ticket);
  const pathName = wx.env.USER_DATA_PATH + '/hq-export-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9) + '.csv';
  own(page, pathName);
  try {
    wx.getFileSystemManager().writeFileSync(pathName, response.data);
    ensure(page, ticket);
    return { path: pathName, scope: ticket.scope, query, name };
  } catch (error) { remove(pathName); throw error; }
}
async function share(page, file, ticket) {
  // 预览附件和 CSV 共用清理清单，只有当前筛选实际生成的导出对象可分享。
  if (!file || file !== page._export || file.scope !== ticket.scope || !page._hqFiles?.has(file.path)) throw Error('请先重新生成当前筛选的导出文件');
  if (typeof wx.shareFileMessage !== 'function') throw Error('当前微信版本不支持文件分享，请更新微信后重试');
  if (!file.query || file.query !== page._queried) throw stale();
  await verifyScope(page, ticket, file.query);
  ensure(page, ticket);
  if (page._hqSharing) throw Error('上一次文件分享尚未结束，请关闭分享窗口后重试');
  page._hqSharing = file;
  try {
    return await new Promise((resolve, reject) => wx.shareFileMessage({ filePath: file.path, fileName: file.name, success: resolve,
      fail: error => reject(/cancel/i.test(error?.errMsg || '') ? { silent: true } : Error('文件分享未完成，可重新操作')) }));
  } finally {
    page._hqSharing = null;
    if (page._export !== file) {
      remove(file.path); page._hqFiles.delete(file.path);
    }
  }
}
module.exports = { cleanup, cancel, preview, review, confirmExport, exportCsv, share, download };
