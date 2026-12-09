import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  WORKSPACE_SYNC_KEY,
  sanitizeDocId,
  stripUndefinedDeep,
  splitStateForCloud,
  diffCollectionDocs,
  fingerprintsEqual,
  reconstructStateFromCloud,
  fingerprintDoc,
} from '/cloud-sync-core.js';

// Canonical OperationType & FirestoreErrorInfo error handler
export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

let app = null;
let auth = null;
let db = null;
let googleProvider = null;

function handleFirestoreError(error, operationType, path) {
  const user = auth ? auth.currentUser : null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid ?? null,
      email: user?.email ?? null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId ?? null,
      providerInfo:
        user?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  if (!db) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

const state = {
  initialized: false,
  initialPullDone: false,
  authReady: false,
  googleUser: null,
  isGoogleAdmin: false,
  workspaceUser: null,
  publicDocExists: false,
  privateDocExists: false,
  isPushing: false,
  pendingPush: false,
  pushTimer: null,
  lastPublicFp: null,
  lastPrivateFp: null,
  fingerprints: {
    public_events: {},
    public_portfolio: {},
    public_deliverables: {},
    transactions: {},
    invoices: {},
    events: {},
    members: {},
  },
  remoteCache: {
    publicWorkspace: null,
    privateWorkspace: null,
    publicEventsMap: null,
    publicPortfolioMap: null,
    publicDeliverablesMap: null,
    transactionsMap: null,
    invoicesMap: null,
    eventsMap: null,
    membersMap: null,
  },
  unsubs: [],
  callbacks: {
    getAppState: () => window.appState,
    getWorkspaceUser: () => null,
    applyRemoteState: () => {},
    onStatusChange: () => {},
    onToast: () => {},
  },
};

function canAutoSave() {
  return Boolean(state.initialized && (state.workspaceUser || state.isGoogleAdmin));
}

function getActiveActorId() {
  if (state.googleUser && state.googleUser.uid) return state.googleUser.uid;
  if (state.workspaceUser && state.workspaceUser.id) return state.workspaceUser.id;
  return 'workspace_admin';
}

function notifyStatus(mode, text) {
  try {
    state.callbacks.onStatusChange(mode, text);
  } catch (e) {
    console.warn('Status callback warning:', e);
  }
}

function renderCloudAuthWidgets() {
  const gUser = state.googleUser;
  const wsUser = state.workspaceUser;

  const sidebarAccountEl = document.getElementById('cloud-auth-account-info');
  const sidebarConnectBtn = document.getElementById('cloud-google-connect-btn');
  const sidebarDisconnectBtn = document.getElementById('cloud-google-disconnect-btn');

  if (sidebarAccountEl && sidebarConnectBtn && sidebarDisconnectBtn) {
    if (gUser && state.isGoogleAdmin) {
      sidebarAccountEl.textContent = `Google: ${gUser.email || gUser.displayName}`;
      sidebarAccountEl.className = 'sidebar-label text-[10px] text-emerald-600 dark:text-emerald-400 truncate block';
      sidebarConnectBtn.classList.add('hidden');
      sidebarDisconnectBtn.classList.remove('hidden');
    } else if (wsUser) {
      sidebarAccountEl.textContent = `Autosave aktif (${wsUser.name || 'Admin'})`;
      sidebarAccountEl.className = 'sidebar-label text-[10px] text-emerald-600 dark:text-emerald-400 truncate block';
      sidebarConnectBtn.classList.remove('hidden');
      sidebarDisconnectBtn.classList.add('hidden');
    } else {
      sidebarAccountEl.textContent = 'Autosave cloud aktif saat login Admin';
      sidebarAccountEl.className = 'sidebar-label text-[10px] text-slate-500 dark:text-slate-400 truncate block';
      sidebarConnectBtn.classList.remove('hidden');
      sidebarDisconnectBtn.classList.add('hidden');
    }
  }

  // Public login modal intentionally displays no cloud sync notice.
}

function applyCachedRemoteToApp(remoteTsOverride = 0) {
  const current = state.callbacks.getAppState();
  const reconstructed = reconstructStateFromCloud({
    currentAppState: current,
    publicWorkspace: state.remoteCache.publicWorkspace,
    privateWorkspace: state.remoteCache.privateWorkspace,
    publicEventsMap: state.remoteCache.publicEventsMap,
    publicPortfolioMap: state.remoteCache.publicPortfolioMap,
    publicDeliverablesMap: state.remoteCache.publicDeliverablesMap,
    transactionsMap: state.remoteCache.transactionsMap,
    invoicesMap: state.remoteCache.invoicesMap,
    eventsMap: state.remoteCache.eventsMap,
    membersMap: state.remoteCache.membersMap,
    includePrivate: true,
  });

  const ts =
    remoteTsOverride ||
    Math.max(
      Number(state.remoteCache.publicWorkspace?.clientUpdatedAt) || 0,
      Number(state.remoteCache.privateWorkspace?.clientUpdatedAt) || 0,
      Date.now()
    );

  state.callbacks.applyRemoteState(reconstructed, ts, state.remoteCache.publicWorkspace?.statsInvoiceCount);
}

function unsubscribeAll() {
  while (state.unsubs.length > 0) {
    const fn = state.unsubs.pop();
    try {
      if (typeof fn === 'function') fn();
    } catch {}
  }
}

function stripTimestamps(data) {
  if (!data || typeof data !== 'object') return data;
  const { createdAt, updatedAt, ...rest } = data;
  return rest;
}

function startRealtimeListeners() {
  unsubscribeAll();
  if (!db) return;

  // 1. workspace_public/main
  state.unsubs.push(
    onSnapshot(
      doc(db, 'workspace_public', 'main'),
      (snap) => {
        if (snap.metadata && snap.metadata.hasPendingWrites) return;
        if (!snap.exists()) {
          state.publicDocExists = false;
          state.remoteCache.publicWorkspace = null;
          return;
        }
        state.publicDocExists = true;
        const data = snap.data();
        const fp = fingerprintDoc(stripTimestamps(data));
        state.remoteCache.publicWorkspace = data;
        if (fp === state.lastPublicFp) return;
        state.lastPublicFp = fp;
        applyCachedRemoteToApp(Number(data.clientUpdatedAt) || Date.now());
        notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.GET, 'workspace_public/main');
        } catch {
          notifyStatus('online', 'Mode Lokal (Cloud Standby)');
        }
      }
    )
  );

  // 2. workspaces/{WORKSPACE_SYNC_KEY}/private/main
  state.unsubs.push(
    onSnapshot(
      doc(db, 'workspaces', WORKSPACE_SYNC_KEY, 'private', 'main'),
      (snap) => {
        if (snap.metadata && snap.metadata.hasPendingWrites) return;
        if (!snap.exists()) {
          state.privateDocExists = false;
          state.remoteCache.privateWorkspace = null;
          return;
        }
        state.privateDocExists = true;
        const data = snap.data();
        const fp = fingerprintDoc(stripTimestamps(data));
        state.remoteCache.privateWorkspace = data;
        if (fp === state.lastPrivateFp) return;
        state.lastPrivateFp = fp;
        applyCachedRemoteToApp(Number(data.clientUpdatedAt) || Date.now());
        notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.GET, `workspaces/${WORKSPACE_SYNC_KEY}/private/main`);
        } catch {}
      }
    )
  );

  // 3. Public collections
  const publicCols = [
    { name: 'public_events', cacheKey: 'publicEventsMap', maxDocs: 200 },
    { name: 'public_portfolio', cacheKey: 'publicPortfolioMap', maxDocs: 100 },
    { name: 'public_deliverables', cacheKey: 'publicDeliverablesMap', maxDocs: 100 },
  ];

  for (const col of publicCols) {
    const q = query(
      collection(db, col.name),
      where('visibility', '==', 'public'),
      limit(col.maxDocs)
    );
    state.unsubs.push(
      onSnapshot(
        q,
        (snap) => {
          if (snap.metadata && snap.metadata.hasPendingWrites) return;
          const map = {};
          const fps = {};
          snap.forEach((docSnap) => {
            const d = docSnap.data();
            map[docSnap.id] = d;
            fps[docSnap.id] = fingerprintDoc(stripTimestamps(d));
          });
          state.remoteCache[col.cacheKey] = map;
          if (fingerprintsEqual(state.fingerprints[col.name], fps)) return;
          state.fingerprints[col.name] = fps;
          applyCachedRemoteToApp();
          notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, col.name);
          } catch {}
        }
      )
    );
  }

  // 4. Scoped private collections (transactions, invoices, events, members)
  const privateCols = [
    { name: 'transactions', cacheKey: 'transactionsMap' },
    { name: 'invoices', cacheKey: 'invoicesMap' },
    { name: 'events', cacheKey: 'eventsMap' },
    { name: 'members', cacheKey: 'membersMap' },
  ];

  for (const col of privateCols) {
    const colPath = `workspaces/${WORKSPACE_SYNC_KEY}/${col.name}`;
    const q = query(
      collection(db, 'workspaces', WORKSPACE_SYNC_KEY, col.name),
      where('workspaceId', '==', 'main'),
      limit(500)
    );
    state.unsubs.push(
      onSnapshot(
        q,
        (snap) => {
          if (snap.metadata && snap.metadata.hasPendingWrites) return;
          const map = {};
          const fps = {};
          snap.forEach((docSnap) => {
            const d = docSnap.data();
            map[docSnap.id] = d;
            fps[docSnap.id] = fingerprintDoc(stripTimestamps(d));
          });
          state.remoteCache[col.cacheKey] = map;
          if (fingerprintsEqual(state.fingerprints[col.name], fps)) return;
          state.fingerprints[col.name] = fps;
          applyCachedRemoteToApp();
          notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, colPath);
          } catch {}
        }
      )
    );
  }
}

async function fetchDocFresh(ref) {
  try {
    return await getDocFromServer(ref);
  } catch {
    return await getDoc(ref);
  }
}

async function performInitialCloudPull() {
  if (!db) return;
  try {
    const [pubSnap, privSnap] = await Promise.all([
      fetchDocFresh(doc(db, 'workspace_public', 'main')),
      fetchDocFresh(doc(db, 'workspaces', WORKSPACE_SYNC_KEY, 'private', 'main')),
    ]);

    state.publicDocExists = pubSnap.exists();
    state.privateDocExists = privSnap.exists();

    if (pubSnap.exists()) {
      const d = pubSnap.data();
      state.remoteCache.publicWorkspace = d;
      state.lastPublicFp = fingerprintDoc(stripTimestamps(d));
    }
    if (privSnap.exists()) {
      const d = privSnap.data();
      state.remoteCache.privateWorkspace = d;
      state.lastPrivateFp = fingerprintDoc(stripTimestamps(d));
    }

    if (pubSnap.exists() || privSnap.exists()) {
      applyCachedRemoteToApp();
    }
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.GET, 'workspace_public/main');
    } catch {}
  } finally {
    state.initialPullDone = true;
  }
}

async function checkIsGoogleAdmin(user) {
  if (!user || !user.emailVerified) return false;
  if (user.email === BOOTSTRAPPED_ADMIN_EMAIL) return true;
  try {
    const adminSnap = await getDoc(doc(db, 'admins', user.uid));
    return adminSnap.exists();
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.GET, `admins/${user.uid}`);
    } catch {
      return false;
    }
  }
  return false;
}

async function syncPublicCollectionDiff(colName, nextDocsMap) {
  const { toWrite, toDelete, nextFingerprints } = diffCollectionDocs(
    state.fingerprints[colName],
    nextDocsMap
  );

  for (const item of toWrite) {
    const ref = doc(db, colName, item.id);
    if (item.isUpdate) {
      try {
        await updateDoc(ref, { ...item.data, updatedAt: serverTimestamp() });
      } catch (err) {
        if (err && (err.code === 'not-found' || String(err.message || '').includes('No document to update'))) {
          try {
            await setDoc(ref, {
              ...item.data,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (createErr) {
            handleFirestoreError(createErr, OperationType.CREATE, `${colName}/${item.id}`);
          }
        } else {
          handleFirestoreError(err, OperationType.UPDATE, `${colName}/${item.id}`);
        }
      }
    } else {
      // Check whether an archived doc with this ID already exists so we update instead of failing create
      try {
        await setDoc(ref, {
          ...item.data,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        try {
          await updateDoc(ref, { ...item.data, updatedAt: serverTimestamp() });
        } catch (updErr) {
          handleFirestoreError(updErr, OperationType.WRITE, `${colName}/${item.id}`);
        }
      }
    }
  }

  for (const delId of toDelete) {
    const ref = doc(db, colName, delId);
    if (state.isGoogleAdmin) {
      try {
        await deleteDoc(ref);
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `${colName}/${delId}`);
      }
    } else {
      // Soft-delete via visibility transition so non-Google workspace admins can cleanly remove public items
      try {
        await updateDoc(ref, {
          visibility: 'archived',
          updatedByUid: getActiveActorId(),
          syncKey: WORKSPACE_SYNC_KEY,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        if (!(err && (err.code === 'not-found' || String(err.message || '').includes('No document to update')))) {
          handleFirestoreError(err, OperationType.UPDATE, `${colName}/${delId}`);
        }
      }
    }
  }

  state.fingerprints[colName] = nextFingerprints;
}

async function syncPrivateCollectionDiff(colName, nextDocsMap) {
  const { toWrite, toDelete, nextFingerprints } = diffCollectionDocs(
    state.fingerprints[colName],
    nextDocsMap
  );

  const pathPrefix = `workspaces/${WORKSPACE_SYNC_KEY}/${colName}`;

  for (const item of toWrite) {
    const ref = doc(db, 'workspaces', WORKSPACE_SYNC_KEY, colName, item.id);
    if (item.isUpdate) {
      try {
        const updatePayload = { ...item.data, updatedAt: serverTimestamp() };
        delete updatePayload.workspaceId;
        delete updatePayload.recordType;
        await updateDoc(ref, updatePayload);
      } catch (err) {
        if (err && (err.code === 'not-found' || String(err.message || '').includes('No document to update'))) {
          try {
            await setDoc(ref, {
              ...item.data,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (createErr) {
            handleFirestoreError(createErr, OperationType.CREATE, `${pathPrefix}/${item.id}`);
          }
        } else {
          handleFirestoreError(err, OperationType.UPDATE, `${pathPrefix}/${item.id}`);
        }
      }
    } else {
      try {
        await setDoc(ref, {
          ...item.data,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        try {
          const updatePayload = { ...item.data, updatedAt: serverTimestamp() };
          delete updatePayload.workspaceId;
          delete updatePayload.recordType;
          await updateDoc(ref, updatePayload);
        } catch (updErr) {
          handleFirestoreError(updErr, OperationType.WRITE, `${pathPrefix}/${item.id}`);
        }
      }
    }
  }

  for (const delId of toDelete) {
    const ref = doc(db, 'workspaces', WORKSPACE_SYNC_KEY, colName, delId);
    try {
      await deleteDoc(ref);
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `${pathPrefix}/${delId}`);
    }
  }

  state.fingerprints[colName] = nextFingerprints;
}

export async function pushNow(appState, clientUpdatedAt = Date.now()) {
  if (!db || !state.initialized) return false;
  if (!state.initialPullDone) {
    await performInitialCloudPull();
  }
  if (!canAutoSave()) {
    return false;
  }
  if (state.isPushing) {
    state.pendingPush = true;
    return false;
  }

  state.isPushing = true;
  state.pendingPush = false;
  notifyStatus('syncing', 'Menyimpan ke Firebase Cloud...');

  try {
    const actorId = getActiveActorId();
    const split = splitStateForCloud(appState, actorId, clientUpdatedAt);

    // 1. workspace_public/main
    const pubFp = fingerprintDoc(split.publicWorkspace);
    if (pubFp !== state.lastPublicFp || !state.publicDocExists) {
      const pubRef = doc(db, 'workspace_public', 'main');
      if (state.publicDocExists) {
        const { visibility, ...mutablePublic } = split.publicWorkspace;
        try {
          await updateDoc(pubRef, { ...mutablePublic, updatedAt: serverTimestamp() });
        } catch (err) {
          if (err && (err.code === 'not-found' || String(err.message || '').includes('No document to update'))) {
            await setDoc(pubRef, {
              ...split.publicWorkspace,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            state.publicDocExists = true;
          } else {
            handleFirestoreError(err, OperationType.UPDATE, 'workspace_public/main');
          }
        }
      } else {
        try {
          await setDoc(pubRef, {
            ...split.publicWorkspace,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          state.publicDocExists = true;
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, 'workspace_public/main');
        }
      }
      state.lastPublicFp = pubFp;
    }

    // 2. workspaces/{key}/private/main
    const privFp = fingerprintDoc(split.privateWorkspace);
    if (privFp !== state.lastPrivateFp || !state.privateDocExists) {
      const privRef = doc(db, 'workspaces', WORKSPACE_SYNC_KEY, 'private', 'main');
      if (state.privateDocExists) {
        const { workspaceId, ...mutablePrivate } = split.privateWorkspace;
        try {
          await updateDoc(privRef, { ...mutablePrivate, updatedAt: serverTimestamp() });
        } catch (err) {
          if (err && (err.code === 'not-found' || String(err.message || '').includes('No document to update'))) {
            await setDoc(privRef, {
              ...split.privateWorkspace,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            state.privateDocExists = true;
          } else {
            handleFirestoreError(err, OperationType.UPDATE, `workspaces/${WORKSPACE_SYNC_KEY}/private/main`);
          }
        }
      } else {
        try {
          await setDoc(privRef, {
            ...split.privateWorkspace,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          state.privateDocExists = true;
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `workspaces/${WORKSPACE_SYNC_KEY}/private/main`);
        }
      }
      state.lastPrivateFp = privFp;
    }

    // 3. Diff-sync all public and private collections
    await syncPublicCollectionDiff('public_events', split.publicEvents);
    await syncPublicCollectionDiff('public_portfolio', split.publicPortfolio);
    await syncPublicCollectionDiff('public_deliverables', split.publicDeliverables);
    await syncPrivateCollectionDiff('transactions', split.transactions);
    await syncPrivateCollectionDiff('invoices', split.invoices);
    await syncPrivateCollectionDiff('events', split.events);
    await syncPrivateCollectionDiff('members', split.members);

    if (split.strippedKeys.length > 0) {
      state.callbacks.onToast(
        `Sebagian media berukuran sangat besar (${split.strippedKeys.join(', ')}) dilewati agar tidak melampaui batas 1MB Firestore.`,
        'info'
      );
    }

    notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
    return true;
  } catch (err) {
    console.error('Firebase autosave failed:', err);
    const msg = String(err?.message || '');
    if (msg.includes('Quota exceeded')) {
      notifyStatus('online', 'Kuota Harian Firestore Habis');
      state.callbacks.onToast('Kuota harian Firestore tercapai. Akan reset besok (tengah malam Pacific).', 'error');
    } else {
      notifyStatus('online', 'Cloud Gagal Sync (Tersimpan Lokal)');
    }
    return false;
  } finally {
    state.isPushing = false;
    if (state.pendingPush) {
      state.pendingPush = false;
      schedulePush(state.callbacks.getAppState(), Date.now(), false);
    }
  }
}

export function schedulePush(appState, clientUpdatedAt = Date.now(), immediate = false) {
  if (!canAutoSave()) return;
  clearTimeout(state.pushTimer);
  const delay = immediate ? 150 : 750;
  notifyStatus('syncing', 'Menyimpan ke Firebase Cloud...');
  state.pushTimer = setTimeout(() => {
    state.pushTimer = null;
    pushNow(state.callbacks.getAppState(), clientUpdatedAt);
  }, delay);
}

export function flushPendingPush() {
  if (state.pushTimer) {
    clearTimeout(state.pushTimer);
    state.pushTimer = null;
    if (canAutoSave()) {
      pushNow(state.callbacks.getAppState(), Date.now());
    }
  }
}

export async function onWorkspaceSessionChange(wsUser) {
  state.workspaceUser = wsUser || null;
  renderCloudAuthWidgets();
  if (wsUser && state.initialized) {
    if (!state.initialPullDone) {
      await performInitialCloudPull();
    }
    // Bootstrap brand-new empty cloud database on first admin login
    if (!state.publicDocExists || !state.privateDocExists) {
      await pushNow(state.callbacks.getAppState(), Date.now());
    } else {
      notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
    }
  }
}

export async function signInGoogleCloud() {
  if (!auth || !googleProvider) {
    state.callbacks.onToast('Firebase belum siap. Coba muat ulang halaman.', 'error');
    return null;
  }
  try {
    notifyStatus('syncing', 'Menghubungkan akun Google...');
    const result = await signInWithPopup(auth, googleProvider);
    const user = result.user;
    const admin = await checkIsGoogleAdmin(user);
    state.googleUser = user;
    state.isGoogleAdmin = admin;
    renderCloudAuthWidgets();
    notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
    state.callbacks.onToast(`Akun Google terhubung (${user.email})!`);
    return user;
  } catch (err) {
    console.warn('Google sign-in cancelled or failed:', err);
    notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
    if (err?.code !== 'auth/popup-closed-by-user' && err?.code !== 'auth/cancelled-popup-request') {
      state.callbacks.onToast('Gagal menghubungkan akun Google. Autosave Workspace tetap aktif.', 'info');
    }
    return null;
  }
}

export async function signOutGoogleCloud() {
  if (!auth) return;
  try {
    await signOut(auth);
    state.googleUser = null;
    state.isGoogleAdmin = false;
    renderCloudAuthWidgets();
    state.callbacks.onToast('Akun Google dilepaskan. Autosave Workspace tetap aktif.');
  } catch (err) {
    console.warn('Google sign-out warning:', err);
  }
}

export async function initFirebaseCloudSync(callbacks = {}) {
  state.callbacks = { ...state.callbacks, ...callbacks };
  state.workspaceUser =
    typeof state.callbacks.getWorkspaceUser === 'function'
      ? state.callbacks.getWorkspaceUser()
      : null;

  if (state.initialized) {
    renderCloudAuthWidgets();
    return true;
  }

  notifyStatus('syncing', 'Menghubungkan ke Firebase Cloud...');

  try {
    const res = await fetch('/firebase-applet-config.json', { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Config fetch failed (${res.status})`);
    }
    const firebaseConfig = await res.json();
    if (!firebaseConfig || !firebaseConfig.projectId || !firebaseConfig.apiKey) {
      throw new Error('Invalid firebase-applet-config.json');
    }

    app = getApps().length ? getApp() : initializeApp(firebaseConfig);
    auth = getAuth(app);
    // CRITICAL: Always pass firebaseConfig.firestoreDatabaseId
    db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });

    state.initialized = true;

    // Validate server connectivity on startup
    testConnection();

    // Pull existing cloud data first so fresh devices never overwrite cloud with defaults
    await performInitialCloudPull();

    // Start real-time listeners across public & workspace collections
    startRealtimeListeners();

    // Flush any pending autosave if user switches mobile app or leaves tab
    if (typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushPendingPush();
      });
      window.addEventListener('pagehide', () => flushPendingPush());
    }

    // Monitor optional Google Auth state
    onAuthStateChanged(auth, async (user) => {
      state.authReady = true;
      state.googleUser = user || null;
      state.isGoogleAdmin = user ? await checkIsGoogleAdmin(user) : false;
      renderCloudAuthWidgets();
      if (canAutoSave() && (!state.publicDocExists || !state.privateDocExists)) {
        await pushNow(state.callbacks.getAppState(), Date.now());
      } else {
        notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
      }
    });

    // If admin session was already restored locally on boot and cloud is empty, bootstrap cloud
    if (canAutoSave() && (!state.publicDocExists || !state.privateDocExists)) {
      await pushNow(state.callbacks.getAppState(), Date.now());
    } else {
      notifyStatus('online', 'Firebase Cloud Tersinkron Real-Time');
    }

    renderCloudAuthWidgets();
    return true;
  } catch (err) {
    console.error('Firebase Cloud Sync init failed:', err);
    notifyStatus('online', 'Mode Lokal (Firebase Offline)');
    return false;
  }
}

export async function registerMemberToCloud(memberObj, orderIndex = 0) {
  if (!db || !state.initialized || !memberObj) return false;
  const docId = sanitizeDocId(memberObj.id, 'mem', orderIndex);
  const path = `workspaces/${WORKSPACE_SYNC_KEY}/members/${docId}`;
  const docData = {
    workspaceId: 'main',
    recordType: 'member',
    orderIndex: Math.max(0, Number(orderIndex) || 0),
    payload: stripUndefinedDeep({ ...memberObj, id: memberObj.id || docId }),
    updatedByUid: sanitizeDocId(memberObj.id || 'member_signup', 'mem', 0),
    syncKey: WORKSPACE_SYNC_KEY,
  };
  try {
    const ref = doc(db, 'workspaces', WORKSPACE_SYNC_KEY, 'members', docId);
    await setDoc(ref, {
      ...docData,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    state.fingerprints.members[docId] = fingerprintDoc(docData);
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.CREATE, path);
    } catch {}
    return false;
  }
}

export async function updateMemberToCloud(memberObj, orderIndex = 0) {
  if (!db || !state.initialized || !memberObj) return false;
  const docId = sanitizeDocId(memberObj.id, 'mem', orderIndex);
  const path = `workspaces/${WORKSPACE_SYNC_KEY}/members/${docId}`;
  const docData = {
    workspaceId: 'main',
    recordType: 'member',
    orderIndex: Math.max(0, Number(orderIndex) || 0),
    payload: stripUndefinedDeep({ ...memberObj, id: memberObj.id || docId }),
    updatedByUid: sanitizeDocId(memberObj.id || 'member_update', 'mem', 0),
    syncKey: WORKSPACE_SYNC_KEY,
  };
  const ref = doc(db, 'workspaces', WORKSPACE_SYNC_KEY, 'members', docId);
  try {
    const { workspaceId, recordType, ...mutable } = docData;
    await updateDoc(ref, {
      ...mutable,
      updatedAt: serverTimestamp(),
    });
    state.fingerprints.members[docId] = fingerprintDoc(docData);
    return true;
  } catch (err) {
    if (err && (err.code === 'not-found' || String(err.message || '').includes('No document to update'))) {
      try {
        await setDoc(ref, {
          ...docData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        state.fingerprints.members[docId] = fingerprintDoc(docData);
        return true;
      } catch (createErr) {
        try {
          handleFirestoreError(createErr, OperationType.CREATE, path);
        } catch {}
        return false;
      }
    }
    try {
      handleFirestoreError(err, OperationType.UPDATE, path);
    } catch {}
    return false;
  }
}

export function getCloudSyncState() {
  return {
    initialized: state.initialized,
    initialPullDone: state.initialPullDone,
    authReady: state.authReady,
    canAutoSave: canAutoSave(),
    isGoogleAdmin: state.isGoogleAdmin,
    workspaceUserId: state.workspaceUser?.id || null,
    userEmail: state.googleUser?.email || null,
  };
}

window.GLCloudSync = {
  init: initFirebaseCloudSync,
  pushNow,
  schedulePush,
  flushPendingPush,
  registerMemberToCloud,
  updateMemberToCloud,
  onWorkspaceSessionChange,
  signInGoogleCloud,
  signOutGoogleCloud,
  getState: getCloudSyncState,
  OperationType,
};
