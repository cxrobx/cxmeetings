import { expect, test } from '@playwright/test';
import { dragSelect, run, watchPage } from './helpers.js';

test('follow-up is grounded, editable and saved, with one unfiled draft per commitment', async ({ page }) => {
  const watch = watchPage(page);
  await page.goto(run.replayUrl + '&ended=1');
  const panel = page.locator('#followUp');
  await expect(panel.getByText('Review before you follow up')).toBeVisible();
  const row = panel.locator('.fu-row').filter({ hasText: 'Send a short list' }).first();
  await expect(row).toContainText('You');
  await expect(row).toContainText('Friday');
  await row.locator('.fu-time').click();
  await expect(page.locator('.seg.fu-target')).toContainText('I will send');
  await expect(row.locator('.fu-proof')).toContainText('Brightline');
  await page.screenshot({ path: test.info().outputPath('review.png') });
  await row.getByText('Edit').click();
  await panel.getByLabel('Due').fill('2027-01-08');
  await panel.getByText('Save', { exact: true }).click();
  await expect(row).toContainText('2027-01-08');
  await panel.getByText('Email draft').click();
  const email = panel.getByLabel('Follow-up email');
  await expect(email).toHaveValue(/2027-01-08/);
  await email.fill('My own follow-up');
  await panel.getByText('Save locally').click();
  await expect(page.getByText('Draft saved in this meeting')).toBeVisible();
  await page.reload();
  await panel.getByText('Email draft').click();
  await expect(email).toHaveValue('My own follow-up');
  await panel.locator('.fu-bar button').first().click();
  await row.getByText('+ Draft task').click();
  const task = page.locator('#chatThread .chat-task.draft').last();
  await expect(task).toContainText('From Follow-up.');
  await expect(task.locator('[data-task-field="due"]')).toHaveValue('2027-01-08');
  await expect(row.getByText('View draft')).toBeVisible();
  await page.reload();
  await row.getByText('View draft').click();
  await expect(page.locator('#chatThread .chat-task.draft')).toHaveCount(1);
  await expect(task.locator('[data-task-field="title"]')).toHaveValue(/Send a short list/);
  await task.locator('[data-chat-act=task-file]').click();
  const ref = page.locator('#chatThread .chat-task-ref').last();
  await expect(ref).toHaveText(/^T[0-9]+$/);
  await page.locator('#chatDrawer .chat-x').click();
  await expect(row.locator('.fu-task')).toHaveText(await ref.innerText());
  expect(watch.problems()).toEqual([]);
});

test('a highlighted transcript passage can be tracked, hidden and restored', async ({ page }) => {
  const watch = watchPage(page);
  await page.goto(run.replayUrl);
  const panel = page.locator('#followUp');
  await expect(panel.locator('.fu-bar button').first()).toBeVisible();
  const line = page
    .locator('#transcriptFeed .seg .seg-text')
    .filter({ hasText: 'the Looker board shows zero key events' });
  await dragSelect(page, line);
  await page.locator('.selbar-btn', { hasText: 'Track' }).click();
  await panel.getByLabel('Type').selectOption('decision');
  await panel.getByLabel('Description').fill('Review the Looker board');
  await panel.getByText('Save', { exact: true }).click();
  const row = panel.locator('.fu-row').filter({ hasText: 'Review the Looker board' });
  await row.locator('.fu-time').click();
  await expect(row.locator('.fu-proof')).toContainText('the Looker');
  await row.getByText('Hide').click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await panel.locator('.fu-bar button').first().click();
  await panel.getByText(/Show resolved and hidden/).click();
  await row.getByText('Restore').click();
  await expect(row.getByText('Edit')).toBeVisible();
  expect(watch.problems()).toEqual([]);
});

test('history keeps prior call excerpts private until the user attaches one', async ({ page }) => {
  const watch = watchPage(page);
  await page.goto(run.replayUrl);
  const panel = page.locator('#followUp');
  await panel.getByRole('button', { name: 'History' }).click();
  const repeated = panel.locator('.fu-row').filter({ hasText: 'Related wording in 2 prior calls' });
  await expect(repeated).toBeVisible();
  await expect(panel.locator('[data-ref]')).toHaveCount(2);
  await repeated.locator('button').first().click();
  await expect(panel.locator('details[open]')).toContainText('short list of questions');
  await expect(page.locator('#chatChips .chat-chip')).toHaveCount(0);
  await panel.getByText('Attach to chat').first().click();
  await expect(page.locator('#chatChips .chat-chip')).toHaveCount(1);
  await expect(page.locator('#chatChips .chat-chip')).toHaveAttribute('title', /CXNotes/);
  expect(watch.problems()).toEqual([]);
});

test('CXMail handoff uses the displayed fields, remembers one draft and never sends', async ({ page }) => {
  const watch = watchPage(page);
  await page.goto(run.replayUrl);
  const panel = page.locator('#followUp');
  const mail = panel.getByRole('button', { name: 'Email draft' });
  await mail.click();
  const create = panel.getByRole('button', { name: 'Create draft in CXMail' });
  const update = panel.getByRole('button', { name: 'Update CXMail draft' });
  const open = panel.getByRole('button', { name: 'Open in CXMail' });
  await expect(create).toBeDisabled();
  await panel.getByRole('combobox', { name: 'From' }).selectOption('studio');
  await panel.getByLabel('To', { exact: true }).fill('maya@example.com, eli@example.com');
  await panel.getByLabel('Subject').fill('Pilot next steps');
  await panel.getByLabel('Follow-up email').fill('Thanks for meeting.\n\nI will send the plan.');
  const save = async (button: typeof create) => {
    const response = page.waitForResponse(r => r.url().includes('/follow-up/mail-save?'));
    await button.click();
    const result = await response;
    expect(result.ok()).toBe(true);
    return (await result.json()).receipt;
  };
  const first = await save(create);
  expect(first.account).toBe('studio');
  await expect(open).toBeVisible();
  await expect(update).toBeHidden();
  await page.reload();
  await mail.click();
  await expect(panel.getByRole('combobox', { name: 'From' })).toBeDisabled();
  await expect(panel.getByLabel('To', { exact: true })).toHaveValue('maya@example.com, eli@example.com');
  await expect(panel.getByLabel('Subject')).toHaveValue('Pilot next steps');
  await expect(panel.getByLabel('Follow-up email')).toHaveValue(/send the plan/);
  await panel.getByLabel('Follow-up email').fill('Revised wording');
  await panel.getByText('Save locally').click();
  await expect(panel.getByText('Local edits')).toBeVisible();
  const second = await save(update);
  expect(second.id).toBe(first.id);
  expect(second.uid).toBeGreaterThan(first.uid);
  const opened = page.waitForResponse(r => r.url().includes('/follow-up/mail-open?'));
  await open.click();
  expect((await opened).status()).toBe(204);
  expect(watch.problems()).toEqual([]);
});

test('an email changed on the iPhone is never replaced or dropped without asking', async ({ page }) => {
  await page.goto(run.replayUrl);
  const panel = page.locator('#followUp');
  const text = panel.getByLabel('Follow-up email');
  const query = `?session=${encodeURIComponent(run.sessionId)}`;
  const board = async () => (await page.request.get(`${run.base}/present/follow-up/board${query}`)).json();
  let seq = 0;
  const phone = async (words: string) => {
    const saved = await page.request.post(`${run.base}/present/follow-up/email${query}`, {
      data: { text: words, account: '', to: '', subject: 'From the phone', rev: (await board()).emailRev, by: 'phone', seq: ++seq },
    });
    expect(saved.ok()).toBe(true);
  };
  await panel.getByRole('button', { name: 'Email draft' }).click();
  await text.fill('Written on the Mac');
  await phone('Written on the phone');
  await panel.getByText('Save locally').click();
  await expect(panel.getByText('This email was changed on another device.')).toBeVisible();
  await expect(text).toHaveValue('Written on the Mac');
  await expect(text).toBeDisabled();
  await panel.getByRole('button', { name: 'Keep mine' }).click();
  await panel.getByText('Save locally').click();
  await expect.poll(async () => (await board()).email).toBe('Written on the Mac');

  await phone('Better words');
  await text.fill('Second thoughts on the Mac');
  await panel.getByText('Save locally').click();
  await panel.getByRole('button', { name: 'Load the other one' }).click();
  await expect(text).toHaveValue('Better words');
  await expect(text).toBeEnabled();
  expect((await board()).email).toBe('Better words');

  // Nothing typed on the Mac this time, but the kept words are still only here.
  await phone('Newer on the phone');
  await panel.getByText('Save locally').click();
  await panel.getByRole('button', { name: 'Keep mine' }).click();
  await expect(panel.getByText('Unsaved changes')).toBeVisible();
  await panel.getByRole('button', { name: 'History' }).click();
  await panel.getByRole('button', { name: 'Email draft' }).click();
  await expect(text).toHaveValue('Better words');
});
