// Pure validation, authentication, and data-scoping helpers for GLPROJECT Member / Client Portal.
// Kept framework-free so all registration, login, and privacy isolation rules can be unit-tested.

export function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
}

export function normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

export function normalizePhone(raw) {
  const digits = String(raw || '').replace(/[^\d+]/g, '').trim();
  if (!digits) return '';
  if (digits.startsWith('+')) return digits;
  if (digits.startsWith('0')) return '+62' + digits.slice(1);
  if (digits.startsWith('62')) return '+' + digits;
  return digits;
}

export function validateMemberRegistration(input, existingMembers = []) {
  const username = normalizeUsername(input?.username);
  const email = normalizeEmail(input?.email);
  const companyName = String(input?.companyName || '').trim();
  const phone = String(input?.phone || '').trim();
  const password = String(input?.password || '');

  if (username.length < 3 || username.length > 40 || !/^[a-z0-9._-]+$/.test(username)) {
    return {
      ok: false,
      error: 'Username minimal 3 karakter (hanya huruf, angka, titik, underscore, atau strip).',
    };
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) {
    return { ok: false, error: 'Mohon masukkan alamat email yang valid.' };
  }
  if (companyName.length < 2 || companyName.length > 120) {
    return { ok: false, error: 'Nama perusahaan atau nama pribadi wajib diisi (minimal 2 karakter).' };
  }
  const phoneDigits = phone.replace(/\D/g, '');
  if (phoneDigits.length < 8 || phoneDigits.length > 18) {
    return { ok: false, error: 'Nomor telepon / WhatsApp wajib diisi dengan format yang valid.' };
  }
  if (password.length < 4 || password.length > 100) {
    return { ok: false, error: 'Password minimal 4 karakter.' };
  }

  const list = Array.isArray(existingMembers) ? existingMembers : [];
  const dupUsername = list.some((m) => normalizeUsername(m?.username) === username);
  if (dupUsername) {
    return { ok: false, error: 'Username sudah terdaftar. Silakan pilih username lain.' };
  }
  const dupEmail = list.some((m) => normalizeEmail(m?.email) === email);
  if (dupEmail) {
    return { ok: false, error: 'Email sudah terdaftar. Silakan masuk dengan akun Anda.' };
  }

  return {
    ok: true,
    member: {
      id: input?.id || `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      username,
      email,
      companyName,
      phone: normalizePhone(phone),
      password,
      status: 'Aktif',
      registeredAt: input?.registeredAt || new Date().toISOString(),
    },
  };
}

export function authenticateMember(identifier, password, members = []) {
  const idClean = String(identifier || '').trim().toLowerCase();
  const pass = String(password || '');
  if (!idClean || !pass) {
    return { ok: false, error: 'Masukkan username/email dan password Anda.' };
  }

  const list = Array.isArray(members) ? members : [];
  const match = list.find(
    (m) =>
      normalizeUsername(m?.username) === idClean ||
      normalizeEmail(m?.email) === idClean
  );

  if (!match || String(match.password || '') !== pass) {
    return { ok: false, error: 'Username/email atau password member tidak cocok.' };
  }
  if (match.status === 'Nonaktif') {
    return { ok: false, error: 'Akun member Anda sedang dinonaktifkan oleh admin.' };
  }

  return { ok: true, member: match };
}

export function getMemberScopedData(memberId, events = [], invoices = [], deliverables = []) {
  if (!memberId) {
    return { events: [], invoices: [], deliverables: [] };
  }
  const safeEvents = Array.isArray(events) ? events : [];
  const safeInvoices = Array.isArray(invoices) ? invoices : [];
  const safeDeliverables = Array.isArray(deliverables) ? deliverables : [];

  const memberEvents = safeEvents
    .filter((ev) => ev && ev.memberId === memberId)
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  // STRICT: Members ONLY see invoices & quotations explicitly verified & sent by Admin!
  const memberInvoices = safeInvoices
    .filter((inv) => inv && inv.memberId === memberId && inv.verifiedForMember === true)
    .sort((a, b) => String(b.eventDate || '').localeCompare(String(a.eventDate || '')));

  // STRICT: Members ONLY see Hasil Pekerjaan & Drive explicitly assigned to their account by Admin!
  const memberDeliverables = safeDeliverables
    .filter((item) => item && item.memberId === memberId);

  return {
    events: memberEvents,
    invoices: memberInvoices,
    deliverables: memberDeliverables,
  };
}

export function verifyMemberPasswordResetIdentity(identifier, phone, members = []) {
  const idClean = String(identifier || '').trim().toLowerCase();
  const phoneNorm = normalizePhone(phone);
  const phoneDigits = phoneNorm.replace(/\D/g, '');

  if (!idClean) {
    return { ok: false, error: 'Masukkan username atau email yang terdaftar.' };
  }
  if (phoneDigits.length < 8) {
    return { ok: false, error: 'Masukkan nomor telepon / WhatsApp yang terdaftar untuk verifikasi.' };
  }

  const list = Array.isArray(members) ? members : [];
  const match = list.find(
    (m) =>
      normalizeUsername(m?.username) === idClean ||
      normalizeEmail(m?.email) === idClean
  );

  if (!match) {
    return { ok: false, error: 'Akun member dengan username atau email tersebut tidak ditemukan.' };
  }
  if (match.status === 'Nonaktif' || match.status === 'inactive') {
    return { ok: false, error: 'Akun member Anda sedang dinonaktifkan oleh admin.' };
  }

  const registeredDigits = normalizePhone(match.phone).replace(/\D/g, '');
  if (!registeredDigits || registeredDigits !== phoneDigits) {
    return {
      ok: false,
      error: 'Nomor telepon / WhatsApp tidak cocok dengan data akun yang terdaftar.',
    };
  }

  return { ok: true, member: match };
}

export function resetMemberPassword(member, newPassword, confirmPassword) {
  if (!member || typeof member !== 'object') {
    return { ok: false, error: 'Data akun member tidak valid.' };
  }
  const pass = String(newPassword || '');
  const confirm = String(confirmPassword || '');
  if (pass.length < 4 || pass.length > 100) {
    return { ok: false, error: 'Password baru minimal 4 karakter.' };
  }
  if (pass !== confirm) {
    return { ok: false, error: 'Konfirmasi password baru tidak sama.' };
  }
  return {
    ok: true,
    member: {
      ...member,
      password: pass,
      passwordUpdatedAt: new Date().toISOString(),
    },
  };
}

export function createMemberNotification(member, payload = {}) {
  const existing = Array.isArray(member?.notifications) ? member.notifications : [];
  const rawType = String(payload.type || 'invoice').toLowerCase();
  const type = ['invoice', 'quotation', 'deliverable'].includes(rawType) ? rawType : 'invoice';
  const refId = String(payload.refId || '').trim();
  const createdAt = payload.createdAt || new Date().toISOString();

  const notif = {
    id: payload.id || `notif_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type,
    refId,
    title: String(payload.title || (type === 'deliverable' ? 'Hasil Pekerjaan & Drive Tersedia' : 'Dokumen Baru Terverifikasi')).trim(),
    message: String(payload.message || '').trim(),
    code: String(payload.code || '').trim(),
    url: String(payload.url || '').trim(),
    amountText: String(payload.amountText || '').trim(),
    createdAt,
    read: false,
  };

  const filtered = refId
    ? existing.filter((n) => !(n && n.type === type && n.refId === refId))
    : existing.slice();

  const nextList = [notif, ...filtered].slice(0, 50);
  return {
    notification: notif,
    notifications: nextList,
  };
}

export function markMemberNotificationsRead(member, notifId = null) {
  const existing = Array.isArray(member?.notifications) ? member.notifications : [];
  const nextList = existing.map((n) => {
    if (!n) return n;
    if (!notifId || n.id === notifId) {
      return { ...n, read: true };
    }
    return n;
  });
  const unreadCount = nextList.filter((n) => n && n.read !== true).length;
  return { notifications: nextList, unreadCount };
}

export function getUnreadNotificationStats(member) {
  const list = Array.isArray(member?.notifications) ? member.notifications : [];
  let total = 0;
  let invoices = 0;
  let deliverables = 0;
  for (const n of list) {
    if (!n || n.read === true) continue;
    total += 1;
    if (n.type === 'deliverable') deliverables += 1;
    else invoices += 1;
  }
  return { total, invoices, deliverables };
}

export function buildMemberNotificationMessage(member, notif, brandName = 'GLPROJECT', portalUrl = '') {
  const company = String(member?.companyName || member?.username || 'Klien').trim();
  const brand = String(brandName || 'GLPROJECT').trim();
  const type = String(notif?.type || 'invoice').toLowerCase();
  const lines = [];

  lines.push(`Halo ${company},`);
  lines.push('');

  if (type === 'deliverable') {
    lines.push(`Admin ${brand} telah mengirimkan Hasil Pekerjaan & Google Drive untuk akun member Anda:`);
    if (notif?.title) lines.push(`• Proyek: ${notif.title}`);
    if (notif?.message) lines.push(`• Keterangan: ${notif.message}`);
    if (notif?.code) lines.push(`• Kode Akses: ${notif.code}`);
    if (notif?.url) lines.push(`• Link Google Drive: ${notif.url}`);
  } else {
    const label = type === 'quotation' ? 'Quotation' : 'Invoice';
    lines.push(`Admin ${brand} telah memverifikasi & mengirimkan dokumen ${label} resmi ke akun member Anda:`);
    if (notif?.title) lines.push(`• Dokumen: ${notif.title}`);
    if (notif?.message) lines.push(`• Detail: ${notif.message}`);
    if (notif?.amountText) lines.push(`• Total Nilai: ${notif.amountText}`);
  }

  lines.push('');
  lines.push(`Silakan login ke Portal Member (@${member?.username || ''}) untuk melihat detail lengkapnya.`);
  if (portalUrl) {
    lines.push(`Akses Portal: ${portalUrl}`);
  }
  lines.push(`Terima kasih, Tim ${brand}`);
  return lines.join('\n');
}

export function buildMemberNotificationWhatsAppUrl(member, notif, brandName = 'GLPROJECT', portalUrl = '') {
  const digits = normalizePhone(member?.phone).replace(/\D/g, '');
  if (!digits) return '';
  const text = buildMemberNotificationMessage(member, notif, brandName, portalUrl);
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function buildMemberNotificationMailtoUrl(member, notif, brandName = 'GLPROJECT', portalUrl = '') {
  const email = normalizeEmail(member?.email);
  if (!email) return '';
  const brand = String(brandName || 'GLPROJECT').trim();
  const type = String(notif?.type || 'invoice').toLowerCase();
  const subjectPrefix =
    type === 'deliverable'
      ? `[${brand}] Hasil Pekerjaan & Google Drive Siap Diakses`
      : type === 'quotation'
      ? `[${brand}] Quotation Resmi Terverifikasi`
      : `[${brand}] Invoice Resmi Terverifikasi`;
  const subject = notif?.code ? `${subjectPrefix} (${notif.code})` : subjectPrefix;
  const body = buildMemberNotificationMessage(member, notif, brandName, portalUrl);
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

