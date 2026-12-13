// All Firebase access lives here.
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut,
  onAuthStateChanged, updatePassword, reauthenticateWithCredential, EmailAuthProvider,
  setPersistence, inMemoryPersistence } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc,
  getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot, query, where, orderBy,
  runTransaction, serverTimestamp, writeBatch } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';
import { addMonths } from './logic.js';

export const configured = !firebaseConfig.apiKey.startsWith('PASTE');
let auth, db;
if (configured) {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
}

// "ali" logs in as ali@isp.local
export const toEmail = u => u.includes('@') ? u.trim().toLowerCase() : u.trim().toLowerCase() + '@isp.local';

export const watchAuth = cb => onAuthStateChanged(auth, cb);
export const login = (u, p) => signInWithEmailAndPassword(auth, toEmail(u), p);
export const logout = () => signOut(auth);
export const myUid = () => auth.currentUser.uid;

export async function changePassword(oldPass, newPass) {
  const user = auth.currentUser;
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, oldPass));
  await updatePassword(user, newPass);
}

// A second app instance, so the admin stays logged in while creating staff
export async function createStaff(username, password, profile) {
  const second = initializeApp(firebaseConfig, 'staff-' + Date.now());
  try {
    const a = getAuth(second);
    await setPersistence(a, inMemoryPersistence);
    const cred = await createUserWithEmailAndPassword(a, toEmail(username), password);
    await setDoc(doc(db, 'users', cred.user.uid), { ...profile, username: toEmail(username) });
    await signOut(a);
  } finally { await deleteApp(second); }
}

const list = snap => snap.docs.map(d => ({ id: d.id, ...d.data() }));
export const watchDoc = (path, cb, err) => onSnapshot(doc(db, path), s => cb(s.exists() ? s.data() : null), err);
export const watchAll = (col, cb, err) => onSnapshot(collection(db, col), s => cb(list(s)), err);
export const watchRange = (col, from, to, cb, err) =>
  onSnapshot(query(collection(db, col), where('date', '>=', from), where('date', '<=', to), orderBy('date')), s => cb(list(s)), err);
export const customerTxns = async id =>
  list(await getDocs(query(collection(db, 'txns'), where('customerId', '==', id))));
export const getTxn = async id => { const s = await getDoc(doc(db, 'txns', id)); return s.exists() ? { id: s.id, ...s.data() } : null; };
export const getAll = async col => list(await getDocs(collection(db, col)));

export const add = (col, data) => addDoc(collection(db, col), { ...data, createdBy: myUid(), createdAt: serverTimestamp() });
export const set = (path, data) => setDoc(doc(db, path), data, { merge: true });
export const update = (path, data) => updateDoc(doc(db, path), data);
export const remove = path => deleteDoc(doc(db, path));

// Security rules allow only ~20 document lookups per batch and each write costs 2,
// so batches stay small (8 writes = 16 lookups).
export async function importCustomers(rows, progress = () => {}) {
  for (let i = 0; i < rows.length; i += 8) {
    const batch = writeBatch(db);
    for (const r of rows.slice(i, i + 8))
      batch.set(doc(collection(db, 'customers')), { ...r, createdBy: myUid(), createdAt: serverTimestamp() });
    await batch.commit();
    progress(Math.min(i + 8, rows.length));
  }
}

// One transaction: optional renewal (invoice) and optional payment (receipt).
export async function postEntry(customerId, { renew, pay, date, enteredBy }) {
  return runTransaction(db, async tx => {
    const cRef = doc(db, 'customers', customerId), nRef = doc(db, 'counters', 'main');
    const cSnap = await tx.get(cRef), nSnap = await tx.get(nRef);
    if (!cSnap.exists()) throw new Error('Customer not found');
    const c = cSnap.data(), n = nSnap.exists() ? nSnap.data() : { inv: 0, rcp: 0 };
    if (renew && (c.expiry || '') !== renew.seenExpiry) throw new Error('Ye customer abhi kisi aur ne renew kar diya hai. Dobara check karein.');
    const base = { customerId, customerName: c.name, partner: c.partner || '', date, enteredBy, createdBy: myUid(), createdAt: serverTimestamp(), voided: false };
    const made = [];
    // Each ledger entry changes the balance once; the security rules verify this.
    if (renew) {
      n.inv++;
      const newExpiry = addMonths(renew.from, renew.months, c.billDay);
      const t = { ...base, type: 'bill', no: 'INV-' + String(n.inv).padStart(5, '0'), amount: renew.amount, discount: 0,
        packageName: c.packageName || '', from: renew.from, to: newExpiry, prevExpiry: c.expiry || '', months: renew.months };
      made.push({ ref: doc(db, 'txns', t.no), data: t });
    }
    if (pay) {
      n.rcp++;
      const t = { ...base, type: 'payment', no: 'RCP-' + String(n.rcp).padStart(5, '0'), amount: pay.amount, discount: pay.discount || 0, method: pay.method, note: pay.note || '', cost: Math.max(0, Math.round(pay.cost || 0)) };
      made.push({ ref: doc(db, 'txns', t.no), data: t });
    }
    if (made.length === 2) { made[0].data.pairNo = made[1].data.no; made[1].data.pairNo = made[0].data.no; }   // invoice <-> receipt made together
    let balance = c.balance || 0;
    for (const m of made) {
      balance += m.data.type === 'bill' ? m.data.amount : -(m.data.amount + m.data.discount);
      m.data.balanceAfter = balance;
      tx.set(m.ref, m.data);
    }
    const bill = made.find(m => m.data.type === 'bill');
    const receipt = made.find(m => m.data.type === 'payment');
    const change = { balance, lastBill: bill ? bill.data.no : '', lastPayment: receipt ? receipt.data.no : '' };
    if (bill) { change.expiry = bill.data.to; change.disconnected = false; }
    tx.update(cRef, change);
    tx.set(nRef, { inv: n.inv, rcp: n.rcp });
    return made.map(m => m.data);
  });
}

// Admin only: cancel an invoice/receipt and reverse its effect
export async function voidTxn(id, by) {
  return runTransaction(db, async tx => {
    const tRef = doc(db, 'txns', id), t = (await tx.get(tRef)).data();
    if (!t || t.voided) throw new Error('Already void');
    const cRef = doc(db, 'customers', t.customerId), cSnap = await tx.get(cRef);
    if (cSnap.exists()) {
      const c = cSnap.data();
      const change = { balance: (c.balance || 0) + (t.type === 'bill' ? -t.amount : t.amount + t.discount) };
      if (t.type === 'bill' && c.expiry === t.to) change.expiry = t.prevExpiry;
      tx.update(cRef, change);
    }
    tx.update(tRef, { voided: true, voidedBy: by });
  });
}

// Admin only: fix amount / date / method / note of an entry; the customer's balance moves by the difference.
export async function editTxn(id, f, by) {
  return runTransaction(db, async tx => {
    const tRef = doc(db, 'txns', id), tSnap = await tx.get(tRef);
    if (!tSnap.exists()) throw new Error('Entry nahi mili.');
    const t = tSnap.data();
    if (t.voided) throw new Error('Void ki hui entry edit nahi ho sakti.');
    const cRef = doc(db, 'customers', t.customerId), cSnap = await tx.get(cRef);
    const effect = x => (x.type === 'bill' ? x.amount : -(x.amount + (x.discount || 0)));
    const next = { ...t, amount: f.amount, discount: t.type === 'bill' ? 0 : f.discount };
    const delta = effect(next) - effect(t);
    if (cSnap.exists() && delta) tx.update(cRef, { balance: (cSnap.data().balance || 0) + delta });
    const change = { amount: next.amount, discount: next.discount, date: f.date, note: f.note || '', balanceAfter: (t.balanceAfter || 0) + delta,
      edited: true, editedBy: by, editedAt: serverTimestamp() };
    if (t.type === 'payment') {
      change.method = f.method;
      if (t.cost != null) { const o = t.amount + (t.discount || 0), n = next.amount + next.discount; change.cost = o ? Math.round(t.cost * n / o) : t.cost; }
    }
    tx.update(tRef, change);
  });
}

// Admin only: delete an entry for good (duplicates). The customer's balance (and expiry for an invoice) is put back.
export async function deleteTxn(id) {
  return runTransaction(db, async tx => {
    const tRef = doc(db, 'txns', id), tSnap = await tx.get(tRef);
    if (!tSnap.exists()) throw new Error('Entry nahi mili (shayad pehle hi delete ho chuki).');
    const t = tSnap.data(), cRef = doc(db, 'customers', t.customerId), cSnap = await tx.get(cRef);
    if (cSnap.exists() && !t.voided) {
      const c = cSnap.data(), change = { balance: (c.balance || 0) + (t.type === 'bill' ? -t.amount : t.amount + (t.discount || 0)) };
      if (t.type === 'bill' && c.expiry === t.to) change.expiry = t.prevExpiry || '';
      tx.update(cRef, change);
    }
    tx.delete(tRef);
  });
}

// Admin only: give serial numbers to many customers (small batches because of the rules lookup limit)
export async function setSerials(items, progress = () => {}) {
  for (let i = 0; i < items.length; i += 8) {
    const batch = writeBatch(db);
    for (const it of items.slice(i, i + 8)) batch.update(doc(db, 'customers', it.id), { serial: it.serial });
    await batch.commit();
    progress(Math.min(i + 8, items.length));
  }
}
