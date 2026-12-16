// One pending paid request per action and authenticated operator. A draft is not a receipt.
const PREFIX = 'zs-content-attempt-v1:';
const cannotRead = '原任务记录无法核对，请到任务中心查看，勿重复提交';
const cannotSave = '未能保存任务记录，请释放本机存储后重试，勿重复提交';
const id = value => value == null || typeof value === 'number' && !Number.isSafeInteger(value) ? '' : String(value);
function taskId(value) {
  const text = id(value);
  return /^[1-9]\d{0,18}$/.test(text) ? text : '';
}
function owner(http, post) {
  const tenant = id(http.tenantId()), user = id(http.currentUserId()), postId = id(http.currentPostId());
  if (!http.token() || !tenant || !user || !postId || postId !== id(post?.postId) || !id(post?.orgId)
      || (post.userId != null && id(post.userId) !== user) || (post.tenantId != null && id(post.tenantId) !== tenant)) {
    throw Error('工作身份未确认，请重新进入创作页面');
  }
  return JSON.stringify([tenant, id(post.orgId), user, postId]);
}
function open(wx, http, getPost, action) {
  const identity = owner(http, getPost()), slot = PREFIX + action + ':' + encodeURIComponent(identity);
  function current() {
    try { return owner(http, getPost()) === identity; } catch (_) { return false; }
  }
  function read() {
    if (!current()) throw Error('工作身份已变化，请重新进入创作页面');
    let saved;
    try { saved = wx.getStorageSync(slot); } catch (_) { throw Error(cannotRead); }
    if (saved == null || saved === '') return null;
    if (saved.version !== 1 || saved.identity !== identity || saved.action !== action
        || typeof saved.key !== 'string' || !saved.key.startsWith(action+'-') || saved.key.length > 80
        || !saved.payload || typeof saved.payload !== 'object' || Array.isArray(saved.payload)
        || typeof saved.payload[action==='video'?'description':'sourceText'] !== 'string'
        || (saved.taskId != null && saved.taskId !== taskId(saved.taskId))) throw Error(cannotRead);
    return saved;
  }
  function store(value) {
    if (!current()) throw Error('工作身份已变化，请重新进入创作页面');
    try {
      wx.setStorageSync(slot, value);
      if (JSON.stringify(read()) !== JSON.stringify(value)) throw Error(cannotSave);
    } catch (_) { throw Error(cannotSave); }
    return value;
  }
  function start(payload, context) {
    if (read()) throw Error('已有待确认的创作请求，请先核对原任务');
    const key = action + '-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    return store({ version:1, identity, action, key, payload, ...(context ? {context} : {}) });
  }
  function match(attempt) {
    const saved = read();
    return saved && saved.key === attempt.key ? saved : null;
  }
  function remember(attempt, value) {
    const saved = match(attempt), receipt = taskId(value);
    if (!receipt || (saved?.taskId && saved.taskId !== receipt)) throw Error(cannotRead);
    return !saved || saved.taskId ? saved : store({...saved,taskId:receipt});
  }
  function forget(attempt) {
    if (!match(attempt)) return;
    try {
      wx.removeStorageSync(slot);
      if (match(attempt)) throw Error(cannotSave);
    } catch (_) { throw Error(cannotSave); }
  }
  return { identity, current, read, start, match, remember, forget };
}
function confirm(wx, description) {
  const original=String(description||''),preview=original.slice(0,120)+(original.length>120?'…':'');
  return new Promise(resolve=>wx.showModal({
    title:'按原内容重试',
    content:'如果原任务已创建，本次只恢复原任务；如果上次未提交成功，本次会按原内容创建任务并按当前规则计费。当前修改不参与本次重试。\n\n原文案：'+preview,
    confirmText:'确认重试',success:res=>resolve(res.confirm),fail:()=>resolve(false)
  }));
}
// Only a documented input rejection on the initial POST is conclusive. Later errors can mask an accepted request.
function rejected(error) {
  return !error?.silent && !(Number(error?.statusCode)>=500) && ['400','1114000001'].includes(String(error?.code));
}
module.exports={ open, confirm, taskId, rejected };
