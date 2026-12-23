import { test, expect, boot, getState, expectToast, tab, sheet, state, clickToastAction } from './helpers.js';

// Fixed clock: Wed 25 Nov 2026.
const DEC = new Date('2026-12-02T10:00:00+02:00');
const over = (extra = {}, more = {}) => ({ ...state({ settings: { monthlyBudget: 2000 }, expenses: [{ amount: 2180, date: '2026-11-10', category: 'rent' }], ...extra }), budgets: { '2026-11': 2000 }, ...more });
const pick = (s, kind) => s.locator('.cover-pick', { has: s.page().locator(`input[value="${kind}"]`) }).click();
const plan = (parts) => ({ overs: [{ month: '2026-11', parts: parts.map((p, i) => ({ id: `p${i}`, amount: null, name: '', months: 1, day: 0, paid: [], repay: false, ...p })) }] });

test.describe('Over budget', () => {
  test('going over offers the options; taking it from next month lowers that budget', async ({ page }) => {
    await boot(page, { state: over({ expenses: [{ amount: 1950, date: '2026-11-10', category: 'rent' }] }) });
    await expect(page.locator('.over-card')).toHaveCount(0);
    await page.locator('.fab').click();
    await sheet(page).locator('input[name="amount"]').fill('230');
    await sheet(page).locator('label.chip[data-cat]', { hasText: 'Dining' }).click();
    await sheet(page).getByRole('button', { name: 'Add expense' }).click();
    await expect(page.locator('#notice.show')).toHaveText('November is €180.00 over budget. Choose how to cover it on Home.');
    const card = page.locator('.over-card');
    await expect(card).toContainText('€180.00 over budget');
    await expect(card.locator('.over-opt')).toHaveText([/December’s budget/, /Savings or a card/, /Someone I pay back/, /Let it go/]);
    await expect(page.locator('.sheet-wrap')).toHaveCount(0);

    await card.getByRole('button', { name: /December’s budget/ }).click();
    const s = sheet(page);
    await expect(s.locator('.sheet-title')).toHaveText('€180.00 over in November');
    await expect(s.locator('[data-plan]')).toContainText('December: €2,000.00 budget, €180.00 back, €1,820.00 to use.');
    await s.locator('label.chip', { hasText: '2 months' }).locator('visible=true').click();
    await expect(s.locator('[data-plan]')).toContainText('€90.00 back, €1,910.00 to use.');
    await s.locator('label.chip', { hasText: '1 month' }).locator('visible=true').click();
    await s.getByRole('button', { name: 'Save', exact: true }).click();
    await expectToast(page, 'Saved');
    await expect(page.locator('.over-done')).toContainText('€180.00 over, covered. €180.00 from December.');

    // The month improves by itself: the amount follows.
    await tab(page, 'activity');
    await expect(page.locator('.over-link')).toHaveText('€180.00 over: €180.00 from December');
  });

  test('the next month starts lower and says why', async ({ page }) => {
    await boot(page, { state: over({}, plan([{ kind: 'next' }])), now: DEC });
    await expect(page.locator('.hero-amount')).toHaveText('€1,820.00');
    await expect(page.locator('.hero-payback')).toHaveText('€2,000.00 budget, €180.00 back to November');
    await expect(page.locator('.over-card')).toHaveCount(0);
  });

  test('split it: borrowed from someone and the rest from next month; pay it back', async ({ page }) => {
    await boot(page, { state: over(), now: DEC });
    const card = page.locator('.over-card');
    await expect(card).toContainText('November ended €180.00 over');
    await card.getByRole('button', { name: /Someone I pay back/ }).click();
    const s = sheet(page);
    await s.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(s.locator('.form-error')).toHaveText('Enter who you are paying back.');
    await s.locator('input[name="name-person"]').fill('Tomas Bello');
    await pick(s, 'next');
    await s.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(s.locator('.form-error')).toContainText('You can leave one blank for the rest.');
    await s.locator('input[name="amount-person"]').fill('500');
    await s.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(s.locator('.form-error')).toContainText('more than the €180.00 you are over');
    await s.locator('input[name="amount-person"]').fill('100');
    await expect(s.locator('[data-plan]')).toContainText('€1,820.00 to use');
    await s.getByRole('button', { name: 'Save', exact: true }).click();
    await expectToast(page, 'Saved');

    const debts = page.locator('.debts-block');
    await expect(debts).toContainText('Tomas Bello');
    await expect(debts).toContainText('€100.00 this month');
    await expect(page.locator('.hero-amount')).toHaveText('€1,820.00');
    await expect(page.locator('.sheet-wrap')).toHaveCount(0);
    await debts.getByRole('button', { name: 'Pay back' }).click();
    await sheet(page).locator('input[name="amount"]').fill('60');
    await sheet(page).getByRole('button', { name: 'Mark as paid back' }).click();
    await expectToast(page, 'Paid back €60.00, €40.00 left');
    await expect(debts).toContainText('€40.00 this month');
    await expect(page.locator('.hero-amount')).toHaveText('€1,820.00');

    await tab(page, 'activity');
    await expect(page.locator('.tx-move', { hasText: 'Paid back to Tomas Bello' })).toContainText('For November, not counted');
    await expect(page.locator('.hero-amount')).toHaveText('€0.00');
    await page.locator('.tx-move').click();
    await page.locator('.sheet-wrap.open .confirm').getByRole('button', { name: 'Remove', exact: true }).click();
    await expectToast(page, 'Payback removed');
    await tab(page, 'home');
    await expect(debts).toContainText('€100.00 this month');
  });

  test('a transfer to someone I owe can count as paying them back', async ({ page }) => {
    await boot(page, { state: over({}, plan([{ kind: 'person', name: 'Tomas Bello' }])), now: DEC });
    await page.locator('.fab').click();
    await sheet(page).getByRole('button', { name: /Log a transfer/ }).click();
    const t = page.locator('.sheet-wrap.open .sheet', { has: page.locator('.sheet-title', { hasText: 'Log a transfer' }) });
    await expect(t.locator('input[name="amount"]')).toBeFocused();
    await t.locator('input[name="amount"]').fill('180');
    await t.locator('input[name="payee"]').fill('Tomas Bello');
    await t.locator('label.chip[data-cat]', { hasText: 'Dining' }).click();
    await t.getByRole('button', { name: 'Log transfer' }).click();
    const ask = page.locator('.sheet-wrap.open .sheet', { has: page.locator('.sheet-title', { hasText: 'Was this paying back Tomas Bello?' }) });
    await ask.getByRole('button', { name: 'Count it as paying back' }).click();
    await expectToast(page, '€180.00 paid back to Tomas Bello');
    await expect(page.locator('.hero-amount')).toHaveText('€1,820.00');
    await expect(page.locator('.debts-block')).toHaveCount(0);
    await clickToastAction(page);
    await expect(page.locator('.hero-amount')).toHaveText('€1,640.00');
    await expect(page.locator('.debts-block')).toBeVisible();
  });

  test('savings that do not need refilling, and letting it go, carry nothing forward', async ({ page }) => {
    await boot(page, { state: over(), now: DEC });
    await page.locator('.over-card').getByRole('button', { name: /Savings or a card/ }).click();
    const s = sheet(page);
    await s.locator('input[name="name-savings"]').fill('Side savings');
    await expect(s.locator('[data-plan]')).toContainText('€1,820.00 to use');
    await expect(s.locator('[data-remind]')).toBeVisible();
    await s.locator('label.toggle', { hasText: 'I need to put it back' }).click();
    await expect(s.locator('[data-plan]')).toHaveText('December keeps its full €2,000.00 budget.');
    await expect(s.locator('[data-remind]')).toBeHidden();
    await s.getByRole('button', { name: 'Save', exact: true }).click();
    await expectToast(page, 'Saved');
    await expect(page.locator('.over-card')).toHaveCount(0);
    await expect(page.locator('.hero-amount')).toHaveText('€2,000.00');

    // Change it from Activity.
    await tab(page, 'activity');
    await page.locator('[data-action="activity-month"][aria-label="Previous month"]').click();
    await expect(page.locator('.over-link')).toHaveText('€180.00 over: €180.00 from Side savings');
    await page.locator('.over-link').click();
    await pick(sheet(page), 'savings');
    await pick(sheet(page), 'none');
    await sheet(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expectToast(page, 'Noted. Nothing carries forward');
    expect((await getState(page)).overs[0].parts.map((p) => p.kind)).toEqual(['none']);
  });

  test('split between everything, with two savings and two people', async ({ page }) => {
    await boot(page, { state: over({ expenses: [{ amount: 2400, date: '2026-11-10', category: 'rent' }] }), now: DEC });
    await page.locator('.over-card').getByRole('button', { name: 'Split it between several' }).click();
    const s = sheet(page);
    await expect(s.locator('input[name="src"]:checked')).toHaveCount(0);
    for (const k of ['next', 'savings', 'person', 'none']) await pick(s, k);
    await expect(s.locator('[data-sum]')).toContainText('€400.00 left to split');
    await s.locator('input[name="name-savings"]').fill('Emergency fund');
    await s.locator('input[name="amount-savings"]').fill('100');
    await s.getByRole('button', { name: '+ Add another savings or card' }).click();
    await s.locator('input[name="name-savings-2"]').fill('Side savings');
    await s.locator('input[name="amount-savings-2"]').fill('80');
    await s.locator('[data-src="savings-2"] label.toggle').click();
    await s.locator('input[name="name-person"]').fill('Tomas Bello');
    await s.locator('input[name="amount-person"]').fill('70');
    await s.getByRole('button', { name: '+ Add another person' }).click();
    await s.locator('input[name="name-person-2"]').fill('Ada Bello');
    await s.locator('input[name="amount-person-2"]').fill('50');
    await s.locator('input[name="amount-none"]').fill('20');
    await expect(s.locator('input[name="amount-next"]')).toHaveAttribute('placeholder', 'The rest, €80.00');
    await expect(s.locator('[data-sum]')).toHaveText('€80.00 from December, €100.00 from Emergency fund, €80.00 from Side savings, €70.00 from Tomas Bello, €50.00 from Ada Bello, €20.00 let go');
    // Back in December: 80 + 100 + 70 + 50. Side savings and the 20 let go carry nothing.
    await expect(s.locator('[data-plan]')).toContainText('€300.00 back, €1,700.00 to use');
    await s.getByRole('button', { name: 'Save', exact: true }).click();
    await expectToast(page, 'Saved');
    await expect(page.locator('.sheet-wrap')).toHaveCount(0);
    await expect(page.locator('.hero-amount')).toHaveText('€1,700.00');
    await expect(page.locator('.debt-row .tx-title')).toHaveText(['Emergency fund', 'Tomas Bello', 'Ada Bello']);

    // Pay one person, then change the split: the payment stays with the right person.
    await page.locator('.debt-row', { hasText: 'Ada Bello' }).getByRole('button', { name: 'Pay back' }).click();
    await sheet(page).getByRole('button', { name: 'Mark as paid back' }).click();
    await expectToast(page, 'Ada Bello is fully paid back');
    await expect(page.locator('.sheet-wrap')).toHaveCount(0);
    await page.locator('.hero-payback .link-btn').click();
    await expect(sheet(page).locator('input[name="name-person-2"]')).toHaveValue('Ada Bello');
    await expect(sheet(page).locator('[data-src="person-2"] [data-drop]')).toHaveCount(0);
    await sheet(page).locator('[data-src="savings-2"] [data-drop]').click();
    await sheet(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expectToast(page, 'Saved');
    const parts = (await getState(page)).overs[0].parts;
    expect(parts.map((p) => [p.kind, p.name, p.amount, p.paid.length])).toEqual([['next', '', null, 0], ['savings', 'Emergency fund', 100, 0], ['person', 'Tomas Bello', 70, 0], ['person', 'Ada Bello', 50, 1], ['none', '', 20, 0]]);
    await expect(page.locator('.hero-amount')).toHaveText('€1,620.00');
  });

  test('payback reminders go to the push server', async ({ page }) => {
    await boot(page, { state: over({}, plan([{ kind: 'person', name: 'Tomas Bello', months: 2, day: 5 }])), now: DEC });
    const items = await page.evaluate(async () => (await import('./js/reminders.js')).reminderSchedule());
    const back = items.filter((i) => i.id.startsWith('payback:'));
    expect(back.map((i) => [i.id, i.title])).toEqual([['payback:p0:2026-12', 'Pay back €90.00 to Tomas Bello'], ['payback:p0:2027-01', 'Pay back €90.00 to Tomas Bello']]);
  });
});
