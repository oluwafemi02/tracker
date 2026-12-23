// App state: one JSON document in localStorage, with change subscribers.

import { today, addDays, nextOccurrence, occurrencesBetween, monthBounds, monthKey, diffDays, daysInMonth, parseISO, shiftMonth, monthsBetween, dayInMonth } from './dates.js';
import { SPEND_CATEGORIES, TRIP_CATEGORIES, SYSTEM_CATEGORIES } from './categories.js';
import { round2 } from './money.js';
import { migrateLegacy, hasLegacyData } from './migrate.js';
import { learn, merchantKey } from './applepay.js';
import { capturesToItems, isOwnName, sameName, nameKey } from './capture.js';
import { ledger, isDebt, paidTotal, setAside } from './overbudget.js';

export const STORAGE_KEY = 'ledger.v1';

const DEFAULT_STATE = () => ({
  version: 1,
  settings: {
    currency: 'EUR',
    monthlyBudget: 0,
    theme: 'system',
    remindDays: 2,
    remindTime: '09:00',
    hideAmountsInPush: false,
    push: { url: '', deviceId: '', secret: '', enabled: false, lastSync: null, lastError: null },
    calendarExportedHash: null,
    migratedAt: null,
    lastBackupAt: null,
    lastSeenVersion: null,
    applePay: { enabled: false, token: '', lastFetch: null, lastError: null },
    transferReminder: { enabled: true, daysBefore: 2 },
    lastBillAccountId: null,
    cardAccounts: {},
    transfersDone: {},
    lastExpenseAccountId: null,
    cloudBackup: { enabled: false, keyRaw: '', backupId: '', lastAt: null, lastHash: null, lastError: null },
    monthlySummary: true,
    ownNames: [],
    summarySeen: null,
    limitAlerts: {},
    overAlert: null,
  },
  categories: SPEND_CATEGORIES.map((c) => ({ ...c, kind: 'spend' })),
  expenses: [],
  bills: [],
  trips: [],
  tripExpenses: [],
  merchantRules: {},
  accounts: [],
  limits: {},
  moves: [],
  captureLog: [],
  overs: [],
  budgets: {},
  notified: {},
});

let state = null;
const listeners = new Set();

export const uid = (p = '') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function deepMerge(base, extra) {
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      deepMerge(base[k], v);
    } else if (v !== undefined) base[k] = v;
  }
  return base;
}

export function load() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch { saved = null; }
  state = deepMerge(DEFAULT_STATE(), saved || {});
  for (const c of SYSTEM_CATEGORIES) if (!state.categories.some((x) => x.id === c.id)) state.categories.push({ ...c });
  if (saved) persist(); // store the full shape with any new defaults
  let migration = null;
  if (!saved && hasLegacyData((k) => localStorage.getItem(k))) {
    migration = importLegacy();
  } else if (!saved) {
    // Fresh install: carry over currency/budget if the old app had them.
    const cur = localStorage.getItem('mainCurrency');
    if (cur) state.settings.currency = cur;
    persist();
  }
  return { state, migration };
}

export function importLegacy() {
  const res = migrateLegacy((k) => localStorage.getItem(k), { defaultRemindDays: state.settings.remindDays });
  state.settings = deepMerge(state.settings, res.settings);
  state.settings.migratedAt = new Date().toISOString();
  state.categories = res.categories;
  state.expenses = res.expenses;
  state.bills = res.bills;
  state.trips = res.trips;
  state.tripExpenses = res.tripExpenses;
  persist();
  return res.report;
}

export const getState = () => state;

function persist() {
  // Keep each month's budget, so changing it later does not rewrite how past months ended.
  if (state.settings.monthlyBudget > 0) state.budgets[monthKey(today())] = state.settings.monthlyBudget;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.error('Could not save', err);
    throw err;
  }
}

export function update(fn, { silent } = {}) {
  fn(state);
  persist();
  if (!silent) listeners.forEach((l) => l(state));
}

export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function replaceAll(data) {
  state = deepMerge(DEFAULT_STATE(), data);
  persist();
  listeners.forEach((l) => l(state));
}

// ---------- categories

export function category(id) {
  return state.categories.find((c) => c.id === id) ||
    TRIP_CATEGORIES.find((c) => c.id === id) ||
    { id, name: id || 'Other', icon: '📝' };
}

// Categories ordered by how often they were used in the last 90 days.
export function categoriesByUse() {
  const since = addDays(today(), -90);
  const counts = {};
  for (const e of state.expenses) if (e.date >= since) counts[e.category] = (counts[e.category] || 0) + 1;
  return state.categories.filter((c) => c.kind !== 'system').sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0));
}

// ---------- expenses

export function saveExpense(data) {
  update((s) => {
    if (data.source === 'applepay' && data.category) {
      learn(s.merchantRules, data.note, data.category);
      data = { ...data, needsReview: false };
    }
    if (data.card && data.accountId) s.settings.cardAccounts[String(data.card).trim().toLowerCase()] = data.accountId;
    if (data.billId && data.id) {
      const h = s.bills.find((b) => b.id === data.billId)?.history.find((x) => x.expenseId === data.id);
      if (h) h.amount = round2(data.amount);
      data = { ...data, amountEstimated: false };
    }
    const base = data.currency === s.settings.currency ? data.amount : data.baseAmount;
    const rec = { ...data, amount: round2(data.amount), baseAmount: round2(base ?? data.amount) };
    const i = s.expenses.findIndex((e) => e.id === rec.id);
    if (i >= 0) s.expenses[i] = { ...s.expenses[i], ...rec };
    else s.expenses.push({ ...rec, id: rec.id || uid('e'), createdAt: new Date().toISOString() });
  });
}

export function deleteExpense(id) {
  update((s) => {
    const ex = s.expenses.find((e) => e.id === id);
    s.expenses = s.expenses.filter((e) => e.id !== id);
    if (ex?.billId) {
      const bill = s.bills.find((b) => b.id === ex.billId);
      if (bill) bill.history = bill.history.filter((h) => h.expenseId !== id);
    }
  });
}

// ---------- bills

export function billStatus(bill, t = today()) {
  if (!bill.active || !bill.nextDue) return 'inactive';
  const d = diffDays(t, bill.nextDue);
  if (d < 0) return 'overdue';
  if (d === 0) return 'today';
  if (d <= Math.max(bill.remindDays ?? 2, 3)) return 'soon';
  return 'upcoming';
}

export function saveBill(data) {
  update((s) => {
    const i = s.bills.findIndex((b) => b.id === data.id);
    const anchorDay = parseISO(data.nextDue).getDate();
    if (i >= 0) {
      const prev = s.bills[i];
      s.bills[i] = { ...prev, ...data, amount: round2(data.amount), anchorDay: data.nextDue !== prev.nextDue ? anchorDay : prev.anchorDay };
    } else {
      s.bills.push({
        id: uid('b'), history: [], active: true, autopay: false, notes: '', endDate: null,
        startDate: data.nextDue, createdAt: new Date().toISOString(),
        ...data, amount: round2(data.amount), anchorDay,
      });
    }
  });
}

export function deleteBill(id) {
  update((s) => {
    s.bills = s.bills.filter((b) => b.id !== id);
    s.expenses.forEach((e) => { if (e.billId === id) e.billId = null; });
  });
}

function advance(bill) {
  const n = nextOccurrence(bill.nextDue, bill.frequency, bill.anchorDay);
  if (!n || (bill.endDate && n > bill.endDate)) { bill.active = false; bill.nextDue = null; }
  else bill.nextDue = n;
}

// What a bill is expected to cost. For bills whose amount changes, the average of
// the last 3 payments (or the amount typed in, before any payment).
export function billAmount(bill) {
  if (!bill.variable) return bill.amount;
  const paid = (bill.history || []).filter((h) => !h.skipped && h.amount > 0).slice(-3);
  return paid.length ? round2(paid.reduce((s, h) => s + h.amount, 0) / paid.length) : bill.amount;
}

// The amount to suggest when paying: last time's amount for changing bills.
export function suggestedAmount(bill) {
  if (!bill.variable) return bill.amount;
  const last = [...(bill.history || [])].reverse().find((h) => !h.skipped && h.amount > 0);
  return last ? last.amount : bill.amount;
}

// Log a payment for the bill's current due date and move it to the next one.
export function markBillPaid(id, { paidOn, amount, baseAmount, estimated } = {}, s0) {
  const run = (s) => {
    const bill = s.bills.find((b) => b.id === id);
    if (!bill || !bill.nextDue) return null;
    const amt = round2(amount ?? billAmount(bill));
    const exp = {
      id: uid('e'),
      amount: amt,
      currency: bill.currency,
      baseAmount: round2(bill.currency === s.settings.currency ? amt : (baseAmount ?? amt)),
      category: bill.category,
      note: bill.name,
      date: paidOn || today(),
      billId: bill.id,
      person: '',
      ...(bill.accountId ? { accountId: bill.accountId } : {}),
      ...(estimated ? { amountEstimated: true } : {}),
      createdAt: new Date().toISOString(),
    };
    s.expenses.push(exp);
    bill.history.push({ due: bill.nextDue, paidOn: exp.date, expenseId: exp.id, amount: amt });
    advance(bill);
    return exp;
  };
  if (s0) return run(s0);
  let out;
  update((s) => { out = run(s); });
  return out;
}

export function skipBill(id) {
  update((s) => {
    const bill = s.bills.find((b) => b.id === id);
    if (!bill || !bill.nextDue) return;
    bill.history.push({ due: bill.nextDue, skipped: true });
    advance(bill);
  });
}

export function undoLastBillAction(id) {
  update((s) => {
    const bill = s.bills.find((b) => b.id === id);
    const last = bill?.history.pop();
    if (!last) return;
    if (last.expenseId) s.expenses = s.expenses.filter((e) => e.id !== last.expenseId);
    bill.nextDue = last.due;
    bill.active = true;
  });
}

// Bills set to autopay are logged automatically on their due date.
export function runAutopay(t = today()) {
  let count = 0;
  const hasDue = state.bills.some((b) => b.active && b.autopay && b.nextDue && b.nextDue <= t);
  if (!hasDue) return 0;
  update((s) => {
    for (const bill of s.bills) {
      let guard = 0;
      while (bill.active && bill.autopay && bill.nextDue && bill.nextDue <= t && guard++ < 60) {
        // Changing amounts are logged at the estimate and flagged so you confirm the real figure.
        markBillPaid(bill.id, { paidOn: bill.nextDue, estimated: !!bill.variable }, s);
        count++;
      }
    }
  });
  return count;
}

export function upcomingBills(days = 30, t = today()) {
  const until = addDays(t, days);
  return state.bills
    .filter((b) => b.active && b.nextDue && b.nextDue <= until)
    .sort((a, b) => (a.nextDue < b.nextDue ? -1 : a.nextDue > b.nextDue ? 1 : a.name.localeCompare(b.name)));
}

export function attentionCount(t = today()) {
  return state.bills.filter((b) => ['overdue', 'today'].includes(billStatus(b, t))).length;
}

// Monthly cost of all active bills, normalised to one month.
export function monthlyCommitment() {
  const perMonth = { weekly: 52 / 12, biweekly: 26 / 12, monthly: 1, quarterly: 1 / 3, semiannual: 1 / 6, yearly: 1 / 12, once: 0 };
  return round2(state.bills.filter((b) => b.active).reduce((s, b) => s + baseOf(billAmount(b), b.currency) * (perMonth[b.frequency] ?? 1), 0));
}

function baseOf(amount, cur) {
  if (cur === state.settings.currency) return amount;
  try {
    const rates = JSON.parse(localStorage.getItem('ledger.rates')) || {};
    const r = rates[`${cur}>${state.settings.currency}`];
    return r ? amount * r.rate : amount;
  } catch { return amount; }
}

// ---------- monthly summary

export function monthSpending(key) {
  const { start, end } = monthBounds(key);
  const items = state.expenses.filter((e) => e.date >= start && e.date < end);
  const tripItems = state.tripExpenses.filter((e) => e.countInMonthly && e.date >= start && e.date < end);
  const total = round2(items.reduce((s, e) => s + (e.baseAmount ?? e.amount), 0) + tripItems.reduce((s, e) => s + (e.baseAmount ?? 0), 0));
  const byCat = {};
  for (const e of items) byCat[e.category] = (byCat[e.category] || 0) + (e.baseAmount ?? e.amount);
  const tripTotal = tripItems.reduce((s, e) => s + (e.baseAmount ?? 0), 0);
  if (tripTotal) byCat.travel = (byCat.travel || 0) + tripTotal;
  return { total, items, tripItems, byCat };
}

// Bills still to pay in a month. For the current month that includes any that are overdue.
function billsToCome(key, t = today()) {
  const { start, end } = monthBounds(key);
  const isCurrent = t >= start && t < end;
  if (end <= t) return [];
  const pending = [];
  for (const b of state.bills) {
    if (!b.active || !b.nextDue) continue;
    for (const d of occurrencesBetween(b.nextDue, b.frequency, isCurrent ? '0000-01-01' : start, end, b.anchorDay, b.endDate)) {
      pending.push({ bill: b, due: d, amount: baseOf(billAmount(b), b.currency) });
    }
  }
  return pending;
}
const sumOf = (pending) => round2(pending.reduce((s, p) => s + p.amount, 0));

export function monthSummary(key = monthKey(today()), t = today()) {
  const { start, end, days } = monthBounds(key);
  const { total, byCat } = monthSpending(key);
  const isCurrent = t >= start && t < end;
  const pending = isCurrent ? billsToCome(key, t) : [];
  const committed = sumOf(pending);
  const daysLeft = isCurrent ? days - parseISO(t).getDate() + 1 : 0;
  // What is left of the budget after giving back what earlier months went over by.
  const fullBudget = budgetFor(key, t);
  const led = overLedger(t);
  const budget = fullBudget ? led.usable(key) : 0;
  const left = round2(budget - total - committed);
  return {
    key, start, end, days, budget, fullBudget, payback: fullBudget ? led.linesFor(key) : [], spent: total, committed, pending, left, daysLeft, byCat, isCurrent,
    perDay: daysLeft > 0 ? round2(Math.max(left, 0) / daysLeft) : 0,
  };
}

// ---------- going over budget (see overbudget.js)

export function budgetFor(key, t = today()) {
  const cur = state.settings.monthlyBudget || 0;
  return key < monthKey(t) ? state.budgets?.[key] ?? cur : cur;
}

function overLedger(t = today(), plans = state.overs || []) {
  const now = monthKey(t);
  return ledger(plans, {
    now,
    budgetFor: (key) => budgetFor(key, t),
    spentIn: (key) => round2(monthSpending(key).total + (key === now ? sumOf(billsToCome(key, t)) : 0)),
  });
}

// The month's budget after paybacks.
export const usableBudget = (key, t = today()) => (budgetFor(key, t) ? overLedger(t).usable(key) : 0);

// How far over a month is and how that is covered. Small change (under 1) is ignored.
// `known` is false for months before the app kept each month's budget.
export function overStatus(key = monthKey(today()), t = today()) {
  const led = overLedger(t);
  const plan = led.plans.find((p) => p.month === key) || null;
  const over = plan ? plan.over : led.over(key);
  const uncovered = plan ? plan.uncovered : over;
  return { month: key, over, plan, uncovered, isOver: over >= 1, undecided: uncovered >= 1, known: key >= monthKey(t) || state.budgets?.[key] > 0 };
}

// Months in a row that went over, ending with this one.
export function overStreak(key, t = today()) {
  const led = overLedger(t);
  let n = 0;
  for (let k = key; n < 12 && led.over(k) >= 1 && (k === monthKey(t) || state.budgets?.[k] > 0); k = shiftMonth(k, -1)) n++;
  return n;
}

// Pairs edited parts with the saved ones, by id, so what was already paid back stays with
// its source. A part without an id takes the saved one of the same kind, if there is just one.
function savedParts(old, parts) {
  const saved = old?.parts || [];
  return parts.map((p) => {
    if (p.id) return saved.find((x) => x.id === p.id);
    const same = saved.filter((x) => x.kind === p.kind);
    return same.length === 1 && !parts.some((q) => q !== p && (q.id === same[0].id || q.kind === p.kind)) ? same[0] : undefined;
  });
}

export function saveOverPlan(month, parts) {
  update((s) => {
    const old = s.overs.find((p) => p.month === month);
    const saved = savedParts(old, parts);
    const next = {
      month, createdAt: old?.createdAt || new Date().toISOString(),
      parts: parts.map((p, i) => {
        const before = saved[i];
        return { id: before?.id || uid('o'), kind: p.kind, amount: p.amount ?? null, name: (p.name || '').trim(), accountId: p.accountId || null, repay: !!p.repay, months: Number(p.months) || 1, day: Number(p.day) || 0, paid: before?.paid || [] };
      }),
    };
    s.overs = [...s.overs.filter((p) => p.month !== month), next];
  });
}

export function removeOverPlan(month) {
  update((s) => { s.overs = s.overs.filter((p) => p.month !== month); });
}

// What the month after looks like with this plan: shown before saving.
export function previewOver(month, parts, t = today()) {
  const old = (state.overs || []).find((p) => p.month === month);
  const saved = savedParts(old, parts);
  const plan = { month, parts: parts.map((p, i) => ({ ...p, paid: saved[i]?.paid || [] })) };
  const led = overLedger(t, [...(state.overs || []).filter((p) => p.month !== month), plan]);
  const now = monthKey(t);
  const key = shiftMonth(month, 1) > now ? shiftMonth(month, 1) : now;
  const budget = budgetFor(key, t);
  const bills = sumOf(billsToCome(key, t));
  const { days } = monthBounds(key);
  const daysLeft = key === now ? days - parseISO(t).getDate() + 1 : days;
  const usable = led.usable(key);
  const left = round2(usable - bills - (key === now ? monthSpending(key).total : 0));
  const payback = led.payback(key);
  const free = round2(left + payback);
  return { key, budget, payback, usable, bills, left, perDay: left > 0 ? round2(left / daysLeft) : 0, tight: payback > 0 && (left <= 0 || payback > free * 0.35) };
}

// Money still to be paid back to someone or into savings.
export function debts(t = today()) {
  const now = monthKey(t);
  const out = [];
  for (const plan of overLedger(t).plans) {
    const start = shiftMonth(plan.month, 1);
    for (const part of plan.parts) {
      if (!isDebt(part)) continue;
      const paid = paidTotal(part);
      const owed = round2(part.amount - paid);
      if (owed < 0.01) continue;
      const paidNow = round2(part.paid.filter((x) => { const k = x.date.slice(0, 7); return (k < start ? start : k) === now; }).reduce((s, x) => s + x.amount, 0));
      const due = start <= now ? round2(Math.min(owed, Math.max(0, setAside(part, plan.month, now, now) - paidNow))) : 0;
      out.push({ month: plan.month, start, part, amount: part.amount, paid, owed, due, label: part.name || 'your savings' });
    }
  }
  return out;
}

// What is due for a debt in a month (for reminders).
export const debtDueIn = (d, key, t = today()) => {
  const paidIn = d.part.paid.filter((x) => { const k = x.date.slice(0, 7); return (k < d.start ? d.start : k) === key; }).reduce((s, x) => s + x.amount, 0);
  return round2(Math.max(0, setAside(d.part, d.month, key, monthKey(t)) - paidIn));
};

export const debtForPayee = (name) => (name ? debts().find((d) => d.part.kind === 'person' && sameName(d.part.name, name)) || null : null);
export const debtForAccount = (id) => (id ? debts().find((d) => d.part.kind === 'savings' && d.part.accountId === id) || null : null);

const rawPart = (s, month, partId) => s.overs.find((p) => p.month === month)?.parts.find((x) => x.id === partId);

// Log money paid back. Never spending: the budget was already lowered for it.
export function payDebt(month, partId, { amount, date = today(), claimed = false }) {
  const d = debts().find((x) => x.month === month && x.part.id === partId);
  if (!d || !(amount > 0)) return null;
  const pay = { id: uid('r'), amount: round2(Math.min(amount, d.owed)), date, claimed };
  update((s) => { rawPart(s, month, partId).paid.push(pay); });
  return pay;
}

export function deletePayback(month, partId, payId) {
  update((s) => { const p = rawPart(s, month, partId); if (p) p.paid = p.paid.filter((x) => x.id !== payId); });
}

// A logged transfer turns out to be paying someone back: it stops being spending.
// Anything sent on top of what was owed stays as an expense. Returns { pay, undo }.
export function payDebtWithPayment(expenseId, debt) {
  const e = state.expenses.find((x) => x.id === expenseId);
  if (!e || !debt) return null;
  const copy = { ...e };
  const sent = e.baseAmount ?? e.amount;
  const pay = { id: uid('r'), amount: round2(Math.min(sent, debt.owed)), date: e.date, claimed: !e.manual || !!e.claimed };
  const extra = round2(sent - pay.amount);
  update((s) => {
    rawPart(s, debt.month, debt.part.id).paid.push(pay);
    if (extra >= 0.01) {
      const x = s.expenses.find((y) => y.id === expenseId);
      x.amount = round2(x.amount * (extra / sent)); x.baseAmount = extra;
    } else {
      s.expenses = s.expenses.filter((x) => x.id !== expenseId);
      setLogStatus(s, expenseId, 'repaid', pay.id);
    }
  });
  const undo = () => update((s) => {
    const p = rawPart(s, debt.month, debt.part.id);
    if (p) p.paid = p.paid.filter((x) => x.id !== pay.id);
    s.expenses = [...s.expenses.filter((x) => x.id !== copy.id), copy];
    setLogStatus(s, pay.id, 'logged', copy.id);
  });
  return { pay, extra, undo };
}

export function paybacksInMonth(key) {
  const out = [];
  for (const plan of state.overs || []) for (const part of plan.parts) for (const x of part.paid || []) {
    if (x.date.startsWith(key)) out.push({ ...x, month: plan.month, partId: part.id, label: part.name || 'your savings' });
  }
  return out;
}

// True once per month, when the month first goes over without a plan for it.
export function newOverAlert(t = today()) {
  const key = monthKey(t);
  if (state.settings.overAlert === key) return null;
  const st = overStatus(key, t);
  if (!st.isOver || !st.undecided) return null;
  update((s) => { s.settings.overAlert = key; }, { silent: true });
  return st;
}

export function monthlyTotals(n = 6, t = today()) {
  const out = [];
  let key = monthKey(t);
  for (let i = 0; i < n; i++) {
    out.unshift({ key, total: monthSpending(key).total });
    const [y, m] = key.split('-').map(Number);
    key = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  }
  return out;
}

// ---------- trips

export function tripStatus(trip, t = today()) {
  if (trip.closed) return 'past';
  if (t < trip.startDate) return 'upcoming';
  if (t > trip.endDate) return 'past';
  return 'ongoing';
}

export function activeTrip(t = today()) {
  return state.trips.find((tr) => tripStatus(tr, t) === 'ongoing') || null;
}

export function saveTrip(data) {
  update((s) => {
    const i = s.trips.findIndex((t) => t.id === data.id);
    if (i >= 0) s.trips[i] = { ...s.trips[i], ...data };
    else s.trips.push({ id: uid('t'), people: ['Me'], closed: false, countInMonthly: false, createdAt: new Date().toISOString(), ...data });
  });
}

export function deleteTrip(id) {
  update((s) => {
    s.trips = s.trips.filter((t) => t.id !== id);
    s.tripExpenses = s.tripExpenses.filter((e) => e.tripId !== id);
  });
}

export function saveTripExpense(data) {
  update((s) => {
    const i = s.tripExpenses.findIndex((e) => e.id === data.id);
    const rec = { ...data, amount: round2(data.amount), tripAmount: round2(data.tripAmount), baseAmount: round2(data.baseAmount) };
    if (i >= 0) s.tripExpenses[i] = { ...s.tripExpenses[i], ...rec };
    else s.tripExpenses.push({ split: true, ...rec, id: uid('x'), createdAt: new Date().toISOString() });
    const trip = s.trips.find((t) => t.id === rec.tripId);
    if (trip && rec.payer && !trip.people.includes(rec.payer)) trip.people.push(rec.payer);
  });
}

export function deleteTripExpense(id) {
  update((s) => { s.tripExpenses = s.tripExpenses.filter((e) => e.id !== id); });
}

export function tripSummary(trip) {
  const items = state.tripExpenses.filter((e) => e.tripId === trip.id).sort((a, b) => (a.date < b.date ? 1 : -1));
  const total = round2(items.reduce((s, e) => s + e.tripAmount, 0));
  const byCat = {};
  for (const e of items) byCat[e.category] = (byCat[e.category] || 0) + e.tripAmount;
  const length = Math.max(1, diffDays(trip.startDate, trip.endDate) + 1);
  const t = today();
  const elapsed = Math.min(length, Math.max(1, diffDays(trip.startDate, t) + 1));
  // Equal split among trip people for expenses marked as shared.
  const people = trip.people?.length ? trip.people : ['Me'];
  const paid = Object.fromEntries(people.map((p) => [p, 0]));
  const share = Object.fromEntries(people.map((p) => [p, 0]));
  for (const e of items) {
    paid[e.payer] = (paid[e.payer] || 0) + e.tripAmount;
    if (e.split !== false && people.length > 1) people.forEach((p) => { share[p] += e.tripAmount / people.length; });
    else share[e.payer] = (share[e.payer] || 0) + e.tripAmount;
  }
  const balances = Object.keys(paid).map((p) => ({ person: p, paid: round2(paid[p]), share: round2(share[p] || 0), net: round2(paid[p] - (share[p] || 0)) }));
  return { items, total, byCat, length, elapsed, perDay: round2(total / (tripStatus(trip) === 'upcoming' ? length : elapsed)), balances, settle: settleUp(balances) };
}

// Fewest payments to even out who owes whom.
export function settleUp(balances) {
  const debtors = balances.filter((b) => b.net < -0.005).map((b) => ({ ...b, net: -b.net })).sort((a, b) => b.net - a.net);
  const creditors = balances.filter((b) => b.net > 0.005).map((b) => ({ ...b })).sort((a, b) => b.net - a.net);
  const out = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amt = Math.min(debtors[i].net, creditors[j].net);
    out.push({ from: debtors[i].person, to: creditors[j].person, amount: round2(amt) });
    debtors[i].net -= amt; creditors[j].net -= amt;
    if (debtors[i].net < 0.005) i++;
    if (creditors[j].net < 0.005) j++;
  }
  return out;
}

export { daysInMonth };

// ---------- Apple Pay payments

// Payments read from bank notifications are checked one by one (toCheck); the rest
// (Apple Pay) are checked together by shop.
export const fromScreen = (e) => e.source === 'transfer' || e.source === 'card';
export const reviewCount = () => state.expenses.filter((e) => e.needsReview && !fromScreen(e)).length;

// Set categories for payments being checked, remember each shop, and apply the
// choice to other unchecked payments from the same shop.
export function reviewPayments(choices) {
  let alsoApplied = 0;
  update((s) => {
    for (const { id, category } of choices) {
      const e = s.expenses.find((x) => x.id === id);
      if (!e || !category) continue;
      e.category = category;
      e.needsReview = false;
      learn(s.merchantRules, e.note, category);
      for (const other of s.expenses) {
        if (other.needsReview && other.id !== e.id && merchantKey(other.note) === merchantKey(e.note) && !choices.some((c) => c.id === other.id)) {
          other.category = category;
          other.needsReview = false;
          alsoApplied++;
        }
      }
    }
  });
  return alsoApplied;
}

// ---------- bank accounts

export const account = (id) => state.accounts.find((a) => a.id === id) || null;

export function saveAccount(data) {
  let id = data.id;
  update((s) => {
    const i = s.accounts.findIndex((a) => a.id === data.id);
    if (i >= 0) s.accounts[i] = { ...s.accounts[i], ...data };
    else { id = uid('a'); s.accounts.push({ id, name: data.name, currency: data.currency || s.settings.currency, createdAt: new Date().toISOString() }); }
  });
  return id;
}

export function deleteAccount(id) {
  update((s) => {
    s.accounts = s.accounts.filter((a) => a.id !== id);
    for (const b of s.bills) if (b.accountId === id) b.accountId = null;
    for (const e of s.expenses) if (e.accountId === id) e.accountId = null;
    for (const [k, v] of Object.entries(s.settings.cardAccounts || {})) if (v === id) delete s.settings.cardAccounts[k];
    if (s.settings.lastBillAccountId === id) s.settings.lastBillAccountId = null;
  });
}

export function assignAccounts(pairs) {
  update((s) => {
    for (const { billId, accountId } of pairs) {
      const b = s.bills.find((x) => x.id === billId);
      if (b) b.accountId = accountId || null;
    }
  });
}

// Wallet card name ("Revolut", "Swedbank Debit Mastercard") to an account.
export function accountForCard(card, accounts = state.accounts, remembered = state.settings.cardAccounts || {}) {
  const c = String(card || '').trim().toLowerCase();
  if (!c) return null;
  if (remembered[c] && accounts.some((a) => a.id === remembered[c])) return remembered[c];
  const hit = accounts.find((a) => {
    const n = a.name.trim().toLowerCase();
    return n && (c.includes(n) || n.includes(c) || c.split(/\s+/)[0] === n.split(/\s+/)[0]);
  });
  return hit ? hit.id : null;
}

export function convert(amount, from, to) {
  if (from === to) return { amount, exact: true };
  try {
    const rates = JSON.parse(localStorage.getItem('ledger.rates')) || {};
    const r = rates[`${from}>${to}`];
    return r ? { amount: amount * r.rate, exact: true } : { amount, exact: false };
  } catch { return { amount, exact: false }; }
}

// Bill payments in a month, as { bill, due, amount (bill currency) }.
// For the current month: what is still to pay, overdue included. Later months: all of it.
function monthPayments(key, t) {
  const { start, end } = monthBounds(key);
  const isCurrent = t >= start && t < end;
  const out = [];
  for (const b of state.bills) {
    if (!b.active || !b.nextDue) continue;
    const from = isCurrent ? '0000-01-01' : start;
    for (const due of occurrencesBetween(b.nextDue, b.frequency, from, end, b.anchorDay, b.endDate)) out.push({ bill: b, due, amount: billAmount(b) });
  }
  return out.sort((a, b) => (a.due < b.due ? -1 : 1));
}

// How much each account needs in a month, by category, with "have by" dates.
export function accountPlan(key = monthKey(today()), t = today()) {
  const { start, end } = monthBounds(key);
  const payments = monthPayments(key, t);
  const isCurrent = t >= start && t < end;
  const groups = new Map();
  const groupFor = (acc) => {
    const k = acc ? acc.id : '';
    if (!groups.has(k)) groups.set(k, { account: acc, currency: acc ? acc.currency : state.settings.currency, payments: [], total: 0, approx: false });
    return groups.get(k);
  };
  for (const a of state.accounts) groupFor(a);
  for (const p of payments) {
    const g = groupFor(account(p.bill.accountId));
    const c = convert(p.amount, p.bill.currency, g.currency);
    g.payments.push({ ...p, inAccount: round2(c.amount) });
    g.total += c.amount;
    if (!c.exact) g.approx = true;
  }
  const threeMonthsAgo = `${shiftMonth(key, -3)}-01`;
  const result = [...groups.values()].map((g) => {
    const byCat = new Map();
    for (const p of g.payments) {
      if (!byCat.has(p.bill.category)) byCat.set(p.bill.category, { category: p.bill.category, total: 0, payments: [] });
      const c = byCat.get(p.bill.category);
      c.total += p.inAccount;
      c.payments.push(p);
    }
    let running = 0;
    const haveBy = [];
    for (const p of g.payments) {
      running += p.inAccount;
      const last = haveBy[haveBy.length - 1];
      const date = p.due < t ? t : p.due; // overdue money is needed now
      if (last && last.date === date) last.amount = round2(running);
      else haveBy.push({ date, amount: round2(running) });
    }
    // Paid from this account already this month (current month only).
    const paid = !isCurrent ? 0 : state.expenses
      .filter((e) => e.billId && e.date >= start && e.date < end && (state.bills.find((b) => b.id === e.billId)?.accountId || null) === (g.account?.id || null))
      .reduce((s, e) => s + convert(e.amount, e.currency, g.currency).amount, 0);
    // Everyday spending from this account: average of the 3 months before this one.
    const everyday = !g.account ? 0 : state.expenses
      .filter((e) => !e.billId && e.accountId === g.account.id && e.date >= threeMonthsAgo && e.date < start)
      .reduce((s, e) => s + convert(e.amount, e.currency, g.currency).amount, 0) / 3;
    return {
      ...g,
      total: round2(g.total),
      byCat: [...byCat.values()].map((c) => ({ ...c, total: round2(c.total) })).sort((a, b) => b.total - a.total),
      haveBy,
      firstDue: g.payments[0]?.due || null,
      paid: round2(paid),
      everyday: round2(everyday),
    };
  });
  const accounts = result.filter((r) => r.account).sort((a, b) => b.total - a.total || a.account.name.localeCompare(b.account.name));
  const unassigned = result.find((r) => !r.account) || { payments: [], total: 0, byCat: [], haveBy: [] };
  return {
    key, isCurrent, accounts, unassigned,
    total: round2(result.reduce((s, r) => s + convert(r.total, r.currency, state.settings.currency).amount, 0)),
    unassignedBills: state.bills.filter((b) => b.active && b.nextDue && !b.accountId),
  };
}

// Transfers to make soon: an account's first payment of the month is within `days`.
export function upcomingTransfers(t = today(), days = state.settings.transferReminder?.daysBefore ?? 2) {
  const out = [];
  for (const k of [monthKey(t), shiftMonth(monthKey(t), 1)]) {
    for (const g of accountPlan(k, t).accounts) {
      if (!g.firstDue || g.total <= 0) continue;
      const by = g.firstDue < t ? t : g.firstDue;
      const lead = diffDays(t, by);
      if (lead >= 0 && lead <= days) out.push({ account: g.account, amount: g.total, by, month: k, categories: g.byCat.map((c) => c.category) });
    }
  }
  return out;
}

// Bill payments logged at an estimate, waiting for the real amount.
export const estimatedPayments = () => state.expenses.filter((e) => e.amountEstimated);

export function confirmPaymentAmount(expenseId, amount) {
  update((s) => {
    const e = s.expenses.find((x) => x.id === expenseId);
    if (!e) return;
    const amt = round2(amount);
    const rate = e.amount ? (e.baseAmount ?? e.amount) / e.amount : 1;
    e.amount = amt;
    e.baseAmount = round2(amt * rate);
    e.amountEstimated = false;
    const h = s.bills.find((b) => b.id === e.billId)?.history.find((x) => x.expenseId === e.id);
    if (h) h.amount = amt;
  });
}

// ---------- close the month

// The "Unlogged spending" entry for a month, if one was added.
export function unloggedEntry(key) {
  return state.expenses.find((e) => e.source === 'close' && e.closeMonth === key) || null;
}

// Make the month's total match what was really spent, by adding (or updating) one
// "Unlogged spending" entry for the difference. Returns { added } or { error, logged }.
export function closeMonth(key, realTotal, t = today()) {
  const { start, end } = monthBounds(key);
  const existing = unloggedEntry(key);
  const logged = round2(monthSpending(key).total - (existing ? (existing.baseAmount ?? existing.amount) : 0));
  const diff = round2(realTotal - logged);
  if (diff < 0) return { error: 'less', logged };
  update((s) => {
    const cur = s.expenses.find((e) => e.source === 'close' && e.closeMonth === key);
    if (diff === 0) { if (cur) s.expenses = s.expenses.filter((e) => e !== cur); return; }
    const date = t >= start && t < end ? t : addDays(end, -1);
    if (cur) Object.assign(cur, { amount: diff, baseAmount: diff, date, currency: s.settings.currency });
    else {
      s.expenses.push({
        id: uid('e'), amount: diff, currency: s.settings.currency, baseAmount: diff, category: 'unlogged',
        note: 'Unlogged spending', date, billId: null, person: '', source: 'close', closeMonth: key, createdAt: new Date().toISOString(),
      });
    }
  });
  return { added: diff, logged };
}

// ---------- price changes on fixed bills

// A fixed-amount bill was paid a different amount (a price rise, say). Returns what
// changed so the app can offer to update the bill, or null.
export function priceChange(billId, amount) {
  const b = state.bills.find((x) => x.id === billId);
  if (!b || b.variable || !b.nextDue || !(amount > 0)) return null;
  const to = round2(amount);
  if (Math.abs(to - b.amount) < 0.005) return null;
  return { bill: b, from: b.amount, to };
}

// True when this expense is the bill's most recent payment (editing an old one never asks).
export function isLatestPayment(billId, expenseId) {
  const b = state.bills.find((x) => x.id === billId);
  const last = [...(b?.history || [])].reverse().find((h) => !h.skipped);
  return !!last && last.expenseId === expenseId;
}

export function updateBillAmount(id, amount, t = today()) {
  update((s) => {
    const b = s.bills.find((x) => x.id === id);
    if (!b) return;
    b.priceChanges = [...(b.priceChanges || []), { date: t, from: b.amount, to: round2(amount) }].slice(-12);
    b.amount = round2(amount);
  });
}

// ---------- monthly recap (the summary sent on the 1st)

export function monthRecap(key) {
  const cur = monthSpending(key);
  const prev = monthSpending(shiftMonth(key, -1));
  const budget = usableBudget(key);
  // The category that changed most against the month before. Rises win over drops,
  // and small categories or changes under 10% are left out.
  let change = null;
  for (const [id, v] of Object.entries(cur.byCat)) {
    if (id === 'unlogged') continue;
    const p = prev.byCat[id] || 0;
    if (p < 20 || v < 20) continue;
    const pct = Math.round(((v - p) / p) * 100);
    if (Math.abs(pct) < 10) continue;
    const diff = round2(v - p);
    const better = !change || (pct > 0 && change.pct < 0) || ((pct > 0) === (change.pct > 0) && Math.abs(diff) > Math.abs(change.diff));
    if (better) change = { category: id, pct, diff };
  }
  return {
    key,
    total: cur.total,
    count: cur.items.length + cur.tripItems.length,
    budget,
    underBy: budget ? round2(budget - cur.total) : null,
    undecided: overStatus(key).undecided,
    change,
    overLimits: limitStatus(key).filter((l) => l.level === 'over').map((l) => l.category),
  };
}

// ---------- category limits

export function setLimits(map) {
  update((s) => {
    s.limits = {};
    for (const [id, v] of Object.entries(map)) if (v > 0) s.limits[id] = round2(v);
  });
}

// Spending against each category limit for a month, fullest first.
export function limitStatus(key = monthKey(today())) {
  const { byCat } = monthSpending(key);
  return Object.entries(state.limits || {})
    .filter(([, limit]) => limit > 0)
    .map(([id, limit]) => {
      const spent = round2(byCat[id] || 0);
      const pct = (spent / limit) * 100;
      return { category: id, limit, spent, pct, left: round2(limit - spent), level: pct >= 100 ? 'over' : pct >= 80 ? 'near' : 'ok' };
    })
    .sort((a, b) => b.pct - a.pct);
}

// Limits that just reached 80% or 100% this month. Each one alerts once per month
// (again only if the limit is changed).
export function newLimitAlerts(t = today()) {
  const key = monthKey(t);
  const marks = state.settings.limitAlerts || {};
  const alerts = [];
  for (const l of limitStatus(key)) {
    const level = l.level === 'over' ? 100 : l.level === 'near' ? 80 : 0;
    if (!level) continue;
    const m = marks[`${l.category}:${key}`];
    const before = m && m.limit === l.limit ? m.level : 0;
    if (level > before) alerts.push({ ...l, threshold: level });
  }
  if (alerts.length) {
    update((s) => {
      const keep = shiftMonth(key, -1);
      const next = {};
      for (const [k, v] of Object.entries(s.settings.limitAlerts || {})) if (k.slice(-7) >= keep) next[k] = v;
      for (const a of alerts) next[`${a.category}:${key}`] = { level: a.threshold, limit: a.limit };
      s.settings.limitAlerts = next;
    }, { silent: true });
  }
  return alerts;
}

// Average monthly spending per category over the 3 full months before `key`.
export function categoryAverages(key = monthKey(today())) {
  const out = {};
  for (let i = 1; i <= 3; i++) {
    for (const [id, v] of Object.entries(monthSpending(shiftMonth(key, -i)).byCat)) out[id] = (out[id] || 0) + v / 3;
  }
  for (const k of Object.keys(out)) out[k] = round2(out[k]);
  return out;
}

// ---------- trip savings

// Progress towards a trip's savings goal (in the main currency), or null without a goal.
export function tripSavings(trip, t = today()) {
  const g = trip.savings;
  if (!g || !(g.target > 0)) return null;
  // Newest first; on the same day, the one added last first.
  const deposits = (g.deposits || []).map((d, i) => ({ d, i })).sort((a, b) => (a.d.date < b.d.date ? 1 : a.d.date > b.d.date ? -1 : b.i - a.i)).map((x) => x.d);
  const saved = round2(deposits.reduce((s, d) => s + d.amount, 0));
  const left = round2(Math.max(0, g.target - saved));
  const key = monthKey(t);
  const thisMonth = deposits.some((d) => monthKey(d.date) === key);
  // Months left to save in: this one (unless already done) up to the month the trip starts.
  const months = Math.max(1, monthsBetween(key, monthKey(trip.startDate)) - (thisMonth ? 1 : 0));
  const suggested = left > 0 ? Math.ceil(left / months) : 0;
  const monthly = left > 0 ? (g.monthly > 0 ? Math.min(g.monthly, left) : suggested) : 0;
  return {
    target: g.target, saved, left, pct: Math.min(100, (saved / g.target) * 100), done: left <= 0,
    months, suggested, monthly, thisMonth, remind: !!g.remind, day: Number(g.day) || 1, fixedMonthly: g.monthly > 0 ? g.monthly : 0, deposits,
  };
}

export function saveSavingsGoal(tripId, { target, monthly, remind, day }) {
  update((s) => {
    const trip = s.trips.find((x) => x.id === tripId);
    if (!trip) return;
    trip.savings = { deposits: [], ...(trip.savings || {}), target: round2(target), monthly: round2(monthly || 0), remind: !!remind, day: Number(day) || 1 };
  });
}

export function removeSavingsGoal(tripId) {
  update((s) => { const trip = s.trips.find((x) => x.id === tripId); if (trip) delete trip.savings; });
}

export function saveDeposit(tripId, { id, amount, date }) {
  let out;
  update((s) => {
    const trip = s.trips.find((x) => x.id === tripId);
    if (!trip?.savings) return;
    const list = trip.savings.deposits || (trip.savings.deposits = []);
    const i = list.findIndex((d) => d.id === id);
    out = { id: id || uid('s'), amount: round2(amount), date: date || today() };
    if (i >= 0) list[i] = out; else list.push(out);
  });
  return out;
}

export function deleteDeposit(tripId, id) {
  update((s) => {
    const g = s.trips.find((x) => x.id === tripId)?.savings;
    if (g) g.deposits = (g.deposits || []).filter((d) => d.id !== id);
  });
}

// Trips whose monthly "put aside" day has come this month with nothing saved yet.
export function savingsDue(t = today()) {
  const out = [];
  for (const trip of state.trips) {
    if (tripStatus(trip, t) !== 'upcoming') continue;
    const sv = tripSavings(trip, t);
    if (!sv || !sv.remind || sv.done || sv.thisMonth) continue;
    if (dayInMonth(monthKey(t), sv.day) > t) continue;
    out.push({ trip, savings: sv, amount: sv.monthly });
  }
  return out;
}

// ---------- bank notifications (Back Tap screenshots)

// The account for a bank named in a notification ("Swedbank" -> your Swedbank account).
export function accountForBank(bank) {
  if (!bank) return null;
  const b = nameKey(bank);
  return state.accounts.find((a) => { const n = nameKey(a.name); return n && (n.includes(b) || b.includes(n)); })?.id || null;
}

// Add what the server read from screenshots. Returns counts for the toast.
export function applyCaptures(items, { rate = () => null } = {}) {
  const res = capturesToItems(items, {
    main: state.settings.currency, rules: state.merchantRules, ownNames: state.settings.ownNames || [],
    log: state.captureLog || [], expenses: state.expenses, moves: state.moves || [], rate, uid, accountForBank,
  });
  update((s) => {
    // Transfers waiting to be checked that turned out to be your own money.
    if (res.removeExpenses.length) s.expenses = s.expenses.filter((e) => !res.removeExpenses.includes(e.id) || !e.needsReview);
    // Transfers you logged by hand that a screenshot has now confirmed.
    for (const e of s.expenses) if (res.claimExpenses.includes(e.id)) e.claimed = true;
    s.expenses.push(...res.expenses);
    for (const mv of res.movesUpdated) { const i = s.moves.findIndex((x) => x.id === mv.id); if (i >= 0) s.moves[i] = mv; }
    s.moves.push(...res.moves);
    s.settings.ownNames = [...(s.settings.ownNames || []), ...res.ownNames];
    for (const k of res.transfersDone) s.settings.transfersDone[k] = s.settings.transfersDone[k] || Date.now();
    // Keep 120 days of captures to spot the same notification in a later screenshot.
    const since = Date.now() - 120 * 86400e3;
    s.captureLog = res.log.filter((l) => l.at >= since).slice(-600);
    // Already logged by hand as paying someone back: not spending, not logged twice.
    for (const e of res.expenses) {
      if (e.source !== 'transfer') continue;
      const hit = s.overs.flatMap((p) => p.parts).filter((p) => p.kind === 'person' && sameName(p.name, e.payee))
        .flatMap((p) => p.paid).find((x) => !x.claimed && x.amount === e.baseAmount && Math.abs(diffDays(x.date, e.date)) <= 1);
      if (!hit) continue;
      hit.claimed = true;
      s.expenses = s.expenses.filter((x) => x.id !== e.id);
      setLogStatus(s, e.id, 'repaid', hit.id);
      res.counts.payments--; res.counts.duplicates++;
    }
  });
  return res.counts;
}

const setLogStatus = (s, ref, status, newRef = ref) => { for (const l of s.captureLog || []) if (l.ref === ref) { l.status = status; l.ref = newRef; } };

// Payments still to check, newest first.
export const toCheck = () => state.expenses.filter((e) => e.needsReview && fromScreen(e)).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

// Confirm a payment from a notification or Apple Pay: category, what it was for, amount, date, account.
export function confirmPayment(id, { category, purpose = '', amount, date, accountId }) {
  update((s) => {
    const e = s.expenses.find((x) => x.id === id);
    if (!e) return;
    const label = e.payee || e.note;
    if (amount > 0 && amount !== e.amount) { e.baseAmount = round2(e.baseAmount * (amount / e.amount)); e.amount = round2(amount); }
    if (date) e.date = date;
    if (accountId !== undefined) e.accountId = accountId || null;
    if (category) { e.category = category; learn(s.merchantRules, label, category); }
    if (e.payee) { e.purpose = purpose.trim(); e.note = e.purpose || e.payee; }
    else if (purpose.trim()) e.purpose = purpose.trim();
    e.needsReview = false;
  });
}

// Not something to log (a refund, a test, already logged by hand): remove it.
// The screenshot log remembers it, so a later screenshot of the same notification is ignored.
export function dismissPayment(id) {
  update((s) => {
    s.expenses = s.expenses.filter((e) => e.id !== id);
    setLogStatus(s, id, 'dismissed');
  });
}

// It was money moved between your own accounts: not spending. Remembers the name as yours.
export function markAsOwnTransfer(id, toAccountId = null) {
  let mv = null;
  update((s) => {
    const e = s.expenses.find((x) => x.id === id);
    if (!e) return;
    s.expenses = s.expenses.filter((x) => x.id !== id);
    mv = { id: uid('m'), amount: e.amount, currency: e.currency, from: e.accountId || null, to: toAccountId || null, fromBank: e.bank || null, toBank: null, date: e.date, note: '', createdAt: e.createdAt || new Date().toISOString() };
    s.moves.push(mv);
    if (e.payee && !isOwnName(e.payee, s.settings.ownNames)) s.settings.ownNames.push(e.payee);
    if (mv.to) s.settings.transfersDone[`${mv.to}:${mv.date.slice(0, 7)}`] = Date.now();
    setLogStatus(s, id, 'own', mv.id);
  });
  return mv;
}

export function deleteMove(id) {
  update((s) => { s.moves = s.moves.filter((m) => m.id !== id); });
}

export function saveMove(data) {
  update((s) => {
    const i = s.moves.findIndex((m) => m.id === data.id);
    if (i >= 0) s.moves[i] = { ...s.moves[i], ...data };
  });
}

export const movesInMonth = (key) => (state.moves || []).filter((m) => m.date.startsWith(key));

// A bill this payment probably pays: due within the last 10 days or the next 5, with the
// same amount (2% either way) or the payee's name in the bill's name.
export function billForPayment(e) {
  if (!e || e.billId) return null;
  return state.bills.filter((b) => b.active !== false && b.nextDue && b.currency === e.currency).find((b) => {
    const d = diffDays(e.date, b.nextDue);
    if (d < -5 || d > 10) return false;
    const amt = billAmount(b);
    const sameAmount = Math.abs(amt - e.amount) <= Math.max(0.01, amt * 0.02);
    const named = e.payee && nameKey(b.name).split(' ').some((w) => w.length >= 4 && nameKey(e.payee).includes(w));
    return sameAmount || named;
  }) || null;
}

// Use the payment from the notification to mark the bill paid (one expense, not two).
export function payBillWithPayment(id, billId, { purpose = '' } = {}) {
  const e = state.expenses.find((x) => x.id === id);
  if (!e) return null;
  let paid = null;
  update((s) => {
    s.expenses = s.expenses.filter((x) => x.id !== id);
    paid = markBillPaid(billId, { paidOn: e.date, amount: e.amount, baseAmount: e.baseAmount }, s);
    if (!paid) { s.expenses.push(e); return; }
    if (e.accountId) paid.accountId = e.accountId;
    if (e.payee) paid.payee = e.payee;
    if (purpose.trim()) paid.purpose = purpose.trim();
    setLogStatus(s, id, 'logged', paid.id);
  });
  return paid;
}

// What earlier payments to this person were for, most recent first (for quick picks).
export function purposesFor(payee) {
  const out = [];
  for (const e of [...state.expenses].reverse()) {
    if (e.payee && e.purpose && sameName(e.payee, payee) && !out.includes(e.purpose)) out.push(e.purpose);
    if (out.length >= 4) break;
  }
  return out;
}

export function setOwnNames(names) {
  update((s) => { s.settings.ownNames = [...new Set(names.map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean))]; });
}

export { sameName };

// ---------- transfers logged by hand

// People you've sent money to, most recent first (not your own names).
export function recentPayees() {
  const out = [];
  for (const e of [...state.expenses].sort((a, b) => (a.date < b.date ? 1 : -1))) {
    if (!e.payee || isOwnName(e.payee, state.settings.ownNames) || out.some((p) => sameName(p, e.payee))) continue;
    out.push(e.payee);
    if (out.length >= 8) break;
  }
  return out;
}

// A transfer to someone else, logged by hand: spending, with who it went to and what for.
export function addManualTransfer({ amount, currency, baseAmount, payee, purpose = '', category, accountId = null, date }) {
  const name = payee.replace(/\s+/g, ' ').trim();
  const e = {
    id: uid('e'), amount: round2(amount), currency, baseAmount: round2(baseAmount ?? amount), category, note: purpose.trim() || name, payee: name, purpose: purpose.trim(),
    date: date || today(), billId: null, person: '', source: 'transfer', accountId, manual: true, createdAt: new Date().toISOString(),
  };
  update((s) => { s.expenses.push(e); learn(s.merchantRules, name, category); });
  return e;
}

// Money moved between your own accounts, logged by hand. Not spending.
export function addMove({ amount, currency, from = null, to = null, date, note = '' }) {
  const mv = { id: uid('m'), amount: round2(amount), currency, from, to, fromBank: null, toBank: null, date: date || today(), note: note.trim(), manual: true, createdAt: new Date().toISOString() };
  update((s) => {
    s.moves.push(mv);
    if (to) s.settings.transfersDone[`${to}:${mv.date.slice(0, 7)}`] = s.settings.transfersDone[`${to}:${mv.date.slice(0, 7)}`] || Date.now();
  });
  return mv;
}

// The category last used for this person, if any.
export function categoryForPayee(name) {
  if (!name?.trim()) return null;
  const e = [...state.expenses].reverse().find((x) => x.payee && sameName(x.payee, name) && x.category && !x.needsReview);
  return e?.category || null;
}
