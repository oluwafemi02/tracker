// 1.9: going over budget. Where the money came from and what later months give back.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ledger, resolveParts, setAside } from '../js/overbudget.js';

const part = (kind, amount, extra = {}) => ({ id: kind, kind, amount, months: 1, paid: [], ...extra });
const run = (plans, spent, now, budget = 2000) => ledger(plans, { now, budgetFor: () => budget, spentIn: (k) => spent[k] || 0 });

test('taken from next month: the next budget is lower, then back to normal', () => {
  const l = run([{ month: '2026-12', parts: [part('next', null)] }], { '2026-12': 2180 }, '2027-01');
  assert.equal(l.over('2026-12'), 180);
  assert.equal(l.usable('2027-01'), 1820);
  assert.deepEqual(l.linesFor('2027-01'), [{ month: '2026-12', amount: 180 }]);
  assert.equal(l.usable('2027-02'), 2000);
});

test('spread over months adds up exactly', () => {
  const p = part('next', 100, { months: 3 });
  assert.deepEqual(['2027-01', '2027-02', '2027-03', '2027-04'].map((k) => setAside(p, '2026-12', k, '2026-12')), [33.33, 33.33, 33.34, 0]);
});

test('no plan or let it go: nothing carries forward', () => {
  assert.equal(run([], { '2026-12': 2180 }, '2027-01').usable('2027-01'), 2000);
  assert.equal(run([{ month: '2026-12', parts: [part('none', null)] }], { '2026-12': 2180 }, '2027-01').usable('2027-01'), 2000);
  assert.equal(run([{ month: '2026-12', parts: [part('savings', null, { repay: false })] }], { '2026-12': 2180 }, '2027-01').usable('2027-01'), 2000);
});

test('a month that goes over again carries on from its lower budget', () => {
  const l = run([{ month: '2026-12', parts: [part('next', null)] }, { month: '2027-01', parts: [part('next', null)] }], { '2026-12': 2180, '2027-01': 1900 }, '2027-02');
  assert.equal(l.over('2027-01'), 80, '1,900 spent of 1,820');
  assert.equal(l.usable('2027-02'), 1920);
});

test('money borrowed keeps its amount when the month improves, the rest shrinks', () => {
  let r = resolveParts([part('next', null), part('person', 100)], 180);
  assert.deepEqual(r.parts.map((p) => p.amount), [80, 100]);
  r = resolveParts([part('next', null), part('person', 100)], 60);
  assert.deepEqual(r.parts.map((p) => p.amount), [0, 100]);
  r = resolveParts([part('next', 80), part('person', 100)], 150);
  assert.deepEqual(r.parts.map((p) => p.amount), [50, 100]);
  r = resolveParts([part('person', 100)], 150);
  assert.equal(r.uncovered, 50, 'more overspending later needs a new decision');
});

test('a missed payback is still owed and moves to the next month', () => {
  const p = (paid) => part('person', 180, { months: 2, paid });
  assert.equal(setAside(p([]), '2026-12', '2027-01', '2027-01'), 90);
  assert.equal(setAside(p([]), '2026-12', '2027-02', '2027-01'), 90);
  // Nothing paid in January: January keeps its money, February owes it all.
  assert.equal(setAside(p([]), '2026-12', '2027-01', '2027-02'), 0);
  assert.equal(setAside(p([]), '2026-12', '2027-02', '2027-02'), 180);
  assert.equal(setAside(p([]), '2026-12', '2027-03', '2027-03'), 180, 'never drops off');
  // Paid early, in December: counts against January.
  assert.equal(setAside(p([{ amount: 180, date: '2026-12-28' }]), '2026-12', '2027-01', '2026-12'), 180);
  assert.equal(setAside(p([{ amount: 180, date: '2026-12-28' }]), '2026-12', '2027-02', '2027-02'), 0);
  // Paid more than the share in January: February has less left.
  assert.equal(setAside(p([{ amount: 150, date: '2027-01-05' }]), '2026-12', '2027-02', '2027-02'), 30);
});

// ---------- through the store

const store = await import('../js/store.js');
const { parseCapture } = await import('../js/capture.js');
const { today, monthKey, shiftMonth } = await import('../js/dates.js');
const now = monthKey(today()), prev = shiftMonth(now, -1), next = shiftMonth(now, 1);
const seed = (extra = {}) => {
  localStorage.setItem('ledger.v1', JSON.stringify({
    version: 1, settings: { currency: 'EUR', monthlyBudget: 1000 }, bills: [], trips: [], budgets: { [prev]: 1000 },
    expenses: [{ id: 'a', amount: 1200, baseAmount: 1200, currency: 'EUR', category: 'rent', note: '', date: `${prev}-10`, createdAt: '' }], ...extra,
  }));
  store.load();
};

test('old saved state loads, and a budget change does not rewrite past months', () => {
  localStorage.setItem('ledger.v1', JSON.stringify({ version: 1, settings: { currency: 'EUR', monthlyBudget: 1000 }, expenses: [], bills: [], trips: [] }));
  const { state } = store.load();
  assert.deepEqual(state.overs, []);
  assert.equal(state.budgets[now], 1000, 'this month is remembered');
  seed();
  store.update((s) => { s.settings.monthlyBudget = 1500; });
  assert.equal(store.budgetFor(prev), 1000);
  assert.equal(store.overStatus(prev).over, 200);
  assert.equal(store.monthSummary(now).budget, 1500);
});

test('borrowed from someone: due, paid back, and never counted as spending', () => {
  seed();
  assert.ok(store.overStatus(prev).undecided);
  store.saveOverPlan(prev, [{ kind: 'person', amount: 120, name: 'Tomas Bello', months: 1, day: 1 }, { kind: 'next', amount: null, months: 1 }]);
  assert.ok(!store.overStatus(prev).undecided);
  const sum = store.monthSummary(now);
  assert.deepEqual([sum.fullBudget, sum.budget, sum.left], [1000, 800, 800]);
  assert.equal(store.debts()[0].due, 120);

  // The transfer shows up as spending first, then is counted as paying him back.
  const e = store.addManualTransfer({ amount: 150, currency: 'EUR', payee: 'TOMAS BELLO', category: 'other', date: today() });
  assert.equal(store.monthSummary(now).left, 650);
  const res = store.payDebtWithPayment(e.id, store.debtForPayee('Tomas Bello'));
  assert.equal(res.pay.amount, 120);
  assert.equal(store.getState().expenses.find((x) => x.id === e.id).amount, 30, 'the extra 30 stays as spending');
  assert.equal(store.debts().length, 0);
  assert.equal(store.monthSummary(now).left, 770);
  res.undo();
  assert.equal(store.debts()[0].owed, 120);
  assert.equal(store.monthSummary(now).left, 650);
  assert.equal(store.paybacksInMonth(now).length, 0);
});

test('paid back by hand, then the notification is caught: not logged as spending', () => {
  seed();
  store.saveOverPlan(prev, [{ kind: 'person', amount: null, name: 'Tomas Bello', months: 1 }]);
  const d = store.debts()[0];
  store.payDebt(d.month, d.part.id, { amount: 200 });
  const c = store.applyCaptures([{ id: 'x', entries: parseCapture('Notification from Swedbank\nnow\n200 EUR has been sent to TOMAS BELLO.'), receivedAt: new Date().toISOString() }]);
  assert.deepEqual([c.payments, c.duplicates], [0, 1]);
  assert.equal(store.toCheck().length, 0);
  assert.equal(store.monthSummary(now).left, 800);
  // Changing the plan keeps what was paid.
  store.saveOverPlan(prev, [{ kind: 'person', amount: null, name: 'Tomas Bello', months: 2 }]);
  assert.equal(store.paybacksInMonth(now).length, 1);
});

test('the preview shows next month before saving, and warns when it is tight', () => {
  seed({ bills: [{ id: 'b', name: 'Rent', amount: 700, currency: 'EUR', category: 'rent', frequency: 'monthly', anchorDay: 1, startDate: `${next}-01`, nextDue: `${next}-01`, active: true, history: [] }] });
  store.saveExpense({ amount: 1200, currency: 'EUR', category: 'other', note: '', date: today() });
  const one = store.previewOver(now, [{ kind: 'next', amount: null, months: 1 }]);
  assert.deepEqual([one.key, one.budget, one.payback, one.usable, one.bills, one.left, one.tight], [next, 1000, 200, 800, 700, 100, true]);
  assert.equal(store.previewOver(now, [{ kind: 'next', amount: null, months: 3 }]).tight, false);
  assert.equal(store.getState().overs.length, 0, 'nothing saved by the preview');
  assert.equal(store.overStreak(now), 2);
});
