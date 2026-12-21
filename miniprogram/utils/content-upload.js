const api = require('../api/franchise/content');
const http = require('../api/http');
const finance = require('../api/finance');

const MAX_CONCURRENT_UPLOADS = 1;
let activeUploads = 0;
const queuedUploads = [];

function isAlive(alive) {
  try {
    return alive();
  } catch (_) {
    return false;
  }
}

function acquireUploadSlot(alive) {
  return new Promise((resolve, reject) => {
    const start = () => {
      if (!isAlive(alive)) {
        reject({ cancelled: true });
        return;
      }
      activeUploads += 1;
      resolve();
    };
    if (activeUploads < MAX_CONCURRENT_UPLOADS) start();
    else queuedUploads.push({ alive, start, reject });
  });
}

function releaseUploadSlot() {
  activeUploads = Math.max(0, activeUploads - 1);
  while (activeUploads < MAX_CONCURRENT_UPLOADS && queuedUploads.length) {
    const next = queuedUploads.shift();
    if (isAlive(next.alive)) next.start();
    else next.reject({ cancelled: true });
  }
}

function readFileSize(fileManager, path) {
  if (!fileManager || typeof fileManager.getFileInfo !== 'function') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      fileManager.getFileInfo({
        filePath: path,
        success: result => {
          const size = result && Number(result.size);
          resolve(Number.isFinite(size) && size >= 0 ? size : null);
        },
        // Older runtimes and test doubles may not expose a usable metadata response.
        // Fall back to the original readFile path so we do not break valid uploads.
        fail: () => resolve(null)
      });
    } catch (_) {
      // Some test doubles and old runtimes throw instead of invoking fail.
      resolve(null);
    }
  });
}

/** 内容素材仅传原始字节；B代理请求带会话，COS直传不附带平台令牌。 */
module.exports = async function upload(path, mimeType, alive = () => true, options = {}) {
  await acquireUploadSlot(alive);
  let bytes = null;
  let ticket = null;
  try {
    const ensure = () => { if (!isAlive(alive)) throw { cancelled: true }; };
    const contractMax = (mimeType === 'audio/mpeg' ? 20 : 50) * 1024 * 1024;
    const requestedMax = Number(options.maxBytes);
    const maxBytes = Number.isFinite(requestedMax) && requestedMax > 0
      ? Math.min(requestedMax, contractMax)
      : contractMax;
    const fileManager = wx.getFileSystemManager();

    // Reject oversized files before readFile when the runtime exposes getFileInfo.
    const fileSize = await readFileSize(fileManager, path);
    ensure();
    if (fileSize !== null && (!fileSize || fileSize > maxBytes)) {
      throw Error('素材大小须在' + Math.floor(maxBytes / 1024 / 1024) + 'MB以内');
    }

    bytes = await new Promise((resolve, reject) => fileManager.readFile({
      filePath: path,
      success: r => resolve(r.data),
      fail: reject
    }));
    ensure();
    if (!bytes || !bytes.byteLength || bytes.byteLength > maxBytes) {
      throw Error('素材大小须在' + Math.floor(maxBytes / 1024 / 1024) + 'MB以内');
    }

    ticket = await api.assets.uploadTicket({
      mimeType,
      sizeBytes: bytes.byteLength,
      sha256: finance.sha256Hex(bytes)
    });
    ensure();
    let url = String(ticket.uploadUrl || '');
    const header = { 'Content-Type': mimeType };
    if (/^\/admin-api\/franchise\/assets\/\d+\/content\?token=/.test(url)) {
      const origin = (http.base().match(/^https?:\/\/[^/]+/) || [])[0];
      if (!origin) throw Error('素材上传通道不可用');
      url = origin + url;
      header.Authorization = 'Bearer ' + http.token();
      header['X-Post-Id'] = http.currentPostId();
      header['tenant-id'] = http.tenantId();
    } else if (!/^https:\/\//.test(url)) throw Error('素材上传通道不可用');

    await new Promise((resolve, reject) => wx.request({
      url,
      method: 'PUT',
      data: bytes,
      header,
      timeout: 60000,
      success: r => r.statusCode >= 200 && r.statusCode < 300 && !(r.data && r.data.code)
        ? resolve()
        : reject(Error('素材上传失败，请重试')),
      fail: reject
    }));
    ensure();

    const result = await api.assets.complete(ticket.assetId);
    ensure();
    if (!result || result.status !== 'ACCEPTED') throw Error('素材尚未通过校验，请重新上传');
    return String(ticket.assetId);
  } finally {
    // Drop the large ArrayBuffer and release the slot on success, failure or cancellation.
    bytes = null;
    ticket = null;
    releaseUploadSlot();
  }
};
