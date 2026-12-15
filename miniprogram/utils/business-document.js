const MIME_BY_EXT = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  dwg: 'image/vnd.dwg',
  dxf: 'image/vnd.dxf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
const EXTENSIONS = Object.keys(MIME_BY_EXT);

function openFile(wx, {filePath, title, contentType, alive, failed}) {
  if (!alive()) return;
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const name = String(title || '附件').trim();
  const ext = EXTENSIONS.find(key => MIME_BY_EXT[key] === mime)
    || EXTENSIONS.find(key => name.toLowerCase().endsWith('.' + key));
  const fail = error => {
    if (alive() && !String(error?.errMsg || '').toLowerCase().includes('cancel')) failed('附件未能打开，请重试');
  };
  // CAD 的标准 MIME 也以 image/ 开头，但微信图片预览无法读取图纸。
  if (ext === 'dwg' || ext === 'dxf') {
    const platform = wx.getDeviceInfo?.().platform || wx.getSystemInfoSync?.().platform;
    const save = ['windows','mac'].includes(platform) && typeof wx.saveFileToDisk === 'function';
    if (!save && typeof wx.shareFileMessage !== 'function') return failed('当前微信无法转发图纸，请在电脑微信中保存原件');
    const fileName = name.toLowerCase().endsWith('.' + ext) ? name : name + '.' + ext;
    return wx.showModal({
      title: '微信无法直接预览 CAD 图纸',
      content: save ? '请将文件保存为「' + fileName + '」，再用 CAD 软件打开。'
        : '可将「' + fileName + '」转发给文件传输助手，再用 CAD 软件打开。',
      confirmText: save ? '保存文件' : '转发文件',
      success: result => {
        if (!result.confirm || !alive()) return;
        if (save) wx.saveFileToDisk({filePath, fail});
        else wx.shareFileMessage({filePath, fileName, fail});
      },
      fail
    });
  }
  if (['jpg','jpeg','png'].includes(ext)) return wx.previewImage({urls:[filePath], fail});
  return wx.openDocument({filePath, ...(ext ? {fileType:ext} : {}), showMenu:true, fail});
}

module.exports = { EXTENSIONS, MIME_BY_EXT, openFile };
