// Bank notifications sent by the Back Tap Shortcut, through the real push-worker code
// (in memory). Names are made up; the wording matches real Swedbank and Revolut notifications.
import { test, expect, boot, getState, expectToast, sheet, state } from './helpers.js';
import worker from '../push-worker/src/index.js';

const SERVER = 'https://push.test';
const deviceId = 'abcdef0123456789abcdef01';
const secret = 'f'.repeat(48);
const token = 'a1'.repeat(24);
const ADDRESS = `${SERVER}/in/${deviceId}/${token}`;

const PAIR = 'Transfer sent ✅\n1m ago\nYou sent €40 to Ada Okafor Bello. It\nwill arrive in seconds\n2\nNotification from Swedbank\n1m ago\n40 EUR received from Ada Okafor\nBello.';
const LIST = 'Notification from Swedbank 1h ago\n40 EUR has been sent to\nADA BELLO.\nNotification from Swedbank\nFri 19:17\n100 EUR has been sent to TOMAS BELLO.\nNotification from Swedbank\nFri 11:26\n50 EUR has been sent to TOMAS BELLO.';

function fakeServer() {
  const kv = new Map();
  const DEVICES = {
    async get(k, type) { const v = kv.get(k); return v == null ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { kv.set(k, v); },
    async delete(k) { kv.delete(k); },
    async list({ prefix }) { return { keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }; },
  };
  const env = { DEVICES, VAPID_PUBLIC_KEY: 'BNLScfIkZEdrv5z7z2MsKrnIxNfMyU1J4zzOPokTvaS_fqnnxcOBLvPsbqqS-GcG68camFlBZDJKxjC_EbmOwT0', VAPID_PRIVATE_JWK: '{}' };
  const call = (path, init = {}) => worker.fetch(new Request(SERVER + path, init), env);
  const json = (b) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` }, body: JSON.stringify(b) });
  let n = 0;
  return {
    async setup(page) {
      await call('/register', json({ deviceId, subscription: { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'BP', auth: 'au' } }, tz: 'Europe/Vilnius' }));
      expect((await call('/inbox/setup', json({ deviceId, token }))).status).toBe(200);
      await page.route(`${SERVER}/**`, async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        const res = await call(u.pathname + u.search, { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() });
        await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
      });
    },
    // What the Back Tap Shortcut does. The app's clock is fixed, so the time the
    // screenshot was taken is set to match it.
    async screenshot(text, at = '2026-11-25T08:00:00.000Z') {
      const r = await worker.fetch(new Request(ADDRESS, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }), env);
      const reply = await r.text();
      const key = [...kv.keys()].filter((k) => k.startsWith(`i:${deviceId}:`)).sort().at(-1);
      const v = JSON.parse(kv.get(key));
      kv.delete(key);
      kv.set(`i:${deviceId}:${String(++n).padStart(4, '0')}`, JSON.stringify({ ...v, receivedAt: new Date(new Date(at).getTime() + n).toISOString() }));
      return reply;
    },
  };
}

const connected = (extra = {}) => {
  const s = state({ settings: { monthlyBudget: 2000 }, ...extra });
  s.settings.push = { url: SERVER, deviceId, secret, enabled: true, lastSync: null, lastError: null };
  s.settings.applePay = { enabled: true, token, lastFetch: null, lastError: null };
  s.accounts = [{ id: 'swed', name: 'Swedbank', currency: 'EUR' }, { id: 'rev', name: 'Revolut', currency: 'EUR' }];
  return s;
};

test.use({ serviceWorkers: 'block' });

test.describe('Bank notifications', () => {
  test('own transfers are moves, others are checked with a note or dismissed', async ({ page }) => {
    const server = fakeServer();
    await server.setup(page);
    expect(await server.screenshot(PAIR)).toBe('Sent 2 payments to Tracker');
    expect(await server.screenshot(LIST)).toBe('Sent 3 payments to Tracker');
    expect(await server.screenshot('Lock screen 15:03 Battery 81%')).toBe('No payment found on the screen');
    // Opening the app picks them up.
    await boot(page, { state: connected(), standalone: true });
    await expectToast(page, 'From your screenshots: 2 transfers to check, 2 moves between your accounts, 1 screenshot with no payment');
    await page.goto('./#settings/notifications');
    await expect(page.locator('#set-notifications .own-names')).toContainText('Ada Okafor Bello');

    let st = await getState(page);
    expect(st.moves.map((m) => [m.amount, m.from, m.to, m.date])).toEqual([[40, 'rev', 'swed', '2026-11-25'], [40, 'swed', null, '2026-11-25']]);
    expect(st.settings.transfersDone['swed:2026-11']).toBeTruthy();

    await page.goto('./#home');
    const block = page.locator('.check-block');
    await expect(block.locator('.tx-row')).toHaveCount(2);
    await expect(block.locator('.tx-row').first()).toContainText('Tomas Bello');
    await expect(block.locator('.tx-row').first()).toContainText('Transfer, Swedbank, 20 Nov');
    await expect(page.locator('.hero')).toContainText('€150');

    // Confirm the first with a purpose and a category.
    await block.locator('.tx-row').first().click();
    const s = sheet(page);
    await expect(s.locator('.sheet-title')).toHaveText('Transfer to Tomas Bello');
    await expect(s.locator('input[name="accountId"][value="swed"]')).toBeChecked();
    await s.locator('input[name="purpose"]').fill('Rent share');
    await s.locator('.more-cats summary').click();
    await s.locator('label.chip[data-cat]', { hasText: 'Family' }).click();
    await s.getByRole('button', { name: 'Log it' }).click();
    await expectToast(page, 'Logged. 1 more to check.');

    // Dismiss the other.
    await block.locator('.tx-row').first().click();
    await sheet(page).getByRole('button', { name: 'Dismiss' }).click();
    await expectToast(page, 'Dismissed, not logged');
    await expect(page.locator('.check-block')).toHaveCount(0);

    st = await getState(page);
    const t = st.expenses.filter((e) => e.source === 'transfer');
    expect(t.map((e) => [e.amount, e.note, e.payee, e.category, e.needsReview])).toEqual([[100, 'Rent share', 'Tomas Bello', 'family', false]]);

    // Activity: the transfer counts, the moves are listed but not counted.
    await page.goto('./#activity');
    await expect(page.locator('.hero-amount')).toHaveText('€100.00');
    await expect(page.locator('.tx-row', { hasText: 'Rent share' })).toContainText('Family, to Tomas Bello');
    await expect(page.locator('.tx-move', { hasText: 'Revolut to Swedbank' })).toContainText('Between your accounts, not counted');
    await expect(page.locator('.tx-move', { hasText: 'Moved from Swedbank' })).toHaveCount(1);

    // The same notifications again are ignored.
    await server.screenshot(LIST, '2026-11-25T08:20:00.000Z');
    await page.goto('./#settings/notifications');
    await page.locator('#set-notifications').getByRole('button', { name: 'Check now' }).click();
    await expectToast(page, 'From your screenshots: 3 already logged');
  });

  test('a transfer that matches a bill marks it paid; own-account fix both ways', async ({ page }) => {
    const server = fakeServer();
    await server.setup(page);
    await server.screenshot('Notification from Swedbank\nnow\n650 EUR has been sent to UAB NAMAI.');
    await server.screenshot('Notification from Swedbank\nnow\n200 EUR has been sent to ADA BELLO.', '2026-11-25T08:05:00.000Z');
    await boot(page, { state: connected({ bills: [{ name: 'Rent', amount: 650, nextDue: '2026-11-27', category: 'rent' }] }), standalone: true });
    await expectToast(page, 'From your screenshots: 2 transfers to check');

    await page.locator('.check-block .tx-row', { hasText: 'Uab Namai' }).click();
    const s = sheet(page);
    await expect(s.locator('.match-bill')).toContainText('Is this Rent? It is due 27 Nov, €650.00.');
    await s.locator('input[name="purpose"]').fill('November rent');
    await s.getByRole('button', { name: 'Mark Rent as paid' }).click();
    await expectToast(page, 'Rent paid');
    let st = await getState(page);
    expect(st.bills[0].nextDue).toBe('2026-12-27');
    expect(st.expenses.filter((e) => e.amount === 650).map((e) => [e.billId, e.purpose, e.accountId])).toEqual([[st.bills[0].id, 'November rent', 'swed']]);

    // It was money to myself.
    await page.locator('.check-block .tx-row', { hasText: 'Ada Bello' }).click();
    await sheet(page).getByRole('button', { name: 'This was between my own accounts' }).click();
    await expectToast(page, 'Saved as money moved between your accounts. Ada Bello is remembered as you.');
    st = await getState(page);
    expect(st.settings.ownNames).toEqual(['Ada Bello']);
    expect(st.moves.map((m) => [m.amount, m.from])).toEqual([[200, 'swed']]);

    // Changed my mind: it was spending after all.
    await page.goto('./#activity');
    await page.locator('.tx-move').click();
    await sheet(page).getByRole('button', { name: 'This was spending, not my own account' }).click();
    await expectToast(page, 'Moved to To check on Home');
    st = await getState(page);
    expect(st.moves).toEqual([]);
    expect(st.settings.ownNames).toEqual([]);
    expect(st.expenses.filter((e) => e.needsReview).map((e) => [e.amount, e.payee])).toEqual([[200, 'Ada Bello']]);
  });

  test('money arriving in a later screenshot turns a transfer to check into a move', async ({ page }) => {
    const server = fakeServer();
    await server.setup(page);
    await server.screenshot('Transfer sent\nnow\nYou sent €2 to AdaPOkafar Bello. It will arrive in seconds');
    await boot(page, { state: connected(), standalone: true });
    await expectToast(page, 'From your screenshots: 1 transfer to check');
    await expect(page.locator('.check-block .tx-row')).toContainText('AdaPOkafar Bello');

    await server.screenshot('Notification from Swedbank\n1m ago\n2 EUR received from Ada Okafor\nBello.', '2026-11-25T08:02:00.000Z');
    await page.goto('./#settings/notifications');
    await page.locator('#set-notifications').getByRole('button', { name: 'Check now' }).click();
    await expectToast(page, 'From your screenshots: 1 move between your accounts');
    const st = await getState(page);
    expect(st.expenses.filter((e) => e.source === 'transfer')).toEqual([]);
    expect(st.moves.map((m) => [m.amount, m.from, m.to])).toEqual([[2, 'rev', 'swed']]);
    await page.goto('./#home');
    await expect(page.locator('.check-block')).toHaveCount(0);
  });

  test('missed the Back Tap: log a transfer by hand, and a later screenshot of it is not counted twice', async ({ page }) => {
    const server = fakeServer();
    await server.setup(page);
    await boot(page, { state: connected(), standalone: true });
    await page.locator('.fab').click();
    await sheet(page).locator('input[name="amount"]').fill('75');
    await sheet(page).getByRole('button', { name: /Log a transfer/ }).click();
    const t = page.locator('.sheet-wrap.open .sheet', { has: page.locator('.sheet-title', { hasText: 'Log a transfer' }) });
    await expect(t.locator('input[name="amount"]')).toHaveValue('75');
    await t.locator('input[name="payee"]').fill('Tomas Bello');
    await t.locator('input[name="purpose"]').fill('Concert tickets');
    await t.locator('label.chip[data-cat]', { hasText: 'Dining' }).click();
    await t.locator('label.chip', { has: page.locator('input[name="accountId"][value="swed"]') }).click();
    await t.getByRole('button', { name: 'Log transfer' }).click();
    await expectToast(page, 'Logged €75.00 to Tomas Bello');
    let st = await getState(page);
    expect(st.expenses.map((e) => [e.amount, e.note, e.payee, e.category, e.accountId, e.source])).toEqual([[75, 'Concert tickets', 'Tomas Bello', 'dining', 'swed', 'transfer']]);

    // Between my own accounts: not spending.
    await page.locator('.fab').click();
    await sheet(page).getByRole('button', { name: /Log a transfer/ }).click();
    await expect(t.locator('input[name="amount"]')).toBeFocused();
    await t.locator('input[name="amount"]').fill('200');
    await t.getByText('Between my accounts').click();
    await t.locator('label.chip', { has: page.locator('input[name="from"][value="swed"]') }).click();
    await t.locator('label.chip', { has: page.locator('input[name="to"][value="rev"]') }).click();
    await t.getByRole('button', { name: 'Save move' }).click();
    await expectToast(page, 'Saved €200.00 moved between your accounts');
    st = await getState(page);
    expect(st.moves.map((m) => [m.amount, m.from, m.to, m.manual])).toEqual([[200, 'swed', 'rev', true]]);
    expect(st.settings.transfersDone['rev:2026-11']).toBeTruthy();

    // Back Tap later on the same two notifications: nothing new.
    await server.screenshot('Notification from Swedbank\n1h ago\n75 EUR has been sent to TOMAS BELLO.\nNotification from Swedbank\n1h ago\n200 EUR has been sent to SOMEONE MISREAD.');
    await page.goto('./#settings/notifications');
    await page.locator('#set-notifications').getByRole('button', { name: 'Check now' }).click();
    await expectToast(page, 'From your screenshots: 2 already logged');
    st = await getState(page);
    expect(st.expenses.length).toBe(1);
    expect(st.moves.length).toBe(1);
  });
});
