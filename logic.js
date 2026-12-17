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

// A package runs until 12:00 PM on its expiry date, then counts as expired.
export const EXPIRE_HOUR = 12;
export const nowHour = () => globalThis.__hour ?? new Date().getHours();
const pastNoon = hour => hour >= EXPIRE_HOUR;

// active | due (expires within 3 days) | expired | off (disconnected)
export function statusOf(c, now = today(), hour = nowHour()) {
  if (c.disconnected) return 'off';
  if (!c.expiry) return 'expired';
  const d = daysBetween(now, c.expiry);
  if (d < 0 || (d === 0 && pastNoon(hour))) return 'expired';
  return d <= 3 ? 'due' : 'active';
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
export function mikrotikScript(customers, graceDays = 0, now = today(), hour = nowHour()) {
  const q = s => '"' + String(s).replace(/[\r\n]/g, '').replace(/[\\"$]/g, '\\$&').replace(/\?/g, '\\?') + '"';
  const lines = [`# Generated ${now} (grace ${graceDays} days)`];
  for (const c of customers) {
    if (!c.pppoe) continue;
    // days overdue; after 12:00 PM the expiry day itself counts as half a day overdue
    const off = c.disconnected || !c.expiry || daysBetween(c.expiry, now) + (pastNoon(hour) ? 0.5 : 0) > graceDays;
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
  balance: ['balance', 'due', 'dues', 'baqaya', 'remaining', 'arrears', 'outstanding', 'pending'],
  connType: ['connection', 'connectiontype', 'conntype', 'linktype'],
  device: ['onu', 'onuserial', 'onusn', 'mac', 'macaddress', 'serial', 'serialno', 'device', 'ip', 'ipaddress', 'routermac'],
  installDate: ['installdate', 'installationdate', 'installed', 'installedon'],
  note: ['note', 'notes', 'remark', 'remarks', 'comment', 'comments'],
  email: ['email', 'emailaddress', 'mail', 'emailid'],
  serial: ['sr', 'srno', 'sno', 'no', 'customerno', 'custno', 'customerserial', 'cno', 'sr#', 'serialnumber']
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
      balance: parseNum(pick(r, 'balance')), disconnected: false, connType: pick(r, 'connType'), device: pick(r, 'device'),
      installDate: parseDate(pick(r, 'installDate')) || '', note: pick(r, 'note'), email: pick(r, 'email'), serial: parseNum(pick(r, 'serial')) });
  });
  return { good, bad, head, partnerGuess, mapping: Object.entries(map).map(([k, i]) => `${k} ← ${head[i]}`) };
}

// ---------- customer list helpers ----------
export const daysLeft = (c, now = today()) => (c.expiry ? daysBetween(now, c.expiry) : null);

export function expiryText(c, now = today()) {
  const d = daysLeft(c, now);
  if (d === null) return 'Expiry nahi';
  if (d > 0) return `${d} din baqi`;
  if (d === 0) return 'Aaj expire';
  return `${-d} din se expired`;
}

// when: '' | expired | today | d3 d7 d15 d30 (0..N days ahead) | upto7 (expired + next 7 days) | month | nodate
// Disconnected customers are not "due", so they never match a date window.
function inWhen(c, when, now, hour) {
  if (!when) return true;
  if (when === 'nodate') return !c.expiry;
  if (c.disconnected || !c.expiry) return false;
  const d = daysBetween(now, c.expiry);
  const lapsed = d < 0 || (d === 0 && pastNoon(hour));
  if (when === 'expired') return lapsed;
  if (when === 'today') return d === 0;
  if (when === 'upto7') return d <= 7;
  if (when === 'month') return c.expiry.slice(0, 7) === now.slice(0, 7);
  const n = Number(when.slice(1));
  return d >= 0 && d <= n && !lapsed;
}

// f: { q, partner, pkg, area, status, when }   status: running | due | expired | off | balance
export function filterCustomers(list, f = {}, now = today(), hour = nowHour()) {
  const q = (f.q || '').trim().toLowerCase();
  return list.filter(c =>
    (!q || [c.serial, c.name, c.phone, c.pppoe, c.area, c.address, c.packageName, c.device].join(' ').toLowerCase().includes(q)) &&
    (!f.partner || c.partner === f.partner) &&
    (!f.pkg || (f.pkg === '__none' ? !c.packageName : c.packageName === f.pkg)) &&
    (!f.area || (f.area === '__none' ? !c.area : c.area === f.area)) &&
    (!f.status || (f.status === 'balance' ? (c.balance || 0) > 0
      : f.status === 'running' ? ['active', 'due'].includes(statusOf(c, now, hour)) : statusOf(c, now, hour) === f.status)) &&
    inWhen(c, f.when, now, hour));
}

export function sortCustomers(list, key = 'name') {
  const byName = (a, b) => (a.name || '').localeCompare(b.name || '');
  const by = {
    name: byName,
    serial: (a, b) => (a.serial || 1e9) - (b.serial || 1e9) || byName(a, b),
    expiry: (a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999') || byName(a, b),
    balance: (a, b) => (b.balance || 0) - (a.balance || 0) || byName(a, b),
    pkg: (a, b) => (a.packageName || '~').localeCompare(b.packageName || '~') || byName(a, b)
  };
  return [...list].sort(by[key] || byName);
}

// Customers grouped by package / area etc.
export function groupSummary(customers, keyOf, names = [], now = today(), hour = nowHour()) {
  const blank = () => ({ total: 0, active: 0, due: 0, expired: 0, off: 0, monthly: 0, baqaya: 0 });
  const m = new Map(names.map(n => [n, blank()]));
  for (const c of customers) {
    const k = keyOf(c) || '';
    if (!m.has(k)) m.set(k, blank());
    const o = m.get(k), s = statusOf(c, now, hour);
    o.total++;
    if (s === 'active' || s === 'due') { o.active++; o.monthly += c.fee || 0; }
    if (s === 'due') o.due++;
    if (s === 'expired') o.expired++;
    if (s === 'off') o.off++;
    o.baqaya += Math.max(c.balance || 0, 0);
  }
  return [...m].map(([key, o]) => ({ key, ...o })).sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}

// Reminder wording by days left (shared by the app and the daily reminder service)
export function reminderStatus(c, now = today()) {
  if (!c.expiry) return 'expire hone wala hai';
  const d = daysBetween(now, c.expiry);
  if (d < 0) return `${-d} din pehle expire ho chuka hai`;
  if (d === 0) return 'aaj expire ho raha hai (dopahar 12 baje ke baad connection band ho jayega)';
  if (d === 1) return 'kal expire ho raha hai';
  return `${d} din mein expire hoga`;
}

export const DEFAULT_REMINDER = 'Assalam o Alaikum {name}, aap ka internet package ({package}) {status}. Expiry: {expiry}. Monthly: {fee}, baqaya: {balance}. Shukriya — {business}';
export const fillTemplate = (tpl, v) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));

// ---------- invoice duplicates / editing / statement ----------
// Existing live invoice whose period overlaps [from, to)
export const overlappingBill = (list, from, to) =>
  list.find(t => t.type === 'bill' && !t.voided && t.from && t.to && t.from < to && t.to > from);

// Same kind of entry, same day, same amount (optionally ignoring the amount)
export const sameDayEntry = (list, { type, date, amount }) =>
  list.find(t => t.type === type && !t.voided && t.date === date && (amount === undefined || t.amount === amount));

// Statement rows with a running balance. Opening balance = today's balance minus every live entry.
export function ledger(c, list) {
  const ms = t => t.createdAt?.toMillis?.() ?? 0;
  const eff = t => (t.type === 'bill' ? t.amount : -(t.amount + (t.discount || 0)));
  const live = list.filter(t => !t.voided).sort((a, b) => ms(a) - ms(b) || (a.type === b.type ? String(a.no).localeCompare(String(b.no)) : a.type === 'bill' ? -1 : 1));
  let bal = (c.balance || 0) - live.reduce((n, t) => n + eff(t), 0);
  const opening = bal, running = new Map();
  for (const t of live) { bal += eff(t); running.set(t.no, bal); }
  return { opening, running };
}

// Parse "Name | number | note" lines
export const parseContacts = text => String(text || '').split(/\r?\n/).map(l => l.split('|').map(x => x.trim())).filter(p => p[0])
  .map(([name, phone = '', note = '']) => ({ name, phone, note }));

export const DEFAULT_CONTACTS = `Muhammad FaheeM | 0316 6563864
Muhammad Rafiq | 0315 2850907
Tayyab Ali | 0312 8901554
Asad Ali | 0313 3305373 | WhatsApp only
RaheeM Ali | 0371 2125328`;


// ---------- package cost / profit ----------
const findPkg = (c, pkgs) => (pkgs || []).find(x => String(x.name).toLowerCase() === String(c?.packageName || '').toLowerCase());
// Company ka rate / customer ki monthly fee: har recovery ka itna hissa package cost hai.
export function costRatio(c, pkgs) {
  const p = findPkg(c, pkgs), cost = Number(p?.cost) || 0, fee = Number(c?.fee) || Number(p?.price) || 0;
  return cost && fee ? cost / fee : 0;
}
export const txnCost = (t, c, pkgs) => (t.cost != null ? t.cost : Math.round((t.amount + (t.discount || 0)) * costRatio(c, pkgs)));

// pays: live payments. Returns totals plus rows per partner, package and customer.
export function profitReport(pays, customers, pkgs, partners = []) {
  const byId = new Map(customers.map(c => [c.id, c]));
  const blank = () => ({ n: 0, recovery: 0, cost: 0, profit: 0 });
  const add = (o, t, cost) => { o.n++; o.recovery += t.amount; o.cost += cost; o.profit += t.amount - cost; };
  const total = blank(), part = new Map(partners.map(p => [p, blank()])), pk = new Map(), cu = new Map();
  let noCost = 0;
  for (const t of pays) {
    const c = byId.get(t.customerId), cost = txnCost(t, c, pkgs);
    if (t.cost == null && !costRatio(c, pkgs)) noCost++;
    add(total, t, cost);
    const pn = t.partner || 'Unassigned'; if (!part.has(pn)) part.set(pn, blank()); add(part.get(pn), t, cost);
    const kn = c?.packageName || '(Bina package)'; if (!pk.has(kn)) pk.set(kn, blank()); add(pk.get(kn), t, cost);
    const cn = t.customerId; if (!cu.has(cn)) cu.set(cn, { ...blank(), id: cn, name: t.customerName, pkg: c?.packageName || '', serial: c?.serial || '' }); add(cu.get(cn), t, cost);
  }
  const rows = m => [...m].map(([key, v]) => ({ key, ...v }));
  return { total, noCost, byPartner: rows(part), byPackage: rows(pk).sort((a, b) => b.recovery - a.recovery), byCustomer: [...cu.values()].sort((a, b) => b.recovery - a.recovery) };
}


// Kharcha: partner chuna ho to uska apna + "Shared" ka barabar hissa. Bina partner ke poora kharcha.
export function expenseFor(expenses, partner, partners = []) {
  let n = 0;
  for (const e of expenses) {
    if (!partner) n += e.amount;
    else if (e.partner === 'Shared') { if (partners.includes(partner)) n += e.amount / (partners.length || 1); }
    else if (e.partner === partner) n += e.amount;
  }
  return Math.round(n);
}

// Is mahine jin ki expiry hai aur abhi renew nahi hue (renew hote hi expiry agle mahine chali jati hai)
export function remainingRenewals(customers, pkgs, now = today()) {
  const ym = now.slice(0, 7);
  const list = customers.filter(c => !c.disconnected && c.expiry && c.expiry.slice(0, 7) === ym);
  const monthly = c => Number(findPkg(c, pkgs)?.cost) || 0;
  const fee = list.reduce((n, c) => n + (c.fee || 0), 0), cost = list.reduce((n, c) => n + monthly(c), 0);
  return { n: list.length, fee, cost, profit: fee - cost, list };
}
