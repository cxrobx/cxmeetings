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
  await panel.getByText('Save draft').click();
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
