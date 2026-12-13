# Automatic reminders (email + WhatsApp)

Roz subah 9 baje (Pakistan time) GitHub khud chalta hai aur un customers ko reminder bhejta hai jin ki expiry mein 0 se 3 din bache hon
(3 din, 2 din, 1 din, phir expiry wale din). Package expiry wale din dopahar 12 baje tak chalta hai.
Har customer ko din mein ek hi baar jata hai.

## Setup (sirf ek baar)
1. Firebase Console > Project settings > Service accounts > **Generate new private key**. Jo JSON file mile use **kisi ko mat dein, GitHub code mein mat dalein**.
2. GitHub repo > Settings > Secrets and variables > Actions > **New repository secret**:
   - `FIREBASE_SERVICE_ACCOUNT` = us JSON file ka poora text
   - Email ke liye: `SMTP_HOST` (Gmail: smtp.gmail.com), `SMTP_PORT` (465), `SMTP_USER` (aap ka gmail), `SMTP_PASS` (Gmail **App Password**), `SMTP_FROM` (optional)
   - WhatsApp (optional, Meta Cloud API): `WA_TOKEN`, `WA_PHONE_ID`, `WA_TEMPLATE` (approved template ka naam), `WA_LANG` (jaise `en`)
3. Test: repo > Actions > **Daily reminders** > Run workflow (dry_run = true). Log mein dikhega kitno ko jata.
4. Asli bhejne ke liye dry_run = false se chalayein, phir ye roz khud chalega.

## Nuktay
- Email sirf unhe jata hai jin ke customer record mein email likhi ho.
- WhatsApp Cloud API mein pehla message approved **template** se hi ja sakta hai. Template ki body mein 3 variables: {{1}} naam, {{2}} status, {{3}} expiry. Ye hissa abhi test nahi hua.
- Agar WhatsApp API na lagayein to Renewals page se "WhatsApp: agla reminder" button se 1-click bhej sakte hain.
- GitHub 60 din tak repo mein koi activity na ho to scheduled workflow band kar deta hai; Actions tab se dobara enable karein.
