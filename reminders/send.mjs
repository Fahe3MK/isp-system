import { createRequire } from 'node:module';
import { runReminders } from './core.mjs';
const require = createRequire(import.meta.url);
const env = process.env, dryRun = env.DRY_RUN === '1' || env.DRY_RUN === 'true';

const admin = require('firebase-admin');
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();

let mailer = null;
if (env.SMTP_HOST && env.SMTP_USER) {
  const t = require('nodemailer').createTransport({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 465), secure: Number(env.SMTP_PORT || 465) === 465, auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } });
  mailer = m => t.sendMail({ from: env.SMTP_FROM || env.SMTP_USER, ...m });
}
// WhatsApp Cloud API (Meta). Business-initiated message ke liye approved template zaroori hai: body mein 3 variables {{1}} naam, {{2}} status, {{3}} expiry.
let wa = null;
if (env.WA_TOKEN && env.WA_PHONE_ID && env.WA_TEMPLATE) {
  wa = async ({ to, name, status, expiry }) => {
    const r = await fetch(`https://graph.facebook.com/v21.0/${env.WA_PHONE_ID}/messages`, { method: 'POST',
      headers: { Authorization: `Bearer ${env.WA_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template: { name: env.WA_TEMPLATE, language: { code: env.WA_LANG || 'en' },
        components: [{ type: 'body', parameters: [name, status, expiry].map(text => ({ type: 'text', text: String(text) })) }] } }) });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 150)}`);
  };
}

const list = s => s.docs.map(d => ({ id: d.id, ...d.data() }));
const customers = list(await db.collection('customers').get());
const settings = (await db.doc('settings/main').get()).data() || {};
const report = await runReminders({ customers, settings, mailer, wa, dryRun,
  markSent: (c, today) => db.doc('customers/' + c.id).update({ lastReminder: today }) });
console.log(JSON.stringify({ ...report, dryRun, emailConfigured: !!mailer, whatsappConfigured: !!wa }, null, 1));
if (report.errors.length) process.exitCode = 1;
