const http = require('../../api/http');
const finance = require('../../api/finance');
const upload = require('../../utils/b-asset-upload');
const { MIME_BY_EXT, EXTENSIONS } = require('../../utils/business-document');
const MAX_BYTES = 300 * 1024 * 1024;
const LEGACY_MAX_BYTES = 30 * 1024 * 1024;
const PART = 4 * 1024 * 1024;
const TIMEOUT = {timeout:120000};

function rejectFile(pending, message) {
  pending.rejected = true;
  pending.rejectionMessage = message;
  throw Error(message);
}

function extension(file) {
  const name = String(file.name || file.path || file.tempFilePath).toLowerCase();
  return EXTENSIONS.find(key => name.endsWith('.' + key));
}

// Office 共用容器签名，具体文档类型由服务端检查内部结构后认定。
function identify(pending, bytes) {
  const ext = extension(pending.file);
  const head = String.fromCharCode(...new Uint8Array(bytes, 0, Math.min(4096, bytes.byteLength)));
  const actual = finance.sniffMime(bytes);
  if (actual && (!ext || MIME_BY_EXT[ext] === actual)) return actual;
  if (ext === 'dwg' && /^AC10\d\d/.test(head)) return MIME_BY_EXT.dwg;
  if (ext === 'dxf' && (head.startsWith('AutoCAD Binary DXF') || /(?:^|\n)\s*0\s+SECTION\b/.test(head.replace(/^\xef\xbb\xbf/, '')))) return MIME_BY_EXT.dxf;
  if (['doc','xls'].includes(ext) && head.startsWith('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')) return MIME_BY_EXT[ext];
  if (['docx','xlsx'].includes(ext) && head.startsWith('PK\x03\x04')) return MIME_BY_EXT[ext];
  rejectFile(pending, '请选择格式正确的 PDF、JPG、PNG、CAD、Word 或 Excel 文件');
}

async function getTicket(pending, sizeBytes, sha256, check) {
  const ticket = await http.post('/franchise/assets/upload-tickets', {
    assetType: 'BUSINESS_DOCUMENT', mimeType: pending.mimeType, sizeBytes, sha256
  });
  check();
  if (!ticket?.assetId) throw Error('未取得上传凭据，请重试');
  return ticket;
}

function fileCall(fs, method, args) {
  return new Promise((resolve,reject) => fs[method]({...args, success:resolve,
    fail: () => reject(Error('读取本地资料失败，请重新选择文件'))}));
}

async function sendParts(pending, fs, filePath, info, check) {
  if (!fs?.open || !fs.read || !fs.close || !/^[0-9a-f]{64}$/i.test(info.digest)) {
    rejectFile(pending, '当前微信无法读取大文件，请升级微信后重试');
  }
  const {fd} = await fileCall(fs, 'open', {filePath, flag:'r'});
  try {
    // 仅保存已确认的偏移。断网后重读失败的块，最后一块回执丢失时先核对资产。
    let offset = pending.offset || 0;
    while (offset < info.size) {
      check();
      const length = Math.min(PART, info.size - offset);
      const part = await fileCall(fs, 'read', {fd, position:offset, offset:0, length, arrayBuffer:new ArrayBuffer(length)});
      check();
      if (part.bytesRead !== length) rejectFile(pending, '文件读取不完整，请重新选择');
      if (!pending.ticket) {
        pending.mimeType = identify(pending, part.arrayBuffer);
        const ticket = await getTicket(pending, info.size, info.digest, check);
        const path = '/admin-api/franchise/assets/' + ticket.assetId + '/content?token=';
        if (!/^\d+$/.test(String(ticket.assetId)) || !String(ticket.uploadUrl).startsWith(path)
            || !/^[0-9a-f]{64}$/.test(ticket.uploadUrl.slice(path.length))) {
          throw Error('当前服务暂不支持大文件分块上传');
        }
        pending.ticket = ticket;
      }
      pending.putAttempted = offset + length === info.size;
      try {
        const url = pending.ticket.uploadUrl.slice('/admin-api'.length) + '&offset=' + offset;
        await http.request('PUT', url, part.arrayBuffer, {'content-type':'application/octet-stream'}, TIMEOUT);
        check();
      } catch (error) {
        check();
        const interrupted = error?.code === -1 || /^request:fail/i.test(error?.message || '');
        const reason = interrupted ? Error('文件传输中断，请重试') : error;
        if (pending.putAttempted) { pending.putError = reason; return; }
        if (error?.code > 0) pending.restartRequired = true;
        throw reason;
      }
      offset += length;
      pending.offset = offset;
    }
  } finally { await fileCall(fs, 'close', {fd}); }
}

async function transfer(pending, alive, check) {
  const filePath = pending.file.path || pending.file.tempFilePath;
  const size = Number(pending.file.size);
  if (!filePath || size > MAX_BYTES) rejectFile(pending, '请选择不超过 300 MB 的文件');
  if (!pending.bytes) {
    const fs = wx.getFileSystemManager?.();
    if (!pending.info && fs?.getFileInfo && (!size || size > PART)) {
      pending.info = await fileCall(fs, 'getFileInfo', {filePath, digestAlgorithm:'sha256'});
      check();
    }
    const actual = pending.info?.size ?? size;
    if (actual > MAX_BYTES || actual === 0) rejectFile(pending, '文件须大于 0 字节且不超过 300 MB');
    // 旧代理会把首块当成整个文件。保留原图片和 PDF 的整包上传，包括无后缀的临时照片。
    const ext = extension(pending.file);
    const wholeLimit = !ext || ['pdf','jpg','jpeg','png'].includes(ext) ? LEGACY_MAX_BYTES : PART;
    if (actual > wholeLimit) return sendParts(pending, fs, filePath, pending.info || {}, check);
    const bytes = actual > PART && fs?.readFile
      ? (await fileCall(fs, 'readFile', {filePath})).data
      : wx.base64ToArrayBuffer(await finance.readFileBase64(filePath));
    check();
    if (!bytes?.byteLength) rejectFile(pending, '文件须大于 0 字节且不超过 300 MB');
    if (bytes.byteLength > wholeLimit || (pending.info && pending.info.size !== bytes.byteLength)) {
      rejectFile(pending, '文件大小已变化，请重新选择');
    }
    pending.mimeType = identify(pending, bytes);
    pending.bytes = bytes;
  }
  if (!pending.ticket) {
    const digest = pending.info?.digest;
    const sha256 = /^[0-9a-f]{64}$/i.test(digest) ? digest : finance.sha256Hex(pending.bytes);
    pending.ticket = await getTicket(pending, pending.bytes.byteLength, sha256, check);
  }
  pending.putAttempted = true;
  try {
    await upload.putTicketBytes({ http, uploadUrl: pending.ticket.uploadUrl, bytes: pending.bytes, mimeType: pending.mimeType, alive, label: '节点资料' });
    check();
  } catch (error) { check(); pending.putError = error; }
}

// Confirm the original asset after an uncertain PUT; proxy upload tickets can only be consumed once.
async function run(pending, alive) {
  const check = () => { if (!alive()) throw Error('工作身份已变化，请重新选择资料'); };
  check();
  if (pending.rejected) throw Error(pending.rejectionMessage || '资料验收未通过，请重新选择');
  if (!pending.putAttempted) await transfer(pending, alive, check);
  check();
  let accepted;
  try { accepted = await http.post('/franchise/assets/' + pending.ticket.assetId + '/complete', undefined, undefined, TIMEOUT); check(); }
  catch (error) {
    check();
    if (Number(error?.code) === 1071000001 && /尚未上传完成/.test(String(error.msg || error.message || ''))) {
      pending.restartRequired = true;
      if (/^request:fail/i.test(pending.putError?.message || '')) throw Error('文件传输中断，请重新上传');
      throw pending.putError || error;
    }
    throw error;
  }
  if (!accepted || accepted.uploadStatus !== 'ACCEPTED') {
    pending.rejected = accepted?.uploadStatus === 'REJECTED';
    throw Error(pending.rejected ? '资料验收未通过，请重新选择' : '资料正在验收，请稍后重试核对');
  }
  const ext = EXTENSIONS.find(key => MIME_BY_EXT[key] === pending.mimeType);
  const title = pending.slot?.code === 'QUOTATION' ? pending.slot.fallback + '.' + ext : '现场照片';
  return { assetId: String(pending.ticket.assetId), title: String(pending.file.name || title), mimeType: pending.mimeType };
}
module.exports = { run };
