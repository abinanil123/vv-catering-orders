# VV Catering — Order Manager

Mobile-first, installable web app (PWA) for **VV Catering** (*Marmakottam, Kanjiramkulam* — Pickup Only).

- **Live App:** https://abinanil123.github.io/vv-catering-orders/
- **Default Event:** Christmas 2026 Special (`25-12-2026`)
- **Menu:** Chicken Dum Biriyani (`₹280/KG`), Beef Fry (`₹750/KG`), Chicken Fry (`₹600/KG`) — add unlimited future items inside **Settings → Event & Menu**.

## Key Features
- Minimal dark theme with subtle toggleable Christmas snow animation.
- Team PIN lock screen (salted SHA-256 hash + brute-force lockout; **no plaintext PIN stored in this repo**).
- Live Kitchen Prep Totals (Total / Packed / Remaining per item + food-grade container estimate).
- Payment & Advance tracker with **Cash vs. UPI vs. Balance Due** totals.
- Direct **Call**, **Direct WhatsApp**, **Choose Chat fallback** (when no phone number is saved), and editable **Custom Message Composer**.
- One-tap templates including **UPI Payment Link + "Send Screenshot"** and **Thank You + Google Review Link**.
- Quick WhatsApp raw-message paste parser + duplicate phone warning.
- Dual cloud backup support (**Firebase Firestore** + **Google Sheets Apps Script**) plus offline CSV/JSON export.

## Connect Dual Cloud Backup (Optional, 3 Minutes)

### 1. Google Sheets Safety Mirror
1. Create a Google Sheet → **Extensions → Apps Script**.
2. Paste `apps-script/Code.gs` and Save.
3. Open **Project Settings → Script Properties** and add `TEAM_PIN` with your chosen team PIN.
4. Click **Deploy → New deployment → Web app** (*Execute as: Me*, *Who has access: Anyone*).
5. Paste the Web App URL into **Settings → Cloud & Backup** inside the app.

### 2. Firebase Firestore (Real-Time Multi-Device Sync)
1. Create a free Firebase project → enable **Firestore Database** and paste `firestore.rules`.
2. Add a Web App and copy its `firebaseConfig` JSON.
3. Paste the JSON into **Settings → Cloud & Backup** inside the app (or into `config.js`).

## Install on Phone (PWA)
Open the site in **Chrome (Android)** or **Safari (iPhone)** and tap **Add to Home Screen**.
