// Bank and card notifications read from a screenshot. An iPhone Shortcut (Back Tap)
// takes a screenshot, reads its text on the phone and posts it to the push server.
// The server keeps only the payments found here (parseCapture), never the screen text.
// The app then turns them into expenses to check, or money moved between your own
// accounts (capturesToItems). Everything here is pure so it can be tested and shared
// with the push worker.

import { parseWalletAmount, merchantKey, categoryFor, tidyMerchant } from './applepay.js';
import { CURRENCY_CODES, round2 } from './money.js';
import { toISO } from './dates.js';

// ---------- reading the text

const SYM = '[€$£₦¥]';
const CODE = `(?:${[...new Set(['EUR', 'USD', 'GBP', ...CURRENCY_CODES])].join('|')})`;
// 40 | 1500 | 1,234.56 | 1 234,56 | 12,99. Never the "17" of a time like 19:17.
const NUM = String.raw`(?<![\d:.,])(?:\d{1,3}(?:[  .,]\d{3})+|\d+)(?:[.,]\d{1,2})?(?!\d|[.,]\d)`;
const AMT = `((?:${SYM}|${CODE})\\s?${NUM}|${NUM}\\s?(?:${CODE}|${SYM}))`;
// Words that end a name or shop when a notification has no full stop.
const STOP = String.raw`(?=\s*(?:[.,!;:]?\s*$|[.!;]\s|,|\s+(?:it|on|for|via|using|with|is|has|was|will|from|your|balance|notification|transfer|payment|card|now|today|yesterday|mon|tue|wed|thu|fri|sat|sun)\b|\s+\d))`;
const NAME = `([\\p{L}][\\p{L}'’\\-]*(?:\\s+[\\p{L}][\\p{L}'’\\-]*){0,5}?)${STOP}`;
const SHOP = `([\\p{L}\\d][\\p{L}\\d'’&*.\\-]*(?:\\s+[\\p{L}\\d&][\\p{L}\\d'’&*.\\-]*){0,4}?)${STOP}`;

// Order matters: specific wordings first, the loose "€12 at Shop" last.
const PATTERNS = [
  { kind: 'out', re: `${AMT}\\s+(?:has\\s+been|was|were)\\s+(?:sent|transferred)\\s+to\\s+${NAME}`, amt: 1, name: 2 },
  { kind: 'out', re: `you\\s+(?:have\\s+|'ve\\s+)?sent\\s+${AMT}\\s+to\\s+${NAME}`, amt: 1, name: 2, hint: 'revolut' },
  { kind: 'out', re: `(?:transfer|payment)\\s+(?:of\\s+)?${AMT}\\s+(?:sent\\s+|made\\s+)?to\\s+${NAME}`, amt: 1, name: 2 },
  { kind: 'out', re: `${AMT}\\s+(?:sent|transferred)\\s+to\\s+${NAME}`, amt: 1, name: 2 },
  { kind: 'in', re: `${AMT}\\s+(?:has\\s+been\\s+)?received\\s+from\\s+${NAME}`, amt: 1, name: 2 },
  { kind: 'in', re: `you\\s+(?:have\\s+|'ve\\s+)?received\\s+${AMT}\\s+from\\s+${NAME}`, amt: 1, name: 2 },
  { kind: 'in', re: `${NAME.replace(STOP, '')}\\s+sent\\s+you\\s+${AMT}`, amt: 2, name: 1, hint: 'revolut' },
  { kind: 'card', re: `(?:you\\s+)?(?:paid|spent)\\s+${AMT}\\s+(?:at|in|on|to)\\s+${SHOP}`, amt: 1, name: 2 },
  { kind: 'card', re: `${AMT}\\s+(?:spent|paid)\\s+(?:at|in|on)\\s+${SHOP}`, amt: 1, name: 2 },
  { kind: 'card', re: `card\\s+(?:payment|purchase|transaction)(?:\\s+of)?[:,]?\\s+${AMT}[,:]?\\s+(?:at\\s+|in\\s+|to\\s+)?${SHOP}`, amt: 1, name: 2 },
  { kind: 'card', re: `(?:purchase|payment)\\s+of\\s+${AMT}\\s+(?:at|to|in)\\s+${SHOP}`, amt: 1, name: 2 },
  { kind: 'card', re: `${AMT}\\s+(?:at|@)\\s+${SHOP}`, amt: 1, name: 2 },
].map((p) => ({ ...p, rx: new RegExp(p.re, 'giu') }));

const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const WHEN = new RegExp(String.raw`\b(now|\d{1,2}\s?(?:m|min|mins|h|hr|hrs)\s+ago|yesterday(?:,?\s+\d{1,2}:\d{2})?|(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+\d{1,2}:\d{2}|\d{1,2}\s+(?:${MONTHS})[a-z]*(?:,?\s+\d{1,2}:\d{2})?|\d{1,2}:\d{2})\b`, 'gi');
const BANKS = [['swedbank', 'Swedbank'], ['seb', 'SEB'], ['revolut', 'Revolut'], ['luminor', 'Luminor'], ['citadele', 'Citadele'], ['siauliu|šiaulių', 'Šiaulių bankas'], ['paysera', 'Paysera'], ['wise', 'Wise'], ['n26', 'N26'], ['monzo', 'Monzo']];
const BANK_RX = new RegExp(`\\b(${BANKS.map((b) => b[0]).join('|')})\\b`, 'gi');
const bankName = (s) => BANKS.find(([k]) => new RegExp(`^(?:${k})$`, 'i').test(s))?.[1] || null;
const FILLER = /^(?:money|received|transfer|payment|sent|new|incoming|notification|from|revolut|swedbank|seb)\s+/i;

const lastIn = (rx, s) => { let m, last = null; rx.lastIndex = 0; while ((m = rx.exec(s))) last = m[1]; return last; };
const firstIn = (rx, s) => { rx.lastIndex = 0; const m = rx.exec(s); return m ? m[1] : null; };

/**
 * Text from a screenshot -> [{ kind: 'out'|'in'|'card', amount, currency, name, bank, when }].
 * `when` is the notification's own time label ("now", "1h ago", "Fri 19:17"), turned into
 * a date later by resolveWhen. Several notifications in one screenshot give several entries.
 */
export function parseCapture(text, fallbackCurrency = 'EUR') {
  // Line breaks become a marker (U+2029, which \s still matches) so a name can wrap
  // onto the next line, as long as that line ends the sentence.
  const flat = String(text || '').replace(/[\u00a0\u202f]/g, ' ').replace(/[ \t]*\r?\n\s*/g, ' \u2029 ').replace(/[ \t]{2,}/g, ' ').trim().slice(0, 6000);
  if (!flat) return [];
  const found = [];
  for (const p of PATTERNS) {
    p.rx.lastIndex = 0;
    let m;
    while ((m = p.rx.exec(flat))) {
      const start = m.index, end = m.index + m[0].length;
      if (found.some((f) => start < f.end && end > f.start)) continue; // already read by a more specific wording
      const parsed = parseWalletAmount(m[p.amt], fallbackCurrency);
      if (!parsed || !(parsed.amount > 0)) continue;
      let name = m[p.name];
      if (name.includes('\u2029') && p.name === 2 && flat[end] !== '.') name = name.split('\u2029')[0];
      name = name.replace(/\u2029/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.,;:!]+$/, '').replace(FILLER, '').replace(FILLER, '');
      if (!name) continue;
      found.push({ start, end, kind: p.kind, amount: parsed.amount, currency: parsed.currency, name, hint: p.hint || null });
    }
  }
  found.sort((a, b) => a.start - b.start);
  return found.slice(0, 12).map((f, i) => {
    // The header of a notification (app name, time) comes just before its text.
    const before = flat.slice(i ? found[i - 1].end : 0, f.start);
    const after = flat.slice(f.end, i + 1 < found.length ? found[i + 1].start : flat.length);
    const bank = bankName(lastIn(BANK_RX, before) || '') || (f.hint === 'revolut' ? 'Revolut' : null) || bankName(firstIn(BANK_RX, after.slice(0, 60)) || '');
    const when = lastIn(WHEN, before) || firstIn(WHEN, after.slice(0, 40)) || 'now';
    return { kind: f.kind, amount: f.amount, currency: f.currency, name: f.name.slice(0, 80), bank, when: when.toLowerCase().slice(0, 30) };
  });
}

// ---------- dates

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const atTime = (d, hhmm) => { const [h, m] = hhmm.split(':').map(Number); const x = new Date(d); x.setHours(h, m, 0, 0); return x; };

// A notification's time label, seen at `seen`, -> { at: Date, tol: minutes it may be off }.
export function resolveWhen(when, seen) {
  const w = String(when || 'now').toLowerCase().trim();
  const base = new Date(seen);
  let m;
  if (w === 'now') return { at: base, tol: 3 };
  if ((m = w.match(/^(\d{1,2})\s?(m|min|mins|h|hr|hrs)\s+ago$/))) {
    const hours = m[2].startsWith('h');
    return { at: new Date(base - Number(m[1]) * (hours ? 3600e3 : 60e3)), tol: hours ? 65 : 3 };
  }
  if ((m = w.match(/^yesterday(?:,?\s+(\d{1,2}:\d{2}))?$/))) {
    const d = new Date(base); d.setDate(d.getDate() - 1);
    return m[1] ? { at: atTime(d, m[1]), tol: 2 } : { at: atTime(d, '12:00'), tol: 720 };
  }
  if ((m = w.match(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+(\d{1,2}:\d{2})$/))) {
    const want = WEEKDAYS.indexOf(m[1]);
    const d = new Date(base);
    for (let i = 0; i < 7 && (d.getDay() !== want || atTime(d, m[2]) > base); i++) d.setDate(d.getDate() - 1);
    return { at: atTime(d, m[2]), tol: 2 };
  }
  if ((m = w.match(new RegExp(`^(\\d{1,2})\\s+(${MONTHS})[a-z]*(?:,?\\s+(\\d{1,2}:\\d{2}))?$`)))) {
    const d = new Date(base.getFullYear(), MONTHS.split('|').indexOf(m[2]), Number(m[1]), 12, 0);
    if (d - base > 86400e3) d.setFullYear(d.getFullYear() - 1);
    return m[3] ? { at: atTime(d, m[3]), tol: 2 } : { at: d, tol: 720 };
  }
  if ((m = w.match(/^(\d{1,2}:\d{2})$/))) {
    const d = atTime(base, m[1]);
    if (d > base) d.setDate(d.getDate() - 1);
    return { at: d, tol: 2 };
  }
  return { at: base, tol: 720 };
}

// ---------- names

export const nameKey = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();

// "ADA BELLO" is the same person as "Ada Okafor Bello": every word of
// the shorter name is in the longer one (and at least two words, so a shared surname alone never matches).
// Screen text is sometimes misread ("Okafor" as "Okafdr"), so words may differ by a
// letter or two, and words run together are compared without spaces.
export function sameName(a, b) {
  const x = nameKey(a).split(' ').filter(Boolean), y = nameKey(b).split(' ').filter(Boolean);
  if (!x.length || !y.length) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if ((short.length >= 2 || long.length === 1) && short.every((w) => long.some((v) => closeWord(w, v)))) return true;
  const cx = x.join(''), cy = y.join('');
  const max = Math.max(cx.length, cy.length);
  return max >= 8 && Math.abs(cx.length - cy.length) <= 2 && editDistance(cx, cy) <= Math.floor(max * 0.15);
}

function closeWord(a, b) {
  if (a === b) return true;
  const n = Math.max(a.length, b.length);
  return editDistance(a, b) <= (n >= 6 ? 2 : n >= 4 ? 1 : 0);
}

export function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

export const isOwnName = (name, ownNames = []) => ownNames.some((n) => sameName(n, name));

export function tidyName(name) {
  const s = String(name || '').replace(/\s+/g, ' ').trim();
  return s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()) : s;
}

// ---------- turning captures into expenses and moves

const near = (a, b) => Math.abs(a.at - b.at) <= (Math.max(a.tol, b.tol) + 2) * 60e3;
const sameEntry = (a, b) => a.kind === b.kind && a.amount === b.amount && (a.bank || '') === (b.bank || '') && nameKey(a.name) === nameKey(b.name) && near(a, b);
// Money out of one account and into another, same amount, within half an hour.
const pairs = (out, inn) => out.amount === inn.amount && out.currency === inn.currency && (!out.bank || !inn.bank || out.bank !== inn.bank)
  && Math.abs(out.at - inn.at) <= (Math.max(out.tol, inn.tol) + 30) * 60e3;

/**
 * Inbox captures -> what to add to the app. Pure.
 * items: [{ id, entries, receivedAt }]; log: earlier captures [{ kind, amount, currency, name, bank, at, tol, status, ref }].
 * Returns { expenses, moves (new), movesUpdated, log (the whole log, to replace the old one), ownNames (learned), transfersDone (keys), counts }.
 */
export function capturesToItems(items, ctx) {
  const { main = 'EUR', rules = {}, ownNames = [], log = [], expenses = [], moves = [], rate = () => null, uid, accountForBank = () => null } = ctx;
  const out = { expenses: [], removeExpenses: [], claimExpenses: [], moves: [], movesUpdated: [], log: [], ownNames: [], transfersDone: [], counts: { payments: 0, cards: 0, moved: 0, incoming: 0, duplicates: 0, unread: 0 } };
  const own = [...ownNames];
  const learnOwn = (n) => { if (n && !isOwnName(n, own)) { own.push(n); out.ownNames.push(n); } };
  const allMoves = moves.map((mv) => ({ ...mv }));
  const prior = log.map((l) => ({ ...l }));
  const added = [];
  const sorted = [...items].sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : 1));

  for (const item of sorted) {
    if (!item.entries?.length) { out.counts.unread++; continue; }
    const seen = new Date(item.receivedAt || Date.now());
    // Money in first, so a transfer out in the same screenshot can pair with it.
    const order = { in: 0, out: 1, card: 2 };
    const batch = item.entries.map((e) => ({ ...e, ...resolveWhen(e.when, seen) })).map((e) => ({ ...e, at: e.at.getTime() }))
      .sort((a, b) => order[a.kind] - order[b.kind]);
    for (const e of batch) {
      // Already read from an earlier screenshot of the same notification?
      if ([...prior, ...added].some((l) => sameEntry(l, e))) { out.counts.duplicates++; continue; }
      const date = toISO(new Date(e.at));
      const account = accountForBank(e.bank);
      const entry = { kind: e.kind, amount: e.amount, currency: e.currency, name: e.name, bank: e.bank || null, at: e.at, tol: e.tol, status: '', ref: null };
      added.push(entry);

      if (e.kind === 'card') {
        // Paid with Apple Pay too? Then it is already logged.
        const twin = expenses.find((x) => x.source === 'applepay' && x.amount === e.amount && Math.abs(new Date(x.date) - new Date(date)) <= 86400e3);
        if (twin) { entry.status = 'duplicate'; out.counts.duplicates++; continue; }
        const shop = tidyMerchant(e.name);
        const category = categoryFor(rules, shop);
        const r = e.currency === main ? 1 : rate(e.currency);
        const exp = { id: uid('e'), amount: e.amount, currency: e.currency, baseAmount: round2(e.amount * (r || 1)), category: category || 'other', note: shop, date, billId: null, person: '', source: 'card', bank: e.bank || null, accountId: account, needsReview: !category || !r, createdAt: new Date(e.at).toISOString() };
        out.expenses.push(exp);
        entry.status = 'logged'; entry.ref = exp.id;
        out.counts.cards++;
        continue;
      }

      // Logged by hand already? A transfer to the same person, or a move, within a day.
      const dayApart = (d) => Math.abs(new Date(d) - new Date(date)) <= 86400e3;
      if (e.kind === 'out') {
        const hand = expenses.find((x) => x.manual && !x.claimed && !out.claimExpenses.includes(x.id) && x.source === 'transfer' && x.amount === e.amount && x.currency === e.currency && x.payee && sameName(x.payee, e.name) && dayApart(x.date));
        if (hand) { entry.status = 'logged'; entry.ref = hand.id; out.claimExpenses.push(hand.id); out.counts.duplicates++; continue; }
      }
      const handMove = allMoves.find((mv) => mv.manual && !mv.claimed?.[e.kind] && mv.amount === e.amount && mv.currency === e.currency && dayApart(mv.date)
        && (e.kind === 'in' || isOwnName(e.name, own) || !own.length));
      if (handMove) {
        handMove.claimed = { ...(handMove.claimed || {}), [e.kind]: true };
        if (!out.movesUpdated.includes(handMove)) out.movesUpdated.push(handMove);
        entry.status = 'own'; entry.ref = handMove.id;
        out.counts.duplicates++;
        continue;
      }

      // Between your own accounts: a known name of yours, or the other half of a pair.
      // A transfer out still waiting to be checked can also pair with money arriving later.
      const unconfirmed = (l) => l.status === 'logged' && l.kind === 'out' && e.kind === 'in' && expenses.some((x) => x.id === l.ref && x.needsReview && x.source === 'transfer');
      const partnerLog = [...prior, ...added].find((l) => l !== entry && l.kind === (e.kind === 'out' ? 'in' : 'out') && (['incoming', 'own', ''].includes(l.status) || unconfirmed(l)) && pairs(e.kind === 'out' ? e : l, e.kind === 'out' ? l : e) && (l.status !== 'own' || allMoves.some((mv) => mv.id === l.ref && !(e.kind === 'out' ? mv.from : mv.to))));
      const partnerMove = partnerLog?.status === 'own' ? allMoves.find((mv) => mv.id === partnerLog.ref) : null;
      const ownTransfer = isOwnName(e.name, own) || !!partnerLog;
      if (ownTransfer) {
        if (partnerLog) { learnOwn(e.name); learnOwn(partnerLog.name); }
        if (partnerMove) {
          if (e.kind === 'out') partnerMove.from = partnerMove.from || account; else partnerMove.to = partnerMove.to || account;
          if (!out.movesUpdated.includes(partnerMove)) out.movesUpdated.push(partnerMove);
          entry.status = 'own'; entry.ref = partnerMove.id;
          if (e.kind === 'in' && account) out.transfersDone.push(`${account}:${date.slice(0, 7)}`);
          continue;
        }
        const other = partnerLog && !partnerMove ? partnerLog : null;
        const from = e.kind === 'out' ? account : other ? accountForBank(other.bank) : null;
        const to = e.kind === 'in' ? account : other ? accountForBank(other.bank) : null;
        const mv = { id: uid('m'), amount: e.amount, currency: e.currency, from, to, fromBank: e.kind === 'out' ? e.bank || null : other?.bank || null, toBank: e.kind === 'in' ? e.bank || null : other?.bank || null, date: other ? toISO(new Date(Math.min(e.at, other.at))) : date, note: '', createdAt: new Date(e.at).toISOString() };
        out.moves.push(mv); allMoves.push(mv);
        entry.status = 'own'; entry.ref = mv.id;
        // An incoming payment skipped earlier turned out to be your own money.
        if (other) {
          if (other.status === 'incoming' && added.includes(other)) out.counts.incoming--;
          if (other.status === 'logged') out.removeExpenses.push(other.ref);
          other.status = 'own'; other.ref = mv.id;
        }
        if (to) out.transfersDone.push(`${to}:${mv.date.slice(0, 7)}`);
        out.counts.moved++;
        continue;
      }

      if (e.kind === 'in') { entry.status = 'incoming'; out.counts.incoming++; continue; }

      // Money sent to someone else: spending, to confirm with a note.
      const payee = tidyName(e.name);
      const category = categoryFor(rules, payee);
      const r = e.currency === main ? 1 : rate(e.currency);
      const exp = { id: uid('e'), amount: e.amount, currency: e.currency, baseAmount: round2(e.amount * (r || 1)), category: category || 'other', note: payee, payee, date, billId: null, person: '', source: 'transfer', bank: e.bank || null, accountId: account, needsReview: true, createdAt: new Date(e.at).toISOString() };
      out.expenses.push(exp);
      entry.status = 'logged'; entry.ref = exp.id;
      out.counts.payments++;
    }
  }
  out.log = [...prior, ...added];
  return out;
}

export { merchantKey };
