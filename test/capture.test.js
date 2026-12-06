// Bank notifications read from Back Tap screenshots. Names are made up, wording is real.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCapture, resolveWhen, sameName, capturesToItems } from '../js/capture.js';

const SWED_IN = 'Notification from Swedbank\nnow\n40 EUR received from Ada Okafor\nBello.\n30 Nov';
const PAIR = 'Transfer sent ✅\n1m ago\nYou sent €40 to Ada Okafor Bello. It\nwill arrive in seconds\n2\nNotification from Swedbank\n1m ago\n40 EUR received from Ada Okafor\nBello.';
const LIST = 'Notification from Swedbank 1h ago\n40 EUR has been sent to\nADA BELLO.\nNotification from Swedbank\nFri 19:17\n100 EUR has been sent to TOMAS BELLO.\nNotification from Swedbank\nFri 11:26\n50 EUR has been sent to TOMAS BELLO.';

test('reads Swedbank and Revolut notifications, several per screenshot', () => {
  assert.deepEqual(parseCapture(SWED_IN), [{ kind: 'in', amount: 40, currency: 'EUR', name: 'Ada Okafor Bello', bank: 'Swedbank', when: 'now' }]);
  assert.deepEqual(parseCapture(PAIR), [
    { kind: 'out', amount: 40, currency: 'EUR', name: 'Ada Okafor Bello', bank: 'Revolut', when: '1m ago' },
    { kind: 'in', amount: 40, currency: 'EUR', name: 'Ada Okafor Bello', bank: 'Swedbank', when: '1m ago' },
  ]);
  assert.deepEqual(parseCapture(LIST).map((e) => [e.kind, e.amount, e.name, e.when]), [
    ['out', 40, 'ADA BELLO', '1h ago'], ['out', 100, 'TOMAS BELLO', 'fri 19:17'], ['out', 50, 'TOMAS BELLO', 'fri 11:26'],
  ]);
});

test('reads card payments and ignores other text on screen', () => {
  const t = 'Revolut\nYou paid €12.99 at Amazon EU. Balance €340.10\nCard payment 1 234,56 EUR, IKEA VILNIUS\nHi! Meet at 19:30 for 2 beers?\nRimi 3 items';
  assert.deepEqual(parseCapture(t).map((e) => [e.kind, e.amount, e.name]), [['card', 12.99, 'Amazon EU'], ['card', 1234.56, 'IKEA VILNIUS']]);
  assert.deepEqual(parseCapture('Meeting at 19:17 with 3 people. Battery 81%'), []);
  assert.deepEqual(parseCapture('£25.50 spent at Tesco Express.')[0], { kind: 'card', amount: 25.5, currency: 'GBP', name: 'Tesco Express', bank: null, when: 'now' });
  assert.equal(parseCapture('Tomas Bello sent you €15')[0].kind, 'in');
});

test('notification times become dates', () => {
  const seen = new Date(2026, 11, 6, 15, 8); // Sun 6 Dec 15:08
  const at = (w) => resolveWhen(w, seen).at;
  assert.deepEqual(at('now'), seen);
  assert.deepEqual(at('1h ago'), new Date(2026, 11, 6, 14, 8));
  assert.deepEqual(at('fri 19:17'), new Date(2026, 11, 4, 19, 17));
  assert.deepEqual(at('yesterday 09:10'), new Date(2026, 11, 5, 9, 10));
  assert.deepEqual(at('30 nov'), new Date(2026, 10, 30, 12, 0));
  assert.deepEqual(at('16:00'), new Date(2026, 11, 5, 16, 0), 'a later time today means yesterday');
  assert.equal(resolveWhen('1h ago', seen).tol, 65);
});

test('names: the short form matches, a shared surname does not', () => {
  assert.ok(sameName('ADA BELLO', 'Ada Okafor Bello'));
  assert.ok(!sameName('TOMAS BELLO', 'Ada Okafor Bello'));
  assert.ok(!sameName('Bello', 'Ada Okafor Bello'));
  // Misread screen text: a letter or two off, or words run together.
  assert.ok(sameName('ADA OKAFDR BELLO', 'Ada Okafor Bello'));
  assert.ok(sameName('Oluwasegun Adeyemi', 'OIuwasegum Adeyemi'));
  assert.ok(sameName('AdaPOkafar Bello', 'Ada Okafor Bello'));
  assert.ok(sameName('OfuwasegunPAdeyeml Okonkwo', 'Oluwasegun Adeyemi Okonkwo'), 'three letters misread and two words run together');
  assert.ok(!sameName('Tomas Bello', 'Ada Bello'));
  assert.ok(!sameName('Chiamaka Okonkwo', 'Oluwasegun Adeyemi Okonkwo'));
});

const ctx = (extra = {}) => {
  let n = 0;
  return { main: 'EUR', uid: (p) => `${p}${++n}`, accountForBank: (b) => ({ Swedbank: 'swed', Revolut: 'rev' }[b] || null), ...extra };
};
const item = (text, receivedAt, id = 'i1') => ({ id, entries: parseCapture(text), receivedAt });

test('a transfer out and in together is a move between your accounts, and the name is learned', () => {
  const r = capturesToItems([item(PAIR, '2026-12-06T13:08:00Z')], ctx());
  assert.equal(r.expenses.length, 0);
  assert.equal(r.moves.length, 1);
  assert.deepEqual({ ...r.moves[0], id: 'x', createdAt: 'x' }, { id: 'x', amount: 40, currency: 'EUR', from: 'rev', to: 'swed', fromBank: 'Revolut', toBank: 'Swedbank', date: '2026-12-06', note: '', createdAt: 'x' });
  assert.deepEqual(r.ownNames, ['Ada Okafor Bello']);
  assert.deepEqual(r.transfersDone, ['swed:2026-12']);
  assert.equal(r.counts.moved, 1);
  assert.equal(r.counts.incoming, 0, 'the incoming half is not reported as left out');

  // Next screenshot: the "1h ago" one is to yourself (learned name), the others are spending to check.
  const r2 = capturesToItems([item(LIST, '2026-12-06T14:10:00Z', 'i2')], ctx({ ownNames: r.ownNames, log: r.log, moves: r.moves, rules: { 'tomas bello': 'family' } }));
  assert.equal(r2.counts.moved, 1);
  assert.equal(r2.moves[0].from, 'swed');
  assert.deepEqual(r2.expenses.map((e) => [e.amount, e.payee, e.date, e.category, e.needsReview, e.source, e.accountId]), [
    [100, 'Tomas Bello', '2026-12-04', 'family', true, 'transfer', 'swed'],
    [50, 'Tomas Bello', '2026-12-04', 'family', true, 'transfer', 'swed'],
  ]);

  // The same notifications in a later screenshot are not logged twice.
  const r3 = capturesToItems([item(LIST, '2026-12-06T14:40:00Z', 'i3')], ctx({ ownNames: r.ownNames, log: r2.log, moves: [...r.moves, ...r2.moves] }));
  assert.equal(r3.expenses.length + r3.moves.length, 0);
  assert.equal(r3.counts.duplicates, 3);
});

test('money in from someone else is left out, but pairs later if it was yours', () => {
  const r = capturesToItems([item(SWED_IN, '2026-11-30T13:03:00Z')], ctx());
  assert.equal(r.counts.incoming, 1);
  assert.equal(r.moves.length + r.expenses.length, 0);
  const r2 = capturesToItems([item('Transfer sent\n5m ago\nYou sent €40 to Ada Okafor Bello. It will arrive in seconds', '2026-11-30T13:09:00Z', 'i2')], ctx({ log: r.log }));
  assert.equal(r2.counts.moved, 1, 'the out pairs with the incoming seen earlier');
  assert.deepEqual([r2.moves[0].from, r2.moves[0].to], ['rev', 'swed']);
  assert.ok(r2.log.filter((l) => l.status === 'own').length === 2);
});

test('money arriving later turns a transfer still to check into a move', () => {
  const r = capturesToItems([item('Transfer sent\nnow\nYou sent €2 to AdaPOkafar Bello. It will arrive in seconds', '2026-12-06T14:44:00Z')], ctx());
  assert.equal(r.expenses.length, 1, 'alone it looks like spending');
  const r2 = capturesToItems([item('Notification from Swedbank\n2m ago\n2 EUR received from Ada Okafor\nBello.', '2026-12-06T14:47:00Z', 'i2')], ctx({ log: r.log, expenses: r.expenses.map((e) => ({ ...e })) }));
  assert.deepEqual(r2.removeExpenses, [r.expenses[0].id]);
  assert.equal(r2.counts.moved, 1);
  assert.deepEqual([r2.moves[0].from, r2.moves[0].to, r2.moves[0].amount], ['rev', 'swed', 2]);
  // Once confirmed as spending, it stays spending.
  const r3 = capturesToItems([item('Notification from Swedbank\n2m ago\n2 EUR received from Ada Okafor\nBello.', '2026-12-06T14:47:00Z', 'i3')], ctx({ log: r.log, expenses: r.expenses.map((e) => ({ ...e, needsReview: false })) }));
  assert.deepEqual(r3.removeExpenses, []);
  assert.equal(r3.counts.incoming, 1);
});

test('card payments: category from the shop, Apple Pay twins skipped, empty screenshots counted', () => {
  const existing = [{ source: 'applepay', amount: 8.5, date: '2026-12-06' }];
  const r = capturesToItems([
    { id: 'a', receivedAt: '2026-12-06T10:00:00Z', entries: [{ kind: 'card', amount: 12.99, currency: 'EUR', name: 'AMAZON EU', bank: 'Revolut', when: 'now' }, { kind: 'card', amount: 8.5, currency: 'EUR', name: 'Caffeine', bank: 'Revolut', when: 'now' }] },
    { id: 'b', receivedAt: '2026-12-06T10:05:00Z', entries: [] },
  ], ctx({ rules: { amazon: 'shopping', '*amazon': 'shopping' }, expenses: existing }));
  assert.deepEqual(r.expenses.map((e) => [e.note, e.category, e.needsReview, e.accountId, e.source]), [['Amazon Eu', 'shopping', false, 'rev', 'card']]);
  assert.equal(r.counts.duplicates, 1);
  assert.equal(r.counts.unread, 1);
});
