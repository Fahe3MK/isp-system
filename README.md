# ISP Manager (Firebase + GitHub Pages)

Customers, renewal, recovery, invoices/receipts, expenses, complaints, partner report, users, CSV import/export, MikroTik script.

## Files
| File | Kaam |
|---|---|
| index.html, style.css | Page aur design |
| app.js | Screens aur buttons |
| db.js | Firebase (login, data, invoice transaction) |
| logic.js | Billing hisaab, CSV, MikroTik script |
| firebase-config.js | **Aap ka config yahan** |
| firestore.rules | Security (**Firebase console mein paste karna zaroori**) |

## 1. Firebase (free "Spark" plan, card nahi chahiye)
1. https://console.firebase.google.com par **Add project** (Analytics off).
2. **Authentication** > Get started > **Email/Password** > Enable.
3. **Firestore Database** > Create database > **Production mode** > location `asia-south1`.
4. Firestore > **Rules** tab: `firestore.rules` ka poora content paste karein > **Publish**.
5. Project settings > Your apps > Web (`</>`) > register karein. Jo `firebaseConfig` mile uski values `firebase-config.js` mein daalein.

## 2. Pehla Admin
1. Authentication > Users > **Add user**: email `admin@isp.local`, apna strong password.
2. Us user ka **User UID** copy karein.
3. Firestore > Data > **Start collection** `users` > Document ID = wo UID. Fields:

| Field | Type | Value |
|---|---|---|
| name | string | FaheeM |
| username | string | admin@isp.local |
| role | string | admin |
| active | boolean | true |
| canSettings | boolean | true |

App mein login: username `admin`. Baqi users (Rafiq, recovery boy) app ke **Settings > Users** se banayein.

## 3. GitHub Pages
1. github.com par naya repository (maslan `isp-manager`). Free plan par Pages ke liye **Public** rakhein.
2. **Add file > Upload files**: saari files upload karein > Commit.
3. Repo **Settings > Pages** > Source: *Deploy from a branch* > `main` / `(root)` > Save.
4. 1-2 minute baad link: `https://USERNAME.github.io/isp-manager/`
5. Firebase > Authentication > Settings > **Authorized domains** > `USERNAME.github.io` add karein.

Code public hoga, data nahi: data sirf login + rules se milta hai. **Customer CSV ya backup kabhi repo mein upload na karein.**

## 4. Shuru karna
1. Settings > Business & partners (naam, Rafiq, FaheeM).
2. Settings > Packages banayein.
3. Tools > Import CSV (Google Sheet ko template ke columns mein CSV bana kar). Partner ka naam bilkul Settings jaisa likhein.
4. Pehle 2-3 test customers par Renew, Pay, Void aur ek **staff** login se check karein.

## Roz ka istemal
- **Renew**: invoice banta hai aur expiry aage barhti hai. Cash 0 likhein to udhaar (baqaya).
- **Pay**: sirf baqaya wasooli, receipt banti hai.
- Expiry guzarte hi status khud **Expired** ho jata hai.
- Ghalat entry: Admin **Void** kare (delete nahi hoti).
- Phone par: Chrome > menu > Add to Home screen.

## Limits
- Router khud-ba-khud control nahi hota (static website router se connect nahi karti). Tools se `.rsc` download karke router par import karein. Auto ke liye baad mein ek chhota Python service (office PC / VPS) lag sakta hai.
- WhatsApp message button se khulta hai, khud send nahi hota. SMS gateway aur online payment shamil nahi.
- Invoice/payment ke liye internet zaroori hai.
- Free plan ki daily limit: taqreeban 50,000 reads, 20,000 writes, 1 GB data. Console > Usage mein dekhte rahein.
- Password bhool jaye: Firebase console se wo Auth user delete karein, app se naya username banayein.
- Hafte mein ek baar Tools > Backup download karein.
