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
        <select id="fSort">${opts([['name', 'Sort: Naam'], ['expiry', 'Sort: Expiry (qareeb pehle)'], ['balance', 'Sort: Baqaya (zyada pehle)'], ['pkg', 'Sort: Package']], S.sort)}</select></div>
      <div class="bar"><button class="primary" data-act="newCustomer">+ Customer</button><button data-act="exportCustomers">Export CSV</button>
        <button data-act="clearFilters">Filters saaf</button></div>
      <details class="card"><summary><b>Package wise summary</b> (kisi package par click karein to filter lag jayega)</summary>
        <div class="wrap">${table(['Package', 'Customers', 'Active', 'Expiring', 'Expired', 'Disconnected', 'Monthly total', ''],
          pk.map(r => `<tr><td><b>${h(r.key || '(Bina package)')}</b></td><td>${r.total}</td><td>${r.active}</td><td>${r.due}</td><td>${r.expired}</td><td>${r.off}</td><td>${rs(r.monthly)}</td><td>${btn('pickPkg', r.key || '__none', 'Dekhein')}</td></tr>`))}</div></details>
      <p class="muted" id="count"></p><div class="wrap" id="list"></div>`;
  },
  renewals() {
    const all = S.customers, list = rwList(), cnt = k => filterCustomers(all, { when: k, partner: S.rwPartner }).length;
    const chip = (v, label) => `<button class="chip ${S.rw === v ? 'on' : ''}" data-rw="${v}">${label} <b>${cnt(v)}</b></button>`;
    const phones = list.filter(c => waNumber(c.phone)).length;
    return `<p class="muted">Expiry ke hisaab se customers. Renew karte hi customer is list se hat jata hai.</p>
      <div class="chips">${chip('upto7', 'Action zaroori (expired + 7 din)')}${chip('expired', 'Expired')}${chip('today', 'Aaj')}${chip('d3', '3 din')}${chip('d7', '7 din')}${chip('d15', '15 din')}${chip('d30', '30 din')}</div>
      <div class="bar"><select id="rwPartner">${opts([['', 'All partners'], ...partners().map(p => [p, p])], S.rwPartner)}</select>
        <button class="primary" data-act="nextReminder" ${phones ? '' : 'disabled'}>WhatsApp reminder: agla (${Math.min(S.rwIdx, phones)}/${phones})</button>
        <button data-act="resetReminders">Dobara shuru</button><button data-act="exportRenewals">Export CSV</button></div>
      <div class="stats">${stat('Customers', list.length)}${stat('Expected renewal', rs(sum(list, 'fee')))}${stat('Purana baqaya', rs(sum(list.filter(c => c.balance > 0), 'balance')))}${stat('Bina phone', list.length - phones)}</div>
      <div class="wrap" style="margin-top:10px">${customerRows(list.slice(0, 200))}</div>${list.length > 200 ? `<p class="muted">Pehle 200 dikh rahe hain; baqi ke liye CSV export karein.</p>` : ''}`;
  },
  recovery() {
    const v = recoveryView(), f = S.r;
    const opt = (list, cur) => list.map(([val, t]) => `<option value="${h(val)}" ${cur === val ? 'selected' : ''}>${h(t)}</option>`).join('');
    const who = [...new Set(S.txns.map(t => t.enteredBy).filter(Boolean))].sort().map(x => [x, x]);
    return `<p class="muted">Dates: ${rangeText()} (upar se badal sakte hain)</p>
      <div class="bar"><button class="primary" data-act="newRecovery">+ Recovery</button><button data-act="exportTxns">Export CSV</button></div>
      <div class="bar"><input type="search" id="rq" placeholder="Customer ya receipt no…" value="${h(f.q)}">
        <select id="rtype">${opt([['payment', 'Recovery (receipts)'], ['bill', 'Invoices'], ['all', 'Sab']], f.type)}</select>
        <select id="rpartner">${opt([['', 'All partners'], ...partners().map(p => [p, p]), ['Unassigned', 'Unassigned']], f.partner)}</select>
        <select id="rmethod">${opt([['', 'All methods'], ...['Cash', 'Easypaisa', 'JazzCash', 'Bank', 'Other'].map(x => [x, x])], f.method)}</select>
        <select id="rby">${opt([['', 'All users'], ...who], f.by)}</select></div>
      <div id="rsum">${v.sum}</div><h2>Entries</h2><div class="wrap" id="rlist">${v.list}</div>`;
  },
  expenses() {
    return `<p class="muted">Dates: ${rangeText()}</p><div class="bar"><button class="primary" data-act="newExpense">+ Expense</button><button data-act="exportExpenses">Export CSV</button><b>Total: ${rs(sum(S.expenses))}</b></div>
      <div class="stats">${CATS.map(c => [c, sum(S.expenses.filter(e => e.category === c))]).filter(x => x[1]).map(([c, v]) => stat(c, rs(v))).join('')}</div>
      <h2>Entries</h2><div class="wrap">${table(['Date', 'Category', 'Detail', 'Amount', 'Partner', 'Entered by', ''], [...S.expenses].reverse().map(e =>
      `<tr><td>${h(e.date)}</td><td>${h(e.category)}</td><td>${h(e.detail)}</td><td>${rs(e.amount)}</td><td>${h(e.partner)}</td><td>${h(e.enteredBy)}</td><td>${isAdmin() ? btn('delExpense', e.id, 'Delete', 'danger') : ''}</td></tr>`))}</div>`;
  },
  complaints() {
    const all = S.complaints, list = all.filter(x => !S.cf || x.status === S.cf).sort((a, b) => (a.status === 'Done') - (b.status === 'Done') || b.date.localeCompare(a.date));
    const chip = (v, count) => `<button class="chip ${S.cf === v ? 'on' : ''}" data-cf="${v}">${v || 'Sab'} <b>${count}</b></button>`;
    return `<div class="chips">${chip('', all.length)}${['Open', 'In progress', 'Done'].map(v => chip(v, all.filter(x => x.status === v).length)).join('')}</div>
      <div class="bar"><button class="primary" data-act="newComplaint">+ Complaint</button></div>
      <div class="wrap">${table(['Date', 'Customer', 'Problem', 'Assigned', 'Status', ''], list.map(x =>
      `<tr><td>${h(x.date)}</td><td>${h(x.customerName)}</td><td style="white-space:normal">${h(x.problem)}</td><td>${h(x.assignee)}</td><td><span class="tag ${x.status === 'Done' ? 'active' : 'due'}">${h(x.status)}</span></td>
      <td>${btn('editComplaint', x.id, 'Update')}${isAdmin() ? ' ' + btn('delComplaint', x.id, 'Delete', 'danger') : ''}</td></tr>`))}</div>`;
  },
  reports() {
    const grp = (title, rows, label) => `<h2>${title}</h2><div class="wrap">${table([label, 'Customers', 'Active', 'Expiring', 'Expired', 'Disconnected', 'Monthly total', 'Baqaya'],
      rows.map(r => `<tr><td><b>${h(r.key || '(none)')}</b></td><td>${r.total}</td><td>${r.active}</td><td>${r.due}</td><td>${r.expired}</td><td>${r.off}</td><td>${rs(r.monthly)}</td><td>${rs(r.baqaya)}</td></tr>`))}</div>`;
    const rows = partnerReport(partners(), S.customers, S.txns, S.expenses);
    return `<p class="muted">Dates: ${rangeText()}</p><div class="bar"><button data-act="exportReport">Export CSV</button></div><div class="wrap">${table(
      ['Partner', 'Users', 'Active now', 'Package total', 'Billed', 'Received', 'Expense', 'Net'],
      rows.map(r => `<tr><td><b>${h(r.name)}</b></td><td>${r.users}</td><td>${r.active}</td><td>${rs(r.packageTotal)}</td><td>${rs(r.billed)}</td><td>${rs(r.received)}</td><td>${rs(r.expense)}</td><td><b>${rs(r.net)}</b></td></tr>`))}</div>
      <p>Net = Received − Expense. "Shared" kharcha partners mein barabar taqseem hota hai.</p>
      ${grp('Package wise (abhi ki halat)', groupSummary(S.customers, c => c.packageName, S.packages.map(p => p.name)), 'Package')}
      ${grp('Area wise (abhi ki halat)', groupSummary(S.customers, c => c.area), 'Area')}`;
  },
  tools() {
    return `<div class="card"><h2>MikroTik script</h2><p>Expired users disable, paid users enable. File Router mein upload karke <code>/import file-name=isp-sync.rsc</code> chalayein.</p>
      <div class="bar"><label>Grace days <input id="grace" type="number" min="0" value="0"></label><button class="primary" data-act="mikrotik">Download .rsc</button></div></div>
      ${isAdmin() ? `<div class="card"><h2>Import customers (CSV ya Excel/Sheet se paste)</h2>
      <p>Pehli row mein column ke naam likhein: Name, Phone, Address, Area, PPPoE, Package, Fee, Partner, Expiry, Balance. Date DD/MM/YYYY ya YYYY-MM-DD. Excel mein <b>Save as CSV</b>. Import se pehle check screen aati hai.</p>
      <div class="bar"><button data-act="template">Template</button><input type="file" id="csv" accept=".csv,.tsv,.txt"></div>
      <label>Ya Excel / Google Sheet ka data (header ke sath) yahan paste karein<textarea id="paste" rows="4">${h(S.paste)}</textarea></label>
      <p><button data-act="importPaste">Paste kiya hua check karein</button></p></div>
      <div class="card"><h2>Backup</h2><button data-act="backup">Download full backup (JSON)</button></div>` : ''}
      <div class="card"><h2>My password</h2><button data-act="password">Change password</button></div>`;
  },
  settings() {
    if (!canSettings()) return '<p>Access nahi hai.</p>';
    return `<div class="bar"><button class="primary" data-act="business">Business & partners</button></div>
      <h2>Packages</h2><div class="bar"><button data-act="newPackage">+ Package</button></div>
      <div class="wrap">${table(['Name', 'Price', ''], S.packages.map(p => `<tr><td>${h(p.name)}</td><td>${rs(p.price)}</td><td>${btn('editPackage', p.id, 'Edit')} ${btn('delPackage', p.id, 'Delete', 'danger')}</td></tr>`))}</div>
      ${isAdmin() ? `<h2>Users</h2><div class="bar"><button data-act="newUser">+ User</button></div>
      <div class="wrap">${table(['Name', 'Login', 'Type', 'Settings', 'Status', ''], S.users.map(u => `<tr><td>${h(u.name)}</td><td>${h(u.username)}</td><td>${h(u.role)}</td><td>${u.role === 'admin' || u.canSettings ? 'Yes' : 'No'}</td><td>${u.active ? 'Active' : 'Blocked'}</td><td>${u.id === db.myUid() ? '' : btn('editUser', u.id, 'Edit')}</td></tr>`))}</div>` : ''}`;
  }
};

// ---------- actions ----------
const find = (list, id) => list.find(x => x.id === id);
const del = async (path, what) => { if (confirm(what + ' delete karein?')) await db.remove(path); };

function packageForm(p = {}) {
  form('Package', [{ name: 'name', label: 'Name (e.g. 10 Mbps)', value: p.name, required: true }, { name: 'price', label: 'Price', type: 'number', min: 0, value: p.price, required: true }],
    d => p.id ? db.update('packages/' + p.id, d) : db.add('packages', d));
}
function complaintForm(x = {}) {
  form('Complaint', [
    { name: 'customerName', label: 'Customer', type: 'select', options: [...new Set([x.customerName, ...S.customers.map(c => c.name)].filter(Boolean))].sort(), value: x.customerName, full: true },
    { name: 'problem', label: 'Problem', value: x.problem, required: true, full: true },
    { name: 'assignee', label: 'Assigned to', value: x.assignee },
    { name: 'status', label: 'Status', type: 'select', options: ['Open', 'In progress', 'Done'], value: x.status },
    byField()
  ], d => x.id ? db.update('complaints/' + x.id, d) : db.add('complaints', { ...d, date: today() }));
}

const actions = {
  newCustomer: () => customerForm(),
  edit: id => customerForm(find(S.customers, id)),
  toggle: async id => {
    const c = find(S.customers, id);
    if (!confirm(`${c.name} ko ${c.disconnected ? 'reconnect' : 'disconnect'} karein?`)) return;
    await db.update('customers/' + id, { disconnected: !c.disconnected });
    toast(c.disconnected ? 'Reconnect ho gaya' : 'Disconnect ho gaya');
  },
  more: () => { S.limit += 100; refreshCustomers(); },
  pickPkg: id => { S.fPkg = id; S.filter = ''; S.fWhen = ''; S.limit = 100; render(); scrollTo(0, 0); },
  clearFilters: () => { Object.assign(S, { q: '', filter: '', fPartner: '', fPkg: '', fArea: '', fWhen: '', sort: 'name', limit: 100 }); render(); },
  nextReminder: () => {
    const list = rwList().filter(c => waNumber(c.phone));
    if (!list.length) return toast('Is list mein kisi ka phone number nahi.');
    if (S.rwIdx >= list.length) { S.rwIdx = 0; toast('List khatam, dobara shuru ho gayi.'); }
    reminder(list[S.rwIdx++]); render();
  },
  resetReminders: () => { S.rwIdx = 0; render(); },
  exportRenewals: () => download(`renewals-${today()}.csv`, toCSV([['Name', 'Phone', 'PPPoE', 'Package', 'Fee', 'Expiry', 'Days left', 'Balance', 'Partner', 'Area'],
    ...rwList().map(c => [c.name, c.phone, c.pppoe, c.packageName, c.fee, c.expiry, daysLeft(c) ?? '', c.balance, c.partner, c.area])])),
  pay: id => entryForm(find(S.customers, id), false),
  renew: id => entryForm(find(S.customers, id), true),
  wa: id => reminder(find(S.customers, id)),
  history: id => history(find(S.customers, id)),
  delCustomer: id => del('customers/' + id, find(S.customers, id).name),
  slip: id => showSlip(find(S.txns, id)),
  void: async id => { if (confirm(id + ' void karein?')) await db.voidTxn(id, S.me.name); },
  newExpense: () => form('New expense', [
    { name: 'date', label: 'Date', type: 'date', value: today(), required: true },
    { name: 'category', label: 'Category', type: 'select', options: CATS },
    { name: 'amount', label: 'Amount', type: 'number', min: 1, required: true },
    { name: 'partner', label: 'Partner', type: 'select', options: ['Shared', ...partners()] },
    { name: 'detail', label: 'Detail', full: true }, byField()
  ], d => db.add('expenses', d)),
  delExpense: id => del('expenses/' + id, 'Expense'),
  newComplaint: () => complaintForm(),
  editComplaint: id => complaintForm(find(S.complaints, id)),
  delComplaint: id => del('complaints/' + id, 'Complaint'),
  newPackage: () => packageForm(),
  editPackage: id => packageForm(find(S.packages, id)),
  delPackage: id => del('packages/' + id, 'Package'),
  business: () => form('Business', [
    { name: 'business', label: 'Business name', value: business(), full: true },
    { name: 'contact', label: 'Phone / address (receipt par)', value: S.settings.contact, full: true },
    { name: 'footer', label: 'Receipt footer', value: S.settings.footer, full: true },
    { name: 'partners', label: 'Partners (comma se alag)', value: partners().join(', '), full: true },
    { name: 'reminderText', label: 'WhatsApp reminder text ({name} {package} {status} {expiry} {days} {fee} {balance} {business})', type: 'textarea', value: S.settings.reminderText || DEFAULT_REMINDER, full: true }
  ], d => db.set('settings/main', { ...d, partners: d.partners.split(',').map(x => x.trim()).filter(Boolean) })),
  newUser: () => form('New user', [
    { name: 'name', label: 'Full name', required: true },
    { name: 'username', label: 'Username', required: true },
    { name: 'password', label: 'Password (min 6)', type: 'password', required: true },
    { name: 'role', label: 'Account type', type: 'select', options: ['staff', 'admin'] },
    { name: 'canSettings', label: 'Settings dikhayen', type: 'checkbox', full: true }
  ], d => db.createStaff(d.username, d.password, { name: d.name, role: d.role, canSettings: d.canSettings, active: true })),
  editUser: id => {
    const u = find(S.users, id);
    form('Edit user', [
      { name: 'name', label: 'Full name', value: u.name, required: true },
      { name: 'role', label: 'Account type', type: 'select', options: ['staff', 'admin'], value: u.role },
      { name: 'canSettings', label: 'Settings dikhayen', type: 'checkbox', value: u.canSettings },
      { name: 'active', label: 'Active (untick = block)', type: 'checkbox', value: u.active }
    ], d => db.update('users/' + id, d));
  },
  password: () => form('Change password', [
    { name: 'old', label: 'Old password', type: 'password', required: true },
    { name: 'next', label: 'New password', type: 'password', required: true }
  ], d => db.changePassword(d.old, d.next)),
  exportCustomers: () => download('customers.csv', toCSV([['name', 'phone', 'address', 'area', 'pppoe', 'package', 'fee', 'partner', 'expiry', 'days left', 'balance', 'status', 'connection', 'device', 'install date', 'note'],
    ...visible().map(c => [c.name, c.phone, c.address, c.area, c.pppoe, c.packageName, c.fee, c.partner, c.expiry, daysLeft(c) ?? '', c.balance, LABEL[statusOf(c)], c.connType, c.device, c.installDate, c.note])])),
  exportTxns: () => download(`recovery-${S.from}_${S.to}.csv`, toCSV([['No', 'Type', 'Date', 'Customer', 'Amount', 'Discount', 'Method', 'Partner', 'Entered by', 'Note', 'Void'],
    ...recoveryView().items.map(t => [t.no, t.type, t.date, t.customerName, t.amount, t.discount, t.method, t.partner, t.enteredBy, t.note, t.voided ? 'VOID' : ''])])),
  newRecovery: () => {
    const sorted = [...S.customers].sort((x, y) => x.name.localeCompare(y.name)), byLabel = new Map();
    for (const c of sorted) {
      let label = `${c.name}${c.pppoe ? ' — ' + c.pppoe : c.phone ? ' — ' + c.phone : ''}`, n = 1;
      while (byLabel.has(label)) label = `${c.name} — ${c.pppoe || c.phone || ''} #${++n}`;
      byLabel.set(label, c);
    }
    const d = form('New recovery', [
      { name: 'customer', label: 'Customer (naam ya PPPoE likhein, list se chunein)', type: 'pick', options: [...byLabel.keys()], full: true, required: true },
      { name: 'amount', label: 'Amount received', type: 'number', min: 0, value: 0, required: true },
      { name: 'discount', label: 'Discount', type: 'number', min: 0, value: 0 },
      { name: 'method', label: 'Method', type: 'select', options: ['Cash', 'Easypaisa', 'JazzCash', 'Bank', 'Other'] },
      { name: 'date', label: 'Date', type: 'date', value: today(), required: true },
      { name: 'note', label: 'Note', full: true }, byField()
    ], async x => {
      const c = byLabel.get(x.customer);
      if (!c) throw new Error('Customer list mein se chunein.');
      if (x.amount <= 0 && x.discount <= 0) throw new Error('Amount likhein.');
      const made = await db.postEntry(c.id, { date: x.date, enteredBy: x.enteredBy, renew: null, pay: { amount: x.amount, discount: x.discount, method: x.method, note: x.note } });
      setTimeout(() => showSlip(made[0]), 0);
    });
    const f = $('form', d);
    f.elements.customer.oninput = e => { const c = byLabel.get(e.target.value); if (c) f.elements.amount.value = Math.max(c.balance || 0, 0); };
  },
  importPaste: () => { if (!S.paste.trim()) return toast('Pehle data paste karein.'); startImport(S.paste); },
  exportExpenses: () => download(`expenses-${S.from}_${S.to}.csv`, toCSV([['Date', 'Category', 'Detail', 'Amount', 'Partner', 'Entered by'],
    ...S.expenses.map(e => [e.date, e.category, e.detail, e.amount, e.partner, e.enteredBy])])),
  exportReport: () => download(`report-${S.from}_${S.to}.csv`, toCSV([['Partner', 'Users', 'Active now', 'Package total', 'Billed', 'Received', 'Expense', 'Net'],
    ...partnerReport(partners(), S.customers, S.txns, S.expenses).map(r => [r.name, r.users, r.active, r.packageTotal, r.billed, r.received, Math.round(r.expense), Math.round(r.net)])])),
  mikrotik: () => download('isp-sync.rsc', mikrotikScript(S.customers, Number($('#grace').value) || 0), 'text/plain'),
  template: () => download('customers-template.csv', toCSV([['name', 'phone', 'address', 'area', 'pppoe', 'package', 'fee', 'partner', 'expiry', 'balance', 'connection', 'device', 'note'],
    ['Ali Khan', '03001234567', 'House 1', 'Latifabad', 'ali01', '10 Mbps', 1500, partners()[0], today(), 0, 'Fiber', 'ZTEG12345678', '']])),
  backup: async () => {
    const out = {};
    for (const c of ['customers', 'packages', 'txns', 'expenses', 'complaints']) out[c] = await db.getAll(c);
    download(`isp-backup-${today()}.json`, JSON.stringify(out, null, 1), 'application/json');
  }
};

async function readText(file) {
  const buf = await file.arrayBuffer(), u = new Uint8Array(buf);
  if (u[0] === 0xFF && u[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf);
  if (u[0] === 0xFE && u[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf);
  return new TextDecoder('utf-8').decode(buf);
}

function startImport(text) {
  const d = $('#dlg'), existing = S.customers.map(c => c.pppoe).filter(Boolean);
  const show = dp => {
    const res = buildImport(text, { partners: partners(), existing, defaultPartner: dp });
    const newPk = new Map();
    if (res.error) {
      d.innerHTML = `<h2>Import nahi ho saka</h2><p>${h(res.error)}</p><p><button id="close">Close</button></p>`;
      $('#close').onclick = () => d.close();
      return;
    }
    const known = new Set(S.packages.map(p => p.name.toLowerCase()));
    for (const r of res.good) if (r.packageName && !known.has(r.packageName.toLowerCase()) && !newPk.has(r.packageName.toLowerCase())) newPk.set(r.packageName.toLowerCase(), { name: r.packageName, price: r.fee });
    d.innerHTML = `<h2>Import check</h2>
      <p><b>${res.good.length}</b> customers import honge, <b>${res.bad.length}</b> rows skip hongi.</p>
      <p style="font-size:13px;color:var(--muted)">Columns: ${res.mapping.map(h).join(' · ')}</p>
      ${res.partnerGuess ? `<p>${res.partnerGuess} rows ka partner naam Settings se match nahi hua; unhe neeche wale partner par daala jayega.</p>` : ''}
      ${newPk.size ? `<label class="check"><input type="checkbox" id="mkpk" checked>Naye packages Settings mein bana dein: ${[...newPk.values()].map(p => h(p.name) + ' (' + p.price + ')').join(', ')}</label>` : ''}
      <label>Default partner<select id="dp">${partners().map(p => `<option ${p === dp ? 'selected' : ''}>${h(p)}</option>`).join('')}</select></label>
      ${res.bad.length ? `<h2>Skip hone wali rows</h2><div class="wrap" style="max-height:180px;overflow:auto">${table(['Row', 'Wajah'], res.bad.slice(0, 50).map(b => `<tr><td>${b.line}</td><td style="white-space:normal">${h(b.why)}</td></tr>`))}</div>
        ${res.bad.length > 50 ? `<p>…aur ${res.bad.length - 50} rows.</p>` : ''}<p><button id="dlBad">Skip rows CSV mein download</button></p>` : ''}
      <p id="prog"></p><div class="bar"><button class="primary" id="go" ${res.good.length ? '' : 'disabled'}>${res.good.length} customers import karein</button><button id="close">Cancel</button></div>`;
    $('#close').onclick = () => d.close();
    $('#dp').onchange = e => show(e.target.value);
    const dl = $('#dlBad');
    if (dl) dl.onclick = () => download('skipped-rows.csv', toCSV([[...res.head, 'Wajah'], ...res.bad.map(b => [...b.row, b.why])]));
    $('#go').onclick = async () => {
      const go = $('#go'); go.disabled = true;
      let done = 0;
      try {
        if (!navigator.onLine) throw new Error('Internet nahi hai.');
        const rows = res.good.map(r => ({ ...r, enteredBy: S.me.name,
          packageName: S.packages.find(p => p.name.toLowerCase() === r.packageName.toLowerCase())?.name || r.packageName }));
        if ($('#mkpk')?.checked) for (const p of newPk.values()) await db.add('packages', p);
        await db.importCustomers(rows, n => { done = n; $('#prog').textContent = `${n} / ${rows.length} ho gaye…`; });
        S.paste = ''; d.close(); toast(`${rows.length} customers import ho gaye`); render();
      } catch (e) {
        go.disabled = false;
        fail(new Error(`${done} customers ho chuke, phir error: ${e.code === 'permission-denied' ? 'Permission nahi hai' : e.message}. Dobara import se pehle Customers list dekh lein.`));
      }
    };
  };
  show(partners()[0]);
  if (!d.open) d.showModal();
}

// ---------- shell ----------
function render() {
  if (!S.me) return;
  const fid = ['q', 'rq', 'paste'].includes(document.activeElement?.id) ? document.activeElement.id : null;
  const tabs = ['dashboard', 'customers', 'renewals', 'recovery', 'expenses', 'complaints', 'reports', 'tools', ...(canSettings() ? ['settings'] : [])];
  if (!tabs.includes(S.page)) S.page = 'dashboard';
  $('#app').innerHTML = `<header><b>${h(business())}</b><input type="date" id="from" value="${S.from}"><input type="date" id="to" value="${S.to}"><select id="preset"><option value="">Quick</option><option value="today">Aaj</option><option value="month">Is mahine</option><option value="last">Pichla mahina</option></select><span>${h(S.me.name)}</span><button data-act="logout">Logout</button></header>
    <nav>${tabs.map(t => `<button data-page="${t}" class="${t === S.page ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</nav>
    <main>${pages[S.page]()}</main>`;
  if (S.page === 'customers') refreshCustomers();
  if (fid && $('#' + fid)) { const el = $('#' + fid); el.focus(); el.setSelectionRange?.(el.value.length, el.value.length); }
}

$('#app').addEventListener('click', async e => {
  const page = e.target.closest('[data-page]');
  if (page) { S.page = page.dataset.page; return render(); }
  const chip = e.target.closest('[data-chip]'), rw = e.target.closest('[data-rw]'), cf = e.target.closest('[data-cf]');
  if (chip) { S.filter = chip.dataset.chip; S.limit = 100; return render(); }
  if (rw) { S.rw = rw.dataset.rw; S.rwIdx = 0; return render(); }
  if (cf) { S.cf = cf.dataset.cf; return render(); }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  try {
    if (b.dataset.act === 'logout') return await db.logout();
    await actions[b.dataset.act](b.dataset.id);
  } catch (err) { fail(err); }
});
$('#app').addEventListener('input', e => {
  if (e.target.id === 'q') { S.q = e.target.value; S.limit = 100; refreshCustomers(); }
  if (e.target.id === 'rq') { S.r.q = e.target.value; refreshRecovery(); }
  if (e.target.id === 'paste') S.paste = e.target.value;
});
$('#app').addEventListener('change', async e => {
  const { id, value } = e.target;
  if (['fPartner', 'fPkg', 'fArea', 'fWhen'].includes(id)) { S[id] = value; S.limit = 100; refreshCustomers(); }
  if (id === 'fSort') { S.sort = value; refreshCustomers(); }
  if (id === 'rwPartner') { S.rwPartner = value; S.rwIdx = 0; render(); }
  const rkey = { rtype: 'type', rpartner: 'partner', rmethod: 'method', rby: 'by' }[id];
  if (rkey) { S.r[rkey] = value; refreshRecovery(); }
  if ((id === 'from' || id === 'to') && value) {
    S[id] = value;
    if (S.from > S.to) { if (id === 'from') S.to = S.from; else S.from = S.to; }
    watchDates();
  }
  if (id === 'preset' && value) setPreset(value);
  if (id === 'csv' && e.target.files[0]) {
    try { const text = await readText(e.target.files[0]); e.target.value = ''; startImport(text); } catch (err) { fail(err); }
  }
});

const bind = key => data => { S[key] = data; render(); };

function watchDates() {
  monthUnsubs.forEach(u => u());
  S.txns = []; S.expenses = [];
  render();
  monthUnsubs = ['txns', 'expenses'].map(c => db.watchRange(c, S.from, S.to, bind(c), fail));
}

function stop() { [...unsubs, ...monthUnsubs].forEach(u => u()); unsubs = []; monthUnsubs = []; }

function loginScreen() {
  $('#app').innerHTML = `<form class="login card"><h2>ISP Manager — Login</h2><input name="u" placeholder="Username ya email" required autocomplete="username">
    <input name="p" type="password" placeholder="Password" required autocomplete="current-password"><button class="primary">Login</button></form>`;
  $('form.login').onsubmit = async e => {
    e.preventDefault();
    try { await db.login(e.target.u.value, e.target.p.value); }
    catch { toast('Username ya password galat hai.'); }
  };
}

function start() {
  let profileUnsub;
  db.watchAuth(user => {
    profileUnsub?.(); stop(); S.me = null; $('#dlg').close();
    if (!user) return loginScreen();
    let started = false, wasAdmin = false;
    profileUnsub = db.watchDoc('users/' + user.uid, me => {
      if (!me || !me.active) {
        stop(); S.me = null; started = false;
        $('#app').innerHTML = `<div class="card login"><h2>Access nahi hai</h2><p>Admin se kahein. Pehla admin banane ke liye Firestore mein <code>users</code> collection ke andar ye Document ID use karein:</p><code>${h(user.uid)}</code><button id="out">Logout</button></div>`;
        $('#out').onclick = db.logout;
        return;
      }
      S.me = me;
      if (!started || wasAdmin !== isAdmin()) {
        stop(); started = true; wasAdmin = isAdmin(); S.users = [];
        unsubs = [
          ...['customers', 'packages', 'complaints'].map(c => db.watchAll(c, bind(c), fail)),
          db.watchDoc('settings/main', s => { S.settings = s || {}; render(); }, fail),
          ...(isAdmin() ? [db.watchAll('users', bind('users'), fail)] : [])
        ];
        watchDates();
      } else render();
    }, fail);
  });
}

if (db.configured) start();
else $('#app').innerHTML = '<div class="card login"><h2>Setup baqi hai</h2><p><code>firebase-config.js</code> mein apna Firebase config paste karein. README.md dekhein.</p></div>';
