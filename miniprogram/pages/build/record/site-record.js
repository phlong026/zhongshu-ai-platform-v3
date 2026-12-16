const byClient = new WeakMap();
const partialUploads = new WeakMap();
const blankState = { siteSaveState: '', siteCanRetry: false, siteCanSetAside: false };

function files(form) {
  const rows = form.files && form.files.length ? form.files : form.file ? [form.file] : [];
  if (!rows.length || rows.length > 9) throw Error('请选择1至9份现场凭据');
  return rows.map(row => ({ name: row.name || '', path: row.path, size: row.size }));
}

function authorization(http) {
  const post = http.token() ? require('../../../api/auth').currentApiPost() : null;
  return JSON.stringify([http.currentPostId(), http.currentUserId?.(), http.tenantId?.(),
    post?.userId, post?.orgId, post?.tenantId, post?.roleCode, post?.orgType, post?.permissions]);
}

function scope(page, http) {
  const identity = String(http.currentPostId()) + ':' + http.sessionGeneration();
  const nodeId = page.data.node?.id || page.nodeId || '';
  return page.data.view === 'node' && page.id && nodeId && page.__identity === identity
    ? identity + ':' + page.id + ':' + nodeId : '';
}

function writeScope(page, http, node) {
  const current = scope(page, http);
  if (current) return current;
  const identity = String(page.__identity || '');
  return page.data.view === 'node' && page.id && node?.id && page.data.node?.id === node.id
    && identity && identity.split(':')[0] === String(http.currentPostId())
    ? identity + ':' + page.id + ':' + node.id : '';
}

function store(http) {
  if (!byClient.has(http)) byClient.set(http, new Map());
  const entries = byClient.get(http);
  return entries;
}

function findTicket(entries, page, http) {
  const currentAuthorization = authorization(http);
  const nodeId = page.data.node?.id || page.nodeId || '';
  return [...entries.values()].find(ticket => ticket.authorization === currentAuthorization
    && String(ticket.projectId) === String(page.id)
    && (ticket.projectWide || String(ticket.routeNodeId ?? ticket.nodeId) === String(nodeId))
    && (!ticket.page || ticket.page === page));
}

// This marker contains the opaque operation key only. Never store drafts, files, or session tokens.
function receiptSlot(http, projectId, nodeId) {
  const post = http.token() ? require('../../../api/auth').currentApiPost() : null;
  const ids = [http.tenantId?.(), post?.orgId, http.currentUserId?.(), http.currentPostId(), projectId, nodeId];
  return ids.every(id => /^\d+$/.test(String(id || ''))) ? 'eng-site-receipt-v1:' + ids.join(':') : '';
}

function projectReceiptSlot(http, projectId) {
  return receiptSlot(http, projectId, '0');
}

function readReceiptSlot(http, slot) {
  const key = slot && http.readStorage?.(slot);
  return typeof key === 'string' && /^eng-site-[0-9]+-[0-9]+$/.test(key) ? key : '';
}

function clearReceiptSlot(http, ticket) {
  if (ticket.slot && readReceiptSlot(http, ticket.slot) === ticket.key) http.removeStorage?.(ticket.slot);
}

function authoritativeReadback(ticket, records, projectId) {
  if (ticket.recordId == null || String(ticket.recordId) === '' || String(ticket.projectId) !== String(projectId)) return null;
  const row = records.find(item => String(item.id) === String(ticket.recordId));
  const nodeId = String(row?.nodeId ?? row?.node_id ?? '');
  return row && (ticket.anyNode || nodeId === ticket.nodeId) && !row.completion ? row : null;
}

function authoritativeReceiptRow(ticket, projectId) {
  const row = ticket.receiptRow;
  const nodeId = String(row?.nodeId ?? row?.node_id ?? '');
  return row && String(ticket.projectId) === String(projectId)
    && nodeId === String(ticket.nodeId) && !row.completion ? row : null;
}

function enter(page, http) {
  const entries = store(http);
  const staleTicket = page.__siteContext ? entries.get(page.__siteContext) : null;
  if (page.__siteContext && (!staleTicket || staleTicket.authorization !== authorization(http))) {
    if (staleTicket?.page === page) { staleTicket.page = null; staleTicket.permitted = false; }
    const resumed = findTicket(entries, page, http);
    if (resumed) {
      resumed.page = page;
      resumed.permitted = false;
      resumed.pendingRead = true;
      page.__siteContext = resumed.scope;
      return;
    }
    page.initialized = false;
    page.__fileSelectionGeneration = (page.__fileSelectionGeneration || 0) + 1;
    page.setData({ ...blankState, p: null, form: {}, fields: [], actions: [], siteRecords: [], fileNames: {}, busy: false, error: '' });
    page.__siteContext = '';
  }
  const key = page.__siteContext || scope(page, http);
  if (!key || page.__siteContext === key) return;
  const resumed = findTicket(entries, page, http);
  if (resumed) {
    resumed.page = page;
    resumed.permitted = false;
    resumed.pendingRead = true;
    page.__siteContext = resumed.scope;
    return;
  }
  if (page.__siteContext) {
    const earlier = entries.get(page.__siteContext);
    if (earlier?.page === page) { earlier.page = null; earlier.permitted = false; }
    page.initialized = false;
    page.__fileSelectionGeneration = (page.__fileSelectionGeneration || 0) + 1;
    page.setData({ ...blankState, p: null, form: {}, fields: [], actions: [], siteRecords: [], fileNames: {}, busy: false, error: '' });
  }
  page.__siteContext = key;
}

function visible(page, ticket, http) {
  return page && !page.__inactive && !page.__disposed && page.__siteContext === ticket.scope
    && ticket.authorization === authorization(http);
}

function receiptPageVisible(page, ticket, http) {
  return visible(page, ticket, http) && scope(page, http) && String(page.id) === ticket.projectId
    && (ticket.projectWide || String(page.nodeId || page.data.node?.id) === (ticket.routeNodeId ?? ticket.nodeId));
}

function hide(page, http) {
  partialUploads.delete(page);
  const ticket = store(http).get(page.__siteContext || scope(page, http));
  if (ticket?.page === page) { ticket.page = null; ticket.permitted = false; }
  if (!page.__disposed) page.setData({ p: null, actions: [], fields: [], siteCanRetry: false,
    ...(ticket ? { form: {}, fileNames: {} } : {}) });
}

function lockView(data, ticket, refreshReceipt) {
  const checking = ticket.cold && (ticket.state === 'sending' || refreshReceipt);
  data.siteSaveState = checking ? 'checking' : ticket.state;
  data.busy = checking || ticket.state === 'sending';
  data.siteCanRetry = !data.busy && ticket.state === 'unknown' && ticket.permitted;
  data.siteCanSetAside = data.siteCanRetry && ticket.cold && ticket.checkedMissing && ticket.canStartAnother;
  data.fields = [];
  data.actions = [];
}

function reconcile(page, data, detail, http) {
  if (String(detail.id) !== String(page.id)) throw Error('现场原单与当前工程不匹配，请重新进入工程');
  const entries = store(http);
  let ticket = entries.get(page.__siteContext || scope(page, http));
  if (ticket && ticket.authorization !== authorization(http)) ticket = null;
  if (!ticket) {
    ticket = findTicket(entries, page, http);
    if (ticket) {
      ticket.page = page;
      ticket.permitted = false;
      page.__siteContext = ticket.scope;
    }
  }
  if (!ticket && data.own && data.node?.id) {
    const originalNodeSlot = receiptSlot(http, page.id, data.node.id);
    const projectSlot = projectReceiptSlot(http, page.id);
    const projectKey = readReceiptSlot(http, projectSlot);
    const slot = projectKey ? projectSlot : originalNodeSlot;
    const key = projectKey || readReceiptSlot(http, originalNodeSlot);
    const currentScope = scope(page, http);
    if (key && currentScope) {
      ticket = { page, scope: currentScope, authorization: authorization(http), cold: true, slot, key,
        projectId: String(page.id), nodeId: projectKey ? '' : String(data.node.id),
        routeNodeId: String(data.node.id), projectWide: !!projectKey, anyNode: !projectKey && !!data.siteNodeOptional, state: 'unknown',
        error: '上次现场记录还没核对，请先查看原记录' };
      entries.set(currentScope, ticket);
      page.__siteContext = currentScope;
    }
  }
  Object.assign(data, blankState);
  const records = Array.isArray(data.siteRecords) ? data.siteRecords : [];
  if (!ticket || ticket.authorization !== authorization(http)) return;
  ticket.pendingRead = false;
  const authoritativeRow = authoritativeReadback(ticket, records, page.id);
  const confirm = () => {
    clearReceiptSlot(http, ticket);
    entries.delete(ticket.scope);
    page.__siteContext = '';
    Object.assign(data.form, { note: '', file: null, files: [] });
    delete data.fileNames.file;
  };
  if (ticket.state === 'saved') {
    const authoritative = ticket.recordId != null && String(ticket.recordId) !== '' ? String(ticket.recordId) : '';
    const receiptRow = authoritative ? authoritativeReceiptRow(ticket, page.id) : null;
    if (receiptRow && !records.some(row => String(row.id) === authoritative)) {
      let files = [];
      try { files = JSON.parse(receiptRow.fileAssetIds ?? receiptRow.file_asset_ids ?? '[]').map(assetId => ({ assetId })); }
      catch (_) { files = (Array.isArray(receiptRow.fileAssetIds ?? receiptRow.file_asset_ids)
        ? (receiptRow.fileAssetIds ?? receiptRow.file_asset_ids) : []).map(assetId => ({ assetId })); }
      let corrections = [];
      try { corrections = JSON.parse(receiptRow.corrections ?? '[]'); }
      catch (_) { corrections = Array.isArray(receiptRow.corrections) ? receiptRow.corrections : []; }
      data.siteRecords = [...records, {
        id: authoritative, nodeId: ticket.nodeId,
        note: receiptRow.note || '',
        date: String(receiptRow.occurredAt ?? receiptRow.occurred_at ?? '').slice(0, 10),
        completion: false,
        files, corrections,
        canCorrect: data.own && !data.p?.delivery
      }];
    }
    if (receiptRow || authoritativeRow || !authoritative) {
      confirm();
      return;
    }
    ticket.state = 'unknown';
    ticket.error = '现场记录待核对，请使用原记录重试';
    ticket.receiptRefreshed = true;
  }
  if (ticket.state === 'unknown' && (ticket.commandReceiptConfirmed
      || (authoritativeRow && ticket.readbackResolvable && ticket.receiptRefreshed))) {
    confirm();
    return;
  }
  ticket.page = page;
  const hasSiteAction = data.actions.some(action => action.action === 'site');
  ticket.authorized = data.own && hasSiteAction;
  ticket.canStartAnother = ticket.authorized;
  ticket.permitted = ticket.cold ? data.own : ticket.authorized;
  if (ticket.state === 'failed') {
    clearReceiptSlot(http, ticket);
    store(http).delete(ticket.scope);
    if (ticket.permitted) {
      Object.assign(data.form, ticket.draft);
      data.fileNames = { ...data.fileNames, file: ticket.draft.file?.name || '' };
    }
    data.error = ticket.error;
    return;
  }
  const uncertain = ticket.state === 'unknown';
  if (uncertain) {
    const candidate = authoritativeRow;
    if (candidate?.id) {
      const row = { ...candidate, uncertain: true, canCorrect: false };
      const index = records.findIndex(item => String(item.id) === String(candidate.id));
      data.siteRecords = index < 0 ? [...records, row] : records.map((item, position) => position === index ? row : item);
    }
  }
  // A list started before SAVED can miss the exact record even after the receipt has arrived.
  const refreshReceipt = ticket.receiptRefreshGeneration === http.sessionGeneration() && ticket.permitted
    && (ticket.projectWide || String(data.node?.id) === (ticket.routeNodeId ?? ticket.nodeId))
    && receiptPageVisible(page, ticket, http);
  if (refreshReceipt) delete ticket.receiptRefreshGeneration;
  lockView(data, ticket, refreshReceipt);
  if (!refreshReceipt && ticket.state === 'unknown') data.error = ticket.error || '现场回执待核对，请使用原记录重试';
  return refreshReceipt;
}

function readFailed(page, http, error) {
  partialUploads.delete(page);
  const entries = store(http), ticket = entries.get(page.__siteContext || scope(page, http));
  if (!ticket) return;
  ticket.permitted = false;
  page.setData({ ...blankState, busy: false });
}

function begin(page, http, api, form, node, writeScope) {
  const key = writeScope || page.__siteContext || scope(page, http), entries = store(http);
  if (!key || page.__disposed || page.__inactive || entries.has(key) || !page.data.own ||
      !page.data.actions.some(action => action.action === 'site')) return;
  if (!form.date || !String(form.note || '').trim()) return page.fail('请填写记录日期和记录事项');
  try { files(form); } catch (error) { return page.fail(error.message); }
  const routeNodeId = String(node?.id || page.data.node.id);
  const projectWide = page.data.siteNodeOptional && !form.siteNodeId;
  const projectSlot = projectReceiptSlot(http, page.id);
  const currentAuthorization = authorization(http);
  if (readReceiptSlot(http, projectSlot) || [...entries.values()].some(ticket =>
    ticket.projectWide && ticket.authorization === currentAuthorization && ticket.projectId === String(page.id))) {
    return page.fail('有一条项目现场记录尚待核对，请先查看原记录');
  }
  const nodeId = page.data.siteNodeOptional ? String(form.siteNodeId || '') : routeNodeId;
  const draftKey = JSON.stringify([key, http.sessionGeneration(), currentAuthorization, nodeId,
    form.date, form.note, files(form).map(file => file.path), page.__fileSelectionGeneration || 0]);
  const partial = partialUploads.get(page);
  partialUploads.delete(page);
  const ticket = {
    scope: key, projectId: String(page.id), routeNodeId, projectWide,
    nodeId,
    uploaded: partial?.key === draftKey ? [...partial.assetIds] : [],
    slot: projectWide ? projectSlot : receiptSlot(http, page.id, routeNodeId),
    authorization: authorization(http), page, key: 'eng-site-' + Date.now() + '-' + Math.floor(Math.random() * 1e8),
    draft: { date: form.date || '', note: form.note || '', siteNodeId: form.siteNodeId,
      file: form.file ? { ...form.file } : null,
      files: form.files ? form.files.map(row => ({ ...row })) : [] },
    fields: (page.data.fields || []).map(row => ({ ...row })),
    actions: (page.data.actions || []).map(row => ({ ...row })),
    body: null, permitted: true, authorized: true, pendingRead: false, state: 'sending'
  };
  entries.set(key, ticket);
  page.__siteContext = key;
  page.__paymentRead = (page.__paymentRead || 0) + 1;
  page.__fileSelectionGeneration = (page.__fileSelectionGeneration || 0) + 1;
  ticket.uploadDraftKey = JSON.stringify([key, http.sessionGeneration(), currentAuthorization, nodeId,
    form.date, form.note, files(form).map(file => file.path), page.__fileSelectionGeneration]);
  ticket.uploadGeneration = http.sessionGeneration();
  return send(ticket, entries, http, api);
}

function retry(page, http, api) {
  const entries = store(http), ticket = entries.get(page.__siteContext || scope(page, http));
  if (!ticket || ticket.state !== 'unknown' || ticket.page !== page || !ticket.permitted || !visible(page, ticket, http)) return;
  return ticket.cold ? lookupReceipt(ticket, entries, http, api) : send(ticket, entries, http, api);
}

async function lookupReceipt(ticket, entries, http, api) {
  const generation = http.sessionGeneration();
  ticket.state = 'sending';
  ticket.page.setData({ busy: true, siteSaveState: 'checking', siteCanRetry: false, siteCanSetAside: false, error: '' });
  let receipt, failed = false, errorCode;
  try {
    receipt = await api.site.receipt(ticket.projectId, ticket.projectWide || ticket.anyNode ? null : ticket.nodeId, ticket.key);
  } catch (error) {
    failed = true;
    errorCode = Number(error?.code);
  }
  if (entries.get(ticket.scope) !== ticket) return;
  ticket.state = 'unknown';

  // The request owns the ticket even when the page is detached. A new session cannot use its reply.
  const authorized = generation === http.sessionGeneration() && ticket.authorization === authorization(http);
  const saved = authorized && receipt?.state === 'SAVED' && /^\d+$/.test(String(receipt.recordId || ''));
  if (authorized) {
    const unavailable = '原现场记录暂时无法核对，请稍后再试';
    if (failed) {
      // Older server versions have no read-only endpoint; do not call create to probe.
      ticket.checkedMissing = errorCode === 404;
      ticket.error = unavailable;
    } else if (saved) {
      ticket.recordId = String(receipt.recordId);
      ticket.readbackResolvable = true;
      ticket.receiptRefreshed = true;
      ticket.checkedMissing = false;
      ticket.error = '已查到原记录，列表暂未显示，请稍后再核对';
    } else if (receipt?.state === 'NO_RECEIPT') {
      ticket.checkedMissing = true;
      ticket.error = '暂时没查到，不代表没保存。可稍后再核对。';
    } else {
      ticket.error = unavailable;
    }
  }

  const page = ticket.page;
  if (!ticket.permitted || !receiptPageVisible(page, ticket, http)) {
    if (saved) ticket.receiptRefreshGeneration = generation;
    return;
  }
  if (authorized && !failed) return page.refreshOnline(false);
  page.setData({ busy: false, siteSaveState: 'unknown', siteCanRetry: true,
    siteCanSetAside: Boolean(ticket.checkedMissing && ticket.canStartAnother), error: ticket.error });
}

function setAside(page, http) {
  const entries = store(http), ticket = entries.get(page.__siteContext);
  if (!ticket?.cold || ticket.state !== 'unknown' || !ticket.permitted || !ticket.checkedMissing || !ticket.canStartAnother
      || ticket.page !== page || !visible(page, ticket, http)) return;
  wx.showModal({ title: '登记另一条现场记录？',
    content: '上次可能还在保存。若是同一条，请继续核对，不要重新登记。',
    confirmText: '另登一条', cancelText: '继续核对',
    success: result => {
      if (!result.confirm || entries.get(ticket.scope) !== ticket || ticket.page !== page
          || !ticket.permitted || ticket.state !== 'unknown' || !visible(page, ticket, http)) return;
      clearReceiptSlot(http, ticket);
      entries.delete(ticket.scope);
      page.__siteContext = '';
      return page.refreshOnline(false);
    }
  });
}

function canRetry(code) {
  return !Number.isFinite(code) || code <= 0 || (code >= 500 && code < 600) || code === 1099000000;
}

async function send(ticket, entries, http, api) {
  ticket.state = 'sending';
  const initialPage = ticket.page;
  if (initialPage) initialPage.setData({ busy: true, error: '', siteSaveState: 'sending', siteCanRetry: false, fields: [], actions: [] });
  const current = () => entries.get(ticket.scope) === ticket && ticket.authorization === authorization(http);
  try {
    if (!ticket.body) {
      const assetIds = ticket.uploaded;
      const photos = files(ticket.draft);
      // 以原下标记成功项，不假定成功项一定是连续前缀。出错后等待已发出的请求收拢。
      let failure;
      const assertCurrent = () => {
        if (!current() || ticket.uploadGeneration !== http.sessionGeneration()) {
          throw Error('身份已切换，请返回原岗位重新保存');
        }
      };
      // 首张单独确认本次上传可用，再按两路发送；首张未确认时换岗，不启动后续上传。
      // 单张允许 10 MiB。大图或大小未知时单路，避免两张大图平分弱网上行后超时。
      const small = file => Number.isSafeInteger(file?.size) && file.size > 0 && file.size <= 5 * 1024 * 1024;
      for (let i = 0; i < photos.length;) {
        assertCurrent();
        const dual = i > 0 && small(photos[i]) && small(photos[i + 1]);
        const batch = photos.slice(i, i + (dual ? 2 : 1));
        await Promise.all(batch.map(async (file, offset) => {
          const index = i + offset;
          if (assetIds[index] != null) return;
          try {
            const id = await api.uploadVoucher(file.path, 'ENG_SITE_PHOTO');
            assertCurrent();
            if (id == null || id === '') throw Error('现场照片未上传成功，请重试');
            assetIds[index] = id;
          } catch (error) {
            // 明确拒绝优先于网络超时，不复用已失效的上传。
            if (!failure || !canRetry(Number(error?.code ?? error?.data?.code))) {
              failure = error || Error('现场照片未上传成功，请重试');
            }
          }
        }));
        assertCurrent();
        if (failure) throw failure;
        i += batch.length;
      }
      ticket.body = Object.freeze({ nodeId: ticket.nodeId, note: ticket.draft.note, fileAssetIds: assetIds,
        occurredAt: ticket.draft.date || null });
      if (!ticket.permitted || !visible(ticket.page, ticket, http)) { ticket.state = 'unknown'; return; }
    }
    if (ticket.slot && http.writeStorage && readReceiptSlot(http, ticket.slot) !== ticket.key) {
      http.writeStorage(ticket.slot, ticket.key);
    }
    const receipt = await api.site.create(ticket.projectId, ticket.body.nodeId || null, ticket.body.note,
      ticket.body.fileAssetIds, ticket.body.occurredAt, ticket.key);
    const receiptUncertain = receipt?.uncertain === true || receipt?.data?.uncertain === true;
    const receiptRows = Array.isArray(receipt?.records) ? receipt.records
      : receipt?.records?.records ?? receipt?.data?.records?.records;
    const explicitReceiptId = receipt?.createdId ?? receipt?.records?.createdId
      ?? receipt?.data?.createdId ?? receipt?.data?.records?.createdId
      ?? receipt?.id ?? receipt?.recordId ?? receipt?.data?.id ?? receipt?.data?.recordId;
    const structuralRows = Array.isArray(receiptRows) ? receiptRows.filter(row =>
      String(row?.nodeId ?? row?.node_id ?? '') === ticket.body.nodeId
      && String(row?.occurredAt ?? row?.occurred_at ?? '') === String(ticket.body.occurredAt || '')
      && !row?.completion) : [];
    const authorizedRows = Array.isArray(receiptRows) ? receiptRows.filter(row =>
      String(row?.nodeId ?? row?.node_id ?? '') === ticket.body.nodeId && !row?.completion) : [];
    const rowAssets = row => {
      const raw = row?.fileAssetIds ?? row?.file_asset_ids;
      try { return JSON.stringify(JSON.parse(raw ?? '[]')); }
      catch (_) { return JSON.stringify(Array.isArray(raw) ? raw : []); }
    };
    const requestAssets = JSON.stringify(ticket.body.fileAssetIds || []);
    const assetRows = structuralRows.filter(row => rowAssets(row) === requestAssets);
    const receiptRow = explicitReceiptId != null && String(explicitReceiptId) !== ''
      ? (Array.isArray(receiptRows) ? authorizedRows.find(row => String(row.id) === String(explicitReceiptId)) : null)
      : assetRows.length === 1 ? assetRows[0] : null;
    const receiptId = receiptRow?.id ?? (Array.isArray(receiptRows) ? undefined : explicitReceiptId);
    if (receiptId != null && String(receiptId) !== '') ticket.recordId = String(receiptId);
    ticket.receiptRow = receiptRow;
    ticket.readbackResolvable = explicitReceiptId != null && String(explicitReceiptId) !== '' && !Array.isArray(receiptRows);
    if (receiptUncertain) {
      ticket.state = 'unknown';
      ticket.error = '现场回执待核对，请使用原记录重试';
      return;
    }
    ticket.commandReceiptConfirmed = Array.isArray(receiptRows);
    ticket.state = 'saved';
  } catch (error) {
    if (entries.get(ticket.scope) !== ticket) return;
    const code = Number(error?.code ?? error?.data?.code);
    const retryable = canRetry(code);
    if (!ticket.body && retryable && ticket.uploaded?.length && ticket.permitted &&
        ticket.uploadGeneration === http.sessionGeneration() && visible(ticket.page, ticket, http)) {
      partialUploads.set(ticket.page, { key: ticket.uploadDraftKey, assetIds: ticket.uploaded });
    }
    const uncertain = ticket.body && retryable;
    ticket.state = uncertain || (ticket.body && code === 409) ? 'unknown' : 'failed';
    ticket.error = error?.msg || error?.message || '现场记录未保存，请核对';
  } finally {
    const page = ticket.page;
    if (current() && page) {
      if (ticket.state === 'saved') {
        const stillVisible = visible(page, ticket, http) && ticket.permitted;
        const authoritativeReceipt = Boolean(ticket.receiptRow);
        if (stillVisible) {
          await page.refreshOnline(false);
        }
        else if (!authoritativeReceipt && ticket.pendingRead && visible(page, ticket, http)
            && !page.__inactive && !page.__disposed) {
          ticket.state = 'unknown';
          ticket.error = '现场记录待核对，请使用原记录重试';
          ticket.receiptRefreshed = true;
          return;
        }
        else { page.__inactive = false; await page.refreshOnline(true); }
        if (entries.get(ticket.scope) !== ticket) return;
        if (authoritativeReceipt) {
          clearReceiptSlot(http, ticket);
          entries.delete(ticket.scope);
          page.__siteContext = '';
        }
        else {
          ticket.state = 'unknown';
          ticket.error = '现场记录待核对，请使用原记录重试';
          ticket.receiptRefreshed = true;
        }
        return;
      }
      if (ticket.state === 'unknown') {
        ticket.receiptPendingRefresh = true;
        if (visible(page, ticket, http)) await page.refreshOnline(false);
        else { page.__inactive = false; await page.refreshOnline(true); }
        ticket.receiptPendingRefresh = false;
        ticket.receiptRefreshed = true;
      } else {
        if (ticket.state === 'saved' && visible(page, ticket, http)) {
          const records = Array.isArray(page.data.siteRecords) ? page.data.siteRecords : [];
          const authoritative = String(ticket.recordId || '');
          page.setData({ busy: false, siteSaveState: 'saved', siteCanRetry: false,
            siteRecords: authoritative && !records.some(row => String(row.id) === authoritative) ? [...records, {
              id: authoritative, nodeId: ticket.nodeId, note: ticket.body?.note || '',
              date: ticket.body?.occurredAt || '', completion: false,
              files: (ticket.body?.fileAssetIds || []).map(assetId => ({ assetId })), corrections: [],
              canCorrect: page.data.own && !page.data.p?.delivery
            }] : records });
        } else if (visible(page, ticket, http)) await page.refreshOnline(ticket.state === 'saved');
        else if (ticket.state === 'saved') { page.__inactive = false; await page.refreshOnline(true); }
        else page.setData({ busy: false, siteSaveState: ticket.state });
      }
    }
  }
}

module.exports = { scope, writeScope, authorization, enter, reconcile, readFailed, begin, retry, setAside, hide };
