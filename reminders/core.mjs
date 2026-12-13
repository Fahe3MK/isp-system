// Roz ke reminders: expiry mein 0-3 din bache hon to email / WhatsApp. Testable: sab kuch inject hota hai.
import { daysBetween, reminderStatus, fillTemplate, DEFAULT_REMINDER, waNumber } from '../logic.js';

export const karachiToday = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
const rs = n => 'Rs ' + Math.round(n || 0).toLocaleString('en-PK');

export function dueList(customers, today) {
  return customers.filter(c => c.expiry && !c.disconnected && c.lastReminder !== today)
    .map(c => ({ c, d: daysBetween(today, c.expiry) })).filter(x => x.d >= 0 && x.d <= 3);
}

export async function runReminders({ customers, settings = {}, mailer, wa, today = karachiToday(), dryRun = false, markSent }) {
  const provider = settings.provider || 'Gemnet Enterprise Solutions';
  const report = { today, due: 0, email: 0, whatsapp: 0, skipped: [], errors: [] };
  for (const { c } of dueList(customers, today)) {
    report.due++;
    const text = fillTemplate(settings.reminderText || DEFAULT_REMINDER, { name: c.name, expiry: c.expiry, days: daysBetween(today, c.expiry),
      status: reminderStatus(c, today), fee: rs(c.fee), balance: rs(c.balance), package: c.packageName || '', business: provider });
    let sent = false;
    if (c.email && mailer) {
      try { if (!dryRun) await mailer({ to: c.email, subject: `Internet package reminder - ${provider}`, text }); report.email++; sent = true; }
      catch (e) { report.errors.push(`${c.name} email: ${e.message}`); }
    }
    const num = waNumber(c.phone);
    if (num && wa) {
      try { if (!dryRun) await wa({ to: num, name: c.name, status: reminderStatus(c, today), expiry: c.expiry, text }); report.whatsapp++; sent = true; }
      catch (e) { report.errors.push(`${c.name} whatsapp: ${e.message}`); }
    }
    if (!sent) report.skipped.push(c.name);
    else if (!dryRun && markSent) await markSent(c, today);
  }
  return report;
}
