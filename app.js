import * as db from './db.js';
import * as files from './pdf.js';
import { today, statusOf, renewBase, addMonths, monthBounds, partnerReport, toCSV, buildImport, waNumber, mikrotikScript,
  daysLeft, expiryText, filterCustomers, sortCustomers, groupSummary, fillTemplate, DEFAULT_REMINDER, reminderStatus,
  overlappingBill, sameDayEntry, ledger, parseContacts, DEFAULT_CONTACTS, profitReport, txnCost, costRatio, expenseFor, remainingRenewals } from './logic.js';

const $ = (s, el = document) => el.querySelector(s);
const h = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rs = n => 'Rs ' + Math.round(n || 0).toLocaleString('en-PK');
const CATS = ['Equipment', 'Fuel', 'Wire / Fiber', 'Router / ONU', 'Bandwidth', 'Salary', 'Rent', 'Electricity', 'Other'];
const LABEL = { active: 'Active', due: 'Expiring', expired: 'Expired', off: 'Disconnected' };

const S = { me: null, page: 'dashboard', from: monthBounds(today().slice(0, 7))[0], to: monthBounds(today().slice(0, 7))[1],
  r: { q: '', partner: '', method: '', by: '', type: 'payment' }, paste: '', q: '', filter: '', fPartner: '', fPkg: '', fArea: '', fWhen: '', sort: 'name', limit: 100,
  rw: 'upto7', rwPartner: '', cf: '', menu: false, dPartner: '', dWin: 3, pPartner: '',
  customers: [], packages: [], txns: [], expenses: [], complaints: [], users: [], settings: {} };
let unsubs = [], monthUnsubs = [];

const isAdmin = () => S.me?.role === 'admin';
const canSettings = () => isAdmin() || S.me?.canSettings === true;
const partners = () => S.settings.partners?.length ? S.settings.partners : ['Rafiq', 'FaheeM'];
const provider = () => S.settings.provider || 'Gemnet Enterprise Solutions';
const subtitle = () => S.settings.subtitle ?? 'Sub-dealer service';
const contacts = () => parseContacts(S.settings.contacts || DEFAULT_CONTACTS);
const terms = () => S.settings.terms || 'Please pay before the expiry date. Your package runs until 12:00 PM on the expiry date and is then suspended until renewed.';
const business = () => S.settings.business || provider();

function toast(msg) {
  document.getElementById('toast')?.remove();      // always rebuilt, so a form reset can never delete it
  const t = document.createElement('div');
  t.id = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; t.style.display = 'block';
  ($('#dlg').open ? $('#dlg') : document.body).appendChild(t);
  clearTimeout(toast.t); toast.t = setTimeout(() => t.remove(), 4000);
}
const fail = e => { console.error(e); toast(e.code === 'permission-denied' ? 'Permission nahi hai: Firestore rules dobara publish karein (README) ya admin se login karein.' : e.message + (e.code ? ` (${e.code})` : '')); };
const nextSerial = () => Math.max(0, ...S.customers.map(c => Number(c.serial) || 0)) + 1;
const pkgCost = c => Number(S.packages.find(p => p.name.toLowerCase() === String(c.packageName || '').toLowerCase())?.cost) || 0;
const payCost = (c, amount, discount, monthlyFee) => Math.round((amount + (discount || 0)) * costRatio({ ...c, fee: monthlyFee || c.fee }, S.packages));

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
  if (type === 'hint') return `<p class="hint full">${h(label)}</p>`;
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
      if (x.type === 'hint') continue;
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
    { name: 'serial', label: 'Serial no.', type: 'number', min: 0, value: c.serial || (c.id ? 0 : nextSerial()) },
    { name: 'name', label: 'Name', value: c.name, required: true },
    { name: 'phone', label: 'Phone (03xx…)', value: c.phone },
    { name: 'email', label: 'Email (reminder ke liye, optional)', type: 'email', value: c.email },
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
    if (data.serial && S.customers.some(x => x.id !== c.id && Number(x.serial) === data.serial)) throw new Error(`Serial ${data.serial} pehle se kisi aur customer ka hai.`);
    if (!data.serial && !c.id) data.serial = nextSerial();
    const same = data.phone && S.customers.find(x => x.id !== c.id && waNumber(x.phone) && waNumber(x.phone) === waNumber(data.phone));
    if (same && !confirm(`Ye number "${same.name}" ke naam par pehle se hai. Phir bhi save karein?`)) throw new Error('Save nahi kiya.');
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

function confirmPaymentDup(hist, date, amount) {
  const dup = amount > 0 && sameDayEntry(hist, { type: 'payment', date, amount });
  if (dup && !confirm(`${rs(amount)} ki receipt ${dup.no} is tareekh par pehle se bani hui hai. Phir bhi nayi receipt banani hai?`)) throw new Error('Nayi receipt nahi banayi.');
}

function entryForm(c, renewing) {
  const from = renewBase(c);
  const pc = pkgCost(c);
  form(`${renewing ? 'Renew' : 'Receive payment'} — ${c.name} (baqaya ${rs(c.balance)})`, [
    ...(pc ? [{ type: 'hint', label: `Package cost Rs ${pc}/month · customer fee ${rs(c.fee)} · profit ${rs(c.fee - pc)}/month` }] : []),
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
    const hist = await db.customerTxns(c.id);
    if (renewing) {
      const ov = overlappingBill(hist, d.from, addMonths(d.from, d.months, c.billDay));
      if (ov) throw new Error(`Is muddat ka invoice pehle se mojood hai: ${ov.no} (${ov.from} se ${ov.to}). Naya invoice nahi banaya. Wo ghalat tha to Recovery mein Invoices chun kar usay Void karein.`);
      const again = sameDayEntry(hist, { type: 'bill', date: d.date });
      if (again && !confirm(`Is customer ka invoice ${again.no} (${rs(again.amount)}) is tareekh par pehle se ban chuka hai. Phir bhi naya invoice banana hai?`)) throw new Error('Naya invoice nahi banaya.');
      const ahead = daysLeft(c);
      if (ahead > 7 && !confirm(`Is customer ki expiry ${c.expiry} tak hai (${ahead} din baqi). Advance renew karna hai?`)) throw new Error('Renew cancel kar diya.');
    }
    if (paying) confirmPaymentDup(hist, d.date, d.amount);
    const made = await db.postEntry(c.id, {
      date: d.date, enteredBy: d.enteredBy,
      renew: renewing ? { from: d.from, months: d.months, amount: d.bill, seenExpiry: c.expiry || '' } : null,
      pay: paying ? { amount: d.amount, discount: d.discount, method: d.method, note: d.note, cost: payCost(c, d.amount, d.discount, renewing && d.months > 0 && d.bill > 0 ? d.bill / d.months : c.fee) } : null
    });
    setTimeout(() => showSlip(made[made.length - 1]), 0);
  });
}

function slipText(t) {
  const c = S.customers.find(x => x.id === t.customerId);
  return [provider(), `${t.type === 'bill' ? 'Invoice' : 'Receipt'}: ${t.no}`, `Date: ${t.date}`, `Customer: ${t.customerName}`,
    t.type === 'bill' ? `Package: ${t.packageName} (${t.from} to ${t.to})` : `Method: ${t.method}`,
    `Amount: ${rs(t.amount)}`, t.discount ? `Discount: ${rs(t.discount)}` : '', `Balance: ${rs(t.balanceAfter)}`,
    c?.expiry ? `Valid till: ${c.expiry}` : '', `Entered by: ${t.enteredBy}`, t.voided ? '*** VOID ***' : ''].filter(Boolean);
}
const contactLines = () => ['Complain / Contact:', ...contacts().map(p => `${p.name}: ${p.phone}${p.note ? ' (' + p.note + ')' : ''}`)];

async function invoiceData(t) {
  const c = S.customers.find(x => x.id === t.customerId) || {}, bill = t.type === 'bill';
  let pair = t.pairNo ? (S.txns.find(x => x.no === t.pairNo) || await db.getTxn(t.pairNo).catch(() => null)) : null;
  if (pair?.voided) pair = null;
  return { provider: provider(), subtitle: subtitle(), contacts: contacts(), terms: terms(), kind: t.type, no: t.no, date: t.date,
    customer: { name: t.customerName, phone: c.phone, address: c.address, area: c.area, pppoe: c.pppoe, email: c.email },
    packageName: bill ? t.packageName : c.packageName, connType: c.connType, from: t.from, to: t.to,
    months: t.months || (bill && t.from ? files.monthsBetween(t.from, t.to) : 1),
    amount: t.amount, discount: bill ? (pair?.discount || 0) : (t.discount || 0), paid: bill ? (pair?.amount || 0) : t.amount,
    method: t.method, note: t.note, balanceAfter: bill && pair ? pair.balanceAfter : t.balanceAfter, validTill: bill ? t.to : c.expiry,
    enteredBy: t.enteredBy, voided: t.voided };
}

async function invoicePDF(t, share = false) {
  toast('PDF ban rahi hai…');
  const doc = await files.makeInvoicePDF(await invoiceData(t));
  const name = files.safeName(`${t.no} ${t.customerName}`) + '.pdf';
  if (share) {
    const f = files.pdfFile(doc, name);
    if (navigator.canShare?.({ files: [f] })) { await navigator.share({ files: [f], title: t.no }).catch(() => {}); return; }
    toast('Is device par share nahi ho sakta, PDF download ho rahi hai.');
  }
  doc.save(name);
}

function showSlip(t) {
  const c = S.customers.find(x => x.id === t.customerId), lines = slipText(t), d = $('#dlg'), cl = contactLines();
  $('#print').innerHTML = `<h3>${h(lines[0])}</h3><p>${h(subtitle())}</p><table>${lines.slice(1).map(l => `<tr><td>${h(l)}</td></tr>`).join('')}</table>
    <p style="margin-top:8px"><b>${h(cl[0])}</b><br>${cl.slice(1).map(h).join('<br>')}</p><p>${h(S.settings.footer || '')}</p>`;
  d.innerHTML = `<h2>${h(t.no)}</h2><div class="slip"><b>${h(lines[0])}</b><br>${lines.slice(1).map(h).join('<br>')}</div>
    <div class="bar"><button class="primary" id="pdf">Download PDF</button>${navigator.canShare ? '<button id="share">Share PDF</button>' : ''}
    ${waNumber(c?.phone) ? `<a href="https://wa.me/${waNumber(c.phone)}?text=${encodeURIComponent([...lines, '', ...cl].join('\n'))}" target="_blank" rel="noopener"><button type="button">WhatsApp text</button></a>` : ''}
    <button id="doPrint">Print slip</button><button id="close">Close</button></div>`;
  $('#pdf').onclick = () => invoicePDF(t).catch(fail);
  if ($('#share')) $('#share').onclick = () => invoicePDF(t, true).catch(fail);
  $('#doPrint').onclick = () => window.print();
  $('#close').onclick = () => d.close();
  if (!d.open) d.showModal();
}

function reminderText(c) {
  return fillTemplate(S.settings.reminderText || DEFAULT_REMINDER, { name: c.name, expiry: c.expiry || '-', days: daysLeft(c) ?? '', status: reminderStatus(c),
    fee: rs(c.fee), balance: rs(c.balance), package: c.packageName || '', business: provider() });
}
function reminder(c) {
  const n = waNumber(c.phone);
  if (!n) return toast('Phone number nahi hai.');
  window.open(`https://wa.me/${n}?text=${encodeURIComponent(reminderText(c))}`, '_blank', 'noopener');
  if (c.lastReminder !== today()) db.update('customers/' + c.id, { lastReminder: today() }).catch(() => {});
}
function mailReminder(c) {
  if (!c.email) return toast('Is customer ka email nahi hai.');
  location.href = `mailto:${c.email}?subject=${encodeURIComponent('Internet package reminder - ' + provider())}&body=${encodeURIComponent(reminderText(c))}`;
}

async function history(c) {
  const list = (await db.customerTxns(c.id)).sort((a, b) => b.date.localeCompare(a.date) || b.no.localeCompare(a.no));
  const { opening, running } = ledger(c, list), d = $('#dlg');
  const rows = list.map(t => `<tr class="${t.voided ? 'void' : ''}"><td>${h(t.no)}</td><td>${h(t.date)}</td><td>${t.type === 'bill' ? 'Invoice' : 'Received'}</td><td>${rs(t.amount)}</td><td>${running.has(t.no) ? rs(running.get(t.no)) : '-'}</td></tr>`);
  d.innerHTML = `<h2>${h(c.name)}</h2><p class="muted">${h(c.packageName || '')} · expiry ${h(c.expiry || '-')} (${h(expiryText(c))}) · baqaya ${rs(c.balance)}${opening ? ` · pehle ka baqaya ${rs(opening)}` : ''}</p>
    <div class="wrap">${table(['No', 'Date', 'Type', 'Amount', 'Balance'], rows)}</div>
    <p class="bar"><button class="primary" id="doPrint">Print statement</button><button id="close">Close</button></p>`;
  $('#print').innerHTML = `<h3>${h(provider())}</h3><p>Statement: ${h(c.name)}<br>${h(c.phone || '')}<br>Baqaya: ${rs(c.balance)}</p>
    <table>${list.filter(t => !t.voided).map(t => `<tr><td>${h(t.date)} ${h(t.no)}<br>${t.type === 'bill' ? 'Invoice' : 'Received'} ${rs(t.amount)} | Bal ${rs(running.get(t.no))}</td></tr>`).join('')}</table>`;
  $('#doPrint').onclick = () => window.print();
  $('#close').onclick = () => d.close();
  d.showModal();
}

// ---------- pages ----------
const ICON = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  customers: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c2 .7 3.2 2.4 3.5 5.2"/>',
  renewals: '<path d="M20 11a8 8 0 0 0-14.5-4.5M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.5 4.5M20 20v-4h-4"/>',
  recovery: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.8"/><path d="M6 12h.01M18 12h.01"/>',
  expenses: '<path d="M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h11"/><path d="M16 13.5h.01"/>',
  complaints: '<path d="M20 15a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z"/>',
  reports: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  tools: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16.5 9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.01"/>',
  off: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  cash: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.8"/>',
  wallet: '<path d="M3 7a2 2 0 0 1 2-2h12v4"/><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M16 13.5h2"/>',
  trend: '<path d="m3 17 6-6 4 4 8-8M15 7h6v6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'
};
ICON.profit = ICON.trend;
const svg = n => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICON[n] || ''}</svg>`;
const signal = n => `<span class="sig s${n}" aria-hidden="true"><i></i><i></i><i></i><i></i></span>`;
function bars(c) {
  const st = statusOf(c), d = daysLeft(c);
  if (st === 'expired' || st === 'off' || d == null) return 0;
  return d > 15 ? 4 : d >= 8 ? 3 : d >= 4 ? 2 : 1;
}

const table = (heads, rows, cls = '') => `<table class="${cls}"><thead><tr>${heads.map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr class="empty"><td colspan="${heads.length}">Koi record nahi.</td></tr>`}</tbody></table>`;
const stat = (label, value, o = {}) => `<div class="stat ${o.tone || ''}">${o.icon ? `<i class="bub">${svg(o.icon)}</i>` : ''}<div><span>${label}</span><strong>${value}</strong>${o.sub ? `<em>${o.sub}</em>` : ''}</div></div>`;
const btn = (act, id, text, cls = '') => `<button class="sm ${cls}" data-act="${act}" data-id="${h(id)}">${text}</button>`;

function customerRows(list) {
  return table(['Customer', 'Package', 'Expiry', 'Balance', 'Partner', ''], list.map(c => {
    const st = statusOf(c), sent = c.lastReminder === today();
    return `<tr><td>${c.serial ? `<span class="sr">${h(c.serial)}</span>` : ''}<b>${h(c.name)}</b><small>${h([c.pppoe, c.phone, c.area].filter(Boolean).join(' · '))}</small></td>
      <td>${h(c.packageName)}<small>${rs(c.fee)}</small></td>
      <td><div class="exp ${st}">${signal(bars(c))}<div>${h(c.expiry || '-')}<small class="days ${st}">${h(expiryText(c))}</small></div></div><span class="tag ${st}">${LABEL[st]}</span>${sent ? '<small class="sent">Reminder bheja gaya</small>' : ''}</td>
      <td>${rs(c.balance)}</td><td>${h(c.partner)}</td>
      <td class="acts">${btn('pay', c.id, 'Pay', 'primary')} ${btn('renew', c.id, 'Renew')} ${btn('wa', c.id, 'WhatsApp')}${c.email ? ' ' + btn('mail', c.id, 'Email') : ''} ${btn('history', c.id, 'History')} ${btn('edit', c.id, 'Edit')} ${btn('toggle', c.id, c.disconnected ? 'Reconnect' : 'Disconnect')}${isAdmin() ? ' ' + btn('delCustomer', c.id, 'Delete', 'danger') : ''}</td></tr>`;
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
const partnerSelect = (id, cur) => `<select id="${id}" aria-label="Partner">${opts([['', 'All partners'], ...partners().map(p => [p, p])], cur)}</select>`;
// Profit hisaab ek partner (ya sab) ke liye: recovery - package cost - kharcha (shared barabar)
function profitFor(partner) {
  const pays = live().filter(t => t.type === 'payment' && (!partner || t.partner === partner));
  const r = profitReport(pays, S.customers, S.packages, partners());
  const expense = expenseFor(S.expenses, partner, partners());
  return { pays, r, expense, net: r.total.profit - expense };
}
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
  const total = sum(pays), byId = new Map(S.customers.map(c => [c.id, c])), cost = pays.reduce((n, t) => n + txnCost(t, byId.get(t.customerId), S.packages), 0);
  const seen = new Map(), dups = new Set();
  [...S.txns].filter(t => !t.voided).sort((a, b) => a.no.localeCompare(b.no)).forEach(t => { const k = [t.type, t.customerId, t.date, t.amount].join('|'); if (seen.has(k)) dups.add(t.id); else seen.set(k, t.id); });
  const split = (title, keyOf, seed = []) => {
    const m = new Map(seed.map(k => [k, { n: 0, amt: 0 }]));
    pays.forEach(t => { const k = keyOf(t) || '-', o = m.get(k) || { n: 0, amt: 0 }; o.n++; o.amt += t.amount; m.set(k, o); });
    return `<div class="card"><h2>${title}</h2>${table(['Name', 'Receipts', 'Amount', '%'], [...m].map(([k, o]) =>
      `<tr><td>${h(k)}</td><td>${o.n}</td><td>${rs(o.amt)}</td><td>${total ? Math.round(o.amt * 100 / total) : 0}%</td></tr>`))}</div>`;
  };
  return {
    items, total, cost,
    sum: `<div class="stats">${stat('Total recovery', rs(total), { icon: 'cash', tone: 'brand' })}${stat('Receipts', pays.length, { icon: 'check' })}${stat('Discount', rs(sum(pays, 'discount')), { icon: 'trend' })}${stat('Invoices (billed)', rs(sum(bills)), { icon: 'calendar' })}${stat('Package cost', rs(cost), { icon: 'wallet', tone: 'warn' })}${stat('Profit', rs(total - cost), { icon: 'trend', tone: 'ok' })}</div>
      <div class="grid2">${split('Partner wise recovery', t => t.partner || 'Unassigned', partners())}${split('Kis ne wasool kiya', t => t.enteredBy)}${split('Method wise', t => t.method)}</div>`,
    list: table(['No', 'Date', 'Customer', 'Amount', 'Partner', 'Entered by', ''], items.map(t =>
      `<tr class="${t.voided ? 'void' : ''}"><td>${h(t.no)}</td><td>${h(t.date)}</td><td>${h(t.customerName)}</td><td>${rs(t.amount)}<small>${h(t.type === 'bill' ? 'Invoice' : t.method)}${t.discount ? ' · discount ' + rs(t.discount) : ''}${t.edited ? ' · edited' : ''}${dups.has(t.id) ? ' · <span class="tag due">Duplicate?</span>' : ''}</small></td>
      <td>${h(t.partner)}</td><td>${h(t.enteredBy)}</td><td class="acts">${btn('slip', t.id, 'View')}${isAdmin() && !t.voided ? ' ' + btn('editTxn', t.id, 'Edit') + ' ' + btn('void', t.id, 'Void', 'danger') : ''}${isAdmin() ? ' ' + btn('delTxn', t.id, 'Delete', 'danger') : ''}</td></tr>`))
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

// ---------- charts ----------
const fmtK = n => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(Math.round(n));
function trendChart(pays) {
  const a = Date.parse(S.from), b = Date.parse(S.to), span = Math.round((b - a) / 864e5) + 1, monthly = span > 62, m = new Map();
  if (monthly) { const d = new Date(a); d.setUTCDate(1); while (d.getTime() <= b) { m.set(d.toISOString().slice(0, 7), 0); d.setUTCMonth(d.getUTCMonth() + 1); } }
  else for (let i = 0; i < span; i++) m.set(new Date(a + i * 864e5).toISOString().slice(0, 10), 0);
  pays.forEach(t => { const k = monthly ? t.date.slice(0, 7) : t.date; if (m.has(k)) m.set(k, m.get(k) + t.amount); });
  const keys = [...m.keys()], vals = [...m.values()], max = Math.max(...vals, 1), W = 560, H = 190, L = 38, B = 22, T = 8, n = keys.length;
  if (!sum(pays)) return '<p class="empty-note">Is muddat mein koi recovery nahi.</p>';
  const bw = (W - L - 4) / n, ch = H - B - T;
  const grid = [0, .5, 1].map(f => { const y = T + ch - ch * f; return `<line x1="${L}" x2="${W}" y1="${y}" y2="${y}" class="gl"/><text x="${L - 5}" y="${y + 3.5}" text-anchor="end">${fmtK(max * f)}</text>`; }).join('');
  const rects = vals.map((v, i) => { const hh = Math.max(v ? 2 : 0, ch * v / max); return `<rect x="${(L + i * bw + bw * .15).toFixed(1)}" y="${(T + ch - hh).toFixed(1)}" width="${Math.max(1, bw * .7).toFixed(1)}" height="${hh.toFixed(1)}" rx="1.5"><title>${keys[i]}: ${rs(v)}</title></rect>`; }).join('');
  const lab = (i, anchor) => `<text x="${anchor === 'end' ? W : anchor === 'start' ? L : (L + W) / 2}" y="${H - 5}" text-anchor="${anchor}">${keys[i].slice(monthly ? 0 : 5)}</text>`;
  return `<svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="Recovery trend">${grid}${rects}${lab(0, 'start')}${n > 2 ? lab(Math.floor(n / 2), 'middle') : ''}${n > 1 ? lab(n - 1, 'end') : ''}</svg>`;
}
function donut(all) {
  const k = { active: 0, due: 0, expired: 0, off: 0 };
  all.forEach(c => k[statusOf(c)]++);
  const colors = { active: 'var(--ok)', due: 'var(--warn)', expired: 'var(--bad)', off: 'var(--muted2)' }, tot = all.length || 1;
  let at = 0;
  const stops = Object.keys(k).map(s => { const from = at; at += k[s] * 100 / tot; return `${colors[s]} ${from}% ${at}%`; }).join(',');
  return `<div class="donut-wrap"><div class="donut" style="background:${all.length ? `conic-gradient(${stops})` : 'var(--line)'}"><div><b>${all.length}</b><span>customers</span></div></div>
    <ul class="legend">${Object.keys(k).map(s => `<li><i style="background:${colors[s]}"></i>${LABEL[s]}<b>${k[s]}</b></li>`).join('')}</ul></div>`;
}
function hbars(rows, fmt = v => v) {
  const max = Math.max(...rows.map(r => r[1]), 1);
  if (!rows.length || !rows.some(r => r[1])) return '<p class="empty-note">Abhi data nahi.</p>';
  return `<ul class="hbars">${rows.map(([k, v]) => `<li><span>${h(k)}</span><div class="track"><div style="width:${(v * 100 / max).toFixed(1)}%"></div></div><b>${fmt(v)}</b></li>`).join('')}</ul>`;
}

const pages = {
  dashboard() {
    const P = S.dPartner, win = S.dWin, cust = S.customers.filter(c => !P || c.partner === P);
    const f = o => filterCustomers(cust, o), { pays, r: pr, expense, net } = profitFor(P);
    const near = f({ when: 'd' + win }), bal = f({ status: 'balance' });
    const attention = sortCustomers([...f({ status: 'expired' }), ...near], 'expiry').reverse().slice(0, 30);
    const pk = groupSummary(cust, c => c.packageName, []).sort((a, b) => b.total - a.total).slice(0, 6).map(x => [x.key || '(Bina package)', x.total]);
    const allPays = profitFor('').pays, byPartner = partners().map(p => [p, sum(allPays.filter(t => t.partner === p))]);
    const un = sum(allPays.filter(t => !partners().includes(t.partner))); if (un) byPartner.push(['Unassigned', un]);
    const flow = (label, val, strong) => `<tr class="${strong ? 'flow-sum' : ''}"><td>${label}</td><td>${rs(val)}</td></tr>`;
    return `<div class="bar">${partnerSelect('dPartner', P)}
        <select id="dWin" aria-label="Near to expired">${opts([['3', 'Near to expired: 3 din'], ['7', 'Near to expired: 7 din'], ['10', 'Near to expired: 10 din']], String(win))}</select></div>
      <div class="stats lead">
      ${stat('Total customers', cust.length, { icon: 'customers', tone: 'brand' })}
      ${stat('Aaj ki recovery', rs(sum(pays.filter(t => t.date === today()))), { icon: 'cash', tone: 'ok' })}
      ${stat('Recovery (dates)', rs(sum(pays)), { icon: 'trend' })}
      ${stat('Total baqaya', rs(sum(bal, 'balance')), { icon: 'wallet', tone: 'warn', sub: bal.length + ' customers' })}</div>
      <div class="stats">
      ${stat('Active', f({ status: 'running' }).length, { icon: 'check', tone: 'ok' })}
      ${stat('Near to expire (' + win + ' din)', near.length, { icon: 'clock', tone: 'warn', sub: rs(sum(near, 'fee')) + ' expected' })}
      ${stat('Aaj expire', f({ when: 'today' }).length, { icon: 'calendar', tone: 'warn' })}
      ${stat('Expired', f({ status: 'expired' }).length, { icon: 'alert', tone: 'bad' })}
      ${stat('Disconnected', f({ status: 'off' }).length, { icon: 'off' })}</div>
      <div class="dash">
        <section class="card wide"><h2>Profit hisaab ${P ? '(' + h(P) + ')' : '(sab partners)'} · ${h(rangeText())}</h2>
          <div class="flow">${table(['Detail', 'Amount'], [flow('Total recovery', pr.total.recovery), flow('− Package cost', pr.total.cost), flow('= Gross profit', pr.total.profit), flow('− Kharcha' + (P ? ' (apna + shared ka aadha)' : ' (shared barabar taqseem)'), expense), flow('= Bacha hua profit', net, true)])}</div>
          ${P ? '' : `<div class="wrap" style="margin-top:12px">${table(['Partner', 'Recovery', 'Package', 'Kharcha', 'Bacha hua profit'], pr.byPartner.map(x => { const e = expenseFor(S.expenses, x.key, partners()); return `<tr><td><b>${h(x.key)}</b></td><td>${rs(x.recovery)}</td><td>${rs(x.cost)}</td><td>${rs(e)}</td><td><b>${rs(x.profit - e)}</b></td></tr>`; }))}</div>`}</section>
        <section class="card wide"><h2>Recovery trend</h2>${trendChart(pays)}</section>
        <section class="card"><h2>Customers ki halat</h2>${donut(cust)}</section>
        <section class="card"><h2>Packages (customers)</h2>${hbars(pk)}</section>
        <section class="card"><h2>Partner wise recovery</h2>${hbars(byPartner, rs)}</section>
      </div>
      <h2 class="sec">Near to expired (${win} din) aur expired</h2><div class="wrap">${customerRows(attention)}</div>`;
  },
  profit() {
    const P = S.pPartner, { r, expense, net } = profitFor(P), T = r.total, margin = T.recovery ? Math.round(T.profit * 100 / T.recovery) : 0;
    const cust = S.customers.filter(c => !P || c.partner === P), rem = remainingRenewals(cust, S.packages);
    const pkgInfo = k => S.packages.find(p => p.name === k);
    return `${!S.packages.some(p => p.cost) ? `<div class="note">${svg('alert')}<p><b>Package cost set nahi.</b> Settings &gt; Packages mein har package ka company rate (cost) likhein, tab hi profit sahi aayega.</p></div>`
      : r.noCost ? `<div class="note">${svg('alert')}<p>${r.noCost} receipts ke package ki cost maloom nahi, un mein poori recovery profit ginti hai.</p></div>` : ''}
      <div class="bar">${partnerSelect('pPartner', P)}<button data-act="exportProfit">Export</button></div>
      <p class="muted">Profit = wasool hui raqam − package cost − kharcha. Shared kharcha partners mein barabar taqseem hota hai.</p>
      <div class="stats lead">${stat('Total recovery', rs(T.recovery), { icon: 'cash', tone: 'brand', sub: T.n + ' receipts' })}${stat('Package cost', rs(T.cost), { icon: 'wallet', tone: 'warn' })}
        ${stat('Kharcha', rs(expense), { icon: 'expenses' })}${stat('Bacha hua profit', rs(net), { icon: 'trend', tone: net < 0 ? 'bad' : 'ok', sub: margin + '% gross margin' })}</div>
      <div class="note">${svg('calendar')}<p><b>Is mahine baqi renewals:</b> ${rem.n} users · renewal ${rs(rem.fee)} · package ${rs(rem.cost)} · estimate profit ${rs(rem.profit)}. Sab renew ho gaye to is mahine ka kul profit lagbhag <b>${rs(net + rem.profit)}</b> ho sakta hai; aage kharcha hua to ye aage peeche ho sakta hai.</p></div>
      ${P ? '' : `<h2 class="sec">Partner wise</h2><div class="wrap">${table(['Partner', 'Receipts', 'Recovery', 'Package cost', 'Profit', 'Kharcha', 'Net'], r.byPartner.map(x => {
        const e = expenseFor(S.expenses, x.key, partners());
        return `<tr><td><b>${h(x.key)}</b></td><td>${x.n}</td><td>${rs(x.recovery)}</td><td>${rs(x.cost)}</td><td>${rs(x.profit)}</td><td>${rs(e)}</td><td><b>${rs(x.profit - e)}</b></td></tr>`; }))}</div>`}
      <h2 class="sec">Package wise</h2><div class="wrap">${table(['Package', 'Price', 'Cost', 'Receipts', 'Recovery', 'Package cost', 'Profit'], r.byPackage.map(x =>
        `<tr><td><b>${h(x.key)}</b></td><td>${pkgInfo(x.key) ? rs(pkgInfo(x.key).price) : '-'}</td><td>${pkgInfo(x.key)?.cost ? rs(pkgInfo(x.key).cost) : '-'}</td><td>${x.n}</td><td>${rs(x.recovery)}</td><td>${rs(x.cost)}</td><td><b>${rs(x.profit)}</b></td></tr>`))}</div>
      <h2 class="sec">Recovered customers</h2><div class="wrap">${table(['Serial', 'Customer', 'Package', 'Receipts', 'Recovery', 'Package cost', 'Profit'], r.byCustomer.slice(0, 150).map(x =>
        `<tr><td>${h(x.serial)}</td><td><b>${h(x.name)}</b></td><td>${h(x.pkg)}</td><td>${x.n}</td><td>${rs(x.recovery)}</td><td>${rs(x.cost)}</td><td>${rs(x.profit)}</td></tr>`))}</div>
      ${r.byCustomer.length > 150 ? '<p class="muted">Pehle 150 dikh rahe hain; sab ke liye Export karein.</p>' : ''}`;
  },
  customers() {
    const all = S.customers, n = o => filterCustomers(all, o).length;
    const chip = (v, label, count) => `<button class="chip ${S.filter === v ? 'on' : ''}" data-chip="${v}">${label} <b>${count}</b></button>`;
    const pkgs = [...new Set([...S.packages.map(p => p.name), ...all.map(c => c.packageName).filter(Boolean)])].sort();
    const areas = [...new Set(all.map(c => c.area).filter(Boolean))].sort();
    const pk = groupSummary(all, c => c.packageName, S.packages.map(p => p.name));
    return `<div class="chips">${chip('', 'Total customers', all.length)}${chip('running', 'Active', n({ status: 'running' }))}${chip('expired', 'Expired', n({ status: 'expired' }))}
      <select id="fWhen" class="chipsel ${S.fWhen ? 'on' : ''}" aria-label="Near to expired">${opts([['', 'Near to expired'], ['d3', '3 din mein (' + n({ when: 'd3' }) + ')'], ['d7', '7 din mein (' + n({ when: 'd7' }) + ')'], ['d10', '10 din mein (' + n({ when: 'd10' }) + ')']], S.fWhen)}</select></div>
      <div class="bar"><input type="search" id="q" placeholder="Serial, name, phone, PPPoE, area…" value="${h(S.q)}">
        <select id="fPkg">${opts([['', 'All packages'], ...pkgs.map(p => [p, p]), ['__none', '(Bina package)']], S.fPkg)}</select>
        <select id="fArea">${opts([['', 'All areas'], ...areas.map(p => [p, p]), ['__none', '(Bina area)']], S.fArea)}</select>
        <select id="fPartner">${opts([['', 'All partners'], ...partners().map(p => [p, p])], S.fPartner)}</select>
        <select id="fSort">${opts([['name', 'Sort: Naam'], ['expiry', 'Sort: Expiry (qareeb pehle)'], ['balance', 'Sort: Baqaya (zyada pehle)'], ['pkg', 'Sort: Package'], ['serial', 'Sort: Serial no.']], S.sort)}</select></div>
      <div class="bar"><button class="primary" data-act="newCustomer">+ Customer</button><button data-act="exportCustomers">Export</button>
        <button data-act="clearFilters">Filters saaf</button></div>
      <details class="card"><summary><b>Package wise summary</b> <span class="muted">(kisi package par click karein to filter lag jayega)</span></summary>
        <div class="wrap">${table(['Package', 'Customers', 'Active', 'Expiring', 'Expired', 'Disconnected', 'Monthly total', ''],
          pk.map(r => `<tr><td><b>${h(r.key || '(Bina package)')}</b></td><td>${r.total}</td><td>${r.active}</td><td>${r.due}</td><td>${r.expired}</td><td>${r.off}</td><td>${rs(r.monthly)}</td><td>${btn('pickPkg', r.key || '__none', 'Dekhein')}</td></tr>`))}</div></details>
      <p class="muted" id="count"></p><div class="wrap" id="list"></div>`;
  },
  renewals() {
    const all = S.customers, list = rwList(), cnt = k => filterCustomers(all, { when: k, partner: S.rwPartner }).length;
    const chip = (v, label) => `<button class="chip ${S.rw === v ? 'on' : ''}" data-rw="${v}">${label} <b>${cnt(v)}</b></button>`;
    const phones = list.filter(c => waNumber(c.phone)), pending = phones.filter(c => c.lastReminder !== today());
    return `<div class="note">${svg('clock')}<p><b>Reminders:</b> jin ki expiry mein 3 din ya kam hain unhe roz reminder jata hai, har din ek din kam hota hua. Package expiry wale din <b>dopahar 12 baje</b> tak chalta hai, uske baad expired. Neeche se WhatsApp / Email bhejein, ya Tools page par automatic reminders lagayein.</p></div>
      <div class="chips">${chip('d3', 'Reminder (0-3 din)')}${chip('upto7', 'Action zaroori (expired + 7 din)')}${chip('expired', 'Expired')}${chip('today', 'Aaj')}${chip('d7', '7 din')}${chip('d15', '15 din')}${chip('d30', '30 din')}</div>
      <div class="bar"><select id="rwPartner">${opts([['', 'All partners'], ...partners().map(p => [p, p])], S.rwPartner)}</select>
        <button class="primary" data-act="nextReminder" ${pending.length ? '' : 'disabled'}>WhatsApp: agla reminder (${pending.length} baqi)</button>
        <button data-act="exportRenewals">Export</button></div>
      <div class="stats">${stat('Customers', list.length, { icon: 'customers' })}${stat('Expected renewal', rs(sum(list, 'fee')), { icon: 'cash', tone: 'brand' })}${stat('Purana baqaya', rs(sum(list.filter(c => c.balance > 0), 'balance')), { icon: 'wallet', tone: 'warn' })}${stat('Bina phone', list.length - phones.length, { icon: 'off' })}</div>
      <div class="wrap" style="margin-top:12px">${customerRows(list.slice(0, 200))}</div>${list.length > 200 ? `<p class="muted">Pehle 200 dikh rahe hain; baqi ke liye export karein.</p>` : ''}`;
  },
  recovery() {
    const v = recoveryView(), f = S.r;
    const opt = (list, cur) => list.map(([val, t]) => `<option value="${h(val)}" ${cur === val ? 'selected' : ''}>${h(t)}</option>`).join('');
    const who = [...new Set(S.txns.map(t => t.enteredBy).filter(Boolean))].sort().map(x => [x, x]);
    return `<div class="bar"><button class="primary" data-act="newRecovery">+ Recovery</button><button data-act="exportTxns">Export</button></div>
      <div class="bar"><input type="search" id="rq" placeholder="Customer ya receipt no…" value="${h(f.q)}">
        <select id="rtype">${opt([['payment', 'Recovery (receipts)'], ['bill', 'Invoices'], ['all', 'Sab']], f.type)}</select>
        <select id="rpartner">${opt([['', 'All partners'], ...partners().map(p => [p, p]), ['Unassigned', 'Unassigned']], f.partner)}</select>
        <select id="rmethod">${opt([['', 'All methods'], ...['Cash', 'Easypaisa', 'JazzCash', 'Bank', 'Other'].map(x => [x, x])], f.method)}</select>
        <select id="rby">${opt([['', 'All users'], ...who], f.by)}</select></div>
      <div id="rsum">${v.sum}</div><h2 class="sec">Entries</h2><div class="wrap" id="rlist">${v.list}</div>`;
  },
  expenses() {
    return `<div class="bar"><button class="primary" data-act="newExpense">+ Expense</button><button data-act="exportExpenses">Export</button><b class="grow">Total: ${rs(sum(S.expenses))}</b></div>
      <div class="stats">${CATS.map(c => [c, sum(S.expenses.filter(e => e.category === c))]).filter(x => x[1]).map(([c, v]) => stat(c, rs(v), { icon: 'expenses' })).join('')}</div>
      <h2 class="sec">Partner ka hissa (Shared barabar taqseem)</h2><div class="wrap">${table(['Partner', 'Apna kharcha', 'Shared ka hissa', 'Total hissa'], [...partners(), ...(S.expenses.some(e => e.partner && e.partner !== 'Shared' && !partners().includes(e.partner)) ? ['Unassigned'] : [])].map(p => { const own = sum(S.expenses.filter(e => e.partner === p)), tot = expenseFor(S.expenses, p, partners()); return `<tr><td><b>${h(p)}</b></td><td>${rs(own)}</td><td>${rs(tot - own)}</td><td><b>${rs(tot)}</b></td></tr>`; }))}</div>
      <h2 class="sec">Entries</h2><div class="wrap">${table(['Date', 'Category', 'Detail', 'Amount', 'Partner', 'Entered by', ''], [...S.expenses].reverse().map(e =>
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
    const grp = (title, rows, label) => `<h2 class="sec">${title}</h2><div class="wrap">${table([label, 'Customers', 'Active', 'Expiring', 'Expired', 'Disconnected', 'Monthly total', 'Baqaya'],
      rows.map(r => `<tr><td><b>${h(r.key || '(none)')}</b></td><td>${r.total}</td><td>${r.active}</td><td>${r.due}</td><td>${r.expired}</td><td>${r.off}</td><td>${rs(r.monthly)}</td><td>${rs(r.baqaya)}</td></tr>`))}</div>`;
    const rows = partnerReport(partners(), S.customers, S.txns, S.expenses);
    return `<div class="bar"><button data-act="exportReport">Export partner report</button></div><div class="wrap">${table(
      ['Partner', 'Users', 'Active now', 'Package total', 'Billed', 'Received', 'Expense', 'Net'],
      rows.map(r => `<tr><td><b>${h(r.name)}</b></td><td>${r.users}</td><td>${r.active}</td><td>${rs(r.packageTotal)}</td><td>${rs(r.billed)}</td><td>${rs(r.received)}</td><td>${rs(r.expense)}</td><td><b>${rs(r.net)}</b></td></tr>`))}</div>
      <p class="muted">Net = Received − Expense. "Shared" kharcha partners mein barabar taqseem hota hai.</p>
      ${grp('Package wise (abhi ki halat)', groupSummary(S.customers, c => c.packageName, S.packages.map(p => p.name)), 'Package')}
      ${grp('Area wise (abhi ki halat)', groupSummary(S.customers, c => c.area), 'Area')}`;
  },
  tools() {
    return `<div class="grid2"><div class="card"><h2>MikroTik script</h2><p>Expired users disable, paid users enable. Expiry wale din dopahar 12 baje ke baad customer expired maana jata hai. File Router mein upload karke <code>/import file-name=isp-sync.rsc</code> chalayein.</p>
      <div class="bar"><label>Grace days <input id="grace" type="number" min="0" value="0"></label><button class="primary" data-act="mikrotik">Download .rsc</button></div></div>
      <div class="card"><h2>Automatic reminders</h2><p>Roz subah email (aur WhatsApp Cloud API) ke zariye reminders GitHub Actions se bheje ja sakte hain, computer ya phone khula rakhne ki zaroorat nahi. Setup ki guide <code>reminders/README.md</code> mein hai.</p></div></div>
      ${isAdmin() ? `<div class="card"><h2>Import customers</h2>
      <p>CSV ya <b>Excel (.xlsx)</b> file chunein, ya Excel / Google Sheet se copy karke neeche paste karein. Pehli row mein column ke naam: Name, Phone, Email, Address, Area, PPPoE, Package, Fee, Partner, Expiry, Balance. Date DD/MM/YYYY ya YYYY-MM-DD. Import se pehle check screen aati hai.</p>
      <div class="bar"><button data-act="template">Template (CSV)</button><input type="file" id="csv" accept=".csv,.tsv,.txt,.xlsx,.xls"></div>
      <label>Ya data yahan paste karein (header ke sath)<textarea id="paste" rows="4">${h(S.paste)}</textarea></label>
      <p><button data-act="importPaste">Paste kiya hua check karein</button></p></div>
      <div class="card"><h2>Serial numbers</h2><p>${S.customers.filter(c => !c.serial).length} customers ka serial number nahi hai. Admin login par ye khud (add hone ke order se) lag jate hain; agar reh gaye hon to is button se lagayein.</p>
      <button data-act="assignSerials" ${S.customers.some(c => !c.serial) ? '' : 'disabled'}>Serial lagayein</button></div>
      <div class="card"><h2>Backup</h2><p>Saare customers, entries aur expenses ki copy.</p><button data-act="backup">Download full backup (JSON)</button></div>` : ''}
      <div class="card"><h2>My password</h2><button data-act="password">Change password</button></div>`;
  },
  settings() {
    if (!canSettings()) return '<p>Access nahi hai.</p>';
    return `<div class="card"><h2>Business &amp; invoice</h2>
      <p><b>${h(provider())}</b> · ${h(subtitle())}</p>
      <p class="muted">Contacts (invoice par Complain / Contact): ${contacts().map(c => h(c.name)).join(', ')}</p>
      <button class="primary" data-act="business">Edit business, contacts &amp; reminder text</button></div>
      <h2 class="sec">Packages</h2><div class="bar"><button data-act="newPackage">+ Package</button></div>
      <div class="wrap">${table(['Name', 'Customer price', 'Package cost', 'Profit / month', ''], S.packages.map(p => `<tr><td>${h(p.name)}</td><td>${rs(p.price)}</td><td>${p.cost ? rs(p.cost) : '<span class="muted">set nahi</span>'}</td><td>${p.cost ? rs(p.price - p.cost) : '-'}</td><td>${btn('editPackage', p.id, 'Edit')} ${btn('delPackage', p.id, 'Delete', 'danger')}</td></tr>`))}</div>
      ${isAdmin() ? `<h2 class="sec">Users</h2><div class="bar"><button data-act="newUser">+ User</button></div>
      <div class="wrap">${table(['Name', 'Login', 'Type', 'Settings', 'Status', ''], S.users.map(u => `<tr><td>${h(u.name)}</td><td>${h(u.username)}</td><td>${h(u.role)}</td><td>${u.role === 'admin' || u.canSettings ? 'Yes' : 'No'}</td><td>${u.active ? 'Active' : 'Blocked'}</td><td>${u.id === db.myUid() ? '' : btn('editUser', u.id, 'Edit')}</td></tr>`))}</div>` : ''}`;
  }
};

// ---------- edit entry / export ----------
function txnEditForm(t) {
  const bill = t.type === 'bill', methods = ['Cash', 'Easypaisa', 'JazzCash', 'Bank', 'Other'];
  if (t.method && !methods.includes(t.method)) methods.push(t.method);
  form(`Edit ${t.no} — ${t.customerName}`, [
    { type: 'hint', label: bill ? 'Amount, date aur note badal sakte hain; customer ka baqaya khud theek ho jayega. Muddat (from / to) badalni ho to is invoice ko Void karke naya banayein.' : 'Amount, discount, method, date aur note badal sakte hain; customer ka baqaya khud theek ho jayega.' },
    { name: 'amount', label: 'Amount', type: 'number', min: 0, value: t.amount, required: true },
    ...(bill ? [] : [{ name: 'discount', label: 'Discount', type: 'number', min: 0, value: t.discount || 0 },
      { name: 'method', label: 'Method', type: 'select', options: methods, value: t.method }]),
    { name: 'date', label: 'Date', type: 'date', value: t.date, required: true },
    { name: 'note', label: 'Note', value: t.note, full: true }
  ], async d => {
    if (!bill && d.amount <= 0 && !d.discount) throw new Error('Amount likhein.');
    await db.editTxn(t.id, bill ? { amount: d.amount, date: d.date, note: d.note } : d, S.me.name);
  });
}

function extraRows(ds) {
  if (!ds.blocks?.length && !ds.note && !ds.sign?.length) return [];
  const out = [[]];
  for (const b of ds.blocks || []) { if (b.title) out.push(['', b.title]); b.lines.forEach(([l, v]) => out.push(['', l, v])); out.push([]); }
  if (ds.note) out.push(['', ds.note], []);
  if (ds.sign?.length) { const row = ['']; ds.sign.forEach(x => row.push(x, '')); out.push([], [], row); }
  return out;
}

function exportDialog(ds) {
  const d = $('#dlg'), cols = ds.pdfCols || ds.head.map((_, i) => i);
  d.innerHTML = `<h2>Export: ${h(ds.title)}</h2><p class="muted">${ds.rows.length} rows · ${h(ds.sub || '')}</p>
    <div class="exp"><button class="primary" data-f="pdf">PDF</button><button data-f="xlsx">Excel (.xlsx)</button><button data-f="csv">CSV</button></div>
    <p class="bar"><button id="close">Close</button></p>`;
  $('#close').onclick = () => d.close();
  d.querySelectorAll('[data-f]').forEach(b => b.onclick = async () => {
    const kind = b.dataset.f, all = d.querySelectorAll('[data-f]');
    all.forEach(x => x.disabled = true);
    try {
      if (kind === 'csv') download(ds.file + '.csv', toCSV([ds.head, ...ds.rows, ...extraRows(ds)]));
      else if (kind === 'xlsx') await files.exportXlsx(ds.file + '.xlsx', ds.title, [ds.head, ...ds.rows.map(r => r.map(x => x ?? '')), ...extraRows(ds)]);
      else {
        const doc = await files.makeTablePDF({ provider: provider(), title: ds.title, subtitle: ds.sub, head: cols.map(i => ds.head[i]),
          rows: ds.rows.map(r => cols.map(i => String(r[i] ?? ''))), orientation: cols.length > 6 ? 'landscape' : 'portrait',
          right: (ds.right || []).map(i => cols.indexOf(i)).filter(i => i >= 0), blocks: ds.blocks, note: ds.note, sign: ds.sign });
        doc.save(files.safeName(ds.file) + '.pdf');
      }
      d.close();
    } catch (e) { fail(e); all.forEach(x => x.disabled = false); }
  });
  if (!d.open) d.showModal();
}

// ---------- actions ----------
const find = (list, id) => list.find(x => x.id === id);
const del = async (path, what) => { if (confirm(what + ' delete karein?')) await db.remove(path); };

function packageForm(p = {}) {
  form('Package', [{ name: 'name', label: 'Name (e.g. 10 Mbps)', value: p.name, required: true }, { name: 'price', label: 'Customer price (renewal)', type: 'number', min: 0, value: p.price, required: true },
    { name: 'cost', label: 'Package cost (company ka rate)', type: 'number', min: 0, value: p.cost || 0, full: true }],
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
    const list = rwList().filter(c => waNumber(c.phone) && c.lastReminder !== today());
    if (!list.length) return toast('Is list mein sab ko aaj reminder ja chuka hai (ya phone number nahi).');
    reminder(list[0]);
  },
  menu: () => { S.menu = !S.menu; $('.shell')?.classList.toggle('menu-open', S.menu); },
  mail: id => mailReminder(find(S.customers, id)),
  editTxn: id => txnEditForm(find(S.txns, id)),
  delTxn: async id => {
    const t = find(S.txns, id);
    if (!confirm(`${t.no} (${t.customerName}, ${rs(t.amount)}) hamesha ke liye delete karein? Customer ka baqaya${t.type === 'bill' ? ' aur expiry' : ''} wapas theek ho jayega.${t.pairNo ? ` Iska jorra ${t.pairNo} alag se delete karna hoga.` : ''}`)) return;
    await db.deleteTxn(t.id); toast('Delete ho gayi');
  },
  assignSerials: async () => {
    const todo = S.customers.filter(c => !c.serial).sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0) || (a.name || '').localeCompare(b.name || ''));
    if (!todo.length || !confirm(`${todo.length} customers ko serial dein?`)) return;
    let n = nextSerial() - 1;
    await db.setSerials(todo.map(c => ({ id: c.id, serial: ++n })), k => toast(`${k} / ${todo.length}`));
    toast('Serial lag gaye');
  },
  exportProfit: () => {
    const P = S.pPartner, { r, expense, net } = profitFor(P), T = r.total, cust = S.customers.filter(c => !P || c.partner === P);
    const rem = remainingRenewals(cust, S.packages), by = new Map(r.byCustomer.map(x => [x.id, x]));
    const list = [...cust].sort((a, b) => (a.serial || 1e9) - (b.serial || 1e9) || (a.name || '').localeCompare(b.name || ''));
    const rows = list.map((c, i) => { const x = by.get(c.id) || { recovery: 0, cost: 0, profit: 0 }; return [i + 1, c.name, c.packageName || '', x.recovery, x.cost, x.profit]; });
    exportDialog({ title: 'Profit report' + (P ? ' - ' + P : ''), file: `profit-${P || 'all'}-${S.from}_${S.to}`, sub: `${rangeText()} · ${P || 'Sab partners'} · ${list.length} users`,
      head: ['Sr', 'Customer', 'Package', 'Recovery', 'Package cost', 'Profit'], right: [0, 3, 4, 5], rows,
      blocks: [
        { title: 'Hisaab', lines: [['Total recovery', rs(T.recovery)], ['- Package cost', rs(T.cost)], ['- Kharcha' + (P ? ' (apna + shared ka aadha)' : ' (shared barabar)'), rs(expense)], ['= Profit', rs(net), true]] },
        { title: 'Remaining (is mahine ke baqi renewals)', lines: [['Users remaining', String(rem.n)], ['Renewal total', rs(rem.fee)], ['Package total', rs(rem.cost)], ['Estimate profit (baqi renewals)', rs(rem.profit)], ['Estimate kul profit', rs(net + rem.profit), true]] }],
      note: `Note: Agar baqi sab ${rem.n} users renew ho gaye to is mahine ka estimate kul profit ${rs(net + rem.profit)} ho sakta hai (renewal ${rs(rem.fee)} - package ${rs(rem.cost)} = ${rs(rem.profit)}, ab tak ke profit ${rs(net)} ke sath). Aage koi kharcha hua to ye raqam aage peeche ho sakti hai.`,
      sign: ['Prepared by: Digital Software System', 'Verified by: FaheeM', 'Verified by: Rafiq'] });
  },
  exportRenewals: () => exportDialog({ title: 'Renewals', file: 'renewals-' + today(), sub: `${rwList().length} customers · ${today()}`,
    head: ['Name', 'Phone', 'Email', 'PPPoE', 'Package', 'Fee', 'Expiry', 'Days left', 'Balance', 'Partner', 'Area'], right: [5, 7, 8],
    rows: rwList().map(c => [c.name, c.phone, c.email, c.pppoe, c.packageName, c.fee, c.expiry, daysLeft(c) ?? '', c.balance, c.partner, c.area]) }),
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
  business: () => form('Business, invoice & reminders', [
    { name: 'provider', label: 'Provider name (invoice par)', value: provider(), full: true },
    { name: 'subtitle', label: 'Sub-heading', value: subtitle(), full: true },
    { name: 'contacts', label: 'Complain / Contact (har line: Naam | Number | note)', type: 'textarea', value: S.settings.contacts || DEFAULT_CONTACTS, full: true },
    { name: 'terms', label: 'Invoice terms (neeche chhoti likhai)', type: 'textarea', value: terms(), full: true },
    { name: 'contact', label: 'Phone / address (thermal slip par)', value: S.settings.contact, full: true },
    { name: 'footer', label: 'Slip footer', value: S.settings.footer, full: true },
    { name: 'partners', label: 'Partners (comma se alag)', value: partners().join(', '), full: true },
    { name: 'reminderText', label: 'Reminder text ({name} {package} {status} {expiry} {days} {fee} {balance} {business})', type: 'textarea', value: S.settings.reminderText || DEFAULT_REMINDER, full: true }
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
  exportCustomers: () => {
    const list = visible();
    exportDialog({ title: 'Customers', file: 'customers-' + today(), sub: `${list.length} customers · Monthly ${rs(sum(list, 'fee'))} · Baqaya ${rs(sum(list.filter(c => c.balance > 0), 'balance'))}`,
      head: ['Serial', 'Name', 'Phone', 'Email', 'Address', 'Area', 'PPPoE', 'Package', 'Fee', 'Partner', 'Expiry', 'Days left', 'Balance', 'Status', 'Connection', 'Device', 'Install date', 'Note'],
      rows: list.map(c => [c.serial || '', c.name, c.phone, c.email, c.address, c.area, c.pppoe, c.packageName, c.fee, c.partner, c.expiry, daysLeft(c) ?? '', c.balance, LABEL[statusOf(c)], c.connType, c.device, c.installDate, c.note]),
      pdfCols: [0, 1, 2, 5, 7, 8, 10, 11, 12, 13], right: [0, 8, 11, 12] });
  },
  exportTxns: () => {
    const v = recoveryView(), items = v.items, P = partners().includes(S.r.partner) ? S.r.partner : '', exp = expenseFor(S.expenses, P, partners());
    exportDialog({ title: 'Recovery', file: `recovery-${S.from}_${S.to}`, sub: `${rangeText()} · ${items.length} entries${P ? ' · ' + P : ''}`,
      head: ['No', 'Type', 'Date', 'Customer', 'Amount', 'Discount', 'Method', 'Partner', 'Entered by', 'Note', 'Void'],
      rows: items.map(t => [t.no, t.type === 'bill' ? 'Invoice' : 'Receipt', t.date, t.customerName, t.amount, t.discount || 0, t.method || '', t.partner, t.enteredBy, t.note, t.voided ? 'VOID' : '']),
      pdfCols: [0, 1, 2, 3, 4, 5, 6, 7, 8, 10], right: [4, 5],
      blocks: [{ title: 'Hisaab', lines: [['Total recovery', rs(v.total)], ['- Package cost', rs(v.cost)], ['- Kharcha' + (P ? ' (apna + shared ka aadha)' : ''), rs(exp)], ['= Profit', rs(v.total - v.cost - exp), true]] }] });
  },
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
      const made = await db.postEntry(c.id, { date: x.date, enteredBy: x.enteredBy, renew: null, pay: { amount: x.amount, discount: x.discount, method: x.method, note: x.note, cost: payCost(c, x.amount, x.discount, c.fee) } });
      setTimeout(() => showSlip(made[0]), 0);
    });
    const f = $('form', d);
    f.elements.customer.oninput = e => { const c = byLabel.get(e.target.value); if (c) f.elements.amount.value = Math.max(c.balance || 0, 0); };
  },
  importPaste: () => { if (!S.paste.trim()) return toast('Pehle data paste karein.'); startImport(S.paste); },
  exportExpenses: () => exportDialog({ title: 'Expenses', file: `expenses-${S.from}_${S.to}`, sub: `${rangeText()} · Total ${rs(sum(S.expenses))}`,
    head: ['Date', 'Category', 'Detail', 'Amount', 'Partner', 'Entered by'], right: [3],
    rows: S.expenses.map(e => [e.date, e.category, e.detail, e.amount, e.partner, e.enteredBy]) }),
  exportReport: () => exportDialog({ title: 'Partner report', file: `report-${S.from}_${S.to}`, sub: `${rangeText()} · Net = Received - Expense`,
    head: ['Partner', 'Users', 'Active now', 'Package total', 'Billed', 'Received', 'Expense', 'Net'], right: [1, 2, 3, 4, 5, 6, 7],
    rows: partnerReport(partners(), S.customers, S.txns, S.expenses).map(r => [r.name, r.users, r.active, r.packageTotal, r.billed, r.received, Math.round(r.expense), Math.round(r.net)]) }),
  mikrotik: () => download('isp-sync.rsc', mikrotikScript(S.customers, Number($('#grace').value) || 0), 'text/plain'),
  template: () => download('customers-template.csv', toCSV([['serial', 'name', 'phone', 'email', 'address', 'area', 'pppoe', 'package', 'fee', 'partner', 'expiry', 'balance', 'connection', 'device', 'note'],
    [1, 'Ali Khan', '03001234567', 'ali@example.com', 'House 1', 'Latifabad', 'ali01', '10 Mbps', 1500, partners()[0], today(), 0, 'Fiber', 'ZTEG12345678', '']])),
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
        let nx = nextSerial() - 1;
        const rows = res.good.map(r => ({ ...r, serial: r.serial || ++nx, enteredBy: S.me.name,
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
const NAV = [['dashboard', 'Dashboard'], ['customers', 'Customers'], ['renewals', 'Renewals'], ['recovery', 'Recovery'], ['profit', 'Profit'], ['expenses', 'Expenses'], ['complaints', 'Complaints'], ['reports', 'Reports'], ['tools', 'Tools'], ['settings', 'Settings']];
const DATED = ['dashboard', 'recovery', 'profit', 'expenses', 'reports'];

function render() {
  if (!S.me) return;
  const fid = ['q', 'rq', 'paste'].includes(document.activeElement?.id) ? document.activeElement.id : null;
  const nav = NAV.filter(([k]) => k !== 'settings' || canSettings());
  if (!nav.some(n => n[0] === S.page)) S.page = 'dashboard';
  const remind = filterCustomers(S.customers, { when: 'd3' }).length;
  $('#app').innerHTML = `<div class="shell ${S.menu ? 'menu-open' : ''}">
    <aside class="side"><div class="brand"><span class="logo">${signal(4)}</span><div><b>${h(provider())}</b><small>${h(subtitle())}</small></div></div>
      <nav>${nav.map(([k, t]) => `<button data-page="${k}" class="${k === S.page ? 'on' : ''}">${svg(k)}<span>${t}</span>${k === 'renewals' && remind ? `<em>${remind}</em>` : ''}</button>`).join('')}</nav>
      <div class="me"><div class="av">${h((S.me.name || '?')[0].toUpperCase())}</div><div><b>${h(S.me.name)}</b><small>${h(S.me.role)}</small></div><button class="icon" data-act="logout" title="Logout" aria-label="Logout">${svg('logout')}</button></div></aside>
    <div class="scrim" data-act="menu"></div>
    <div class="main"><header class="top"><button class="icon menu-btn" data-act="menu" aria-label="Menu">${svg('menu')}</button><h1>${nav.find(n => n[0] === S.page)[1]}</h1>
      ${DATED.includes(S.page) ? `<div class="dates"><input type="date" id="from" value="${S.from}" aria-label="From"><span>se</span><input type="date" id="to" value="${S.to}" aria-label="To"><select id="preset" aria-label="Quick range"><option value="">Quick</option><option value="today">Aaj</option><option value="month">Is mahine</option><option value="last">Pichla mahina</option></select></div>` : ''}</header>
      <main>${pages[S.page]()}</main></div></div>`;
  if (S.page === 'customers') refreshCustomers();
  if (fid && $('#' + fid)) { const el = $('#' + fid); el.focus(); el.setSelectionRange?.(el.value.length, el.value.length); }
}

$('#app').addEventListener('click', async e => {
  const page = e.target.closest('[data-page]');
  if (page) { S.page = page.dataset.page; S.menu = false; render(); return scrollTo(0, 0); }
  const chip = e.target.closest('[data-chip]'), rw = e.target.closest('[data-rw]'), cf = e.target.closest('[data-cf]');
  if (chip) { S.filter = chip.dataset.chip; S.fWhen = ''; S.limit = 100; return render(); }
  if (rw) { S.rw = rw.dataset.rw; return render(); }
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
  if (id === 'fWhen') { S.fWhen = value; S.filter = ''; S.limit = 100; render(); }
  if (['fPartner', 'fPkg', 'fArea'].includes(id)) { S[id] = value; S.limit = 100; refreshCustomers(); }
  if (id === 'dPartner') { S.dPartner = value; render(); }
  if (id === 'dWin') { S.dWin = Number(value) || 3; render(); }
  if (id === 'pPartner') { S.pPartner = value; render(); }
  if (id === 'fSort') { S.sort = value; refreshCustomers(); }
  if (id === 'rwPartner') { S.rwPartner = value; render(); }
  const rkey = { rtype: 'type', rpartner: 'partner', rmethod: 'method', rby: 'by' }[id];
  if (rkey) { S.r[rkey] = value; refreshRecovery(); }
  if ((id === 'from' || id === 'to') && value) {
    S[id] = value;
    if (S.from > S.to) { if (id === 'from') S.to = S.from; else S.from = S.to; }
    watchDates();
  }
  if (id === 'preset' && value) setPreset(value);
  if (id === 'csv' && e.target.files[0]) {
    try {
      const file = e.target.files[0];
      const text = /\.xlsx?$/i.test(file.name) ? await files.xlsxToCsv(await file.arrayBuffer()) : await readText(file);
      e.target.value = ''; startImport(text);
    } catch (err) { fail(err); }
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
  $('#app').innerHTML = `<div class="login-wrap"><div class="login-art"><span class="logo big">${signal(4)}</span><h1>${h(provider())}</h1><p>${h(subtitle())}</p><p class="tagline">Billing, recovery aur reminders ek jagah.</p></div>
    <form class="login-card"><h2>Login</h2><label>Username ya email<input name="u" required autocomplete="username"></label>
    <label>Password<input name="p" type="password" required autocomplete="current-password"></label><button class="primary">Login</button></form></div>`;
  $('form.login-card').onsubmit = async e => {
    e.preventDefault();
    try { await db.login(e.target.u.value, e.target.p.value); }
    catch { toast('Username ya password galat hai.'); }
  };
}

async function autoSerial() {
  if (!isAdmin() || S.serialing || !S.customers.length) return;
  const todo = S.customers.filter(c => !c.serial);
  if (!todo.length) return;
  S.serialing = true;                                   // ek hi baar chalta hai; fail ho to dobara koshish nahi
  todo.sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0) || (a.name || '').localeCompare(b.name || ''));
  let n = nextSerial() - 1;
  try { await db.setSerials(todo.map(c => ({ id: c.id, serial: ++n }))); toast(`${todo.length} customers ko serial number lag gaye`); S.serialing = false; }
  catch (e) { fail(e); }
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
          ...['customers', 'packages', 'complaints'].map(c => db.watchAll(c, c === 'customers' ? d => { bind('customers')(d); autoSerial(); } : bind(c), fail)),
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
