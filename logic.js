// Pure billing helpers (no Firebase here).
const pad = n => String(n).padStart(2, '0');

export const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const isDate = s => {
  const t = Date.parse(s + 'T00:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
};

// Add months but keep the billing day: 31 Jan -> 28 Feb -> 31 Mar
export function addMonths(date, months, billDay) {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + Number(months), 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(billDay || d, last))}`;
}

export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

// active | due (expires within 3 days) | expired | off (disconnected)
export function statusOf(c, now = today()) {
  if (c.disconnected) return 'off';
  if (!c.expiry || c.expiry < now) return 'expired';
  return daysBetween(now, c.expiry) <= 3 ? 'due' : 'active';
}

// Where a renewal starts: continue from old expiry unless it is more than 7 days old
export const renewBase = (c, now = today()) =>
  c.expiry && daysBetween(c.expiry, now) <= 7 ? c.expiry : now;

export const monthRange = ym => [ym + '-01', ym + '-31'];

export function partnerReport(partners, customers, txns, expenses, now = today()) {
  const row = name => ({ name, users: 0, active: 0, packageTotal: 0, billed: 0, received: 0, expense: 0, net: 0 });
  const rows = partners.map(row);
  const other = row('Unassigned');
  const find = n => rows.find(r => r.name === n) || other;
  for (const c of customers) {
    const r = find(c.partner);
    r.users++;
    if (['active', 'due'].includes(statusOf(c, now))) { r.active++; r.packageTotal += c.fee || 0; }
  }
  for (const t of txns) {
    if (t.voided) continue;
    find(t.partner)[t.type === 'bill' ? 'billed' : 'received'] += t.amount;
  }
  for (const e of expenses) {
    if (e.partner === 'Shared' && rows.length) rows.forEach(r => r.expense += e.amount / rows.length);
    else find(e.partner).expense += e.amount;
  }
  if (other.users || other.billed || other.received || other.expense) rows.push(other);
  rows.forEach(r => r.net = r.received - r.expense);
  return rows;
}

// CSV (cells starting with = + - @ are prefixed so Excel does not run them as formulas)
export function toCSV(rows) {
  const cell = v => {
    let s = String(v ?? '');
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map(r => r.map(cell).join(',')).join('\r\n');
}

export function parseCSV(text, delim = ',') {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

// 03001234567 -> 923001234567
export function waNumber(phone) {
  let p = String(phone || '').replace(/\D/g, '');
  if (p.startsWith('00')) p = p.slice(2);
  if (p.startsWith('0')) p = '92' + p.slice(1);
  else if (p.length === 10 && p.startsWith('3')) p = '92' + p;
  return p;
}

// RouterOS script: disable expired PPPoE users, enable paid ones
export function mikrotikScript(customers, graceDays = 0, now = today()) {
  const q = s => '"' + String(s).replace(/[\r\n]/g, '').replace(/[\\"$]/g, '\\$&').replace(/\?/g, '\\?') + '"';
  const lines = [`# Generated ${now} (grace ${graceDays} days)`];
  for (const c of customers) {
    if (!c.pppoe) continue;
    const off = c.disconnected || !c.expiry || daysBetween(c.expiry, now) > graceDays;
    const u = q(c.pppoe);
    lines.push(off
      ? `/ppp secret disable [find name=${u}]\n/ppp active remove [find name=${u}]`
      : `/ppp secret enable [find name=${u}]`);
  }
  return lines.join('\n') + '\n';
}

// ---------- date range / import helpers ----------
export function monthBounds(ym) {
  const [y, m] = ym.split('-').map(Number);
  return [`${ym}-01`, `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`];
}

export function detectDelimiter(text) {
  const line = text.replace(/^﻿/, '').split(/\r?\n/).find(l => l.trim()) || '';
  const best = [',', ';', '\t'].map(c => [c, line.split(c).length - 1]).sort((a, b) => b[1] - a[1])[0];
  return best[1] ? best[0] : ',';
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// '' -> ''  |  unreadable -> null  |  else YYYY-MM-DD. Day comes first (12/03/2026 = 12 March).
export function parseDate(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  let y, m, d, x;
  if ((x = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) [y, m, d] = x.slice(1).map(Number);
  else if ((x = s.match(/^(\d{1,2})[-/. ]+(\d{1,2})[-/. ]+(\d{2,4})/))) [d, m, y] = x.slice(1).map(Number);
  else if ((x = s.match(/^(\d{1,2})[-/. ]*([A-Za-z]{3})[A-Za-z]*[-/. ,]*(\d{2,4})/))) { d = +x[1]; m = MONTHS[x[2].toLowerCase()]; y = +x[3]; }
  else if (/^\d{5}$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000).toISOString().slice(0, 10);
  else return null;
  if (y < 100) y += 2000;
  const iso = `${y}-${pad(m || 0)}-${pad(d)}`;
  return isDate(iso) ? iso : null;
}

export const parseNum = v => Math.round(Number(String(v ?? '').replace(/[^0-9.\-]/g, '')) || 0);

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIASES = {
  name: ['name', 'customer', 'customername', 'fullname', 'clientname', 'subscriber', 'subscribername', 'naam'],
  phone: ['phone', 'mobile', 'mobileno', 'mobilenumber', 'contact', 'contactno', 'phoneno', 'phonenumber', 'cell', 'cellno', 'whatsapp'],
  cnic: ['cnic', 'nic'],
  address: ['address', 'location'],
  area: ['area', 'zone', 'locality', 'block'],
  pppoe: ['pppoe', 'pppoeusername', 'pppoeuser', 'username', 'userid', 'loginid', 'login', 'customerid'],
  packageName: ['package', 'packagename', 'plan', 'planname', 'speed', 'bundle'],
  fee: ['fee', 'monthlyfee', 'price', 'charges', 'rate', 'packageprice', 'packagefee', 'bill', 'monthlycharges'],
  partner: ['partner', 'partnername', 'owner'],
  expiry: ['expiry', 'expirydate', 'expire', 'expiration', 'renewal', 'renewaldate', 'joindate', 'joiningdate', 'validtill', 'validity', 'duedate', 'nextdue'],
  balance: ['balance', 'due', 'dues', 'baqaya', 'remaining', 'arrears', 'outstanding', 'pending']
};

export function mapHeaders(head) {
  const map = {};
  head.forEach((h, i) => {
    const n = norm(h);
    for (const [key, list] of Object.entries(ALIASES)) if (!(key in map) && list.includes(n)) { map[key] = i; break; }
  });
  return map;
}

// text (CSV / TSV / pasted from Sheets) -> { good: [customers], bad: [{line, why, row}], mapping, head }
export function buildImport(text, { partners, existing = [], defaultPartner }) {
  const rows = parseCSV(text, detectDelimiter(text));
  if (rows.length < 2) return { error: 'File mein header (pehli row) aur kam az kam 1 customer hona chahiye.' };
  const head = rows[0].map(x => x.trim()), map = mapHeaders(head);
  if (!('name' in map)) return { error: 'Name ka column nahi mila. Pehli row mein "Name" ya "Customer Name" likha hona chahiye. Aap ki file ke columns: ' + head.join(' | ') };
  const seen = new Set(existing.map(x => String(x).toLowerCase()));
  const pick = (r, k) => (k in map ? String(r[map[k]] ?? '').trim() : '');
  const good = [], bad = [];
  let partnerGuess = 0;
  rows.slice(1).forEach((r, i) => {
    const line = i + 2, fail = why => bad.push({ line, why, row: r });
    const name = pick(r, 'name');
    if (!name) return fail('Name khali hai');
    const raw = pick(r, 'expiry'), expiry = parseDate(raw);
    if (expiry === null) return fail(`Date samajh nahi aayi: "${raw}" (DD/MM/YYYY ya YYYY-MM-DD likhein)`);
    const pppoe = pick(r, 'pppoe'), key = pppoe.toLowerCase();
    if (key && seen.has(key)) return fail(`PPPoE "${pppoe}" pehle se mojood hai`);
    if (key) seen.add(key);
    let partner = pick(r, 'partner');
    const hit = partners.find(p => p.toLowerCase() === partner.toLowerCase());
    if (hit) partner = hit; else { if (partner) partnerGuess++; partner = defaultPartner; }
    good.push({ name, phone: pick(r, 'phone'), cnic: pick(r, 'cnic'), address: pick(r, 'address'), area: pick(r, 'area'), pppoe,
      packageName: pick(r, 'packageName'), fee: parseNum(pick(r, 'fee')), partner, expiry, billDay: expiry ? Number(expiry.slice(8)) : 0,
      balance: parseNum(pick(r, 'balance')), disconnected: false });
  });
  return { good, bad, head, partnerGuess, mapping: Object.entries(map).map(([k, i]) => `${k} ← ${head[i]}`) };
  }
