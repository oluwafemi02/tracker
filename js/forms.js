// Bottom-sheet forms for expenses, bills, trips and trip expenses.

import { esc, openSheet, closeSheet, toast, parseAmount, confirmSheet, haptic } from './ui.js';
import { today, addDays, FREQUENCIES, shortDate, nthOccurrence, countOccurrences, describeSchedule, monthName, monthKey, shiftMonth, ord } from './dates.js';
import { fmt, CURRENCY_CODES, fetchRate, lastRate, rememberRate, round2, rateText } from './money.js';
import { TRIP_CATEGORIES, slug } from './categories.js';
import * as store from './store.js';

const S = () => store.getState();

function currencySelect(name, value) {
  const codes = [...new Set([value, S().settings.currency, ...CURRENCY_CODES])];
  return `<select name="${name}" class="cur-select" aria-label="Currency">${codes.map((c) => `<option ${c === value ? 'selected' : ''}>${c}</option>`).join('')}</select>`;
}

function chip(name, value, label, checked, extra = '') {
  return `<label class="chip"${extra}><input type="radio" name="${name}" value="${esc(value)}" ${checked ? 'checked' : ''}><span>${label}</span></label>`;
}

function dateChips(name, value) {
  const t = today(), y = addDays(t, -1);
  const other = value !== t && value !== y;
  return `<div class="date-row">
    ${chip(`${name}-quick`, t, 'Today', value === t)}
    ${chip(`${name}-quick`, y, 'Yesterday', value === y)}
    <label class="chip chip-date ${other ? 'on' : ''}"><span>${other ? shortDate(value) : 'Other day'}</span><input type="date" name="${name}" value="${value}" aria-label="Date"></label>
  </div>`;
}

function wireDateChips(sheet, name) {
  const input = sheet.querySelector(`input[name="${name}"]`);
  const pill = input.closest('.chip-date');
  sheet.querySelectorAll(`input[name="${name}-quick"]`).forEach((r) => r.addEventListener('change', () => {
    input.value = r.value; pill.classList.remove('on'); pill.querySelector('span').textContent = 'Other day';
  }));
  input.addEventListener('change', () => {
    if (!input.value) return;
    sheet.querySelectorAll(`input[name="${name}-quick"]`).forEach((r) => { r.checked = r.value === input.value; });
    const quick = [...sheet.querySelectorAll(`input[name="${name}-quick"]`)].some((r) => r.checked);
    pill.classList.toggle('on', !quick);
    pill.querySelector('span').textContent = quick ? 'Other day' : shortDate(input.value);
  });
}

// Live conversion line under the amount when a foreign currency is picked.
function wireConversion(sheet, { amountName = 'amount', curName = 'currency', target }) {
  const amountEl = sheet.querySelector(`[name="${amountName}"]`);
  const curEl = sheet.querySelector(`[name="${curName}"]`);
  const box = sheet.querySelector('.convert');
  const rateEl = box.querySelector('input');
  const out = box.querySelector('.convert-out');
  const tgt = typeof target === 'function' ? target : () => target;
  const render = () => {
    const to = tgt();
    const from = curEl.value;
    box.hidden = from === to;
    box.querySelector('.convert-label').textContent = `1 ${from} =`;
    box.querySelector('.convert-to').textContent = to;
    const a = parseAmount(amountEl.value), r = parseFloat(rateEl.value);
    out.textContent = a > 0 && r > 0 ? `≈ ${fmt(a * r, to)}` : '';
  };
  const refreshRate = async () => {
    const from = curEl.value, to = tgt();
    if (from === to) { render(); return; }
    rateEl.value = rateText(lastRate(from, to));
    render();
    const live = await fetchRate(from, to);
    if (live && curEl.value === from) { rateEl.value = rateText(live); render(); }
  };
  amountEl.addEventListener('input', render);
  rateEl.addEventListener('input', render);
  curEl.addEventListener('change', refreshRate);
  refreshRate();
  return {
    rate: () => (curEl.value === tgt() ? 1 : parseFloat(rateEl.value)),
    refresh: refreshRate,
  };
}

const convertBox = () => `<div class="convert" hidden><span class="convert-label"></span><input type="number" step="any" inputmode="decimal" aria-label="Exchange rate"><span class="convert-to"></span><span class="convert-out"></span></div>`;

function categoryGrid(cats, selected, name = 'category') {
  return `<div class="cat-grid">${cats.map((c) => chip(name, c.id, `<i>${c.icon}</i>${esc(c.name)}`, c.id === selected, ' data-cat')).join('')}</div>`;
}

// ---------- expense (everyday or trip)

export function expenseSheet(existing = null, { tripId } = {}) {
  const s = S();
  const trip = tripId ? s.trips.find((t) => t.id === tripId) : (!existing ? store.activeTrip() : null);
  if (existing?.tripId || (tripId && trip)) return tripExpenseSheet(existing, trip || s.trips.find((t) => t.id === existing.tripId));
  const e = existing || { amount: '', currency: s.settings.currency, category: '', note: '', date: today() };
  const cats = store.categoriesByUse();
  const first = cats.slice(0, 8);
  const rest = cats.slice(8);
  if (e.category && rest.some((c) => c.id === e.category)) { first.push(...rest.splice(rest.findIndex((c) => c.id === e.category), 1)); }

  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head">
        <h2 class="sheet-title">${existing ? 'Edit expense' : 'New expense'}</h2>
        <button type="button" class="icon-btn" data-close aria-label="Close">✕</button>
      </header>
      ${trip && !existing ? `<button type="button" class="trip-switch" data-to-trip>Spending on ${esc(trip.name)}? <b>Add to trip</b></button>` : ''}
      ${!existing ? '<button type="button" class="trip-switch transfer-switch" data-to-transfer>Sent money from your bank? <b>Log a transfer</b></button>' : ''}
      <div class="amount-field">
        <input name="amount" type="text" inputmode="decimal" placeholder="0" value="${e.amount || ''}" autocomplete="off" ${existing ? '' : 'autofocus'} aria-label="Amount">
        ${currencySelect('currency', e.currency)}
      </div>
      ${convertBox()}
      <div class="field-label">Category</div>
      ${categoryGrid(first, e.category)}
      ${rest.length ? `<details class="more-cats"><summary>More categories</summary>${categoryGrid(rest, e.category)}</details>` : ''}
      <button type="button" class="link-btn" data-new-cat>+ New category</button>
      <input name="note" class="input" placeholder="Note (optional)" value="${esc(e.note)}" maxlength="120">
      ${s.accounts.length ? `<div class="field-label">Paid with</div><div class="chip-row">${chip('accountId', '', 'Not set', !(existing ? e.accountId : s.settings.lastExpenseAccountId))}${s.accounts.map((a) => chip('accountId', a.id, esc(a.name), a.id === (existing ? e.accountId : s.settings.lastExpenseAccountId))).join('')}</div>` : ''}
      ${dateChips('date', e.date)}
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        ${existing ? '<button type="button" class="btn btn-quiet danger-text" data-delete>Delete</button>' : ''}
        <button class="btn btn-primary btn-wide">${existing ? 'Save changes' : 'Add expense'}</button>
      </div>
    </form>`, {
    onMount(sheet) {
      const form = sheet.querySelector('form');
      wireDateChips(sheet, 'date');
      const conv = wireConversion(sheet, { target: s.settings.currency });
      if (existing && existing.currency !== s.settings.currency && existing.baseAmount) {
        sheet.querySelector('.convert input').value = rateText(existing.baseAmount / existing.amount);
      }
      sheet.querySelector('[data-to-transfer]')?.addEventListener('click', () => {
        const amount = parseAmount(form.amount.value);
        closeSheet();
        setTimeout(() => transferSheet({ amount: amount > 0 ? amount : '' }), 280);
      });
      sheet.querySelector('[data-to-trip]')?.addEventListener('click', () => {
        const amount = form.amount.value;
        closeSheet();
        setTimeout(() => tripExpenseSheet(null, trip, { amount }), 280);
      });
      sheet.querySelector('[data-new-cat]').addEventListener('click', () => newCategorySheet((cat) => {
        const grid = sheet.querySelector('.cat-grid');
        grid.insertAdjacentHTML('afterbegin', chip('category', cat.id, `<i>${cat.icon}</i>${esc(cat.name)}`, true, ' data-cat'));
      }));
      sheet.querySelector('[data-delete]')?.addEventListener('click', async () => {
        if (await confirmSheet({ title: 'Delete this expense?', body: `${fmt(existing.amount, existing.currency)}, ${store.category(existing.category).name}` })) {
          const copy = { ...existing };
          store.deleteExpense(existing.id);
          closeSheet();
          toast('Expense deleted', { action: 'Undo', onAction: () => store.saveExpense(copy) });
        }
      });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const err = sheet.querySelector('.form-error');
        const amount = parseAmount(form.amount.value);
        const category = form.querySelector('input[name="category"]:checked')?.value;
        if (!(amount > 0)) { err.textContent = 'Enter an amount above zero.'; form.amount.focus(); return; }
        if (!category) { err.textContent = 'Pick a category.'; return; }
        const currency = form.currency.value;
        const rate = conv.rate();
        if (currency !== s.settings.currency && !(rate > 0)) { err.textContent = `Enter the ${currency} to ${s.settings.currency} rate.`; return; }
        if (currency !== s.settings.currency) rememberRate(currency, s.settings.currency, rate);
        // Editing the latest payment of a fixed bill to a new amount: offer to update the bill.
        const change = existing?.billId && amount !== existing.amount && store.isLatestPayment(existing.billId, existing.id) ? store.priceChange(existing.billId, amount) : null;
        store.saveExpense({
          ...(existing || {}),
          amount, currency, baseAmount: round2(amount * rate), category,
          note: form.note.value.trim(), date: form.date.value || today(),
          ...(form.querySelector('[name="accountId"]') ? { accountId: form.querySelector('[name="accountId"]:checked')?.value || null } : {}),
        });
        if (!existing && form.querySelector('[name="accountId"]')) store.update((st) => { st.settings.lastExpenseAccountId = form.querySelector('[name="accountId"]:checked')?.value || null; }, { silent: true });
        haptic();
        closeSheet();
        toast(existing ? 'Changes saved' : `Added ${fmt(amount, currency)}`);
        if (change) setTimeout(() => priceChangeSheet(change), 280);
      });
    },
  });
}

export function newCategorySheet(onDone) {
  openSheet(`<form class="sheet-body">
    <header class="sheet-head"><h2 class="sheet-title">New category</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
    <div class="split">
      <input name="icon" class="input icon-input" value="🏷️" maxlength="4" aria-label="Emoji">
      <input name="name" class="input" placeholder="Name, e.g. Gym" maxlength="30" autofocus required>
    </div>
    <div class="sheet-foot"><button class="btn btn-primary btn-wide">Add category</button></div>
  </form>`, {
    onMount(sheet) {
      sheet.querySelector('form').addEventListener('submit', (ev) => {
        ev.preventDefault();
        const name = ev.target.name.value.trim();
        if (!name) return;
        let id = slug(name);
        while (S().categories.some((c) => c.id === id)) id += '-x';
        const cat = { id, name, icon: ev.target.icon.value.trim() || '🏷️', kind: 'spend', custom: true };
        store.update((st) => { st.categories.push(cat); }, { silent: true });
        closeSheet();
        onDone?.(cat);
      });
    },
  });
}

// ---------- bill

const REMIND_OPTIONS = [[0, 'On the day'], [1, '1 day before'], [2, '2 days before'], [3, '3 days before'], [7, '1 week before']];

export function billSheet(existing = null) {
  const s = S();
  const b = existing || { name: '', amount: '', currency: s.settings.currency, category: 'subscriptions', frequency: 'monthly', nextDue: addDays(today(), 7), remindDays: s.settings.remindDays, autopay: false, endDate: '', notes: '' };
  const cats = store.categoriesByUse();
  const once = b.frequency === 'once';
  const endMode = b.endDate ? (b.endMode === 'count' ? 'count' : 'date') : 'never';
  const anchor = b.anchorDay || Number((b.nextDue || today()).slice(8));
  const leftNow = b.endDate && !once ? countOccurrences(b.nextDue, b.frequency, b.endDate, anchor) : 12;
  const repeatOptions = Object.entries(FREQUENCIES).filter(([k]) => k !== 'once');
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head">
        <h2 class="sheet-title">${existing ? 'Edit bill' : 'New bill'}</h2>
        <button type="button" class="icon-btn" data-close aria-label="Close">✕</button>
      </header>
      <input name="name" class="input input-lg" placeholder="What is it? e.g. Mortgage, Netflix" value="${esc(b.name)}" maxlength="60" ${existing ? '' : 'autofocus'}>
      <div class="amount-field amount-sm">
        <input name="amount" type="text" inputmode="decimal" placeholder="${b.variable ? 'Usual amount' : 'Amount'}" value="${b.amount || ''}" autocomplete="off" aria-label="Amount">
        ${currencySelect('currency', b.currency)}
      </div>
      <label class="toggle"><input type="checkbox" name="variable" ${b.variable ? 'checked' : ''}><span class="toggle-ui"></span><span class="toggle-text"><b>Amount changes each time</b><small>Like electricity or water. Enter the usual amount; you confirm the real one when you pay.</small></span></label>
      <div class="field-label">How is it paid?</div>
      <div class="segmented" role="radiogroup" aria-label="How is it paid">
        <label><input type="radio" name="kind" value="repeat" ${once ? '' : 'checked'}><span>Repeats</span></label>
        <label><input type="radio" name="kind" value="once" ${once ? 'checked' : ''}><span>One time</span></label>
      </div>
      <div class="grid-2 bill-when">
        <label class="field"><span data-due-label>${once ? 'Due on' : 'Next payment'}</span><input type="date" name="nextDue" class="input" value="${b.nextDue || today()}" required></label>
        <label class="field" data-repeat-only><span>How often</span><select name="frequency" class="input">${repeatOptions.map(([k, f]) => `<option value="${k}" ${k === (once ? 'monthly' : b.frequency) ? 'selected' : ''}>${f.label}</option>`).join('')}</select></label>
      </div>
      <div data-repeat-only>
        <div class="field-label">Ends</div>
        <div class="segmented" role="radiogroup" aria-label="Ends">
          <label><input type="radio" name="endMode" value="never" ${endMode === 'never' ? 'checked' : ''}><span>Never</span></label>
          <label><input type="radio" name="endMode" value="date" ${endMode === 'date' ? 'checked' : ''}><span>On a date</span></label>
          <label><input type="radio" name="endMode" value="count" ${endMode === 'count' ? 'checked' : ''}><span>After</span></label>
        </div>
        <label class="field" data-end="date"><span>Last payment on</span><input type="date" name="endDate" class="input" value="${b.endDate || ''}"></label>
        <label class="field" data-end="count"><span>Number of payments left, including the next one</span><input type="number" name="endCount" class="input" min="1" max="1200" inputmode="numeric" value="${leftNow === Infinity ? 12 : leftNow}"></label>
      </div>
      <p class="schedule-summary" aria-live="polite"></p>
      <div class="field-label">Remind me</div>
      <div class="chip-row">${REMIND_OPTIONS.map(([v, l]) => chip('remindDays', v, l, Number(b.remindDays) === v)).join('')}</div>
      <label class="toggle"><input type="checkbox" name="autopay" ${b.autopay ? 'checked' : ''}><span class="toggle-ui"></span><span class="toggle-text"><b>Paid automatically</b><small>Direct debit or card. It gets logged for you on the due date.</small></span></label>
      <div class="grid-2">
        <label class="field"><span>Category</span><select name="category" class="input">${cats.map((c) => `<option value="${c.id}" ${c.id === b.category ? 'selected' : ''}>${c.icon} ${esc(c.name)}</option>`).join('')}</select></label>
        ${accountSelect('accountId', existing ? b.accountId : (s.settings.lastBillAccountId || ''))}
      </div>
      <details class="more-cats" ${b.notes ? 'open' : ''}><summary>Notes</summary>
        <input name="notes" class="input" placeholder="Account number hint, reference, etc." value="${esc(b.notes || '')}" maxlength="200">
      </details>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        ${existing ? '<button type="button" class="btn btn-quiet danger-text" data-delete>Delete</button>' : ''}
        <button class="btn btn-primary btn-wide">${existing ? 'Save changes' : 'Add bill'}</button>
      </div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      const form = sheet.querySelector('form');
      const kind = () => form.querySelector('[name="kind"]:checked').value;
      const mode = () => form.querySelector('[name="endMode"]:checked').value;
      // Work out the schedule the form describes. Returns { frequency, endDate, endMode } or { error }.
      const schedule = () => {
        const nextDue = form.nextDue.value;
        if (kind() === 'once') return { frequency: 'once', endDate: null, endMode: 'never', nextDue };
        const frequency = form.frequency.value;
        const day = Number(nextDue.slice(8));
        if (mode() === 'never') return { frequency, endDate: null, endMode: 'never', nextDue };
        if (mode() === 'date') {
          const end = form.endDate.value;
          if (!end) return { error: 'Pick the date of the last payment.' };
          if (end < nextDue) return { error: 'The last payment is before the next one.' };
          return { frequency, endDate: end, endMode: 'date', nextDue };
        }
        const n = parseInt(form.endCount.value, 10);
        if (!(n >= 1)) return { error: 'Enter how many payments are left.' };
        return { frequency, endDate: nthOccurrence(nextDue, frequency, Math.min(n, 1200), day), endMode: 'count', nextDue };
      };
      const refresh = () => {
        const isOnce = kind() === 'once';
        sheet.querySelectorAll('[data-repeat-only]').forEach((el) => { el.hidden = isOnce; });
        sheet.querySelector('[data-due-label]').textContent = isOnce ? 'Due on' : 'Next payment';
        sheet.querySelectorAll('[data-end]').forEach((el) => { el.hidden = isOnce || el.dataset.end !== mode(); });
        const sc = form.nextDue.value ? schedule() : { error: '' };
        sheet.querySelector('.schedule-summary').textContent = sc.error ? '' : describeSchedule({ ...sc, anchorDay: Number(sc.nextDue.slice(8)) });
      };
      form.addEventListener('change', refresh);
      form.variable.addEventListener('change', () => { form.amount.placeholder = form.variable.checked ? 'Usual amount' : 'Amount'; });
      wireAccountSelect(sheet, 'accountId');
      form.addEventListener('input', (e) => { if (['endCount', 'nextDue', 'endDate'].includes(e.target.name)) refresh(); });
      refresh();
      sheet.querySelector('[data-delete]')?.addEventListener('click', async () => {
        if (await confirmSheet({ title: `Delete ${existing.name}?`, body: 'Past payments stay in your activity.' })) {
          store.deleteBill(existing.id);
          closeSheet(); closeSheet();
          toast('Bill deleted');
        }
      });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const err = sheet.querySelector('.form-error');
        const amount = parseAmount(form.amount.value);
        const name = form.name.value.trim();
        if (!name) { err.textContent = 'Give the bill a name.'; form.name.focus(); return; }
        if (!(amount > 0)) { err.textContent = 'Enter an amount above zero.'; form.amount.focus(); return; }
        if (!form.nextDue.value) { err.textContent = kind() === 'once' ? 'Pick the date it is due.' : 'Pick the next payment date.'; return; }
        const sc = schedule();
        if (sc.error) { err.textContent = sc.error; return; }
        store.saveBill({
          ...(existing ? { id: existing.id } : {}),
          name, amount, currency: form.currency.value, category: form.category.value,
          frequency: sc.frequency, nextDue: form.nextDue.value, endDate: sc.endDate, endMode: sc.endMode,
          remindDays: Number(form.querySelector('[name="remindDays"]:checked')?.value ?? 2),
          autopay: form.autopay.checked, notes: form.notes.value.trim(), variable: form.variable.checked,
          accountId: form.accountId.value && form.accountId.value !== '__new' ? form.accountId.value : null,
          active: true,
        });
        if (form.accountId.value && form.accountId.value !== '__new') store.update((st) => { st.settings.lastBillAccountId = form.accountId.value; }, { silent: true });
        haptic();
        closeSheet();
        toast(existing ? 'Changes saved' : `${name} added`);
      });
    },
  });
}

// Pay with a different amount or date than the default one-tap action.
export function payBillSheet(bill) {
  const s = S();
  openSheet(`<form class="sheet-body">
      <header class="sheet-head"><h2 class="sheet-title">Pay ${esc(bill.name)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="muted">Due ${shortDate(bill.nextDue)}${bill.variable ? `. Last time ${fmt(store.suggestedAmount(bill), bill.currency)}, usually about ${fmt(store.billAmount(bill), bill.currency)}.` : ''}</p>
      <div class="amount-field">
        <input name="amount" type="text" inputmode="decimal" value="${Number(store.suggestedAmount(bill)).toFixed(2)}" aria-label="Amount paid" ${bill.variable ? 'autofocus' : ''}>
        <span class="cur-fixed">${bill.currency}</span>
      </div>
      <div class="field-label">Paid on</div>
      ${dateChips('date', today())}
      <div class="sheet-foot"><button class="btn btn-primary btn-wide">Mark as paid</button></div>
    </form>`, {
    onMount(sheet) {
      wireDateChips(sheet, 'date');
      sheet.querySelector('form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const amount = parseAmount(ev.target.amount.value);
        if (!(amount > 0)) return;
        let baseAmount = amount;
        if (bill.currency !== s.settings.currency) {
          const r = lastRate(bill.currency, s.settings.currency) || await fetchRate(bill.currency, s.settings.currency);
          baseAmount = r ? amount * r : amount;
        }
        const change = store.priceChange(bill.id, amount);
        store.markBillPaid(bill.id, { paidOn: ev.target.date.value || today(), amount, baseAmount });
        haptic();
        closeSheet();
        toast(`${bill.name} paid`, { action: 'Undo', onAction: () => store.undoLastBillAction(bill.id) });
        // A fixed bill paid a different amount: ask whether the price changed.
        if (change && S().bills.find((b) => b.id === bill.id)?.nextDue) setTimeout(() => priceChangeSheet(change), 280);
      });
    },
  });
}

// ---------- trips

export function tripSheet(existing = null) {
  const s = S();
  const t = existing || { name: '', destination: '', startDate: today(), endDate: addDays(today(), 4), budget: '', currency: s.settings.currency, people: ['Me'], countInMonthly: false };
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">${existing ? 'Edit trip' : 'New trip'}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <input name="name" class="input input-lg" placeholder="Trip name, e.g. Lagos for Christmas" value="${esc(t.name)}" maxlength="60" ${existing ? '' : 'autofocus'}>
      <input name="destination" class="input" placeholder="Where to? (optional)" value="${esc(t.destination)}" maxlength="60">
      <div class="grid-2">
        <label class="field"><span>From</span><input type="date" name="startDate" class="input" value="${t.startDate}"></label>
        <label class="field"><span>To</span><input type="date" name="endDate" class="input" value="${t.endDate}"></label>
      </div>
      <div class="amount-field amount-sm">
        <input name="budget" type="text" inputmode="decimal" placeholder="Trip budget (optional)" value="${t.budget || ''}" aria-label="Budget">
        ${currencySelect('currency', t.currency)}
      </div>
      <label class="field"><span>Who is sharing costs? Separate with commas.</span><input name="people" class="input" value="${esc((t.people || ['Me']).join(', '))}" placeholder="Me, Ada, Tunde"></label>
      <label class="toggle"><input type="checkbox" name="countInMonthly" ${t.countInMonthly ? 'checked' : ''}><span class="toggle-ui"></span><span class="toggle-text"><b>Count in my monthly budget</b><small>New trip expenses also show in the monthly total. You can change it per expense.</small></span></label>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        ${existing ? '<button type="button" class="btn btn-quiet danger-text" data-delete>Delete</button>' : ''}
        <button class="btn btn-primary btn-wide">${existing ? 'Save changes' : 'Create trip'}</button>
      </div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      const form = sheet.querySelector('form');
      sheet.querySelector('[data-delete]')?.addEventListener('click', async () => {
        if (await confirmSheet({ title: `Delete ${existing.name}?`, body: 'This also deletes all expenses logged on this trip.' })) {
          store.deleteTrip(existing.id);
          closeSheet();
          location.hash = '#trips';
          toast('Trip deleted');
        }
      });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const err = sheet.querySelector('.form-error');
        const name = form.name.value.trim();
        if (!name) { err.textContent = 'Give the trip a name.'; return; }
        if (form.endDate.value < form.startDate.value) { err.textContent = 'The end date is before the start date.'; return; }
        const people = form.people.value.split(',').map((p) => p.trim()).filter(Boolean);
        if (!people.length) people.push('Me');
        const data = {
          ...(existing ? { id: existing.id } : {}),
          name, destination: form.destination.value.trim(), startDate: form.startDate.value, endDate: form.endDate.value,
          budget: parseAmount(form.budget.value) || 0, currency: form.currency.value, people, countInMonthly: form.countInMonthly.checked,
        };
        store.saveTrip(data);
        closeSheet();
        toast(existing ? 'Changes saved' : `${name} created`);
      });
    },
  });
}

export function tripExpenseSheet(existing, trip, { amount: prefill } = {}) {
  const s = S();
  const e = existing || { amount: prefill || '', currency: trip.currency, category: '', note: '', date: today() < trip.startDate ? trip.startDate : (today() > trip.endDate ? trip.endDate : today()), payer: 'Me', split: true, countInMonthly: !!trip.countInMonthly };
  const people = trip.people?.length ? trip.people : ['Me'];
  const needsBase = () => true;
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head">
        <h2 class="sheet-title">${existing ? 'Edit trip expense' : esc(trip.name)}</h2>
        <button type="button" class="icon-btn" data-close aria-label="Close">✕</button>
      </header>
      <div class="amount-field">
        <input name="amount" type="text" inputmode="decimal" placeholder="0" value="${e.amount || ''}" autocomplete="off" ${existing ? '' : 'autofocus'} aria-label="Amount">
        ${currencySelect('currency', e.currency)}
      </div>
      ${convertBox()}
      <div class="field-label">Category</div>
      ${categoryGrid(TRIP_CATEGORIES, e.category)}
      ${people.length > 1 || existing ? `<div class="field-label">Paid by</div>
      <div class="chip-row">${people.map((p) => chip('payer', p, esc(p), p === e.payer)).join('')}</div>
      <label class="toggle"><input type="checkbox" name="split" ${e.split !== false ? 'checked' : ''}><span class="toggle-ui"></span><span class="toggle-text"><b>Split equally</b><small>Shared by ${people.length} people</small></span></label>` : '<input type="hidden" name="payer" value="Me">'}
      <input name="note" class="input" placeholder="Note or place (optional)" value="${esc(e.note)}" maxlength="120">
      ${dateChips('date', e.date)}
      <label class="toggle"><input type="checkbox" name="countInMonthly" ${e.countInMonthly ? 'checked' : ''}><span class="toggle-ui"></span><span class="toggle-text"><b>Also count in monthly budget</b><small>Shows as Travel in ${esc(s.settings.currency)} on your monthly total</small></span></label>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        ${existing ? '<button type="button" class="btn btn-quiet danger-text" data-delete>Delete</button>' : ''}
        <button class="btn btn-primary btn-wide">${existing ? 'Save changes' : 'Add to trip'}</button>
      </div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      const form = sheet.querySelector('form');
      wireDateChips(sheet, 'date');
      // Convert into the trip currency (for trip totals).
      const conv = wireConversion(sheet, { target: trip.currency });
      if (existing && existing.currency !== trip.currency && existing.tripAmount) {
        sheet.querySelector('.convert input').value = rateText(existing.tripAmount / existing.amount);
      }
      sheet.querySelector('[data-delete]')?.addEventListener('click', async () => {
        if (await confirmSheet({ title: 'Delete this trip expense?' })) {
          const copy = { ...existing };
          store.deleteTripExpense(existing.id);
          closeSheet();
          toast('Expense deleted', { action: 'Undo', onAction: () => store.update((st) => { st.tripExpenses.push(copy); }) });
        }
      });
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const err = sheet.querySelector('.form-error');
        const amount = parseAmount(form.amount.value);
        const category = form.querySelector('input[name="category"]:checked')?.value;
        if (!(amount > 0)) { err.textContent = 'Enter an amount above zero.'; return; }
        if (!category) { err.textContent = 'Pick a category.'; return; }
        const currency = form.currency.value;
        const rate = conv.rate();
        if (currency !== trip.currency && !(rate > 0)) { err.textContent = `Enter the ${currency} to ${trip.currency} rate.`; return; }
        if (currency !== trip.currency) rememberRate(currency, trip.currency, rate);
        const tripAmount = round2(amount * rate);
        // Amount in the main currency, for the monthly budget.
        let baseAmount = amount;
        const main = s.settings.currency;
        if (currency !== main) {
          if (trip.currency === main) baseAmount = tripAmount;
          else {
            const r = lastRate(currency, main) || (needsBase() ? await fetchRate(currency, main) : null);
            baseAmount = r ? amount * r : tripAmount;
          }
        }
        const payer = form.querySelector('[name="payer"]:checked')?.value || form.querySelector('[name="payer"]')?.value || 'Me';
        store.saveTripExpense({
          ...(existing || {}), tripId: trip.id, amount, currency, tripAmount, baseAmount: round2(baseAmount), category,
          note: form.note.value.trim(), date: form.date.value || today(), payer, split: form.split ? form.split.checked : true,
          countInMonthly: form.countInMonthly.checked,
        });
        haptic();
        closeSheet();
        toast(existing ? 'Changes saved' : `Added ${fmt(amount, currency)} to ${trip.name}`);
      });
    },
  });
}

// ---------- check Apple Pay payments

export function reviewSheet() {
  const s = S();
  const items = s.expenses.filter((e) => e.needsReview && !store.fromScreen(e)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  if (!items.length) return;
  const cats = store.categoriesByUse();
  openSheet(`<form class="sheet-body">
      <header class="sheet-head"><h2 class="sheet-title">Check payments</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="muted small">Pick a category for each shop. Next time, payments there are filed for you.</p>
      <ul class="review-list">${items.map((e) => `<li>
          <span class="tx-main"><span class="tx-title">${esc(e.note)}</span><span class="tx-sub">${shortDate(e.date)}${e.card ? `, ${esc(e.card)}` : ''}</span></span>
          <span class="review-amt">${fmt(e.amount, e.currency)}</span>
          <select class="input" name="${e.id}" aria-label="Category for ${esc(e.note)}">
            <option value="">Choose a category</option>
            ${cats.map((c) => `<option value="${c.id}" ${c.id === e.category && e.category !== 'other' ? 'selected' : ''}>${c.icon} ${esc(c.name)}</option>`).join('')}
          </select>
          ${e.currency !== s.settings.currency && e.baseAmount === e.amount ? `<button type="button" class="link-btn" data-fix-rate="${e.id}">Add the ${e.currency} rate</button>` : ''}
        </li>`).join('')}</ul>
      <div class="sheet-foot"><button class="btn btn-primary btn-wide">Save</button></div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      const form = sheet.querySelector('form');
      // Choosing a category for one payment fills in the same shop's other rows.
      form.addEventListener('change', (ev) => {
        const sel = ev.target.closest('select');
        if (!sel || !sel.value) return;
        const shop = items.find((x) => x.id === sel.name)?.note.toLowerCase();
        for (const other of items) if (other.note.toLowerCase() === shop && !form[other.id].value) form[other.id].value = sel.value;
      });
      sheet.querySelectorAll('[data-fix-rate]').forEach((b) => b.addEventListener('click', () => {
        const e = S().expenses.find((x) => x.id === b.dataset.fixRate);
        closeSheet();
        setTimeout(() => expenseSheet(e), 280);
      }));
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const choices = items.map((e) => ({ id: e.id, category: form[e.id].value })).filter((c) => c.category);
        if (!choices.length) { toast('Pick a category first'); return; }
        const also = store.reviewPayments(choices);
        closeSheet();
        const left = store.reviewCount();
        toast(`Saved${also ? `, plus ${also} more from the same shop${also === 1 ? '' : 's'}` : ''}${left ? `. ${left} left to check` : ''}`);
      });
    },
  });
}

// ---------- bank accounts

export function accountSheet(existing = null, onDone) {
  const s = S();
  const a = existing || { name: '', currency: s.settings.currency };
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">${existing ? 'Edit account' : 'New account'}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <div class="split">
        <input name="name" class="input" placeholder="Bank or card, e.g. Swedbank" value="${esc(a.name)}" maxlength="40" ${existing ? '' : 'autofocus'}>
        ${currencySelect('currency', a.currency)}
      </div>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        ${existing ? '<button type="button" class="btn btn-quiet danger-text" data-delete>Delete</button>' : ''}
        <button class="btn btn-primary btn-wide">${existing ? 'Save changes' : 'Add account'}</button>
      </div>
    </form>`, {
    onMount(sheet) {
      const form = sheet.querySelector('form');
      sheet.querySelector('[data-delete]')?.addEventListener('click', async () => {
        const used = S().bills.filter((b) => b.accountId === existing.id).length;
        if (await confirmSheet({ title: `Delete ${existing.name}?`, body: used ? `${used} bill${used === 1 ? '' : 's'} will have no account until you pick another.` : 'No bills use it.' })) {
          store.deleteAccount(existing.id);
          closeSheet();
          toast('Account deleted');
        }
      });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const name = form.name.value.trim();
        if (!name) { sheet.querySelector('.form-error').textContent = 'Give the account a name.'; return; }
        if (S().accounts.some((x) => x.name.toLowerCase() === name.toLowerCase() && x.id !== existing?.id)) { sheet.querySelector('.form-error').textContent = 'You already have an account with that name.'; return; }
        const id = store.saveAccount({ ...(existing ? { id: existing.id } : {}), name, currency: form.currency.value });
        closeSheet();
        toast(existing ? 'Changes saved' : `${name} added`);
        onDone?.(id);
      });
    },
  });
}

function accountSelect(name, value, { label = 'Paid from' } = {}) {
  const accs = S().accounts;
  return `<label class="field"><span>${label}</span><select name="${name}" class="input">
      <option value="">${accs.length ? 'Not set' : 'No accounts yet'}</option>
      ${accs.map((a) => `<option value="${a.id}" ${a.id === value ? 'selected' : ''}>${esc(a.name)}${a.currency !== S().settings.currency ? ` (${a.currency})` : ''}</option>`).join('')}
      <option value="__new">Add an account</option>
    </select></label>`;
}

function wireAccountSelect(sheet, name) {
  const sel = sheet.querySelector(`select[name="${name}"]`);
  let prev = sel.value;
  sel.addEventListener('change', () => {
    if (sel.value !== '__new') { prev = sel.value; return; }
    sel.value = prev;
    accountSheet(null, (id) => {
      const a = store.account(id);
      sel.insertAdjacentHTML('beforeend', '');
      const opt = document.createElement('option');
      opt.value = id; opt.textContent = a.name;
      sel.insertBefore(opt, sel.querySelector('option[value="__new"]'));
      sel.value = id; prev = id;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
}

// Pick the account for each bill that has none.
export function assignAccountsSheet() {
  const bills = S().bills.filter((b) => b.active && b.nextDue && !b.accountId).sort((a, b) => a.name.localeCompare(b.name));
  if (!bills.length) return;
  openSheet(`<form class="sheet-body">
      <header class="sheet-head"><h2 class="sheet-title">Which account pays?</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      ${S().accounts.length ? '' : '<p class="muted small">Add your accounts first.</p><button type="button" class="btn btn-quiet btn-wide" data-add-account>Add an account</button>'}
      <ul class="review-list">${bills.map((b) => `<li>
          <span class="tx-main"><span class="tx-title">${esc(b.name)}</span><span class="tx-sub">${esc(store.category(b.category).name)}</span></span>
          <span class="review-amt">${fmt(b.amount, b.currency)}</span>
          ${accountSelect(b.id, '', { label: '' })}
        </li>`).join('')}</ul>
      <div class="sheet-foot"><button class="btn btn-primary btn-wide">Save</button></div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      bills.forEach((b) => wireAccountSelect(sheet, b.id));
      sheet.querySelector('[data-add-account]')?.addEventListener('click', () => accountSheet(null, () => { closeSheet(); setTimeout(assignAccountsSheet, 300); }));
      sheet.querySelector('form').addEventListener('submit', (ev) => {
        ev.preventDefault();
        const pairs = bills.map((b) => ({ billId: b.id, accountId: ev.target.querySelector(`select[name="${b.id}"]`).value })).filter((p) => p.accountId && p.accountId !== '__new');
        if (!pairs.length) { toast('Pick an account for at least one bill'); return; }
        store.assignAccounts(pairs);
        closeSheet();
        toast(`Saved ${pairs.length} bill${pairs.length === 1 ? '' : 's'}`);
      });
    },
  });
}

// Confirm the real amount of bill payments that were logged at an estimate.
export function confirmAmountsSheet() {
  const items = S().expenses.filter((e) => e.amountEstimated).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!items.length) return;
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">Confirm amounts</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="muted small">These were paid automatically and logged at the usual amount. Enter what was actually charged.</p>
      <ul class="review-list">${items.map((e) => `<li>
          <span class="tx-main"><span class="tx-title">${esc(e.note)}</span><span class="tx-sub">${shortDate(e.date)}, logged at ${fmt(e.amount, e.currency)}</span></span>
          <span class="review-amt">${e.currency}</span>
          <input class="input" name="${e.id}" type="text" inputmode="decimal" value="${Number(e.amount).toFixed(2)}" aria-label="Real amount for ${esc(e.note)}">
        </li>`).join('')}</ul>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot"><button class="btn btn-primary btn-wide">Save amounts</button></div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      sheet.querySelector('form').addEventListener('submit', (ev) => {
        ev.preventDefault();
        const vals = items.map((e) => ({ id: e.id, amount: parseAmount(ev.target[e.id].value) }));
        if (vals.some((v) => !(v.amount > 0))) { sheet.querySelector('.form-error').textContent = 'Enter an amount above zero for each one.'; return; }
        vals.forEach((v) => store.confirmPaymentAmount(v.id, v.amount));
        closeSheet();
        toast(vals.length === 1 ? 'Amount saved' : `${vals.length} amounts saved`);
      });
    },
  });
}

// ---------- close the month

export function closeMonthSheet(key) {
  const s = S();
  const existing = store.unloggedEntry(key);
  const total = store.monthSpending(key).total;
  const logged = round2(total - (existing ? (existing.baseAmount ?? existing.amount) : 0));
  const budget = store.usableBudget(key);
  const c = s.settings.currency;
  const name = monthName(key);
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">Close ${esc(name)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="muted">You logged ${fmt(logged, c)} in ${esc(name)}${existing ? `, plus ${fmt(existing.amount, c)} of unlogged spending added before` : ''}. How much did you really spend? Check your bank balance or statement.</p>
      <div class="amount-field">
        <input name="real" type="text" inputmode="decimal" value="${total}" aria-label="What you really spent" autofocus>
        <span class="cur-fixed">${c}</span>
      </div>
      ${budget > logged ? `<div class="chip-row"><button type="button" class="chip-btn" data-fill="${budget}">The whole budget, ${fmt(budget, c, { compact: true })}</button></div>` : ''}
      <p class="schedule-summary" data-diff aria-live="polite"></p>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        ${existing ? '<button type="button" class="btn btn-quiet danger-text" data-remove>Remove</button>' : ''}
        <button class="btn btn-primary btn-wide">Save</button>
      </div>
    </form>`, {
    onMount(sheet) {
      const form = sheet.querySelector('form');
      const out = sheet.querySelector('[data-diff]');
      const show = () => {
        const real = parseAmount(form.real.value);
        const diff = round2(real - logged);
        out.textContent = !(real >= 0) ? '' : diff > 0 ? `Adds ${fmt(diff, c)} as unlogged spending` : diff === 0 ? (existing ? 'Removes the unlogged spending' : 'Nothing to add, it already matches') : '';
      };
      form.real.addEventListener('input', show);
      sheet.querySelector('[data-fill]')?.addEventListener('click', (e) => { form.real.value = e.target.dataset.fill; show(); });
      show();
      sheet.querySelector('[data-remove]')?.addEventListener('click', () => {
        store.closeMonth(key, logged);
        closeSheet();
        toast('Unlogged spending removed');
      });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const real = parseAmount(form.real.value);
        const err = sheet.querySelector('.form-error');
        if (!(real >= 0)) { err.textContent = 'Enter what you spent.'; return; }
        const res = store.closeMonth(key, real);
        if (res.error) { err.textContent = `That is less than you logged (${fmt(res.logged, c)}). Check the expenses for ${name} instead.`; return; }
        closeSheet();
        toast(res.added ? `Added ${fmt(res.added, c)} as unlogged spending` : 'No change needed');
      });
    },
  });
}

// ---------- price change on a fixed bill

export function priceChangeSheet({ bill, from, to }) {
  const up = to > from;
  openSheet(`<div class="sheet-body price-change">
      <header class="sheet-head"><h2 class="sheet-title">Did ${esc(bill.name)} ${up ? 'go up' : 'go down'}?</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="muted">You paid ${fmt(to, bill.currency)}. The bill is set to ${fmt(from, bill.currency)}. If the price changed, update the bill so reminders and Home show the right amount.</p>
      <div class="stack">
        <button class="btn btn-primary btn-wide" data-update>Update to ${fmt(to, bill.currency)}</button>
        <button class="btn btn-quiet btn-wide" data-keep>Just this time, keep ${fmt(from, bill.currency)}</button>
      </div>
    </div>`, {
    onMount(sheet) {
      sheet.querySelector('[data-update]').addEventListener('click', () => {
        store.updateBillAmount(bill.id, to);
        closeSheet();
        toast(`${bill.name} is now ${fmt(to, bill.currency)}`);
      });
      sheet.querySelector('[data-keep]').addEventListener('click', () => closeSheet());
    },
  });
}

// ---------- category limits

export function limitsSheet() {
  const s = S();
  const c = s.settings.currency;
  const cats = store.categoriesByUse();
  const avg = store.categoryAverages();
  const spent = store.monthSpending(monthKey(today())).byCat;
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">Category limits</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="muted small">A monthly limit for any category. You get an alert at 80% and when you go over, and Home shows the ones getting close. Leave blank for no limit.</p>
      <ul class="limit-edit">${cats.map((cat) => `<li>
          <span class="tx-main"><span class="tx-title"><i aria-hidden="true">${cat.icon}</i> ${esc(cat.name)}</span><span class="tx-sub">${spent[cat.id] ? `${fmt(spent[cat.id], c)} this month` : 'Nothing this month'}${avg[cat.id] ? `, usually ${fmt(avg[cat.id], c, { compact: true })}` : ''}</span></span>
          <input class="input" name="${esc(cat.id)}" type="text" inputmode="decimal" value="${s.limits?.[cat.id] || ''}" placeholder="No limit" aria-label="Monthly limit for ${esc(cat.name)}">
        </li>`).join('')}</ul>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot"><button class="btn btn-primary btn-wide">Save limits</button></div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      sheet.querySelector('form').addEventListener('submit', (ev) => {
        ev.preventDefault();
        const map = {};
        for (const cat of cats) {
          const raw = ev.target.querySelector(`[name="${CSS.escape(cat.id)}"]`).value.trim();
          if (!raw) continue;
          const v = parseAmount(raw);
          if (!(v > 0)) { sheet.querySelector('.form-error').textContent = `Enter an amount above zero for ${cat.name}, or leave it blank.`; return; }
          map[cat.id] = v;
        }
        // Keep limits on categories not listed (none today, but safe if a category is hidden).
        for (const [id, v] of Object.entries(S().limits || {})) if (!cats.some((x) => x.id === id)) map[id] = v;
        store.setLimits(map);
        closeSheet();
        const n = Object.keys(map).length;
        toast(n ? `${n} limit${n === 1 ? '' : 's'} saved` : 'Limits removed');
      });
    },
  });
}

// ---------- trip savings

export function savingsGoalSheet(trip) {
  if (!trip) return;
  const s = S();
  const c = s.settings.currency;
  const g = trip.savings || {};
  const guess = !g.target && trip.budget && trip.currency === c ? trip.budget : '';
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">${g.target ? 'Savings goal' : `Save up for ${esc(trip.name)}`}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <div class="field-label">How much do you want to have saved?</div>
      <div class="amount-field">
        <input name="target" type="text" inputmode="decimal" placeholder="0" value="${g.target || guess}" aria-label="Savings target" ${g.target ? '' : 'autofocus'}>
        <span class="cur-fixed">${c}</span>
      </div>
      <label class="field"><span>Put aside each month (optional)</span><input name="monthly" class="input" type="text" inputmode="decimal" value="${g.monthly || ''}" placeholder="Worked out for you"></label>
      <p class="schedule-summary" data-plan aria-live="polite"></p>
      <label class="toggle"><input type="checkbox" name="remind" ${g.target ? (g.remind ? 'checked' : '') : 'checked'}><span class="toggle-ui"></span><span class="toggle-text"><b>Remind me each month</b><small>A notification to put the money aside, until the trip starts</small></span></label>
      <label class="field"><span>On the</span><select name="day" class="input">${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${(g.day || 1) === d ? 'selected' : ''}>${ord(d)} of the month</option>`).join('')}</select></label>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        ${g.target ? '<button type="button" class="btn btn-quiet danger-text" data-remove>Remove goal</button>' : ''}
        <button class="btn btn-primary btn-wide">${g.target ? 'Save changes' : 'Start saving'}</button>
      </div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      const form = sheet.querySelector('form');
      const plan = sheet.querySelector('[data-plan]');
      const show = () => {
        const target = parseAmount(form.target.value);
        if (!(target > 0)) { plan.textContent = ''; return; }
        const preview = store.tripSavings({ ...trip, savings: { ...g, target, monthly: parseAmount(form.monthly.value) || 0 } });
        plan.textContent = preview.done ? 'You have already saved this much.'
          : `${preview.fixedMonthly ? '' : 'About '}${fmt(preview.monthly, c)} a month for ${preview.months} month${preview.months === 1 ? '' : 's'} gets you there by ${shortDate(trip.startDate)}${preview.fixedMonthly && preview.fixedMonthly < preview.suggested ? `, but you need ${fmt(preview.suggested, c)} a month to reach the full amount` : ''}.`;
      };
      form.target.addEventListener('input', show);
      form.monthly.addEventListener('input', show);
      show();
      sheet.querySelector('[data-remove]')?.addEventListener('click', async () => {
        if (await confirmSheet({ title: 'Remove the savings goal?', body: 'The money you logged as put aside is removed from the app too. Your bank balance is not touched.', confirm: 'Remove' })) {
          store.removeSavingsGoal(trip.id);
          closeSheet();
          toast('Savings goal removed');
        }
      });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const target = parseAmount(form.target.value);
        const monthlyRaw = form.monthly.value.trim();
        const monthly = monthlyRaw ? parseAmount(monthlyRaw) : 0;
        const err = sheet.querySelector('.form-error');
        if (!(target > 0)) { err.textContent = 'Enter how much you want to save.'; form.target.focus(); return; }
        if (monthlyRaw && !(monthly > 0)) { err.textContent = 'Enter a monthly amount above zero, or leave it blank.'; return; }
        store.saveSavingsGoal(trip.id, { target, monthly, remind: form.remind.checked, day: Number(form.day.value) });
        closeSheet();
        toast(g.target ? 'Savings goal saved' : `Saving for ${trip.name}`);
      });
    },
  });
}

export function depositSheet(trip, existing = null) {
  if (!trip?.savings) return;
  const c = S().settings.currency;
  const sv = store.tripSavings(trip);
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">${existing ? 'Edit' : 'Put aside'} for ${esc(trip.name)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <div class="amount-field">
        <input name="amount" type="text" inputmode="decimal" value="${existing ? existing.amount : (sv?.monthly || '')}" aria-label="Amount put aside" autofocus>
        <span class="cur-fixed">${c}</span>
      </div>
      ${dateChips('date', existing ? existing.date : today())}
      <p class="muted small">Only tracked here. Move the money to your savings in your bank app.</p>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        ${existing ? '<button type="button" class="btn btn-quiet danger-text" data-delete>Delete</button>' : ''}
        <button class="btn btn-primary btn-wide">${existing ? 'Save changes' : 'Add to savings'}</button>
      </div>
    </form>`, {
    onMount(sheet) {
      const form = sheet.querySelector('form');
      wireDateChips(sheet, 'date');
      sheet.querySelector('[data-delete]')?.addEventListener('click', () => {
        store.deleteDeposit(trip.id, existing.id);
        closeSheet();
        toast('Removed', { action: 'Undo', onAction: () => store.saveDeposit(trip.id, existing) });
      });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const amount = parseAmount(form.amount.value);
        if (!(amount > 0)) { sheet.querySelector('.form-error').textContent = 'Enter an amount above zero.'; form.amount.focus(); return; }
        const d = store.saveDeposit(trip.id, { id: existing?.id, amount, date: form.date.value || today() });
        haptic();
        closeSheet();
        const after = store.tripSavings(S().trips.find((t) => t.id === trip.id));
        toast(existing ? 'Changes saved' : after?.done ? `Goal reached for ${trip.name}` : `Put aside ${fmt(d.amount, c)}`);
      });
    },
  });
}

// ---------- payments read from bank notifications

export function checkPaymentSheet(e) {
  if (!e) return;
  const s = S();
  const isCard = e.source === 'card';
  const label = e.payee || e.note;
  const cats = store.categoriesByUse();
  const top = cats.slice(0, 8);
  if (!top.some((c) => c.id === e.category)) { const cur = cats.find((c) => c.id === e.category); if (cur) top.push(cur); }
  const rest = cats.filter((c) => !top.includes(c));
  const bill = store.billForPayment(e);
  const purposes = e.payee ? store.purposesFor(e.payee) : [];
  const debt = e.payee ? store.debtForPayee(e.payee) : null;
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">${isCard ? `Card payment at ${esc(label)}` : `Transfer to ${esc(label)}`}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="muted small check-from">${e.bank ? `From your ${esc(e.bank)} notification` : 'From a bank notification'}, ${shortDate(e.date)}</p>
      ${bill ? `<div class="match-bill"><p>Is this <b>${esc(bill.name)}</b>? It is due ${shortDate(bill.nextDue)}, ${fmt(store.billAmount(bill), bill.currency)}.</p><button type="button" class="btn btn-quiet btn-sm" data-paybill>Mark ${esc(bill.name)} as paid</button></div>` : ''}
      ${debt ? `<div class="match-bill"><p>Is this paying back <b>${esc(debt.label)}</b>? You still owe ${fmt(debt.owed, s.settings.currency)} from ${monthName(debt.month)}.</p><button type="button" class="btn btn-quiet btn-sm" data-paydebt>Count it as paying back</button></div>` : ''}
      <div class="amount-field">
        <input name="amount" type="text" inputmode="decimal" value="${e.amount}" aria-label="Amount">
        <span class="cur-fixed">${e.currency}</span>
      </div>
      <label class="field"><span>${isCard ? 'Note (optional)' : 'What was it for?'}</span><input name="purpose" class="input" maxlength="120" value="${esc(e.purpose || '')}" placeholder="${isCard ? 'e.g. Phone case' : 'e.g. Rent for December, dinner share'}"></label>
      ${purposes.length ? `<div class="chip-row purposes">${purposes.map((p) => `<button type="button" class="chip-btn" data-purpose="${esc(p)}">${esc(p)}</button>`).join('')}</div>` : ''}
      <div class="field-label">Category</div>
      ${categoryGrid(top, e.category)}
      ${rest.length ? `<details class="more-cats"><summary>More categories</summary>${categoryGrid(rest, e.category)}</details>` : ''}
      ${s.accounts.length ? `<div class="field-label">Paid from</div><div class="chip-row">${chip('accountId', '', 'Not set', !e.accountId)}${s.accounts.map((a) => chip('accountId', a.id, esc(a.name), a.id === e.accountId)).join('')}</div>` : ''}
      ${dateChips('date', e.date)}
      ${isCard ? '' : '<button type="button" class="link-btn" data-own>This was between my own accounts</button>'}
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        <button type="button" class="btn btn-quiet" data-dismiss>Dismiss</button>
        <button class="btn btn-primary btn-wide">Log it</button>
      </div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      const form = sheet.querySelector('form');
      wireDateChips(sheet, 'date');
      sheet.querySelectorAll('[data-purpose]').forEach((b) => b.addEventListener('click', () => { form.purpose.value = b.dataset.purpose; }));
      const purpose = () => form.purpose.value.trim();
      sheet.querySelector('[data-dismiss]').addEventListener('click', () => {
        const copy = { ...e };
        store.dismissPayment(e.id);
        closeSheet();
        toast('Dismissed, not logged', { action: 'Undo', onAction: () => store.saveExpense(copy) });
      });
      sheet.querySelector('[data-own]')?.addEventListener('click', () => {
        store.markAsOwnTransfer(e.id);
        closeSheet();
        toast(`Saved as money moved between your accounts. ${tidy(label)} is remembered as you.`);
      });
      sheet.querySelector('[data-paydebt]')?.addEventListener('click', () => { closeSheet(); countAsPayback(e.id, debt); });
      sheet.querySelector('[data-paybill]')?.addEventListener('click', () => {
        const change = store.priceChange(bill.id, e.amount);
        store.payBillWithPayment(e.id, bill.id, { purpose: purpose() });
        closeSheet();
        toast(`${bill.name} paid`);
        if (change && S().bills.find((b) => b.id === bill.id)?.nextDue) setTimeout(() => priceChangeSheet(change), 280);
      });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const err = sheet.querySelector('.form-error');
        const amount = parseAmount(form.amount.value);
        if (!(amount > 0)) { err.textContent = 'Enter an amount above zero.'; form.amount.focus(); return; }
        const category = form.querySelector('input[name="category"]:checked')?.value;
        if (!category) { err.textContent = 'Pick a category.'; return; }
        const acct = form.querySelector('input[name="accountId"]');
        store.confirmPayment(e.id, {
          category, purpose: purpose(), amount, date: form.date.value || e.date,
          ...(acct ? { accountId: form.querySelector('input[name="accountId"]:checked')?.value || null } : {}),
        });
        haptic();
        closeSheet();
        const left = store.toCheck().length;
        toast(left ? `Logged. ${left} more to check.` : `Logged ${fmt(amount, e.currency)}`);
      });
    },
  });
}

const tidy = (n) => (n === n.toUpperCase() ? n.toLowerCase().replace(/(^|\s)(\p{L})/gu, (m, a, b) => a + b.toUpperCase()) : n);

export function moveSheet(m) {
  if (!m) return;
  const s = S();
  const debt = m.repaid || m.currency !== s.settings.currency ? null : store.debtForAccount(m.to);
  const acctChips = (name, value, bank) => `<div class="chip-row">${chip(name, '', bank ? esc(bank) : 'Not set', !value)}${s.accounts.map((a) => chip(name, a.id, esc(a.name), a.id === value)).join('')}</div>`;
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">Moved between accounts</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="hero-amount move-amt">${fmt(m.amount, m.currency)}</p>
      <p class="muted small">${shortDate(m.date)}. Not counted as spending.</p>
      ${s.accounts.length ? `<div class="field-label">From</div>${acctChips('from', m.from, m.fromBank)}<div class="field-label">To</div>${acctChips('to', m.to, m.toBank)}` : ''}
      <input name="note" class="input" placeholder="Note (optional)" value="${esc(m.note || '')}" maxlength="120">
      ${debt ? `<div class="match-bill"><p>Is this paying back <b>${esc(debt.label)}</b>? You still owe ${fmt(debt.owed, s.settings.currency)} from ${monthName(debt.month)}.</p><button type="button" class="btn btn-quiet btn-sm" data-paydebt>Count it as paying back</button></div>` : ''}
      <button type="button" class="link-btn" data-spend>This was spending, not my own account</button>
      <div class="sheet-foot">
        <button type="button" class="btn btn-quiet danger-text" data-delete>Delete</button>
        <button class="btn btn-primary btn-wide">Save changes</button>
      </div>
    </form>`, {
    onMount(sheet) {
      const form = sheet.querySelector('form');
      sheet.querySelector('[data-delete]').addEventListener('click', () => {
        store.deleteMove(m.id);
        closeSheet();
        toast('Removed', { action: 'Undo', onAction: () => store.update((st) => { st.moves.push(m); }) });
      });
      sheet.querySelector('[data-paydebt]')?.addEventListener('click', () => {
        const pay = store.payDebt(debt.month, debt.part.id, { amount: m.amount, date: m.date });
        store.saveMove({ id: m.id, repaid: true });
        closeSheet();
        toast(`${fmt(pay.amount, s.settings.currency)} paid back to ${debt.label}`);
      });
      sheet.querySelector('[data-spend]').addEventListener('click', () => {
        // Turn it into a transfer to check, and stop treating that name as yours.
        const log = (S().captureLog || []).find((l) => l.ref === m.id && l.kind === 'out');
        store.update((st) => {
          st.moves = st.moves.filter((x) => x.id !== m.id);
          const id = store.uid('e');
          const payee = log ? tidy(log.name) : 'Transfer';
          st.expenses.push({ id, amount: m.amount, currency: m.currency, baseAmount: m.amount, category: 'other', note: payee, payee, date: m.date, billId: null, person: '', source: 'transfer', bank: m.fromBank, accountId: m.from, needsReview: true, createdAt: new Date().toISOString() });
          if (log) st.settings.ownNames = st.settings.ownNames.filter((n) => !store.sameName(n, log.name));
          for (const l of st.captureLog || []) if (l.ref === m.id) { l.status = l.kind === 'out' ? 'logged' : 'incoming'; l.ref = l.kind === 'out' ? id : null; }
        });
        closeSheet();
        toast('Moved to To check on Home');
      });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const val = (n) => form.querySelector(`input[name="${n}"]:checked`)?.value || null;
        store.saveMove({ id: m.id, note: form.note.value.trim(), ...(s.accounts.length ? { from: val('from'), to: val('to') } : {}) });
        closeSheet();
        toast('Changes saved');
      });
    },
  });
}

// ---------- a transfer logged by hand (when Back Tap was missed)

export function transferSheet({ amount = '' } = {}) {
  const s = S();
  const c = s.settings.currency;
  const cats = store.categoriesByUse();
  const first = cats.slice(0, 8), rest = cats.slice(8);
  const payees = store.recentPayees();
  const acct = (name, sel) => `<div class="chip-row">${chip(name, '', 'Not set', !sel)}${s.accounts.map((a) => chip(name, a.id, esc(a.name), a.id === sel)).join('')}</div>`;
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">Log a transfer</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <div class="amount-field">
        <input name="amount" type="text" inputmode="decimal" placeholder="0" value="${amount}" autocomplete="off" ${amount ? "" : "autofocus"} aria-label="Amount">
        <span class="cur-fixed">${c}</span>
      </div>
      <div class="segmented" role="radiogroup" aria-label="Who it went to">
        <label><input type="radio" name="kind" value="other" checked><span>To someone else</span></label>
        <label><input type="radio" name="kind" value="own"><span>Between my accounts</span></label>
      </div>
      <div data-other>
        <label class="field"><span>To</span><input name="payee" class="input" list="payee-list" maxlength="80" placeholder="Name of the person or company" autocomplete="off"></label>
        <datalist id="payee-list">${payees.map((p) => `<option value="${esc(p)}">`).join('')}</datalist>
        ${payees.length ? `<div class="chip-row payee-chips">${payees.slice(0, 4).map((p) => `<button type="button" class="chip-btn" data-payee="${esc(p)}">${esc(p)}</button>`).join('')}</div>` : ''}
        <label class="field"><span>What was it for?</span><input name="purpose" class="input" maxlength="120" placeholder="e.g. Rent for December, dinner share"></label>
        <div class="field-label">Category</div>
        ${categoryGrid(first, '')}
        ${rest.length ? `<details class="more-cats"><summary>More categories</summary>${categoryGrid(rest, '')}</details>` : ''}
        ${s.accounts.length ? `<div class="field-label">Paid from</div>${acct('accountId', s.settings.lastExpenseAccountId)}` : ''}
      </div>
      <div data-own hidden>
        <p class="muted small">Not counted as spending.</p>
        ${s.accounts.length ? `<div class="field-label">From</div>${acct('from', null)}<div class="field-label">To</div>${acct('to', null)}` : ''}
        <input name="note" class="input" placeholder="Note (optional)" maxlength="120">
      </div>
      ${dateChips('date', today())}
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot"><button class="btn btn-primary btn-wide" data-submit>Log transfer</button></div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      const form = sheet.querySelector('form');
      wireDateChips(sheet, 'date');
      const own = () => form.querySelector('input[name="kind"]:checked').value === 'own';
      const sync = () => {
        sheet.querySelector('[data-other]').hidden = own();
        sheet.querySelector('[data-own]').hidden = !own();
        sheet.querySelector('[data-submit]').textContent = own() ? 'Save move' : 'Log transfer';
      };
      form.querySelectorAll('input[name="kind"]').forEach((r) => r.addEventListener('change', sync));
      // Picking someone fills in the category used for them last time.
      const fillCategory = () => {
        const cat = store.categoryForPayee(form.payee.value);
        const input = cat && form.querySelector(`input[name="category"][value="${CSS.escape(cat)}"]`);
        if (input && !form.querySelector('input[name="category"]:checked')) { input.checked = true; input.closest('details')?.setAttribute('open', ''); }
      };
      form.payee.addEventListener('change', fillCategory);
      sheet.querySelectorAll('[data-payee]').forEach((b) => b.addEventListener('click', () => { form.payee.value = b.dataset.payee; fillCategory(); form.purpose.focus(); }));
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const err = sheet.querySelector('.form-error');
        const value = parseAmount(form.amount.value);
        if (!(value > 0)) { err.textContent = 'Enter an amount above zero.'; form.amount.focus(); return; }
        const date = form.date.value || today();
        const pick = (n) => form.querySelector(`input[name="${n}"]:checked`)?.value || null;
        if (own()) {
          store.addMove({ amount: value, currency: c, from: pick('from'), to: pick('to'), date, note: form.note.value });
          haptic(); closeSheet();
          toast(`Saved ${fmt(value, c)} moved between your accounts`);
          return;
        }
        const payee = form.payee.value.trim();
        if (!payee) { err.textContent = 'Enter who you sent it to.'; form.payee.focus(); return; }
        const category = pick('category');
        if (!category) { err.textContent = 'Pick a category.'; return; }
        const debt = store.debtForPayee(payee);
        const e = store.addManualTransfer({ amount: value, currency: c, payee, purpose: form.purpose.value, category, accountId: pick('accountId'), date });
        haptic(); closeSheet();
        toast(`Logged ${fmt(value, c)} to ${payee}`);
        if (debt) setTimeout(() => askPayback(e.id, debt), 280);
      });
    },
  });
}

// ---------- going over budget: where the money came from

const SOURCES = [
  ['next', 'Next month’s budget', (m) => `${monthName(m)} starts lower by this much`],
  ['savings', 'Savings or a card', () => 'Put it back later, or not'],
  ['person', 'Someone I pay back', () => 'A person who lent or covered it'],
  ['none', 'Let it go', () => 'Stays on record. Nothing carries forward'],
];

const monthsWord = (n) => `${n} month${n === 1 ? '' : 's'}`;

export function coverSheet(month, preset = null) {
  const s = S();
  const c = s.settings.currency;
  const st = store.overStatus(month);
  const saved = st.plan?.parts || [];
  const nextMonth = shiftMonth(month, 1);
  const current = month === monthKey(today());
  const streak = store.overStreak(month);
  const many = (kind) => kind === 'savings' || kind === 'person';
  const names = { savings: s.accounts.map((a) => a.name), person: store.recentPayees().slice(0, 4) };

  // One block per source. Savings and people can have several ("savings", "savings-2", ...).
  const block = (kind, key, part) => {
    const months = `<div class="field-label">${kind === 'next' ? 'Take it over' : 'Pay it back over'}</div>
      <div class="chip-row">${[1, 2, 3].map((n) => chip(`months-${key}`, n, monthsWord(n), (part?.months || 1) === n)).join('')}</div>`;
    const amount = `<label class="field" data-amount><span>Amount</span><input class="input" name="amount-${key}" type="text" inputmode="decimal" value="${part?.fixed ? part.amount : ''}"></label>`;
    const name = many(kind) ? `<label class="field"><span>${kind === 'savings' ? 'Which one?' : 'Who?'}</span><input class="input" name="name-${key}" maxlength="60" value="${esc(part?.name || '')}" placeholder="${kind === 'savings' ? 'e.g. Emergency fund' : 'Name'}" autocomplete="off"></label>
      ${names[kind].length ? `<div class="chip-row payee-chips">${names[kind].map((n) => `<button type="button" class="chip-btn" data-name-for="${key}" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}` : '';
    const repay = kind === 'savings' ? `<label class="toggle"><input type="checkbox" name="repay-${key}" ${!part || part.repay ? 'checked' : ''}><span class="toggle-ui"></span><span class="toggle-text"><b>I need to put it back</b><small>Comes off the next budgets until it is refilled</small></span></label>` : '';
    const paid = part?.paid?.length > 0;
    return `<div class="cover-src" data-src="${key}" data-kind="${kind}" data-id="${part?.id || ''}" ${paid ? 'data-paid' : ''}>
      ${name}${amount}${repay}${kind === 'none' ? '' : `<div data-months>${months}</div>`}
      ${key === kind || paid ? '' : `<button type="button" class="link-btn danger-text" data-drop>Remove this one</button>`}
    </div>`;
  };
  const blocks = (kind) => {
    const list = saved.filter((p) => p.kind === kind);
    return (list.length ? list : [null]).map((p, i) => block(kind, i ? `${kind}-${i + 1}` : kind, p)).join('');
  };
  const day = saved.find((p) => p.kind === 'person' || p.repay)?.day ?? 1;
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">${st.over > 0 ? `${fmt(st.over, c)} over in ${monthName(month)}` : `${monthName(month)} is back within budget`}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="cover-intro">Where did the extra money come from? <b>Tick every one that applies</b> to split it.</p>
      ${current ? '<p class="muted small">Counts the bills still to come, and follows the month until it ends.</p>' : ''}
      ${streak >= 3 ? `<p class="cover-streak">You have gone over ${streak} months in a row. The budget itself may be too low.</p>` : ''}
      <div class="cover-list">${SOURCES.map(([kind, title, sub]) => `<div class="cover-opt" data-opt="${kind}">
        <label class="cover-pick"><input type="checkbox" name="src" value="${kind}" ${saved.some((p) => p.kind === kind) || preset === kind ? 'checked' : ''}><span class="cover-box" aria-hidden="true"></span><span><b>${title}</b><small>${sub(nextMonth)}</small></span></label>
        <div class="cover-more" hidden><div class="cover-srcs">${blocks(kind)}</div>${many(kind) ? `<button type="button" class="link-btn" data-add="${kind}">${kind === 'savings' ? '+ Add another savings or card' : '+ Add another person'}</button>` : ''}</div>
      </div>`).join('')}</div>
      <label class="field" data-remind hidden><span>Remind me to pay it back</span><select name="day" class="input"><option value="0" ${day === 0 ? 'selected' : ''}>No reminder</option>${Array.from({ length: 28 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${day === d ? 'selected' : ''}>On the ${ord(d)} of the month</option>`).join('')}</select></label>
      <p class="cover-sum" data-sum aria-live="polite"></p>
      <p class="schedule-summary" data-plan aria-live="polite"></p>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot">
        ${st.plan && !saved.some((p) => p.paid.length) ? '<button type="button" class="btn btn-quiet danger-text" data-clear>Undo choice</button>' : ''}
        <button class="btn btn-primary btn-wide">Save</button>
      </div>
    </form>`, {
    tall: true,
    onMount(sheet) {
      const form = sheet.querySelector('form');
      const err = sheet.querySelector('.form-error');
      const plan = sheet.querySelector('[data-plan]');
      const sumEl = sheet.querySelector('[data-sum]');
      const field = (n) => form.querySelector(`[name="${n}"]`);
      const pickedKinds = () => [...form.querySelectorAll('input[name="src"]:checked')].map((i) => i.value);
      const pickedBlocks = () => pickedKinds().flatMap((k) => [...sheet.querySelectorAll(`.cover-src[data-kind="${k}"]`)]);
      const label = (p) => (p.kind === 'next' ? monthName(nextMonth) : p.kind === 'none' ? 'let go' : p.name || (p.kind === 'savings' ? 'savings' : 'someone'));
      const read = () => {
        const list = pickedBlocks();
        return list.map((el) => {
          const key = el.dataset.src, kind = el.dataset.kind;
          const raw = list.length > 1 || many(kind) ? field(`amount-${key}`).value.trim() : '';
          const name = field(`name-${key}`)?.value.trim() || '';
          const repay = kind === 'savings' && field(`repay-${key}`).checked;
          return {
            id: el.dataset.id || undefined, kind, amount: raw ? parseAmount(raw) : null, bad: !!raw && !(parseAmount(raw) > 0), name, repay,
            accountId: kind === 'savings' ? s.accounts.find((a) => a.name.toLowerCase() === name.toLowerCase())?.id || null : null,
            months: Number(form.querySelector(`input[name="months-${key}"]:checked`)?.value) || 1,
            day: kind === 'person' || repay ? Number(form.day.value) : 0,
          };
        });
      };
      const sync = () => {
        const kinds = pickedKinds();
        const list = pickedBlocks();
        const split = list.length > 1;
        const parts = read();
        const fixed = round2(parts.reduce((n, p) => n + (p.amount > 0 ? p.amount : 0), 0));
        const blanks = parts.filter((p) => p.amount === null).length;
        const rest = round2(Math.max(0, st.over - fixed));
        for (const [kind] of SOURCES) sheet.querySelector(`[data-opt="${kind}"] .cover-more`).hidden = !kinds.includes(kind) || (kind === 'none' && !split);
        for (const el of sheet.querySelectorAll('.cover-src')) {
          const { src: key, kind } = el.dataset;
          el.querySelector('[data-amount]').hidden = !split && !many(kind);
          field(`amount-${key}`).placeholder = !split ? `All of it, ${fmt(st.over, c)}` : blanks === 1 ? `The rest, ${fmt(rest, c)}` : 'Amount';
          if (kind === 'savings') el.querySelector('[data-months]').hidden = !field(`repay-${key}`).checked;
        }
        sheet.querySelector('[data-remind]').hidden = !parts.some((p) => p.kind === 'person' || p.repay);
        err.textContent = '';
        sumEl.textContent = !split ? '' : blanks > 1 ? `${fmt(rest, c)} left to split. Leave one amount blank and it takes the rest.`
          : blanks === 1 || rest < 0.01 ? parts.map((p) => `${fmt(p.amount ?? rest, c)} ${p.kind === 'none' ? '' : 'from '}${label(p)}`).join(', ')
            : `${fmt(rest, c)} left to split.`;
        if (!parts.length || parts.some((p) => p.bad) || blanks > 1) { plan.textContent = ''; return; }
        const v = store.previewOver(month, parts);
        const name = monthName(v.key);
        plan.textContent = !v.payback ? `${name} keeps its full ${fmt(v.budget, c)} budget.`
          : `${name}: ${fmt(v.budget, c)} budget, ${fmt(v.payback, c)} back, ${fmt(v.usable, c)} to use. ${v.left > 0 ? `After ${v.bills ? 'bills' : 'that'}, about ${fmt(v.perDay, c)} a day.` : 'Bills already take more than that.'}${v.tight && parts.some((p) => p.months < 3 && p.kind !== 'none') ? ' That is tight. Spreading it over more months would help.' : ''}`;
      };
      form.addEventListener('input', sync);
      form.addEventListener('change', (ev) => {
        const locked = ev.target.name === 'src' && !ev.target.checked && sheet.querySelector(`.cover-src[data-kind="${ev.target.value}"][data-paid]`);
        if (locked) ev.target.checked = true;
        sync();
        if (locked) err.textContent = 'Some of this is already paid back. Remove those payments in Activity first.';
      });
      form.addEventListener('click', (ev) => {
        const pick = ev.target.closest('[data-name-for]');
        const add = ev.target.closest('[data-add]');
        const drop = ev.target.closest('[data-drop]');
        if (pick) field(`name-${pick.dataset.nameFor}`).value = pick.dataset.name;
        else if (add) {
          const kind = add.dataset.add;
          let n = 2;
          while (sheet.querySelector(`[data-src="${kind}-${n}"]`)) n++;
          add.previousElementSibling.insertAdjacentHTML('beforeend', block(kind, `${kind}-${n}`, null));
          field(`name-${kind}-${n}`).focus();
        } else if (drop) drop.closest('.cover-src').remove();
        else return;
        sync();
      });
      sync();
      sheet.querySelector('[data-clear]')?.addEventListener('click', () => { store.removeOverPlan(month); closeSheet(); toast('Choice undone'); });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const parts = read();
        const fail = (msg) => { err.textContent = msg; err.scrollIntoView({ block: 'nearest' }); };
        if (!parts.length) return fail('Pick where the money came from.');
        if (parts.some((p) => p.bad)) return fail('Enter an amount above zero, or leave it blank for the rest.');
        if (parts.some((p) => p.kind === 'person' && !p.name)) return fail('Enter who you are paying back.');
        const blanks = parts.filter((p) => p.amount === null).length;
        if (blanks > 1) return fail('Fill in the amounts. You can leave one blank for the rest.');
        const sum = round2(parts.reduce((n, p) => n + (p.amount || 0), 0));
        const before = round2(saved.reduce((n, p) => n + (p.fixed ? p.amount : 0), 0));
        if (sum > Math.max(st.over, before)) return fail(`That adds up to ${fmt(sum, c)}, more than the ${fmt(st.over, c)} you are over.`);
        if (!blanks && st.over - sum >= 1) return fail(`${fmt(round2(st.over - sum), c)} is still not covered. Leave one amount blank for the rest, or add another source.`);
        store.saveOverPlan(month, parts);
        haptic();
        closeSheet();
        toast(parts.length === 1 && parts[0].kind === 'none' ? 'Noted. Nothing carries forward' : 'Saved');
      });
    },
  });
}

export function payBackSheet(d) {
  if (!d) return;
  const c = S().settings.currency;
  openSheet(`<form class="sheet-body" novalidate>
      <header class="sheet-head"><h2 class="sheet-title">Pay back ${esc(d.label)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="muted small">${fmt(d.owed, c)} left from ${monthName(d.month)}. Not counted as spending, your budget is already lower for it.</p>
      <div class="amount-field">
        <input name="amount" type="text" inputmode="decimal" value="${d.due || d.owed}" aria-label="Amount paid back" autofocus>
        <span class="cur-fixed">${c}</span>
      </div>
      ${d.due && d.due < d.owed ? `<div class="chip-row"><button type="button" class="chip-btn" data-all>All of it, ${fmt(d.owed, c)}</button></div>` : ''}
      ${dateChips('date', today())}
      <p class="muted small">Only tracked here. Send the money in your bank app.</p>
      <button type="button" class="link-btn" data-edit>Change how ${monthName(d.month)} is covered</button>
      <p class="form-error" role="alert"></p>
      <div class="sheet-foot"><button class="btn btn-primary btn-wide">Mark as paid back</button></div>
    </form>`, {
    onMount(sheet) {
      const form = sheet.querySelector('form');
      wireDateChips(sheet, 'date');
      sheet.querySelector('[data-all]')?.addEventListener('click', () => { form.amount.value = d.owed; });
      sheet.querySelector('[data-edit]').addEventListener('click', () => { closeSheet(); setTimeout(() => coverSheet(d.month), 280); });
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const amount = parseAmount(form.amount.value);
        const err = sheet.querySelector('.form-error');
        if (!(amount > 0)) { err.textContent = 'Enter an amount above zero.'; return; }
        if (amount > d.owed) { err.textContent = `You only owe ${fmt(d.owed, c)}.`; return; }
        const pay = store.payDebt(d.month, d.part.id, { amount, date: form.date.value || today() });
        haptic();
        closeSheet();
        const left = round2(d.owed - pay.amount);
        toast(left ? `Paid back ${fmt(pay.amount, c)}, ${fmt(left, c)} left` : `${d.label} is fully paid back`, { action: 'Undo', onAction: () => store.deletePayback(d.month, d.part.id, pay.id) });
      });
    },
  });
}

export function countAsPayback(expenseId, debt) {
  const c = S().settings.currency;
  const r = store.payDebtWithPayment(expenseId, debt);
  if (r) toast(`${fmt(r.pay.amount, c)} paid back to ${debt.label}${r.extra >= 0.01 ? `, ${fmt(r.extra, c)} kept as spending` : ''}`, { action: 'Undo', onAction: r.undo });
}

// After logging a transfer by hand to someone you owe.
function askPayback(expenseId, debt) {
  const c = S().settings.currency;
  openSheet(`<div class="sheet-body price-change">
      <header class="sheet-head"><h2 class="sheet-title">Was this paying back ${esc(debt.label)}?</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></header>
      <p class="muted">You still owe ${fmt(debt.owed, c)} from ${monthName(debt.month)}. Paying it back is not spending, because your budget is already lower for it.</p>
      <div class="stack">
        <button class="btn btn-primary btn-wide" data-yes>Count it as paying back</button>
        <button class="btn btn-quiet btn-wide" data-no>No, it was spending</button>
      </div>
    </div>`, {
    onMount(sheet) {
      sheet.querySelector('[data-yes]').addEventListener('click', () => { closeSheet(); countAsPayback(expenseId, debt); });
      sheet.querySelector('[data-no]').addEventListener('click', () => closeSheet());
    },
  });
}
