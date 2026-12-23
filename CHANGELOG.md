# Changelog

## 1.9.1 (2026-12-23)
- Over budget: clearer that it can be split. Home has "Split it between several", the sheet says to tick every source that applies, and it shows the split as you type.
- Add several savings or cards, and several people, for the same month. Each has its own amount, payback and months.
- The cursor no longer jumps to the first box when you start typing in another one right after a sheet opens.

## 1.9.0 (2026-12-23)
- Going over budget: Home asks where the extra money is coming from. Next month's budget, savings or a card (to put back or not), someone you pay back, or let it go. Pick one, or split the amount.
- What has to be given back comes off the next month's budget, or is spread over 2 or 3 months. The sheet shows what next month looks like before you save, and says when it is tight.
- "To pay back" on Home tracks what you owe a person or your savings, with an optional reminder. Anything not paid back moves to the next month.
- A transfer to someone you owe can be counted as paying them back, so it is not spending twice.
- The app now remembers each month's budget, so changing it no longer rewrites how past months ended.

## 1.8.0 (2026-12-08)
- Log a transfer by hand when you missed the Back Tap: "Log a transfer" at the top of New expense. To someone else (who, what for, category, account; recent names one tap away) or between your own accounts (not counted as spending).
- A later screenshot of a transfer or move you already logged by hand is recognised and not counted twice.

## 1.7.2 (2026-12-06)
- Names read from a screenshot can be a letter or two off, or run together ("AdaPOkafar"). Your own name is now still recognised.
- Money arriving in a later screenshot pairs with a transfer still waiting under To check, and turns it into a move between your accounts.

## 1.7.1 (2026-12-06)
- Code comment and a server test use made-up names. No change to how the app works.

## 1.7.0 (2026-12-06)
- Bank notifications: a Back Tap Shortcut screenshots the screen (a notification, Notification Center or the bank's payment screen) and sends the text. The push server keeps only the payments it finds (amount, name, bank, time), never the rest of the screen.
- Transfers to other people are added as spending right away and listed under "To check" on Home. Confirm each with a category and what it was for (earlier notes for the same person are offered), or dismiss it.
- Online card payments are added like Apple Pay ones; a card payment already logged by Apple Pay is skipped.
- Money moved between your own accounts is recognised (a transfer out and in together, or a name you use) and listed in Activity without counting as spending. It also ticks off the "Move X to account" reminder. Names can be managed in Settings, Bank notifications.
- A transfer that matches a bill that is due offers to mark the bill paid instead, so it is not counted twice.
- The same notification in a later screenshot is only logged once. Money in from other people is left out.

## 1.6.0 (2026-11-26)
- Monthly summary: on the 1st, a push with last month's total, how it compares with the budget, and the category that changed most ("Groceries up 18% on October"). Also on Home for the first week. Can be turned off in Reminders.
- Category limits: set a monthly limit per category. An alert shows at 80% and again when you go over, Home lists categories close to their limit, and Activity shows each bar against its limit.
- Price changes: paying a fixed bill a different amount asks whether the price changed, and updates the bill so reminders show the new amount. The bill shows when the price last changed.
- Trip savings: set a savings target for an upcoming trip, log what you put aside, and see progress on the trip card. Optional monthly "Put aside €X" push and Home card with a Done button.
- The push server sends the monthly summary on its own instead of folding it into a batch of bill reminders.

## 1.5.0 (2026-11-26)
- Bills can be marked "Amount changes each time" (electricity, water). The app uses the average of the last 3 payments as the estimate everywhere, and Paid asks for the real amount, filled in with last time's.
- Changing bills paid automatically are logged at the estimate and shown on Home to confirm the real amount.
- Close the month: in Activity, enter what you really spent and the difference is added as one "Unlogged spending" entry. It updates instead of adding a second one, and can be removed.

## 1.4.0 (2026-11-25)
- Accounts: add the bank accounts and cards your bills are paid from, in any currency.
- Every bill has a "Paid from" account; a sheet assigns accounts to existing bills in one go.
- Bills, By account: how much each account needs per month, by category, with "Have by" dates, what is already paid, and usual everyday spending as a note.
- Transfer reminder: a push and a Home card before each account's first bill of the month ("Move €1,524 to Swedbank by 7 Dec"), 2 days before by default.
- Apple Pay payments are matched to accounts by card name; expenses can be marked "Paid with".

## 1.3.0 (2026-11-25)
- Bills ask first whether they repeat or are paid once.
- Repeating bills end never, on a date, or after a number of payments, with a live summary ("12 payments left, last on 10 Oct 2027").
- Bill list and details show one-time bills and payments left.
- Version number shown in Settings; a short message after each update.

## 1.2.0 (2026-11-25)
- Apple Pay logging through an iPhone Shortcut, with shop categories remembered.
- Encrypted cloud backup on the push server, restorable with a passphrase.
- Push server deploys from GitHub Actions.

## 1.1.0 (2026-11-25)
- Find lost trips: old storage, monthly copies, old backups and trip CSV files.
- Old-app backups accepted by Restore; early trips recovered in euros.
- Fixes found by the new end-to-end tests (rate rounding, currency picker zoom, date fields overflowing, month arrow).

## 1.0.0 (2026-11-25)
- Rebuilt app: bills with reminders that reach the iPhone, new design, trips, import from the old version.
