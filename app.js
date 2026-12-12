import * as db from './db.js';
import { today, statusOf, renewBase, monthBounds, partnerReport, toCSV, buildImport, waNumber, mikrotikScript,
  daysLeft, expiryText, filterCustomers, sortCustomers, groupSummary, fillTemplate, DEFAULT_REMINDER } from './logic.js';

const $ = (s, el = document) => el.querySelector(s);
const h = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rs = n => 'Rs ' + Math.round(n || 0).toLocaleString('en-PK');
const CATS = ['Equipment', 'Fuel', 'Wire / Fiber', 'Router / ONU', 'Bandwidth', 'Salary', 'Rent', 'Electricity', 'Other'];
const LABEL = { active: 'Active', due: 'Expiring', expired: 'Expired', off: 'Disconnected' };

const S = { me: null, page: 'dashboard', from: monthBounds(today().slice(0, 7))[0], to: monthBounds(today().slice(0, 7))[1],
  r: { q: '', partner: '', method: '', by: '', type: 'payment' }, paste: '', q: '', filter: '', fPartner: '', fPkg: '', fArea: '', fWhen: '', sort: 'name', limit: 100,
  rw: 'upto7', rwPartner: '', rwIdx: 0, cf: '',
  customers: [], packages: [], txns: [], expenses: [], complaints: [], users: [], settings: {} };
let unsubs = [], monthUnsubs = [];

const isAdmin = () => S.me?.role === 'admin';
const canSettings = () => isAdmin() || S.me?.canSettings === true;
const partners = () => S.settings.partners?.length ? S.settings.partners : ['Rafiq', 'FaheeM'];
const business = () => S.settings.business || 'ISP Manager';

function toast(msg) {
  document.getElementById('toast')?.remove();      // always rebuilt, so a form reset can never delete it
  const t = document.createElement('div');
  t.id = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; t.style.display = 'block';
  ($('#dlg').open ? $('#dlg') : document.body).appendChild(t);
  clearTimeout(toast.t); toast.t = setTimeout(() => t.remove(), 4000);
}
const fail = e => { console.error(e); toast(e.code === 'permission-denied' ? 'Permission nahi hai (rules check karein).' : e.message); };

function download(name, text, type = 'text/csv') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([(type === 'text/csv' ? '﻿' : '') + text], { type }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- form dialog ----------
const field = ({ name, label, type = 'text', value = '', options, full, required, disabled, min }) => {
  const attr = `name="${name}" ${required ? 'required' : ''} ${disabled ? 'disabled' : ''}`;
  const cls = full ? 'full' : '';
  if (type === 'checkbox') return `<label class="check ${cls}"><input type="checkbox" ${attr} ${value ? 'checked' : ''}>${h(label)}</label>`;
  if (type === 'select') return `<label class="${cls}">${h(label)}<select ${attr}>${options.map(o => {
    const [v, t] = Array.isArray(o) ? o : [o, o];
    return `<option value="${h(v)}" ${String(v) === String(value) ? 'selected' : ''}>${h(t)}</option>`;
  }).join('')}</select></label>`;
  if (type === 'textarea') return `<label class="${cls}">${h(label)}<textarea ${attr} rows="4">${h(value)}</textarea></label>`;
  if (type === 'pick') return `<label class="${cls}">${h(label)}<input list="dl-${name}" ${attr} value="${h(value)}" autocomplete="off"><datalist id="dl-${name}">${options.map(o => `<option value="${h(o)}">`).join('')}</datalist></label>`;
  return `<label class="${cls}">${h(label)}<input type="${type}" ${attr} value="${h(value)}" ${min != null ? `min="${min}"` : ''}></label>`;
};

function form(title, fields, onSave, saveText = 'Save') {
  const d = $('#dlg');
  d.innerHTML = `<h2>${h(title)}</h2><form class="form">${fields.map(field).join('')}
    <div class="bar full"><button class="primary">${h(saveText)}</button><button type="button" data-close>Cancel</button></div></form>`;
  $('[data-close]', d).onclick = () => d.close();
  $('form', d).onsubmit = async e => {
    e.preventDefault();
    const f = e.target, data = {};
    for (const x of fields) {
      const el = f.elements[x.name];
      data[x.name] = x.type === 'checkbox' ? el.checked : x.type === 'number' ? Math.round(Number(el.value) || 0) : el.value.trim();
    }
    const btn = $('.primary', f); btn.disabled = true;
    try {
      if (!navigator.onLine) throw new Error('Internet nahi hai.');
      await onSave(data); d.close(); toast('Saved');
    } catch (err) { fail(err); btn.disabled = false; }
  };
  d.showModal();
  return d;
}
const byField = () => ({ name: 'enteredBy', label: 'Entered by', value: S.me.name, required: true });

// ---------- customers ----------
function customerForm(c = {}) {
  const locked = !!c.id && !isAdmin();
  const d = form(c.id ? 'Edit customer' : 'New customer', [
    { name: 'name', label: 'Name', value: c.name, required: true },
    { name: 'phone', label: 'Phone (03xx…)', value: c.phone },
    { name: 'cnic', label: 'CNIC (optional)', value: c.cnic },
    { name: 'area', label: 'Area', value: c.area },
    { name: 'address', label: 'Address', value: c.address, full: true },
    { name: 'pppoe', label: 'PPPoE username', value: c.pppoe },
    { name: 'partner', label: 'Partner', type: 'select', options: partners(), value: c.partner },
    { name: 'packageName', label: 'Package', type: 'select', options: [['', '— select —'], ...S.packages.map(p => [p.name, `${p.name} (${p.price})`]),
      ...(c.packageName && !S.packages.some(p => p.name === c.packageName) ? [[c.packageName, c.packageName]] : [])], value: c.packageName },
    { name: 'fee', label: 'Monthly fee', type: 'number', min: 0, value: c.fee ?? 0, required: true },
    { name: 'expiry', label: 'Expiry / renewal date', type: 'date', value: c.id ? c.expiry : today(), disabled: locked },
    { name: 'balance', label: 'Balance due (purana baqaya)', type: 'number', value: c.balance ?? 0, disabled: locked },
    { name: 'connType', label: 'Connection type', type: 'select', options: [['', '—'], 'Fiber', 'Wireless', 'LAN', 'Other'], value: c.connType },
    { name: 'device', label: 'ONU serial / MAC / IP', value: c.device },
    { name: 'installDate', label: 'Install date', type: 'date', value: c.installDate },
    { name: 'note', label: 'Note', value: c.note },
    { name: 'disconnected', label: 'Disconnected (band connection)', type: 'checkbox', value: c.disconnected, full: true },
    byField()
  ], async data => {
    if (data.pppoe && S.customers.some(x => x.id !== c.id && x.pppoe?.toLowerCase() === data.pppoe.toLowerCase()))
      throw new Error('Ye PPPoE username pehle se mojood hai.');
    if (locked) { delete data.expiry; delete data.balance; }
    else data.billDay = data.expiry ? Number(data.expiry.slice(8)) : 0;
    if (c.id) {
      // balance is only written when the admin actually changed it, so a payment made meanwhile is not lost
      if (data.balance === (c.balance ?? 0)) delete data.balance;
      if (data.expiry === c.expiry) { delete data.expiry; delete data.billDay; }
      await db.update('customers/' + c.id, data);
    } else await db.add('customers', data);
  });
  const f = $('form', d);
  f.elements.packageName.onchange = e => {
    const p = S.packages.find(x => x.name === e.target.value);
    if (p) f.elements.fee.value = p.price;
  };
}

function entryForm(c, renewing) {
  const from = renewBase(c);
  form(`${renewing ? 'Renew' : 'Receive payment'} — ${c.name} (baqaya ${rs(c.balance)})`, [
    ...(renewing ? [
      { name: 'from', label: 'Start from', type: 'date', value: from, required: true },
      { name: 'months', label: 'Months', type: 'number', min: 1, value: 1, required: true },
      { name: 'bill', label: 'Invoice amount', type: 'number', min: 0, value: c.fee, required: true }
    ] : []),
    { name: 'amount', label: renewing ? 'Cash received now (0 = udhaar)' : 'Amount received', type: 'number', min: 0, value: renewing ? c.fee : Math.max(c.balance || 0, 0), required: true },
    { name: 'discount', label: 'Discount', type: 'number', min: 0, value: 0 },
    { name: 'method', label: 'Method', type: 'select', options: ['Cash', 'Easypaisa', 'JazzCash', 'Bank', 'Other'] },
    { name: 'date', label: 'Date', type: 'date', value: today(), required: true },
    { name: 'note', label: 'Note', full: true },
    byField()
  ], async d => {
    const paying = d.amount > 0 || d.discount > 0;
    if (!renewing && !paying) throw new Error('Amount likhein.');
    if (renewing && d.months < 1) throw new Error('Months kam az kam 1.');
    const made = await db.postEntry(c.id, {
      date: d.date, enteredBy: d.enteredBy,
      renew: renewing ? { from: d.from, months: d.months, amount: d.bill, seenExpiry: c.expiry || '' } : null,
      pay: paying ? { amount: d.amount, discount: d.discount, method: d.method, note: d.note } : null
    });
    setTimeout(() => showSlip(made[made.length - 1]), 0);
  });
}

function slipText(t) {
  const c = S.customers.find(x => x.id === t.customerId);
  return [business(), `${t.type === 'bill' ? 'Invoice' : 'Receipt'}: ${t.no}`, `Date: ${t.date}`, `Customer: ${t.customerName}`,
    t.type === 'bill' ? `Package: ${t.packageName} (${t.from} to ${t.to})` : `Method: ${t.method}`,
    `Amount: ${rs(t.amount)}`, t.discount ? `Discount: ${rs(t.discount)}` : '', `Balance: ${rs(t.balanceAfter)}`,
    c?.expiry ? `Valid till: ${c.expiry}` : '', `Entered by: ${t.enteredBy}`, t.voided ? '*** VOID ***' : '', S.settings.footer || ''].filter(Boolean);
}

function showSlip(t) {
  const c = S.customers.find(x => x.id === t.customerId), lines = slipText(t), d = $('#dlg');
  $('#print').innerHTML = `<h3>${h(lines[0])}</h3><p>${h(S.settings.contact || '')}</p><table>${lines.slice(1).map(l => `<tr><td>${h(l)}</td></tr>`).join('')}</table>`;
  d.innerHTML = `<h2>${h(t.no)}</h2><p>${lines.map(h).join('<br>')}</p><div class="bar">
    <button class="primary" id="doPrint">Print / PDF</button>
    ${waNumber(c?.phone) ? `<a href="https://wa.me/${waNumber(c.phone)}?text=${encodeURIComponent(lines.join('\n'))}" target="_blank" rel="noopener"><button type="button">WhatsApp</button></a>` : ''}
    <button id="close">Close</button></div>`;
  $('#doPrint').onclick = () => window.print();
  $('#close').onclick = () => d.close();
  if (!d.open) d.showModal();
}

function reminderText(c) {
  const d = daysLeft(c);
  const status = d === null ? 'expire hone wala hai' : d < 0 ? `${-d} din pehle expire ho chuka hai` : d === 0 ? 'aaj expire ho raha hai' : `${d} din mein expire hoga`;
  return fillTemplate(S.settings.reminderText || DEFAULT_REMINDER, { name: c.name, expiry: c.expiry || '-', days: d ?? '', status,
    fee: rs(c.fee), balance: rs(c.balance), package: c.packageName || '', business: business() });
}
function reminder(c) {
  const n = waNumber(c.phone);
  if (!n) return toast('Phone number nahi hai.');
  window.open(`https://wa.me/${n}?text=${encodeURIComponent(reminderText(c))}`, '_blank', 'noopener');
}

async function history(c) {
  const list = (await db.customerTxns(c.id)).sort((a, b) => b.date.localeCompare(a.date) || b.no.localeCompare(a.no));
  const d = $('#dlg');
  const rows = list.map(t => `<tr class="${t.voided ? 'void' : ''}"><td>${h(t.no)}</td><td>${h(t.date)}</td><td>${rs(t.amount)}</td><td>${rs(t.balanceAfter)}</td></tr>`);
  d.innerHTML = `<h2>${h(c.name)} — history</h2><p class="muted">${h(c.packageName || '')} · expiry ${h(c.expiry || '-')} (${h(expiryText(c))}) · baqaya ${rs(c.balance)}</p>
    <div class="wrap">${table(['No', 'Date', 'Amount', 'Balance'], rows)}</div>
    <p class="bar"><button class="primary" id="doPrint">Print statement</button><button id="close">Close</button></p>`;
  $('#print').innerHTML = `<h3>${h(business())}</h3><p>Statement: ${h(c.name)}<br>${h(c.phone || '')}<br>Baqaya: ${rs(c.balance)}</p>
    <table>${list.filter(t => !t.voided).map(t => `<tr><td>${h(t.date)} ${h(t.no)}<br>${t.type === 'bill' ? 'Invoice' : 'Received'} ${rs(t.amount)} | Bal ${rs(t.balanceAfter)}</td></tr>`).join('')}</table>`;
  $('#doPrint').onclick = () => window.print();
  $('#close').onclick = () => d.close();
  d.showModal();
}

// ---------- pages ----------
const table = (heads, rows, cls = '') => `<table class="${cls}"><thead><tr>${heads.map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${heads.length}">Koi record nahi.</td></tr>`}</tbody></table>`;
const stat = (label, value) => `<div class="stat"><span>${label}</span><strong>${value}</strong></div>`;
const btn = (act, id, text, cls = '') => `<button class="sm ${cls}" data-act="${act}" data-id="${h(id)}">${text}</button>`;

function customerRows(list) {
  return table(['Customer', 'Package', 'Expiry', 'Balance', 'Partner', ''], list.map(c => {
    const st = statusOf(c);
    return `<tr><td><b>${h(c.name)}</b><small>${h([c.pppoe, c.phone, c.area].filter(Boolean).join(' · '))}</small></td>
      <td>${h(c.packageName)}<small>${rs(c.fee)}</small></td>
      <td>${h(c.expiry || '-')}<br><span class="tag ${st}">${LABEL[st]}</span><small class="days ${st}">${h(expiryText(c))}</small></td>
      <td>${rs(c.balance)}</td><td>${h(c.partner)}</td>
      <td class="acts">${btn('pay', c.id, 'Pay', 'primary')} ${btn('renew', c.id, 'Renew')} ${btn('wa', c.id, 'WhatsApp')} ${btn('history', c.id, 'History')} ${btn('edit', c.id, 'Edit')} ${btn('toggle', c.id, c.disconnected ? 'Reconnect' : 'Disconnect')}${isAdmin() ? ' ' + btn('delCustomer', c.id, 'Delete', 'danger') : ''}</td></tr>`;
  }), 'cards cust');
}

const visible = () => sortCustomers(filterCustomers(S.customers, { q: S.q, partner: S.fPartner, pkg: S.fPkg, area: S.fArea, status: S.filter, when: S.fWhen }), S.sort);
const rwList = () => sortCustomers(filterCustomers(S.customers, { when: S.rw, partner: S.rwPartner }), 'expiry');
const opts = (list, cur) => list.map(([v, t]) => `<option value="${h(v)}" ${cur === v ? 'selected' : ''}>${h(t)}</option>`).join('');

function refreshCustomers() {
  const list = visible(), shown = list.slice(0, S.limit);
  $('#list').innerHTML = customerRows(shown);
  $('#count').innerHTML = `Dikh rahe: <b>${shown.length}</b> / ${list.length} &nbsp;(total customers: <b>${S.customers.length}</b>) · Monthly total: ${rs(sum(list, 'fee'))} · Baqaya: ${rs(sum(list.filter(c => c.balance > 0), 'balance'))}
    ${list.length > shown.length ? '<button class="sm" data-act="more">Aur dikhayen</button>' : ''}`;
}

const live = () => S.txns.filter(t => !t.voided);
const sum = (list, k = 'amount') => list.reduce((n, x) => n + (x[k] || 0), 0);
const rangeText = () => (S.from === S.to ? S.from : `${S.from} se ${S.to}`);

function recoveryView() {
  const f = S.r, q = f.q.trim().toLowerCase();
  const base = S.txns.filter(t =>
    (!f.partner || (t.partner || 'Unassigned') === f.partner) &&
    (!f.by || t.enteredBy === f.by) &&
    (!f.method || (t.type === 'payment' && t.method === f.method)) &&
    (!q || `${t.customerName} ${t.no} ${t.note || ''}`.toLowerCase().includes(q)));
  const items = base.filter(t => f.type === 'all' || t.type === f.type)
    .sort((a, b) => b.date.localeCompare(a.date) || b.no.localeCompare(a.no));
  const pays = base.filter(t => t.type === 'payment' && !t.voided);
  const bills = base.filter(t => t.type === 'bill' && !t.voided);
  const total = sum(pays);
  const split = (title, keyOf, seed = []) => {
    const m = new Map(seed.map(k => [k, { n: 0, amt: 0 }]));
    pays.forEach(t => { const k = keyOf(t) || '-', o = m.get(k) || { n: 0, amt: 0 }; o.n++; o.amt += t.amount; m.set(k, o); });
    return `<div class="card"><h2>${title}</h2>${table(['Name', 'Receipts', 'Amount', '%'], [...m].map(([k, o]) =>
      `<tr><td>${h(k)}</td><td>${o.n}</td><td>${rs(o.amt)}</td><td>${total ? Math.round(o.amt * 100 / total) : 0}%</td></tr>`))}</div>`;
  };
  return {
    items,
    sum: `<div class="stats">${stat('Total recovery', rs(total))}${stat('Receipts', pays.length)}${stat('Discount', rs(sum(pays, 'discount')))}${stat('Invoices (billed)', rs(sum(bills)))}</div>
      <div class="grid2">${split('Partner wise recovery', t => t.partner || 'Unassigned', partners())}${split('Kis ne wasool kiya', t => t.enteredBy)}${split('Method wise', t => t.method)}</div>`,
    list: table(['No', 'Date', 'Customer', 'Amount', 'Partner', 'Entered by', ''], items.map(t =>
      `<tr class="${t.voided ? 'void' : ''}"><td>${h(t.no)}</td><td>${h(t.date)}</td><td>${h(t.customerName)}</td><td>${rs(t.amount)}<small>${h(t.type === 'bill' ? 'Invoice' : t.method)}${t.discount ? ' · discount ' + rs(t.discount) : ''}</small></td>
      <td>${h(t.partner)}</td><td>${h(t.enteredBy)}</td><td>${btn('slip', t.id, 'View')}${isAdmin() && !t.voided ? ' ' + btn('void', t.id, 'Void', 'danger') : ''}</td></tr>`))
  };
}
function refreshRecovery() {
  const v = recoveryView();
  $('#rsum').innerHTML = v.sum; $('#rlist').innerHTML = v.list;
}
function setPreset(p) {
  const t = today();
  if (p === 'today') [S.from, S.to] = [t, t];
  else if (p === 'month') [S.from, S.to] = monthBounds(t.slice(0, 7));
  else if (p === 'last') {
    const [y, m] = t.split('-').map(Number);
    [S.from, S.to] = monthBounds(new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7));
  }
  watchDates();
}

const pages = {
  dashboard() {
    const f = o => filterCustomers(S.customers, o), pays = live().filter(t => t.type === 'payment');
    const attention = sortCustomers(S.customers.filter(c => ['due', 'expired'].includes(statusOf(c))), 'expiry').reverse().slice(0, 30);
    const d7 = f({ when: 'd7' }), bal = f({ status: 'balance' });
    return `<p class="muted">Dates: ${rangeText()} (upar se badal sakte hain)</p><div class="stats">
      ${stat('Total customers', S.customers.length)}${stat('Active', f({ status: 'running' }).length)}${stat('Expiring (3 din)', f({ status: 'due' }).length)}
      ${stat('Aaj expire', f({ when: 'today' }).length)}${stat('Agle 7 din', `${d7.length} · ${rs(sum(d7, 'fee'))}`)}${stat('Expired', f({ status: 'expired' }).length)}
      ${stat('Disconnected', f({ status: 'off' }).length)}${stat('Total baqaya', `${rs(sum(bal, 'balance'))} (${bal.length})`)}
      ${stat('Aaj ki recovery', rs(sum(pays.filter(t => t.date === today()))))}${stat('Recovery (dates)', rs(sum(pays)))}
      ${stat('Kharcha (dates)', rs(sum(S.expenses)))}${stat('Net (dates)', rs(sum(pays) - sum(S.expenses)))}</div>
      <h2>Expiring / expired (naye pehle)</h2><div class="wrap">${customerRows(attention)}</div>`;
  },
  customers() {
    const all = S.customers, n = o => filterCustomers(all, o).length;
    const chip = (v, label, count) => `<button class="chip ${S.filter === v ? 'on' : ''}" data-chip="${v}">${label} <b>${count}</b></button>`;
    const pkgs = [...new Set([...S.packages.map(p => p.name), ...all.map(c => c.packageName).filter(Boolean)])].sort();
    const areas = [...new Set(all.map(c => c.area).filter(Boolean))].sort();
    const pk = groupSummary(all, c => c.packageName, S.packages.map(p => p.name));
    return `<div class="chips">${chip('', 'Total customers', all.length)}${chip('running', 'Active', n({ status: 'running' }))}${chip('due', 'Expiring (3 din)', n({ status: 'due' }))}
      ${chip('expired', 'Expired', n({ status: 'expired' }))}${chip('off', 'Disconnected', n({ status: 'off' }))}${chip('balance', 'Baqaya wale', n({ status: 'balance' }))}</div>
      <div class="bar"><input type="search" id="q" placeholder="Name, phone, PPPoE, area, package…" value="${h(S.q)}">
        <select id="fPkg">${opts([['', 'All packages'], ...pkgs.map(p => [p, p]), ['__none', '(Bina package)']], S.fPkg)}</select>
        <select id="fArea">${opts([['', 'All areas'], ...areas.map(p => [p, p]), ['__none', '(Bina area)']], S.fArea)}</select>
        <select id="fPartner">${opts([['', 'All partners'], ...partners().map(p => [p, p])], S.fPartner)}</select>
        <select id="fWhen">${opts([['', 'Expiry: sab'], ['expired', 'Expired'], ['today', 'Aaj expire'], ['d3', '3 din mein'], ['d7', '7 din mein'], ['d15', '15 din mein'], ['d30', '30 din mein'], ['month', 'Is mahine expire'], ['nodate', 'Expiry nahi']], S.fWhen)}</select>
        <select 
