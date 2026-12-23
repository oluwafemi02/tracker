// Going over budget: where the extra money came from, and what later months give back.
// Pure calculation, so it can be tested on its own. store.js supplies the numbers.
//
// A plan: { month: 'YYYY-MM', parts: [part] }
// A part: { id, kind, amount (null = whatever is left, follows the month), name, accountId,
//           repay, months, day, paid: [{ id, amount, date }] }
// kind: 'next'    taken from the next months' budgets (comes off by itself)
//       'savings' from savings or a card; with `repay` it has to be put back
//       'person'  borrowed from someone, has to be paid back
//       'none'    let it go: stays on record, nothing carries forward

import { shiftMonth, monthsBetween } from './dates.js';
import { round2 } from './money.js';

export const isDebt = (p) => p.kind === 'person' || (p.kind === 'savings' && !!p.repay);
export const paidTotal = (p) => round2((p.paid || []).reduce((s, x) => s + x.amount, 0));

// Amounts for each part, given how far over the month is right now. Money borrowed from
// someone or from savings keeps its amount if the month improves later; the rest shrinks.
export function resolveParts(parts, over) {
  const out = parts.map((p) => ({ ...p, fixed: p.amount !== null && p.amount !== undefined, amount: p.amount ?? 0 }));
  let sum = round2(out.reduce((s, p) => s + (p.fixed ? p.amount : 0), 0));
  for (const kind of ['next', 'none', 'savings']) {
    for (const p of out) {
      if (sum <= over || !p.fixed || p.kind !== kind || isDebt(p)) continue;
      const cut = Math.min(p.amount, round2(sum - over));
      p.amount = round2(p.amount - cut);
      sum = round2(sum - cut);
    }
  }
  const rest = out.find((p) => !p.fixed);
  // What was already paid back is never undone by the month changing.
  if (rest) { rest.amount = Math.max(round2(Math.max(0, over - sum)), isDebt(rest) ? paidTotal(rest) : 0); sum = round2(sum + rest.amount); }
  return { parts: out, uncovered: round2(Math.max(0, over - sum)) };
}

// How much of month `key`'s budget goes to this part. `now` is the current month.
export function setAside(part, planMonth, key, now) {
  if (part.kind !== 'next' && !isDebt(part)) return 0;
  const start = shiftMonth(planMonth, 1);
  if (key < start) return 0;
  const n = Math.max(1, Number(part.months) || 1);
  if (part.kind === 'next') {
    const i = monthsBetween(start, key);
    if (i >= n) return 0;
    const share = round2(part.amount / n);
    return i === n - 1 ? round2(part.amount - share * (n - 1)) : share;
  }
  // A debt: past months count what was really paid back, so anything missed is still owed
  // and moves on. The current month and later ones count the share that is due.
  const paidIn = (m) => round2((part.paid || []).filter((x) => { const k = x.date.slice(0, 7); return (k < start ? start : k) === m; }).reduce((s, x) => s + x.amount, 0));
  if (key < now) return paidIn(key);
  const first = now > start ? now : start;
  let owed = round2(part.amount - (part.paid || []).filter((x) => { const k = x.date.slice(0, 7); return (k < start ? start : k) < first; }).reduce((s, x) => s + x.amount, 0));
  for (let m = first; m <= key; m = shiftMonth(m, 1)) {
    const left = Math.max(1, n - monthsBetween(start, m));
    const amt = owed <= 0 ? 0 : Math.max(paidIn(m), left === 1 ? owed : round2(owed / left));
    if (m === key) return round2(amt);
    owed = round2(owed - amt);
  }
  return 0;
}

/**
 * All plans worked out in order, because paying back December lowers January, which
 * decides whether January is over.
 * ctx: { now, budgetFor(key), spentIn(key) (current month: includes bills still to come) }
 */
export function ledger(plans, { now, budgetFor, spentIn }) {
  const done = [];
  const linesFor = (key) => done.filter((p) => p.month < key)
    .map((p) => ({ month: p.month, amount: round2(p.parts.reduce((s, x) => s + setAside(x, p.month, key, now), 0)) }))
    .filter((l) => l.amount > 0);
  const payback = (key) => round2(linesFor(key).reduce((s, l) => s + l.amount, 0));
  const usable = (key) => round2(budgetFor(key) - payback(key));
  const over = (key) => (key > now || !budgetFor(key) ? 0 : round2(Math.max(0, spentIn(key) - usable(key))));
  for (const plan of [...plans].sort((a, b) => (a.month < b.month ? -1 : 1))) {
    const o = over(plan.month);
    done.push({ ...plan, over: o, ...resolveParts(plan.parts, o) });
  }
  return { plans: done, linesFor, payback, usable, over };
}
