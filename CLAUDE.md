# Tracker: notes for Claude

Personal expense tracker for one person (Femi), used mostly on an iPhone as a
home-screen web app (PWA). Hosted on GitHub Pages at `/tracker/`. Rebuilt from
scratch in v1.0.0 (Nov 2026); the old 21,000-line `index.html` is in git history.

## Priorities

1. Logging an expense or marking a bill paid must take seconds, one hand, on a phone.
2. Bill reminders must actually reach the user on iOS (see Reminders below).
3. Never lose data. All data lives in the phone's localStorage.

## Code map

No build step, no framework, no runtime dependencies (Playwright is a dev dependency for tests only). ES modules loaded by `index.html`.

| File | Role |
| --- | --- |
| `js/app.js` | Entry: hash routing (`#home`, `#activity`, `#bills`, `#trips`, `#trip/<id>`, `#settings/<section>`), action handlers, resume/lifecycle, deep links (`?bill=<id>`, `?tab=`, `?add=1`) |
| `js/store.js` | State in localStorage key `ledger.v1`, subscribers, all domain logic (bills, autopay, month summary, trips, settle-up) |
| `js/migrate.js` | Pure import from the old app's keys (`familyExpenses`, `recurringExpenses`, `trips`, `travelExpenses`, ...) |
| `js/recover.js` | Settings, Find lost trips: scans every stored key, "(Trip: name)" copies in monthly spending, and old backup / trip CSV files; adds only |
| `js/dates.js` | Local `YYYY-MM-DD` date helpers and recurrence |
| `js/money.js` | Currency formatting, exchange rates (frankfurter ECB API, cached in `ledger.rates`) |
| `js/categories.js` | Default spend and trip categories, matching |
| `js/reminders.js` | Badge, local notification on open, reminder schedule for push, calendar export |
| `js/ics.js` | `.ics` builder shared with the push worker |
| `js/push.js` | Client for the push worker: reminders sync, Apple Pay inbox fetch, encrypted backup upload/restore |
| `js/applepay.js` | Parses Wallet Shortcut amounts, remembers shop categories (`merchantRules`), turns inbox items into expenses |
| `js/capture.js` | Bank notification text from Back Tap screenshots: `parseCapture` (also run by the push worker, which stores only its result), `resolveWhen`, own-name matching, `capturesToItems` (transfers, card payments, own-account moves, duplicates) |
| `js/overbudget.js` | Pure: over budget plans. `resolveParts`, `setAside`, `ledger` (works out all plans in month order, since paying one month back lowers the next) |
| `js/backup.js` | Passphrase key derivation (PBKDF2 600k), AES-GCM encrypt/decrypt, restore helpers |
| `js/ui.js` | Escaping, bottom sheets, toasts, delegated `data-action` clicks |
| `js/forms.js` | Sheets: expense, bill, pay bill, trip, trip expense, new category |
| `js/views-*.js` | Screens. Each returns an HTML string; `app.js` re-renders on any state change |
| `sw.js` | Offline cache (network first), push display, notification taps |
| `push-worker/` | Cloudflare Worker + KV + cron that sends Web Push (RFC 8291/8292 with WebCrypto) |
| `test/` | `node:test` unit tests incl. a legacy data fixture |
| `e2e/` | Playwright end-to-end tests (WebKit and Chromium at iPhone size, fixed clock, seeded storage). `helpers.js` has `boot()`, `state()`, `setClock()` |

## Data model (`ledger.v1`)

- `settings`: currency, monthlyBudget, theme, remindDays, remindTime, hideAmountsInPush, push {url, deviceId, secret, enabled, lastSync, lastError}, calendarExportedHash, migratedAt, lastBackupAt, applePay {enabled, token, lastFetch, lastError}, cloudBackup {enabled, keyRaw, backupId, lastAt, lastHash, lastError}, monthlySummary (bool), summarySeen ('YYYY-MM'), ownNames [names banks show for the user], limitAlerts {'<cat>:<YYYY-MM>': {level 80|100, limit}}
- `expenses[]`: {id, amount, currency, baseAmount (main currency), category, note, date, billId?, person, createdAt, source? ('applepay'|'transfer'|'card'|'close'), inboxId?, card?, needsReview?, payee? (transfers), purpose?, bank?}. Transfers and card payments from notifications are checked one by one (`store.toCheck()`, `checkPaymentSheet`); Apple Pay ones by shop (`reviewCount`, `reviewSheet`)
- `merchantRules`: {shopKey: categoryId, '*firstword': categoryId}
- `bills[]`: {id, name, amount, currency, category, frequency (weekly|biweekly|monthly|quarterly|semiannual|yearly|once), anchorDay, startDate, nextDue, endDate, endMode, remindDays, autopay, active, notes, accountId, variable, priceChanges[{date, from, to}], history[{due, paidOn, expenseId, amount} | {due, skipped}]}. For `variable` bills use `store.billAmount(bill)` (average of last 3 payments) for any expected amount, and `store.suggestedAmount(bill)` (last payment) to prefill Paid. Autopay logs variable bills with `expense.amountEstimated` to confirm.
- Close the month: `store.closeMonth(key, realTotal)` adds/updates/removes one expense `{category: 'unlogged', source: 'close', closeMonth}`. `unlogged` is a system category (`kind: 'system'`, added on load, hidden from pickers).
- `trips[]`: {id, name, destination, startDate, endDate, budget, currency, people[], countInMonthly, closed, savings? {target, monthly (0 = worked out), remind, day, deposits[{id, amount, date}]}} (savings in the main currency; `store.tripSavings(trip)`)
- `moves[]`: {id, amount, currency, from, to (accountIds or null), fromBank, toBank, date, note, manual?, claimed? {in, out}}: money between the user's own accounts, listed in Activity, never counted.
- Transfers logged by hand (`transferSheet`, from New expense): `store.addManualTransfer` (expense with `manual: true`) or `store.addMove` (`manual: true`). A later screenshot of the same transfer claims it (`claimed`) instead of adding a second one.
- `captureLog[]`: {kind, amount, currency, name, bank, at (ms), tol (minutes), status ('logged'|'own'|'incoming'|'dismissed'|'duplicate'), ref}: 120 days of notifications already read, to skip repeats and pair transfers.
- `overs[]`: {month, parts[{id, kind ('next'|'savings'|'person'|'none'), amount (null = the rest, follows the month), name, accountId, repay, months (1-3), day (reminder, 0 = none), paid[{id, amount, date, claimed}]}]}: how a month that went over is covered. There can be several `savings` and `person` parts. `person`, and `savings` with `repay`, are debts: what is not paid back stays owed and moves to the next month. Paybacks are never expenses.
- `budgets`: {'YYYY-MM': monthly budget}, kept in `persist()` so changing the budget does not rewrite past months. Use `store.budgetFor(key)` (full) and `store.usableBudget(key)` (after paybacks), not `settings.monthlyBudget`.
- `limits`: {categoryId: monthly amount in main currency}. `store.limitStatus(key)`, `store.newLimitAlerts()` (called from the subscriber in `app.js`; shown with `ui.notice()`, never replacing a toast)
- `tripExpenses[]`: {id, tripId, amount, currency, tripAmount (trip currency), baseAmount (main currency), category (t-*), note, date, payer, split, countInMonthly}
- `categories[]`: {id, name, icon, kind, custom?, aliases?}
- `accounts[]`: {id, name, currency}. Bills and expenses carry `accountId`. `settings.transferReminder {enabled, daysBefore}`, `settings.transfersDone {'<accountId>:<YYYY-MM>': ts}`, `settings.cardAccounts {walletCardName: accountId}`

`store.accountPlan(month)` = per account: bill payments still due (current month, overdue included) or all of that month, by category, with cumulative "have by" dates, paid so far, and 3-month average everyday spending. `reminders.transferSchedule()` adds "Move X to Account by date" push items N days before each account's first payment of the month.

Monthly summary: `store.monthRecap(key)` and `reminders.summarySchedule()` push one `solo` item for the 1st (the worker never batches solo items). Home shows it for days 1 to 7 until opened (`summarySeen`). Trip savings reminders: `reminders.savingsSchedule()`, Home card from `store.savingsDue()`. Price change: `store.priceChange(billId, amount)` after paying a fixed bill a different amount (pay sheet, or editing the latest payment), then `priceChangeSheet`. Deep links also take `?month=YYYY-MM` (with `tab=activity`) and `?trip=<id>`.

Month "spent" = expenses in the month + trip expenses with `countInMonthly`.
Over budget: `store.overStatus(key)`, `saveOverPlan`, `previewOver`, `debts()`, `payDebt`, `payDebtWithPayment` (a transfer that pays someone back stops being spending). Home `overBlock()` and `debtsBlock()`, sheets `coverSheet` and `payBackSheet`, pushes `reminders.paybackSchedule()`. Nothing carries over unless the user chooses it.

"Left to spend" = budget (after paybacks) - spent - bill occurrences still due this month (including overdue).

## Rules

- Calendar dates are local `YYYY-MM-DD` strings. Never use `toISOString()` for a
  calendar date (it shifts the day in Vilnius). Use `dates.js`.
- Monthly bills keep `anchorDay` so 31st stays the 31st (clamped in short months).
- Never delete or modify the old app's localStorage keys. They are the fallback.
- Any change to the stored shape must keep old saved state loading (`deepMerge` with defaults) and come with a test.
- When adding a file under `js/`, add it to `SHELL` in `sw.js` (`npm run check` fails otherwise).
- Do not add frameworks, bundlers or CDN scripts. The CSP in `index.html` blocks external scripts.
- iOS constraints: no background timers, no `new Notification()` (use `registration.showNotification`), notifications only in the installed app, permission must come from a tap. Inputs need font-size 16px or more to avoid zoom.
- UI copy: plain English, sentence case, short. Buttons say what they do ("Mark as paid", "Add bill"). No em dashes.
- Every change to the app bumps the version: `js/version.js`, `package.json`, `version.json`, `sw.js` CACHE_NAME and a new `CHANGELOG.md` entry (patch for fixes, minor for features). `npm run check` fails if app files change without a bump.
- Run `npm run check` (and `cd push-worker && npm test` if the worker changed) before committing.
- UI changes: run `npm run test:e2e` (Playwright, iPhone size). Add or update a spec in `e2e/` for any new behaviour. `npm run test:e2e:live` runs the same suite against the live site.

## Reminders

1. In-app: badge (`navigator.setAppBadge`), one summary notification per day when opened, Needs paying list.
2. Calendar export: repeating VEVENTs with VALARMs (`js/ics.js`).
3. Push worker: the phone sends `reminderSchedule()` (100 days) on every change and on open; cron every 15 min sends due items. Optional webcal feed at `/cal/<id>.ics`.

## Apple Pay logging and cloud backup

- Bank notifications: a Back Tap Shortcut (Take Screenshot, Extract Text from Image, POST `{text}` to the same `/in/<deviceId>/<token>`). The worker runs `parseCapture` and stores only `{entries, receivedAt}`; it replies in plain text ("Sent 2 payments to Tracker"). The app applies them with `store.applyCaptures`. iOS cannot read other apps' notifications directly, so there is no fully automatic route without SMS or email from the bank.

- A Wallet "Transaction" Shortcut automation POSTs {amount, merchant, card} to `/in/<deviceId>/<token>` (write-only). The app fetches `/inbox` on every open, adds the payments, then acks them. Unknown shops get `needsReview` and show on Home as "to check".
- Cloud backup: passphrase -> PBKDF2 -> AES key + backup id. Ciphertext only on the server (`PUT/GET /backup/<id>`, latest + previous). Auto backup on open, at most daily, only when `dataHash` changed. Restore needs only the passphrase.
- The push server deploys from `.github/workflows/push-server.yml` (secrets CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID). Live at https://tracker-push.femisteve02.workers.dev

## Design

Calm "pocket ledger": cool paper `#eef2f0`, ink `#17212b`, pine `#1e6b57` (primary),
marigold `#c9830f` (due soon), brick `#bf3b34` (overdue). Bricolage Grotesque
(self-hosted in `fonts/`) for titles and big amounts, system font for everything else.
The month strip on Home is the signature element; keep the rest quiet.
