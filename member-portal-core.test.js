import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePhone,
  validateMemberRegistration,
  authenticateMember,
  getMemberScopedData,
  verifyMemberPasswordResetIdentity,
  resetMemberPassword,
  createMemberNotification,
  markMemberNotificationsRead,
  getUnreadNotificationStats,
  buildMemberNotificationWhatsAppUrl,
  buildMemberNotificationMailtoUrl,
} from './member-portal-core.js';

test('validateMemberRegistration enforces required fields, formats phone, and blocks duplicates', () => {
  const badUsername = validateMemberRegistration({
    username: 'a',
    email: 'a@b.com',
    companyName: 'PT Maju',
    phone: '081234567890',
    password: 'secret',
  });
  assert.equal(badUsername.ok, false);

  const valid = validateMemberRegistration({
    id: 'mem_1',
    username: 'Client_Maju',
    email: 'INFO@PTMAJU.COM',
    companyName: 'PT Maju Bersama',
    phone: '0812-3456-7890',
    password: 'pass123',
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.member.username, 'client_maju');
  assert.equal(valid.member.email, 'info@ptmaju.com');
  assert.equal(valid.member.phone, '+6281234567890');
  assert.equal(valid.member.status, 'Aktif');

  const dupUser = validateMemberRegistration(
    {
      username: 'client_maju',
      email: 'other@ptmaju.com',
      companyName: 'Other',
      phone: '081299998888',
      password: 'pass123',
    },
    [valid.member]
  );
  assert.equal(dupUser.ok, false);

  const dupEmail = validateMemberRegistration(
    {
      username: 'other_user',
      email: 'info@ptmaju.com',
      companyName: 'Other',
      phone: '081299998888',
      password: 'pass123',
    },
    [valid.member]
  );
  assert.equal(dupEmail.ok, false);
  assert.equal(normalizePhone('62811223344'), '+62811223344');
});

test('authenticateMember supports username or email login and blocks inactive accounts', () => {
  const members = [
    { id: 'mem_1', username: 'budi_event', email: 'budi@corp.id', companyName: 'PT Budi', phone: '+62812345678', password: 'rahasia', status: 'Aktif' },
    { id: 'mem_2', username: 'nonaktif', email: 'off@corp.id', companyName: 'Off', phone: '+62812345679', password: 'rahasia', status: 'Nonaktif' },
  ];

  assert.equal(authenticateMember('budi_event', 'rahasia', members).ok, true);
  assert.equal(authenticateMember('BUDI@CORP.ID', 'rahasia', members).ok, true);
  assert.equal(authenticateMember('budi_event', 'wrong', members).ok, false);
  assert.equal(authenticateMember('nonaktif', 'rahasia', members).ok, false);
});

test('getMemberScopedData isolates bookings, admin-verified invoices, and assigned deliverables per member', () => {
  const events = [
    { id: 'ev_1', name: 'Event Budi', date: '2026-12-20', memberId: 'mem_1' },
    { id: 'ev_2', name: 'Event Lain', date: '2026-12-21', memberId: 'mem_2' },
    { id: 'ev_3', name: 'Event Umum', date: '2026-12-22', memberId: '' },
  ];
  const invoices = [
    { id: 'inv_1', number: 'INV-01', eventDate: '2026-12-20', memberId: 'mem_1', verifiedForMember: true },
    { id: 'inv_2', number: 'INV-02-DRAFT', eventDate: '2026-12-21', memberId: 'mem_1', verifiedForMember: false },
    { id: 'inv_3', number: 'QUO-03', eventDate: '2026-12-22', memberId: 'mem_1', verifiedForMember: true },
    { id: 'inv_4', number: 'INV-OTHER', eventDate: '2026-12-23', memberId: 'mem_2', verifiedForMember: true },
  ];
  const deliverables = [
    { id: 'deliv_1', title: 'Folder Foto Budi', accessCode: 'BUDI01', driveUrl: 'https://drive.google.com/budi', memberId: 'mem_1' },
    { id: 'deliv_2', title: 'Folder Foto Lain', accessCode: 'LAIN02', driveUrl: 'https://drive.google.com/lain', memberId: 'mem_2' },
    { id: 'deliv_3', title: 'Folder Umum', accessCode: 'PUB03', driveUrl: 'https://drive.google.com/pub', memberId: '' },
  ];

  const scoped = getMemberScopedData('mem_1', events, invoices, deliverables);
  assert.deepEqual(scoped.events.map((e) => e.id), ['ev_1']);
  assert.deepEqual(scoped.invoices.map((i) => i.id), ['inv_3', 'inv_1']);
  assert.deepEqual(scoped.deliverables.map((d) => d.id), ['deliv_1']);
});

test('verifyMemberPasswordResetIdentity and resetMemberPassword verify phone + username/email and update password safely', () => {
  const members = [
    { id: 'mem_1', username: 'budi_event', email: 'budi@corp.id', companyName: 'PT Budi', phone: '+628123456789', password: 'oldpassword', status: 'Aktif' },
    { id: 'mem_2', username: 'off_user', email: 'off@corp.id', companyName: 'Off', phone: '+628120000000', password: 'oldpassword', status: 'Nonaktif' },
  ];

  // Wrong phone rejected
  assert.equal(verifyMemberPasswordResetIdentity('budi_event', '089999999999', members).ok, false);
  // Inactive member rejected
  assert.equal(verifyMemberPasswordResetIdentity('off_user', '08120000000', members).ok, false);
  // Valid username + 08... format accepted
  const verified = verifyMemberPasswordResetIdentity('BUDI@CORP.ID', '0812-3456-789', members);
  assert.equal(verified.ok, true);
  assert.equal(verified.member.id, 'mem_1');

  // Mismatched confirm rejected
  assert.equal(resetMemberPassword(verified.member, 'newpass99', 'other99').ok, false);
  // Short password rejected
  assert.equal(resetMemberPassword(verified.member, '123', '123').ok, false);
  // Valid reset updates password & timestamp
  const updated = resetMemberPassword(verified.member, 'newpass99', 'newpass99');
  assert.equal(updated.ok, true);
  assert.equal(updated.member.password, 'newpass99');
  assert.ok(updated.member.passwordUpdatedAt);
  assert.equal(authenticateMember('budi_event', 'newpass99', [updated.member]).ok, true);
});

test('createMemberNotification, markMemberNotificationsRead, and WA/Email builders work accurately', () => {
  const member = {
    id: 'mem_1',
    username: 'budi_event',
    email: 'budi@corp.id',
    companyName: 'PT Budi Jaya',
    phone: '+6281234567890',
    notifications: [],
  };

  const res1 = createMemberNotification(member, {
    type: 'invoice',
    refId: 'inv_1',
    title: 'INVOICE INV-2026-001',
    message: 'Gala Dinner PT Budi Jaya',
    code: 'INV-2026-001',
    amountText: 'Rp 5.500.000',
  });
  member.notifications = res1.notifications;

  const res2 = createMemberNotification(member, {
    type: 'deliverable',
    refId: 'deliv_1',
    title: 'Album Gala Dinner',
    message: '250 Foto + Video Highlight',
    code: 'GALA01',
    url: 'https://drive.google.com/drive/folders/gala',
  });
  member.notifications = res2.notifications;

  assert.deepEqual(getUnreadNotificationStats(member), { total: 2, invoices: 1, deliverables: 1 });

  // Deduplication on same refId + type keeps count at 2
  const res3 = createMemberNotification(member, {
    type: 'deliverable',
    refId: 'deliv_1',
    title: 'Album Gala Dinner (Updated)',
    code: 'GALA01',
    url: 'https://drive.google.com/drive/folders/gala',
  });
  member.notifications = res3.notifications;
  assert.equal(member.notifications.length, 2);

  const waUrl = buildMemberNotificationWhatsAppUrl(member, res3.notification, 'GLPROJECT', 'https://app.example.com');
  assert.ok(waUrl.startsWith('https://wa.me/6281234567890?text='));
  assert.ok(decodeURIComponent(waUrl).includes('GALA01'));
  assert.ok(decodeURIComponent(waUrl).includes('https://drive.google.com/drive/folders/gala'));

  const mailUrl = buildMemberNotificationMailtoUrl(member, res1.notification, 'GLPROJECT', 'https://app.example.com');
  assert.ok(mailUrl.startsWith('mailto:budi@corp.id?subject='));
  assert.ok(decodeURIComponent(mailUrl).includes('INV-2026-001'));
  assert.ok(decodeURIComponent(mailUrl).includes('Rp 5.500.000'));

  // Mark one read
  const readOne = markMemberNotificationsRead(member, res3.notification.id);
  assert.equal(readOne.unreadCount, 1);
  member.notifications = readOne.notifications;

  // Mark all read
  const readAll = markMemberNotificationsRead(member, null);
  assert.equal(readAll.unreadCount, 0);
});

