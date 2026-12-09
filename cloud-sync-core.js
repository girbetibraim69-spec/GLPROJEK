// Pure data transformation, validation, and diff helpers for GLPROJECT Firebase Cloud Sync.
// Kept framework-free so every rule constraint and sync transformation can be unit-tested.

export const BOOTSTRAPPED_ADMIN_EMAIL = 'girbetibraim69@gmail.com';
export const WORKSPACE_SYNC_KEY = 'glproject_ws_74d262d9_sync_v1';

export const PRIVATE_SETTING_KEYS = new Set([
  'bankInfo',
  'bankAccounts',
  'signerName',
  'signerRole',
  'signatureData',
  'signatureThreshold',
  'showSignatureOnInvoice',
  'defaultUsePpn',
  'defaultPpnRate',
  'defaultUsePph',
  'defaultPphRate',
  'terbilangFontSize',
  'terbilangFontBold',
  'terbilangFontItalic',
  'barcodeDefaultEnabled',
  'barcodeSize',
  'barcodePosition',
  'barcodeImage',
  'invoicePaperSize',
  'invoiceLogoData',
  'showInvoiceLogo',
  'invoiceLogoSize',
  'deliverablesPerPage',
  'projectDriveLinks',
  'incomeCategories',
  'expenseCategories',
  'eventStatuses',
  'sidebarMenus',
  'invoiceTableConfig',
]);

// Settings stored in dedicated per-item collections rather than the main settings doc.
export const COLLECTION_SETTING_KEYS = new Set([
  'publicPortfolio',
  'clientDeliverables',
]);

export function clampString(value, maxLen, fallback = '') {
  const str = typeof value === 'string' ? value : (value == null ? fallback : String(value));
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen);
}

export function sanitizeDocId(rawId, fallbackPrefix = 'item', index = 0) {
  const raw = rawId == null ? '' : String(rawId).trim();
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '');
  const base = cleaned.length > 0 ? cleaned : `${fallbackPrefix}_${index}`;
  return base.slice(0, 128);
}

export function stripUndefinedDeep(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : stripUndefinedDeep(item)));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return 0;
  return value;
}

export function estimateByteSize(obj) {
  try {
    const str = JSON.stringify(obj);
    return new TextEncoder().encode(str).length;
  } catch {
    return 0;
  }
}

export function trimOversizedMediaInMap(mapObj, maxBytes = 800000) {
  const clone = stripUndefinedDeep(mapObj || {});
  const strippedKeys = [];
  if (estimateByteSize(clone) <= maxBytes) {
    return { value: clone, strippedKeys };
  }

  const heavyCandidates = [
    'docPricelistPdfs',
    'docPricelistPdfData',
    'aiPdfData',
    'docPricelistImages',
    'aiPricelistImages',
    'pubBgImage',
    'signatureData',
    'barcodeImage',
    'invoiceLogoData',
    'logoData',
  ];

  for (const key of heavyCandidates) {
    if (estimateByteSize(clone) <= maxBytes) break;
    if (key in clone && clone[key]) {
      if (Array.isArray(clone[key]) && clone[key].length > 0) {
        clone[key] = [];
        strippedKeys.push(key);
      } else if (typeof clone[key] === 'string' && clone[key].length > 2000) {
        clone[key] = '';
        strippedKeys.push(key);
      }
    }
  }

  return { value: clone, strippedKeys };
}

export function splitStateForCloud(appState, actorId = 'workspace_admin', clientUpdatedAt = Date.now()) {
  const safeUid = sanitizeDocId(actorId, 'admin', 0);
  const settings = (appState && appState.settings) ? appState.settings : {};
  const publicSettingsRaw = {};
  const privateSettingsRaw = {};

  for (const [key, val] of Object.entries(settings)) {
    if (COLLECTION_SETTING_KEYS.has(key)) continue;
    if (PRIVATE_SETTING_KEYS.has(key)) {
      privateSettingsRaw[key] = val;
    } else {
      publicSettingsRaw[key] = val;
    }
  }

  const trimmedPublic = trimOversizedMediaInMap(publicSettingsRaw, 780000);
  const trimmedPrivate = trimOversizedMediaInMap(privateSettingsRaw, 780000);

  const brandName = clampString(settings.brandName || 'GLPROJECT', 120, 'GLPROJECT') || 'GLPROJECT';
  const brandTagline = clampString(settings.brandTagline ?? '', 200);
  const officeAddress = clampString(settings.officeAddress ?? '', 300);
  const theme = settings.theme === 'dark' ? 'dark' : 'light';
  const uiTheme = clampString(settings.uiTheme || 'standard', 64, 'standard') || 'standard';

  const invoicesArr = Array.isArray(appState?.invoices) ? appState.invoices : [];
  const transactionsArr = Array.isArray(appState?.transactions) ? appState.transactions : [];
  const eventsArr = Array.isArray(appState?.events) ? appState.events : [];
  const membersArr = Array.isArray(appState?.members) ? appState.members : [];
  const usersArr = Array.isArray(appState?.users) ? appState.users.slice(0, 50) : [];
  const portfolioArr = Array.isArray(settings.publicPortfolio) ? settings.publicPortfolio : [];
  const deliverablesArr = Array.isArray(settings.clientDeliverables) ? settings.clientDeliverables : [];

  const publicWorkspace = {
    visibility: 'public',
    brandName,
    brandTagline,
    officeAddress,
    theme,
    uiTheme,
    publicSettings: trimmedPublic.value,
    statsInvoiceCount: Math.max(0, Math.min(1000000, invoicesArr.length)),
    clientUpdatedAt: Number(clientUpdatedAt) || Date.now(),
    updatedByUid: safeUid,
    syncKey: WORKSPACE_SYNC_KEY,
  };

  const privateWorkspace = {
    workspaceId: 'main',
    privateSettings: trimmedPrivate.value,
    workspaceUsers: stripUndefinedDeep(usersArr),
    clientUpdatedAt: Number(clientUpdatedAt) || Date.now(),
    updatedByUid: safeUid,
    syncKey: WORKSPACE_SYNC_KEY,
  };

  const publicEvents = {};
  const privateEvents = {};
  eventsArr.forEach((ev, idx) => {
    if (!ev || typeof ev !== 'object') return;
    const docId = sanitizeDocId(ev.id, 'ev', idx);
    const title = clampString(ev.title || ev.name || 'Event Terjadwal', 200, 'Event Terjadwal') || 'Event Terjadwal';
    publicEvents[docId] = {
      visibility: 'public',
      title,
      date: clampString(ev.date ?? '', 40),
      time: clampString(ev.time ?? '', 40),
      location: clampString(ev.location ?? '', 200),
      pic: clampString(ev.pic ?? '', 120),
      status: clampString(ev.status ?? '', 80),
      updatedByUid: safeUid,
      syncKey: WORKSPACE_SYNC_KEY,
    };
    privateEvents[docId] = {
      workspaceId: 'main',
      recordType: 'event',
      orderIndex: idx,
      payload: stripUndefinedDeep({ ...ev, id: ev.id || docId }),
      updatedByUid: safeUid,
      syncKey: WORKSPACE_SYNC_KEY,
    };
  });

  const publicPortfolio = {};
  portfolioArr.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const docId = sanitizeDocId(item.id, 'port', idx);
    const rawImg = typeof item.imageData === 'string' ? item.imageData : '';
    const imageData = rawImg.length <= 750000 ? rawImg : '';
    publicPortfolio[docId] = {
      visibility: 'public',
      orderIndex: idx,
      title: clampString(item.title ?? '', 200),
      category: clampString(item.category ?? '', 100),
      caption: clampString(item.caption ?? item.desc ?? '', 600),
      imageData,
      updatedByUid: safeUid,
      syncKey: WORKSPACE_SYNC_KEY,
    };
  });

  const publicDeliverables = {};
  deliverablesArr.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const docId = sanitizeDocId(item.id, 'deliv', idx);
    const trimmedItem = trimOversizedMediaInMap(item, 750000).value;
    publicDeliverables[docId] = {
      visibility: 'public',
      orderIndex: idx,
      itemData: { ...trimmedItem, id: item.id || docId },
      updatedByUid: safeUid,
      syncKey: WORKSPACE_SYNC_KEY,
    };
  });

  const transactions = {};
  transactionsArr.forEach((tx, idx) => {
    if (!tx || typeof tx !== 'object') return;
    const docId = sanitizeDocId(tx.id, 'tx', idx);
    transactions[docId] = {
      workspaceId: 'main',
      recordType: 'transaction',
      orderIndex: idx,
      payload: stripUndefinedDeep({ ...tx, id: tx.id || docId }),
      updatedByUid: safeUid,
      syncKey: WORKSPACE_SYNC_KEY,
    };
  });

  const invoices = {};
  invoicesArr.forEach((inv, idx) => {
    if (!inv || typeof inv !== 'object') return;
    const docId = sanitizeDocId(inv.id, 'inv', idx);
    invoices[docId] = {
      workspaceId: 'main',
      recordType: 'invoice',
      orderIndex: idx,
      payload: stripUndefinedDeep({ ...inv, id: inv.id || docId }),
      updatedByUid: safeUid,
      syncKey: WORKSPACE_SYNC_KEY,
    };
  });

  const members = {};
  membersArr.forEach((mem, idx) => {
    if (!mem || typeof mem !== 'object') return;
    const docId = sanitizeDocId(mem.id, 'mem', idx);
    members[docId] = {
      workspaceId: 'main',
      recordType: 'member',
      orderIndex: idx,
      payload: stripUndefinedDeep({ ...mem, id: mem.id || docId }),
      updatedByUid: safeUid,
      syncKey: WORKSPACE_SYNC_KEY,
    };
  });

  return {
    publicWorkspace,
    privateWorkspace,
    publicEvents,
    publicPortfolio,
    publicDeliverables,
    transactions,
    invoices,
    events: privateEvents,
    members,
    strippedKeys: [...trimmedPublic.strippedKeys, ...trimmedPrivate.strippedKeys],
  };
}

export function fingerprintDoc(docData) {
  return JSON.stringify(docData);
}

export function fingerprintsEqual(mapA, mapB) {
  const keysA = Object.keys(mapA || {});
  const keysB = Object.keys(mapB || {});
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (mapA[k] !== mapB[k]) return false;
  }
  return true;
}

export function diffCollectionDocs(prevFingerprints, nextDocsMap) {
  const prev = prevFingerprints || {};
  const next = nextDocsMap || {};
  const toWrite = [];
  const toDelete = [];
  const nextFingerprints = {};

  for (const [docId, docData] of Object.entries(next)) {
    const fp = fingerprintDoc(docData);
    nextFingerprints[docId] = fp;
    if (prev[docId] !== fp) {
      toWrite.push({ id: docId, data: docData, isUpdate: Object.prototype.hasOwnProperty.call(prev, docId) });
    }
  }

  for (const prevId of Object.keys(prev)) {
    if (!Object.prototype.hasOwnProperty.call(next, prevId)) {
      toDelete.push(prevId);
    }
  }

  return { toWrite, toDelete, nextFingerprints };
}

export function reconstructStateFromCloud({
  currentAppState,
  publicWorkspace,
  privateWorkspace,
  publicEventsMap,
  publicPortfolioMap,
  publicDeliverablesMap,
  transactionsMap,
  invoicesMap,
  eventsMap,
  membersMap,
  includePrivate = true,
}) {
  const base = currentAppState || { settings: {}, users: [], members: [], transactions: [], invoices: [], events: [] };
  const mergedSettings = { ...(base.settings || {}) };

  if (publicWorkspace && typeof publicWorkspace === 'object') {
    if (publicWorkspace.publicSettings && typeof publicWorkspace.publicSettings === 'object') {
      // Clear stale local public settings before applying authoritative Admin cloud settings
      // so theme resets, custom color removals, and background removals mirror identically on every device.
      for (const existingKey of Object.keys(mergedSettings)) {
        if (!PRIVATE_SETTING_KEYS.has(existingKey) && !COLLECTION_SETTING_KEYS.has(existingKey)) {
          delete mergedSettings[existingKey];
        }
      }
      Object.assign(mergedSettings, publicWorkspace.publicSettings);
    }
    if (publicWorkspace.brandName) mergedSettings.brandName = publicWorkspace.brandName;
    if (typeof publicWorkspace.brandTagline === 'string') mergedSettings.brandTagline = publicWorkspace.brandTagline;
    if (typeof publicWorkspace.officeAddress === 'string') mergedSettings.officeAddress = publicWorkspace.officeAddress;
    if (publicWorkspace.theme === 'dark' || publicWorkspace.theme === 'light') mergedSettings.theme = publicWorkspace.theme;
    if (publicWorkspace.uiTheme) mergedSettings.uiTheme = publicWorkspace.uiTheme;
  }

  if (publicPortfolioMap) {
    mergedSettings.publicPortfolio = Object.entries(publicPortfolioMap)
      .filter(([, doc]) => doc && doc.visibility === 'public')
      .map(([id, doc]) => ({
        id,
        title: doc.title || '',
        category: doc.category || '',
        caption: doc.caption || '',
        desc: doc.caption || '',
        imageData: doc.imageData || '',
        _order: Number(doc.orderIndex) || 0,
      }))
      .sort((a, b) => a._order - b._order)
      .map(({ _order, ...rest }) => rest);
  }

  if (publicDeliverablesMap) {
    mergedSettings.clientDeliverables = Object.entries(publicDeliverablesMap)
      .filter(([, doc]) => doc && doc.visibility === 'public')
      .map(([id, doc]) => ({
        ...(doc.itemData || {}),
        id: (doc.itemData && doc.itemData.id) || id,
        _order: Number(doc.orderIndex) || 0,
      }))
      .sort((a, b) => a._order - b._order)
      .map(({ _order, ...rest }) => rest);
  }

  let users = Array.isArray(base.users) ? base.users : [];
  let members = Array.isArray(base.members) ? base.members : [];
  let transactions = Array.isArray(base.transactions) ? base.transactions : [];
  let invoices = Array.isArray(base.invoices) ? base.invoices : [];
  let events = Array.isArray(base.events) ? base.events : [];

  if (includePrivate) {
    if (privateWorkspace && typeof privateWorkspace === 'object') {
      if (privateWorkspace.privateSettings && typeof privateWorkspace.privateSettings === 'object') {
        Object.assign(mergedSettings, privateWorkspace.privateSettings);
      }
      if (Array.isArray(privateWorkspace.workspaceUsers) && privateWorkspace.workspaceUsers.length > 0) {
        users = privateWorkspace.workspaceUsers;
      }
    }

    if (transactionsMap) {
      transactions = Object.entries(transactionsMap)
        .map(([id, doc]) => ({ ...(doc.payload || {}), id: (doc.payload && doc.payload.id) || id, _order: Number(doc.orderIndex) || 0 }))
        .sort((a, b) => a._order - b._order)
        .map(({ _order, ...rest }) => rest);
    }

    if (invoicesMap) {
      invoices = Object.entries(invoicesMap)
        .map(([id, doc]) => ({ ...(doc.payload || {}), id: (doc.payload && doc.payload.id) || id, _order: Number(doc.orderIndex) || 0 }))
        .sort((a, b) => a._order - b._order)
        .map(({ _order, ...rest }) => rest);
    }

    if (eventsMap) {
      events = Object.entries(eventsMap)
        .map(([id, doc]) => {
          const p = doc.payload || {};
          const eventName = p.name || p.title || '';
          return {
            ...p,
            id: p.id || id,
            name: eventName,
            title: p.title || eventName,
            date: p.date || '',
            time: p.time || '',
            location: p.location || '',
            pic: p.pic || '',
            status: p.status || '',
            _order: Number(doc.orderIndex) || 0,
          };
        })
        .sort((a, b) => a._order - b._order)
        .map(({ _order, ...rest }) => rest);
    } else if (publicEventsMap) {
      events = Object.entries(publicEventsMap)
        .filter(([, doc]) => doc && doc.visibility === 'public')
        .map(([id, doc]) => ({
          id,
          name: doc.title || '',
          title: doc.title || '',
          date: doc.date || '',
          time: doc.time || '',
          location: doc.location || '',
          pic: doc.pic || '',
          status: doc.status || '',
        }));
    }
    if (membersMap) {
      members = Object.entries(membersMap)
        .map(([id, doc]) => ({ ...(doc.payload || {}), id: (doc.payload && doc.payload.id) || id, _order: Number(doc.orderIndex) || 0 }))
        .sort((a, b) => a._order - b._order)
        .map(({ _order, ...rest }) => rest);
    }
  } else if (publicEventsMap) {
    events = Object.entries(publicEventsMap)
      .filter(([, doc]) => doc && doc.visibility === 'public')
      .map(([id, doc]) => ({
        id,
        name: doc.title || '',
        title: doc.title || '',
        date: doc.date || '',
        time: doc.time || '',
        location: doc.location || '',
        pic: doc.pic || '',
        status: doc.status || '',
      }));
  }

  return {
    settings: mergedSettings,
    users,
    members,
    transactions,
    invoices,
    events,
  };
}
