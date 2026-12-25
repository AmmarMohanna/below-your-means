# 💰 BelowYourMeans

Each instance has its own source snapshot, Worker, and D1 database.
For a production change, start with the source snapshot that matches that instance's active Worker version.
See the [Cloudflare deployment guide](CLOUDFLARE.md#production-release-source).

A personal life management app designed for self-hosting. Track expenses, manage finances, log prayers, and monitor fitness.

**☁️ Cloudflare Worker • 📱 PWA Ready • 🔒 Password protected**

---

## ✨ Features

### 📊 Entries: Income and Expense Tracking
- Quick-add income and expenses with automatic internal categories
- Choose **Pay from** or **Deposit into** to update a Current Money balance. Select **None** to keep the balance unchanged. Scroll horizontally to see all sources in Current.
- Paid and Received use the same account selector. Deleting a linked entry reverses its effect on the balance.
- In **Day** or **History**, select the pencil beside an entry. Select **Save changes** to update the entry and its linked balances.
- Use **Done** to restart a reminder interval. **Snooze 15 min** delays the current reminder without recording a completion.
- Visible date picker, day controls, and a Today shortcut for past entries
- History groups income and expenses by day, with a month filter and earlier entries on demand
- Daily and monthly spending totals
- Usual, Luxury, or Charity labels appear with personal purchases in Day and History views.

### SwiftUI app

The [Apple project](apple/BelowYourMeans.xcodeproj) supports iOS 17 and later. Select a signing team in Xcode for a physical device.
The [Swift package](apple/Package.swift) supports macOS 14 and later. Run `apple/check.sh` to build and check the client.
Use the web app for account and reminder setup, exports, and push notifications.

The client uses Ammar's Worker. It checks for payment account support at sign-in.
Before a release, apply [migration 0019](migrations/0019_payment_account.sql) after the earlier migrations on the target database.
This migration keeps existing entries independent and preserves balances. The new API loads one day initially. History loads seven days with entries per page.

For local development, set `BYM_LOCAL_URL` to a loopback Worker URL in a debug build.
With a local sample Worker on port 8793, run `apple/build-preview.sh` to create the Mac preview in `build/`.
Release builds ignore this override.

### 💰 Money: Balances and Payments
- **Current Money** — Where your money is (bank, cash, etc.)
- **Expected Money** — Incoming payments with due dates
- **Payables** — What you owe and when
- **Savings** — Current cash savings, AUB Pension, gold (24K, 21K), and silver with live price fetching
- **Savings** — Keep an independent list of planned savings alongside pension and metal holdings

### 🌙 Life: Personal Habits
- **Prayer Tracker** — Track missed prayers (Soboh, Dohor, Aaser, Maghreb, Ishaa, Ayaat) with +/- counters
- **Gym Tracker** — Log training days, compare weekly averages, and quickly record today's workout
- **Custom Reminders** — Add/edit/remove reminders, mark as done to restart timer, pause/resume anytime
- **iPhone notifications** — Enable reminders from Settings in the installed Home Screen app. Send a test notification or disable this device.

### 📈 Dashboard: Spending
- Choose a year and month. The chart shows annual spending for the active filters. The current year includes spending through today.
- Monthly recorded outflow with comparable prior-period totals
- Personal/business filters and monthly trends
- Monthly charts open at the current month and show exact amounts while you scroll through earlier months.
- Personal expense totals by type: Usual, Luxury, and Charity.
- Select a type to filter totals, comparisons, monthly trends, and all matching purchases.
- All expenses of $200 or more in the selected month, highest first, when no type is selected.
- Entries, Money, Life, and Dashboard navigation with one consistent style

### ⚙️ Settings & Data
- **Excel Export** — Download all data (transactions, accounts, savings, prayers, gym, reminders) as multi-sheet Excel file
- Settings exports existing recurring payments in the **Recurring Monthly** workbook sheet.
- Password-protected access
- Settings and logout remain available from the header gear

### 📱 PWA Support
- Install on iPhone/Android for native app experience
- Background reminder notifications after Web Push setup
- Offline viewing and entry are not supported

---

## TODO

- [ ] Restore voice entry for income and expenses. Let users review and edit each transaction before they confirm it.

## 🚀 Quick Start

### Prerequisites

- Node.js 22.14+ (or a newer supported Node version)
- Wrangler login for remote Cloudflare deploys

### Run Locally

```bash
# Clone
git clone https://github.com/AmmarMohanna/below-your-means.git
cd below-your-means

# Install dependencies
npm install

# Configure local Worker secrets
cp .dev.vars.example .dev.vars

# Initialize local D1
npm run d1:migrate:local

# Start Cloudflare Worker preview
npm run preview

# Open http://localhost:8787
```

---

## 🖥️ Deploy to Production

See **[CLOUDFLARE.md](CLOUDFLARE.md)** for the Cloudflare Worker and D1 deployment guide.

Deploying does not run D1 migrations or data imports. Run those commands only when intentionally changing schema or migrating data.

---

## 🔧 Configuration

| Variable | Required | Description |
|----------|----------|-------------|
| `APP_PASSWORD` | Yes | Password to access the app |
| `SESSION_SECRET` | Yes | Secret for session encryption |

### Repeating Expected entries and Payables

When adding an Expected entry or Payable, expand **Advanced** and enable **Repeat**. Choose Weekly, Every 2 weeks, Monthly, Every 2 months, Quarterly, Every 6 months, or Yearly. Set an occurrence count that includes the first entry or an inclusive end date. A schedule can have up to 120 entries.

Weekly schedules keep the weekday. Month-based schedules keep the original day when possible and use the last day of shorter months. A monthly schedule from January 31 can continue on February 28 and March 31.

For Payables, select **Personal** or **Business**. A personal payable can use **Usual**, **Luxury**, or **Charity**. Repeated payables use the same settings. Marking a payable as paid records an expense with its saved scope and personal expense type.

Saving creates the dated planned entries together. It does not record an income or expense transaction. Use the completion action when money moves. You can edit or delete each occurrence separately.

Select **Edit series** on a pending entry to update shared details for the remaining entries. Enable **Change schedule** to set a new first date, frequency, and count or end date. Settings records the edit as one action for Undo.

For a new series, select **Undo series** in **Settings → Recent changes** to remove all its occurrences and linked savings. If any item has changed, the app keeps the series and reports the conflict. Older schedules have individual history entries.

The optional Expected **Add to savings plan** amount is also under **Advanced**. If set, each occurrence gets its own linked savings-plan item with the same amount. Entries and linked savings are saved atomically, so a failed database batch leaves no partial series.

Recent changes also groups new completions, Expected income changes with linked savings, bulk deletes, and Money reorders. Open **Details** to see the affected items. Use **Show older changes** to open earlier entries. Undo stops if an affected item has changed. Older completion records appear as **Undo unavailable** because their history entries do not identify both parts of the completion.

### Validation

```bash
npm ci
npm test
npm run test:recurring
npx playwright install chromium webkit
npm run test:e2e
npm run lint
npm run build
```

Unit tests use in-memory SQLite to check monthly series and rollback. Browser tests use a local Next.js server and mock API responses.

---

## 📁 Project Structure

```
below-your-means/
├── src/
│   ├── app/
│   │   ├── dashboard/      # Home - expense tracking
│   │   ├── accounts/       # Financial accounts & savings
│   │   ├── lifestyle/      # Prayers & gym tracking
│   │   ├── analytics/      # Spending reports
│   │   ├── settings/       # Export & logout
│   │   ├── login/          # Authentication
│   │   └── api/            # Backend routes
│   └── lib/                # Database & auth utilities
├── public/                 # PWA manifest & icons
├── migrations/             # D1 schema migrations
├── wrangler.jsonc          # Cloudflare Worker/D1 config
├── open-next.config.ts     # OpenNext Cloudflare config
└── CLOUDFLARE.md           # Cloudflare deployment guide
```

---

## 📝 Backup

```bash
# Export via app
# Settings -> Export Excel or Download JSON

# Export local SQLite into D1 import SQL for migration
npm run d1:export-sql
```

---

## 🛠️ Tech Stack

- **Framework**: Next.js 15 (App Router)
- **Runtime**: Cloudflare Workers via OpenNext
- **Database**: Cloudflare D1
- **Styling**: CSS Modules
- **Auth**: Password + session cookies (HMAC-verified)
- **Export**: xlsx library for Excel files
- **Deployment**: Wrangler

---

## 📱 Install as PWA

1. Open your app URL in Safari/Chrome
2. Tap **Share** → **Add to Home Screen**
3. Enjoy native app experience!

---

## 📄 License

MIT License — Feel free to modify and use as you like!

---

Made by **Ammar** • [ammarmohanna.ai](https://ammarmohanna.ai)
