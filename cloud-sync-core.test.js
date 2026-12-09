import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKSPACE_SYNC_KEY,
  sanitizeDocId,
  splitStateForCloud,
  diffCollectionDocs,
  fingerprintsEqual,
  reconstructStateFromCloud,
  PRIVATE_SETTING_KEYS,
} from './cloud-sync-core.js';

test('sanitizeDocId enforces firestore.rules isValidId regex and length limits', () => {
  const validRegex = /^[a-zA-Z0-9_-]+$/;
  assert.match(sanitizeDocId('inv/2026 #1!'), validRegex);
  assert.equal(sanitizeDocId('', 'ev', 3), 'ev_3');
  assert.equal(sanitizeDocId('a'.repeat(200)).length, 128);
});

test('splitStateForCloud attaches syncKey, isolates private settings, and enforces blueprint bounds', () => {
  const mockState = {
    settings: {
      brandName: 'G'.repeat(150),
      brandTagline: 'Event Studio',
      officeAddress: 'Bandung',
      theme: 'dark',
      uiTheme: 'standard',
      bankInfo: 'BCA SECRET 9999',
      bankAccounts: [{ bank: 'BCA', number: '9999', holder: 'PT GL' }],
      pubHeroTitle: 'Updated Hero Title',
      publicPortfolio: [{ id: 'p 1', title: 'Wedding A', category: 'Wedding', caption: 'Great', imageData: 'https://img.example/1.jpg' }],
      clientDeliverables: [{ id: 'd_1', title: 'Client A', accessCode: 'ABC123', driveUrl: 'https://drive.google.com/x' }],
    },
    users: [{ id: 'u1', name: 'Admin', role: 'Admin / Owner', password: 'secret' }],
    transactions: [{ id: 'tx_1', type: 'income', amount: 500000 }],
    invoices: [{ id: 'inv_1', number: 'INV-001', total: 2500000 }],
    events: [{ id: 'ev_1', title: 'Corporate Gala', date: '2026-12-20', time: '09:00', location: 'Bandung', pic: 'Budi', status: 'Lunas', internalNote: 'VIP secret' }],
  };

  const split = splitStateForCloud(mockState, 'u_admin_1', 1700000000000);

  assert.equal(split.publicWorkspace.brandName.length, 120);
  assert.equal(split.publicWorkspace.visibility, 'public');
  assert.equal(split.publicWorkspace.syncKey, WORKSPACE_SYNC_KEY);
  assert.equal(split.privateWorkspace.syncKey, WORKSPACE_SYNC_KEY);
  assert.equal(split.publicWorkspace.statsInvoiceCount, 1);

  for (const privKey of PRIVATE_SETTING_KEYS) {
    assert.equal(privKey in split.publicWorkspace.publicSettings, false, `Private key ${privKey} leaked to publicSettings`);
  }
  assert.equal('bankAccounts' in split.privateWorkspace.privateSettings, true);
  assert.equal(split.publicEvents.ev_1.title, 'Corporate Gala');
  assert.equal(split.publicEvents.ev_1.syncKey, WORKSPACE_SYNC_KEY);
  assert.equal('internalNote' in split.publicEvents.ev_1, false);
  assert.equal(split.events.ev_1.payload.internalNote, 'VIP secret');
});

test('diffCollectionDocs and fingerprintsEqual detect exact changes without echo loops', () => {
  const first = diffCollectionDocs({}, { a: { v: 1 }, b: { v: 2 } });
  assert.equal(first.toWrite.length, 2);
  assert.equal(fingerprintsEqual(first.nextFingerprints, { ...first.nextFingerprints }), true);

  const second = diffCollectionDocs(first.nextFingerprints, { a: { v: 1 }, b: { v: 3 }, c: { v: 4 } });
  assert.equal(fingerprintsEqual(first.nextFingerprints, second.nextFingerprints), false);
  assert.deepEqual(second.toWrite.map((x) => [x.id, x.isUpdate]), [['b', true], ['c', false]]);

  const third = diffCollectionDocs(second.nextFingerprints, { b: { v: 3 } });
  assert.equal(third.toWrite.length, 0);
  assert.deepEqual(third.toDelete.sort(), ['a', 'c']);
});

test('reconstructStateFromCloud filters archived public docs and syncs full admin workspace', () => {
  const base = {
    settings: { brandName: 'OLD', bankInfo: 'LOCAL_BANK' },
    users: [{ id: 'u_local', name: 'Local' }],
    transactions: [],
    invoices: [],
    events: [],
  };

  const visitorState = reconstructStateFromCloud({
    currentAppState: base,
    publicWorkspace: { brandName: 'GLPROJECT LIVE', theme: 'dark', publicSettings: { pubHeroTitle: 'New Hero' } },
    privateWorkspace: null,
    publicEventsMap: {
      ev_1: { visibility: 'public', title: 'Wedding Day', date: '2026-12-25', time: '10:00', location: 'Lembang', pic: 'Andi', status: 'Terkonfirmasi' },
      ev_old: { visibility: 'archived', title: 'Deleted Event', date: '2026-12-01', time: '08:00', location: 'Old', pic: 'X', status: 'Batal' },
    },
    publicPortfolioMap: {
      p_1: { visibility: 'public', orderIndex: 0, title: 'Shot 1', category: 'Wedding', caption: 'Cap', imageData: '' },
      p_del: { visibility: 'archived', orderIndex: 1, title: 'Deleted Shot', category: 'Wedding', caption: '', imageData: '' },
    },
    publicDeliverablesMap: {},
    includePrivate: false,
  });

  assert.equal(visitorState.settings.brandName, 'GLPROJECT LIVE');
  assert.equal(visitorState.events.length, 1);
  assert.equal(visitorState.events[0].name, 'Wedding Day');
  assert.equal(visitorState.events[0].title, 'Wedding Day');
  assert.equal(visitorState.settings.publicPortfolio.length, 1);

  const adminState = reconstructStateFromCloud({
    currentAppState: visitorState,
    publicWorkspace: { brandName: 'GLPROJECT LIVE', theme: 'dark', publicSettings: { pubHeroTitle: 'New Hero' } },
    privateWorkspace: { privateSettings: { bankInfo: 'CLOUD_BANK' }, workspaceUsers: [{ id: 'u_cloud', name: 'Cloud Admin' }] },
    transactionsMap: { tx_1: { orderIndex: 0, payload: { id: 'tx_1', amount: 900000 } } },
    invoicesMap: { inv_1: { orderIndex: 0, payload: { id: 'inv_1', number: 'INV-9', memberId: 'mem_1', verifiedForMember: true } } },
    eventsMap: { ev_1: { orderIndex: 0, payload: { id: 'ev_1', title: 'Wedding Day Full', memberId: 'mem_1' } } },
    membersMap: { mem_1: { orderIndex: 0, payload: { id: 'mem_1', username: 'client1', email: 'c@co.id', companyName: 'PT Client', phone: '+62812345678' } } },
    includePrivate: true,
  });

  assert.equal(adminState.settings.bankInfo, 'CLOUD_BANK');
  assert.equal(adminState.users[0].name, 'Cloud Admin');
  assert.equal(adminState.transactions.length, 1);
  assert.equal(adminState.invoices.length, 1);
  assert.equal(adminState.events[0].name, 'Wedding Day Full');
  assert.equal(adminState.events[0].title, 'Wedding Day Full');
  assert.equal(adminState.members.length, 1);
  assert.equal(adminState.members[0].username, 'client1');
});

test('authoritative theme sync clears stale local theme overrides and preserves deliverable memberId', () => {
  const localStaleDevice = {
    settings: {
      brandName: 'GLPROJECT',
      theme: 'light',
      uiTheme: 'cyber',
      customTextColor: '#ff0000',
      themeCustomizations: { cyber: { bgColor: '#111111', accentColor: '#ff00ff' } },
      bankInfo: 'KEEP_PRIVATE_LOCAL',
    },
    users: [],
    members: [],
    transactions: [],
    invoices: [],
    events: [],
  };

  // Admin switches to Emerald theme with no customTextColor and resets themeCustomizations,
  // and assigns a deliverable to mem_42
  const adminNewState = {
    settings: {
      brandName: 'GLPROJECT',
      theme: 'light',
      uiTheme: 'emerald',
      appFontScale: 105,
      themeCustomizations: {},
      clientDeliverables: [
        { id: 'deliv_42', title: 'Wedding Drive', accessCode: 'WD42', driveUrl: 'https://drive.google.com/42', memberId: 'mem_42' },
      ],
    },
    users: [],
    members: [],
    transactions: [],
    invoices: [],
    events: [],
  };

  const split = splitStateForCloud(adminNewState, 'u_admin_1', 1700000000999);
  const syncedOnOtherDevice = reconstructStateFromCloud({
    currentAppState: localStaleDevice,
    publicWorkspace: split.publicWorkspace,
    privateWorkspace: null,
    publicDeliverablesMap: split.publicDeliverables,
    includePrivate: false,
  });

  assert.equal(syncedOnOtherDevice.settings.uiTheme, 'emerald');
  assert.equal(syncedOnOtherDevice.settings.theme, 'light');
  assert.equal(syncedOnOtherDevice.settings.appFontScale, 105);
  assert.deepEqual(syncedOnOtherDevice.settings.themeCustomizations, {});
  assert.equal(syncedOnOtherDevice.settings.customTextColor, undefined);
  assert.equal(syncedOnOtherDevice.settings.bankInfo, 'KEEP_PRIVATE_LOCAL');
  assert.equal(syncedOnOtherDevice.settings.clientDeliverables.length, 1);
  assert.equal(syncedOnOtherDevice.settings.clientDeliverables[0].memberId, 'mem_42');
});
