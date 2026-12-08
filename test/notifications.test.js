// 1.7: confirming, dismissing and moving payments read from bank notifications.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCapture } from '../js/capture.js';

const store = await import('../js/store.js');
const cap = (text, receivedAt, id) => ({ id, entries: parseCapture(text), receivedAt });

test('old saved state loads with the new fields', () => {
  localStorage.setItem('ledger.v1', JSON.stringify({ version: 1, settings: { currency: 'EUR' }, expenses: [{ id: 'e0', amount: 5, currency: 'EUR', category: 'dining', date: '2026-11-01' }], bills: [], trips: [] }));
  const { state } = store.load();
  assert.deepEqual(state.moves, []);
  assert.deepEqual(state.captureLog, []);
  assert.deepEqual(state.settings.ownNames, []);
  assert.equal(state.expenses.length, 1);
});

test('transfers to check: confirm with a note, dismiss, and the same notification is ignored later', () => {
  store.saveAccount({ name: 'Swedbank', currency: 'EUR' });
  const swed = store.getState().accounts[0].id;
  assert.equal(store.accountForBank('Swedbank'), swed);
  const text = 'Notification from Swedbank\nFri 19:17\n100 EUR has been sent to TOMAS BELLO.\nNotification from Swedbank\nFri 11:26\n50 EUR has been sent to TOMAS BELLO.';
  const counts = store.applyCaptures([cap(text, '2026-12-06T13:00:00Z', 'a')]);
  assert.equal(counts.payments, 2);
  let items = store.toCheck();
  assert.equal(items.length, 2);
  assert.equal(store.reviewCount(), 0, 'not counted with Apple Pay checks');
  assert.equal(store.monthSpending('2026-12').total, 150, 'counted in spending straight away');

  const [first, second] = items;
  store.confirmPayment(first.id, { category: 'family', purpose: 'Groceries share', accountId: swed });
  const done = store.getState().expenses.find((e) => e.id === first.id);
  assert.deepEqual([done.note, done.payee, done.purpose, done.category, done.needsReview], ['Groceries share', 'Tomas Bello', 'Groceries share', 'family', false]);
  assert.deepEqual(store.purposesFor('TOMAS BELLO'), ['Groceries share']);

  store.dismissPayment(second.id);
  assert.equal(store.toCheck().length, 0);
  assert.equal(store.monthSpending('2026-12').total, 100);

  // Screenshot the same two notifications again: nothing new.
  const again = store.applyCaptures([cap(text, '2026-12-06T13:30:00Z', 'b')]);
  assert.equal(again.duplicates, 2);
  assert.equal(store.toCheck().length, 0);

  // A later payment to the same person gets the remembered category.
  store.applyCaptures([cap('Notification from Swedbank\nnow\n20 EUR has been sent to TOMAS BELLO.', '2026-12-07T10:00:00Z', 'c')]);
  assert.equal(store.toCheck()[0].category, 'family');
});

test('marking a transfer as your own moves it out of spending and remembers the name', () => {
  const e = store.toCheck()[0];
  const before = store.monthSpending('2026-12').total;
  const mv = store.markAsOwnTransfer(e.id);
  assert.equal(store.monthSpending('2026-12').total, before - 20);
  assert.equal(store.movesInMonth('2026-12').length, 1);
  assert.equal(mv.amount, 20);
  assert.ok(store.getState().settings.ownNames.includes('Tomas Bello'));
  // Next transfer to that name goes straight to moves.
  const c = store.applyCaptures([cap('Notification from Swedbank\nnow\n30 EUR has been sent to TOMAS BELLO.', '2026-12-08T10:00:00Z', 'd')]);
  assert.equal(c.moved, 1);
  store.setOwnNames([]);
  assert.deepEqual(store.getState().settings.ownNames, []);
});

test('a transfer that matches a bill marks the bill paid instead of logging twice', () => {
  store.saveBill({ name: 'Rent', amount: 650, currency: 'EUR', category: 'rent', frequency: 'monthly', nextDue: '2026-12-10' });
  store.applyCaptures([cap('Notification from Swedbank\nnow\n650 EUR has been sent to UAB NAMAI.', '2026-12-09T08:00:00Z', 'e')]);
  const e = store.toCheck()[0];
  const bill = store.billForPayment(e);
  assert.equal(bill?.name, 'Rent');
  const count = store.getState().expenses.length;
  const paid = store.payBillWithPayment(e.id, bill.id, { purpose: 'December rent' });
  assert.equal(store.getState().expenses.length, count, 'one expense, not two');
  assert.equal(paid.billId, bill.id);
  assert.equal(paid.purpose, 'December rent');
  assert.equal(paid.date, '2026-12-09');
  assert.equal(store.getState().bills.find((b) => b.id === bill.id).nextDue, '2027-01-10');
  assert.equal(store.billForPayment({ ...e, amount: 12, payee: 'Someone', date: '2026-12-09' }), null);
});

test('transfers logged by hand: a later screenshot of the same one is not counted twice', () => {
  const swed = store.accountForBank('Swedbank');
  const e = store.addManualTransfer({ amount: 75, currency: 'EUR', payee: 'Tomas Bello', purpose: 'Concert tickets', category: 'fun', accountId: swed, date: '2026-12-10' });
  assert.deepEqual([e.note, e.payee, e.source, e.manual, e.needsReview], ['Concert tickets', 'Tomas Bello', 'transfer', true, undefined]);
  assert.equal(store.categoryForPayee('TOMAS BELLO'), 'fun');
  assert.ok(store.recentPayees().includes('Tomas Bello'));
  const before = store.getState().expenses.length;
  const c = store.applyCaptures([cap('Notification from Swedbank\nYesterday 19:40\n75 EUR has been sent to TOMAS BELLO.', '2026-12-11T09:00:00Z', 'm1')]);
  assert.equal(c.duplicates, 1);
  assert.equal(store.getState().expenses.length, before);
  assert.ok(store.getState().expenses.find((x) => x.id === e.id).claimed);
  // A second, real transfer of the same amount is still logged.
  const c2 = store.applyCaptures([cap('Notification from Swedbank\nnow\n75 EUR has been sent to TOMAS BELLO.', '2026-12-11T15:00:00Z', 'm2')]);
  assert.equal(c2.payments, 1);

  // A move logged by hand absorbs both halves of the same transfer.
  const mv = store.addMove({ amount: 300, currency: 'EUR', from: swed, to: null, date: '2026-12-12', note: 'Savings' });
  assert.equal(mv.manual, true);
  const moves = store.getState().moves.length;
  const c3 = store.applyCaptures([cap('Transfer sent\n1h ago\nYou sent €300 to Someone Misread. It will arrive in seconds\nNotification from Swedbank\n1h ago\n300 EUR received from Someone Misread.', '2026-12-12T12:00:00Z', 'm3')]);
  assert.equal(c3.duplicates, 2);
  assert.equal(store.getState().moves.length, moves);
  assert.deepEqual(store.getState().moves.find((m) => m.id === mv.id).claimed, { in: true, out: true });
});
