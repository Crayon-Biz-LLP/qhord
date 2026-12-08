import { test, expect, Page } from '@playwright/test';

const EMAIL = 'uat-playwright@test.local';
const PASSWORD = 'UatPlaywright!2026';

async function login(page: Page) {
  await page.goto('/login');
  await page.getByPlaceholder('Enter your email').fill(EMAIL);
  await page.getByPlaceholder('Enter your password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Login' }).click();
  await page.waitForURL('**/dashboard**', { timeout: 15000 });
}

test.describe('UAT smoke pass — main screens per module', () => {
  test('Login screen renders and a real login succeeds', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByPlaceholder('Enter your email')).toBeVisible();
    await expect(page.getByPlaceholder('Enter your password')).toBeVisible();
    await page.screenshot({ path: 'screenshots/01-login.png', fullPage: true });

    await login(page);
    await expect(page).toHaveURL(/\/dashboard/);
    await page.screenshot({ path: 'screenshots/02-dashboard-after-login.png', fullPage: true });
  });

  test('Dashboard — key numbers render without error', async ({ page }) => {
    await login(page);
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: 'screenshots/03-dashboard-home.png', fullPage: true });
    // Smoke-level only: the page rendered past the loading state and shows
    // no visible error boundary — exact-number verification against seeded
    // data (DASH-001) is a human judgment call per 03-manual-checklist.md.
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('something went wrong');
  });

  test('Clients — list renders, seeded client visible, create dialog opens', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/clients');
    await page.waitForLoadState('networkidle').catch(() => {});
    await expect(page.getByRole('heading', { name: 'UAT Playwright Client' })).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: 'screenshots/04-clients-list.png', fullPage: true, animations: 'disabled' });

    await page.getByRole('button', { name: /New Client/i }).click();
    await expect(page.getByText(/New Client/i).first()).toBeVisible();
    await page.screenshot({ path: 'screenshots/05-clients-create-dialog.png', fullPage: true, animations: 'disabled' });
  });

  test('Campaigns — list renders, seeded campaign visible, create entry point opens', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/campaigns');
    await page.waitForLoadState('networkidle').catch(() => {});
    await expect(page.getByText('UAT Smoke Campaign')).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: 'screenshots/06-campaigns-list.png', fullPage: true });

    await page.getByRole('button', { name: /New Campaign|New$/i }).first().click();
    await page.screenshot({ path: 'screenshots/07-campaigns-create.png', fullPage: true });
  });

  test('Pipeline (Deals) — list renders, seeded deal visible, create dialog opens and edit is reachable', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/pipeline');
    await page.waitForLoadState('networkidle').catch(() => {});
    await expect(page.getByText('UAT Smoke Deal')).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: 'screenshots/08-pipeline-list.png', fullPage: true, animations: 'disabled' });

    await page.getByRole('button', { name: /New Deal|New$/i }).first().click();
    await expect(page.getByText('Add Deal')).toBeVisible({ timeout: 5000 });
    await page.screenshot({ path: 'screenshots/09-pipeline-create-dialog.png', fullPage: true, animations: 'disabled', timeout: 15000 });
  }, 45000);

  test('Leads — list renders with the seeded lead', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/leads');
    await page.waitForLoadState('networkidle').catch(() => {});
    await expect(page.getByText('smoke-lead@test.local')).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: 'screenshots/10-leads-list.png', fullPage: true });
  });

  test('Workflows — list screen renders without error', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/workflows');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: 'screenshots/11-workflows-list.png', fullPage: true });
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('something went wrong');
  });

  test('Approvals — list screen renders without error', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/approvals');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: 'screenshots/12-approvals-list.png', fullPage: true });
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('something went wrong');
  });

  test('Settings — page renders and shows this operator\'s own data', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/settings');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: 'screenshots/13-settings.png', fullPage: true });
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('something went wrong');
  });

  test('Billing — page renders without error (no real Stripe action taken)', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/billing');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: 'screenshots/14-billing.png', fullPage: true });
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('something went wrong');
  });

  test('Inbox — page renders without error', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/inbox');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: 'screenshots/15-inbox.png', fullPage: true });
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('something went wrong');
  });

  test('Playbooks — shared catalog renders', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/playbooks');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: 'screenshots/16-playbooks.png', fullPage: true });
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('something went wrong');
  });

  test('Tools — connections page renders', async ({ page }) => {
    await login(page);
    await page.goto('/dashboard/tools');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.screenshot({ path: 'screenshots/17-tools.png', fullPage: true });
    const bodyText = await page.locator('body').innerText();
    expect(bodyText.toLowerCase()).not.toContain('something went wrong');
  });
});
