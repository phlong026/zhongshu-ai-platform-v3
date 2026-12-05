const byClient = new WeakMap();
const blankState = { siteSaveState: '', siteCanRetry: false };

function files(form) {
  const rows = form.files && form.files.length ? form.files : form.file ? [form.file] : [];
  if (!rows.length || rows.length > 9) throw Error('请选择1至9份现场凭据');
  return rows.map(row => ({ name: row.name || '', path: row.path }));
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
    && String(ticket.projectId) === String(page.id) && String(ticket.nodeId) === String(nodeId)
    && (!ticket.page || ticket.page === page));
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

function hide(page, http) {
  const ticket = store(http).get(page.__siteContext || scope(page, http));
  if (ticket?.page === page) { ticket.page = null; ticket.permitted = false; }
  if (!page.__disposed) page.setData({ p: null, actions: [], fields: [], siteCanRetry: false,
    ...(ticket ? { form: {}, fileNames: {} } : {}) });
}

function lockView(data, ticket) {
  data.siteSaveState = ticket.state;
  data.siteCanRetry = ticket.state === 'unknown' && ticket.permitted;
  data.busy = ticket.state === 'sending';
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
  Object.assign(data, blankState);
  const records = Array.isArray(data.siteRecords) ? data.siteRecords : [];
  if (!ticket || ticket.authorization !== authorization(http)) return;
  if (ticket.state === 'saved') {
    const authoritative = ticket.recordId != null && String(ticket.recordId) !== '' ? String(ticket.recordId) : '';
    if (authoritative && !records.some(row => String(row.id) === authoritative)) {
      const row = ticket.receiptRow;
      let files = [];
      try { files = JSON.parse(row?.fileAssetIds ?? row?.file_asset_ids ?? '[]').map(assetId => ({ assetId })); }
      catch (_) { files = (Array.isArray(row?.fileAssetIds ?? row?.file_asset_ids)
        ? (row.fileAssetIds ?? row.file_asset_ids) : []).map(assetId => ({ assetId })); }
      let corrections = [];
      try { corrections = JSON.parse(row?.corrections ?? '[]'); }
      catch (_) { corrections = Array.isArray(row?.corrections) ? row.corrections : []; }
      data.siteRecords = [...records, {
        id: authoritative, node_id: ticket.nodeId,
        note: row?.note ?? (ticket.body?.note || ''),
        date: row ? String(row.occurredAt ?? row.occurred_at ?? '').slice(0, 10) : ticket.body?.occurredAt || '',
        completion: row ? !!row.completion : false,
        files, corrections,
        canCorrect: data.own && !data.p?.delivery
      }];
    }
    entries.delete(ticket.scope);
    page.__siteContext = '';
    return;
  }
  if (ticket.state === 'unknown' && ticket.recordId != null && String(ticket.recordId) !== ''
    && ticket.readbackResolvable && ticket.receiptRefreshed && records.some(row => String(row.id) === String(ticket.recordId))) {
    entries.delete(ticket.scope);
    page.__siteContext = '';
    return;
  }
  ticket.page = page;
  const hasSiteAction = data.actions.some(action => action.action === 'site');
  ticket.authorized = data.own && hasSiteAction;
  ticket.permitted = ticket.authorized;
  if (ticket.state === 'failed') {
    store(http).delete(ticket.scope);
    if (ticket.permitted) {
      Object.assign(data.form, ticket.draft);
      data.fileNames = { ...data.fileNames, file: ticket.draft.file?.name || '' };
    }
    data.error = ticket.error;
    return;
  }
  const uncertain = ticket.state === 'unknown';
  const authoritative = (ticket.state === 'saved' || uncertain) && ticket.recordId != null && String(ticket.recordId) !== ''
    ? String(ticket.recordId) : '';
  if (authoritative && !records.some(row => String(row.id) === authoritative)) {
    data.siteRecords = [...records, {
      id: authoritative,
      node_id: ticket.nodeId,
      uncertain,
      note: ticket.body?.note || '',
      date: ticket.body?.occurredAt || '',
      completion: false,
      files: (ticket.body?.fileAssetIds || []).map(assetId => ({ assetId })),
      corrections: [],
      canCorrect: ticket.state === 'saved' && data.own && !data.p?.delivery
    }];
  }
  if (uncertain) {
    let candidate = null;
    if (authoritative) {
      candidate = records.some(row => String(row.id) === authoritative) ? records.find(row => String(row.id) === authoritative) : null;
    }
    if (!candidate && authoritative && ticket.receiptRow) {
      const row = ticket.receiptRow;
      let files = [];
      try { files = JSON.parse(row?.fileAssetIds ?? row?.file_asset_ids ?? '[]').map(assetId => ({ assetId })); }
      catch (_) { files = (Array.isArray(row?.fileAssetIds ?? row?.file_asset_ids)
        ? (row.fileAssetIds ?? row.file_asset_ids) : []).map(assetId => ({ assetId })); }
      let corrections = [];
      try { corrections = JSON.parse(row?.corrections ?? '[]'); }
      catch (_) { corrections = Array.isArray(row?.corrections) ? row.corrections : []; }
      candidate = { id: authoritative, node_id: ticket.nodeId, note: row?.note || '',
        date: String(row?.occurredAt ?? row?.occurred_at ?? '').slice(0, 10), completion: !!row?.completion,
        files, corrections };
    }
    if (candidate && !candidate.id) candidate = null;
    if (candidate) {
      const row = { ...candidate, uncertain: true, canCorrect: false };
      const index = records.findIndex(item => String(item.id) === String(candidate.id));
      data.siteRecords = index < 0 ? [...records, row] : records.map((item, position) => position === index ? row : item);
    }
  }
  lockView(data, ticket);
  if (ticket.state === 'unknown') data.error = ticket.error || '现场回执待核对，请使用原记录重试';
}

function readFailed(page, http, error) {
  const entries = store(http), ticket = entries.get(page.__siteContext || scope(page, http));
  if (!ticket) return;
  ticket.permitted = false;
  page.setData({ ...blankState, busy: false });
}

function begin(page, http, api, form, node, writeScope) {
  const key = writeScope || page.__siteContext || scope(page, http), entries = store(http);
  if (!key || page.__disposed || page.__inactive || entries.has(key) || !page.data.own ||
      !page.data.actions.some(action => action.action === 'site')) return;
  try { files(form); } catch (error) { return page.fail(error.message); }
  const ticket = {
    scope: key, projectId: String(page.id), nodeId: String(node?.id || page.data.node.id),
    authorization: authorization(http), page, key: 'eng-site-' + Date.now() + '-' + Math.floor(Math.random() * 1e8),
    draft: { date: form.date || '', note: form.note || '', file: form.file ? { ...form.file } : null,
      files: form.files ? form.files.map(row => ({ ...row })) : [] },
    fields: (page.data.fields || []).map(row => ({ ...row })),
    actions: (page.data.actions || []).map(row => ({ ...row })),
    body: null, permitted: true, authorized: true, state: 'sending'
  };
  entries.set(key, ticket);
  page.__siteContext = key;
  page.__paymentRead = (page.__paymentRead || 0) + 1;
  page.__fileSelectionGeneration = (page.__fileSelectionGeneration || 0) + 1;
  return send(ticket, entries, http, api);
}

function retry(page, http, api) {
  const entries = store(http), ticket = entries.get(page.__siteContext || scope(page, http));
  if (!ticket || ticket.state !== 'unknown' || ticket.page !== page || !ticket.permitted || !visible(page, ticket, http)) return;
  return send(ticket, entries, http, api);
}

async function send(ticket, entries, http, api) {
  ticket.state = 'sending';
  const initialPage = ticket.page;
  if (initialPage) initialPage.setData({ busy: true, error: '', siteSaveState: 'sending', siteCanRetry: false, fields: [], actions: [] });
  const current = () => entries.get(ticket.scope) === ticket && ticket.authorization === authorization(http);
  try {
    if (!ticket.body) {
      const assetIds = [];
      for (const file of files(ticket.draft)) assetIds.push(await api.uploadVoucher(file.path, 'ENG_SITE_PHOTO'));
      if (!current()) return;
      ticket.body = Object.freeze({ nodeId: ticket.nodeId, note: ticket.draft.note, fileAssetIds: assetIds,
        occurredAt: ticket.draft.date || null });
      if (!ticket.permitted || !visible(ticket.page, ticket, http)) { ticket.state = 'unknown'; return; }
    }
    const receipt = await api.site.create(ticket.projectId, ticket.body.nodeId, ticket.body.note,
      ticket.body.fileAssetIds, ticket.body.occurredAt, ticket.key);
    const receiptUncertain = receipt?.uncertain === true || receipt?.data?.uncertain === true;
    const receiptRows = Array.isArray(receipt?.records) ? receipt.records
      : receipt?.records?.records ?? receipt?.data?.records?.records;
    const explicitReceiptId = receipt?.createdId ?? receipt?.data?.createdId
      ?? receipt?.id ?? receipt?.recordId ?? receipt?.data?.id ?? receipt?.data?.recordId;
    const structuralRows = Array.isArray(receiptRows) ? receiptRows.filter(row =>
      String(row?.nodeId ?? row?.node_id ?? '') === ticket.body.nodeId
      && String(row?.occurredAt ?? row?.occurred_at ?? '') === String(ticket.body.occurredAt || '')
      && !row?.completion) : [];
    const rowAssets = row => {
      const raw = row?.fileAssetIds ?? row?.file_asset_ids;
      try { return JSON.stringify(JSON.parse(raw ?? '[]')); }
      catch (_) { return JSON.stringify(Array.isArray(raw) ? raw : []); }
    };
    const requestAssets = JSON.stringify(ticket.body.fileAssetIds || []);
    const assetRows = structuralRows.filter(row => rowAssets(row) === requestAssets);
    const receiptRow = explicitReceiptId != null && String(explicitReceiptId) !== ''
      ? (Array.isArray(receiptRows) ? structuralRows.find(row => String(row.id) === String(explicitReceiptId)) : null)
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
    ticket.state = 'saved';
  } catch (error) {
    if (!current()) return;
    const code = Number(error?.code ?? error?.data?.code);
    const uncertain = ticket.body && (!Number.isFinite(code) || code < 0 || code === 0
      || (code >= 500 && code < 600) || code === 1099000000);
    ticket.state = uncertain || code === 409 ? 'unknown' : 'failed';
    ticket.error = error?.msg || error?.message || '现场记录未保存，请核对';
  } finally {
    const page = ticket.page;
    if (current() && page) {
      if (ticket.state === 'saved') {
        const stillVisible = visible(page, ticket, http) && ticket.permitted;
        if (stillVisible) {
          await page.refreshOnline(false);
        }
        else { page.__inactive = false; await page.refreshOnline(true); }
        if (entries.get(ticket.scope) === ticket) {
          entries.delete(ticket.scope);
          page.__siteContext = '';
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
              id: authoritative, node_id: ticket.nodeId, note: ticket.body?.note || '',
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

module.exports = { scope, writeScope, authorization, enter, reconcile, readFailed, begin, retry, hide };
