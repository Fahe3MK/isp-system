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

export function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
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
