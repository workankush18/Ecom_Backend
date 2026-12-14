// Opt-in, read-only browser checks against the local development marketplace.
// Supply credentials via the environment; never save traces or login screenshots.
const { test, expect } = require('@playwright/test');

const enabled = process.env.DEMO_LIVE_BROWSER_TEST === '1';
const urls = {
  storefront: process.env.DEMO_STOREFRONT_URL || 'http://localhost:3000',
  admin: process.env.DEMO_ADMIN_URL || 'http://localhost:3001',
  vendor: process.env.DEMO_VENDOR_URL || 'http://localhost:3002',
  api: process.env.DEMO_API_URL || 'http://localhost:4000/api/v1',
};
const accounts = {
  admin: { email: process.env.DEMO_ADMIN_EMAIL, password: process.env.DEMO_ADMIN_PASSWORD },
  a: { email: process.env.DEMO_VENDOR_A_EMAIL, password: process.env.DEMO_VENDOR_A_PASSWORD },
  b: { email: process.env.DEMO_VENDOR_B_EMAIL, password: process.env.DEMO_VENDOR_B_PASSWORD },
};
test.skip(!enabled, 'Set DEMO_LIVE_BROWSER_TEST=1 to run against the local development database.');
test.use({ trace: 'off', screenshot: 'off', video: 'off', actionTimeout: 12000 });
test.setTimeout(150000);

function validateConfiguration() {
  for (const [label, value] of Object.entries(urls)) {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
      throw new Error(`${label} must point to a local HTTP(S) service without URL credentials`);
    }
  }
  for (const [label, account] of Object.entries(accounts)) {
    if (!account.email || !account.password) throw new Error(`Missing DEMO_${label === 'admin' ? 'ADMIN' : `VENDOR_${label.toUpperCase()}`}_EMAIL or _PASSWORD`);
  }
  if (accounts.a.email.toLowerCase() === accounts.b.email.toLowerCase()) throw new Error('Two different vendor accounts are required');
}

function observe(page, observations) {
  const safe = value => Object.values(accounts).reduce((text, account) => account.password ? text.split(account.password).join('[REDACTED]') : text, String(value));
  page.on('pageerror', error => observations.push(`Uncaught page error: ${safe(error.message)}`));
  page.on('console', message => {
    if (message.type() === 'error' && !/status of 401/i.test(message.text())) observations.push(`Console error: ${safe(message.text())}`);
  });
  page.on('requestfailed', request => {
    if (!/ERR_ABORTED/.test(request.failure()?.errorText || '')) observations.push(`Request failed: ${new URL(request.url()).origin}${new URL(request.url()).pathname}: ${request.failure()?.errorText}`);
  });
  page.on('response', response => {
    const url = new URL(response.url());
    // Session restore before login is expected to return 401 when no cookie exists.
    if (response.status() >= 400 && !(url.pathname === '/api/console-session' && response.status() === 401)) {
      observations.push(`HTTP ${response.status()}: ${url.origin}${url.pathname}`);
    }
  });
}

async function screenshotBoth(page, info, name) {
  for (const [label, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), { message: `${name} ${label} should not overflow horizontally` }).toBe(true);
    await page.screenshot({ path: info.outputPath(`${name}-${label}.png`), fullPage: true, caret: 'initial' });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function checkImages(page) {
  const images = page.locator('img');
  for (let i = 0; i < await images.count(); i++) {
    const image = images.nth(i);
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate(element => element.complete && element.naturalWidth > 0), { message: 'Rendered image should load' }).toBe(true);
  }
}

async function signIn(page, url, account, emailLabel, awaitedPath) {
  await page.goto(url);
  await page.getByLabel(emailLabel).fill(account.email);
  // Set the password in the page context: avoid a Playwright fill step that can be
  // included verbatim in a failure call log. Tracing/video are disabled above.
  await page.getByLabel('Password').evaluate((input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, account.password);
  const data = page.waitForResponse(response => response.url().endsWith(awaitedPath) && response.request().method() === 'GET' && response.ok());
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  return (await data).json();
}

test('seeded local marketplace is visible to customers, admin and two separate vendors', async ({ browser, request }, info) => {
  validateConfiguration();
  const observations = [];
  const website = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const admin = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const vendorA = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const vendorB = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  for (const page of [website, admin, vendorA, vendorB]) observe(page, observations);

  try {
  const response = await request.get(`${urls.api}/products`);
  expect(response.ok()).toBe(true);
  const published = await response.json();
  expect(published.length, 'At least one published product is required for this check').toBeGreaterThan(0);
  const product = published.find(item => item.stock > 0 && item.categoryId && item.imageUrl);
  expect(product, 'At least one published product with stock is required for the cart check').toBeTruthy();

  await website.goto(urls.storefront);
  await expect(website.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(website.getByRole('link', { name: product.name, exact: true }).first()).toBeVisible();
  await checkImages(website);
  await screenshotBoth(website, info, 'storefront-home');
  await website.goto(`${urls.storefront}/shop`);
  expect(product.categoryId, 'Seed product must have a category').toBeTruthy();
  await website.getByLabel('Category', { exact: true }).selectOption(product.categoryId);
  await website.getByLabel('Search products').fill(product.name);
  await website.getByRole('button', { name: 'Apply' }).click();
  await expect(website).toHaveURL(new RegExp(`category=${product.categoryId}`));
  await expect(website.getByRole('link', { name: product.name, exact: true }).first()).toBeVisible();
  await checkImages(website);
  await screenshotBoth(website, info, 'storefront-products');
  await website.getByRole('link', { name: product.name, exact: true }).first().click();
  await expect(website.getByRole('heading', { level: 1, name: product.name })).toBeVisible();
  await expect(website.locator('main')).not.toContainText('[marketplace-seed:');
  await expect(website.getByText(product.vendorName, { exact: true })).toBeVisible();
  await checkImages(website);
  await screenshotBoth(website, info, 'storefront-product-detail');
  await website.getByRole('button', { name: 'Add to cart' }).click();
  await expect(website.getByRole('status')).toContainText('Added to your cart');
  await website.getByRole('link', { name: 'View cart' }).click();
  await expect(website.getByRole('link', { name: product.name, exact: true })).toBeVisible();
  await screenshotBoth(website, info, 'storefront-cart');

  const applications = await signIn(admin, urls.admin, accounts.admin, 'Email address', '/admin/vendor-applications');
  await expect(admin.getByRole('heading', { name: 'Good to see you.' })).toBeVisible();
  await expect(admin.locator('.stat-card').filter({ hasText: 'Vendor applications' }).locator('strong')).toHaveText(String(applications.length));
  await screenshotBoth(admin, info, 'admin-dashboard');
  await admin.getByRole('link', { name: 'Manage vendors', exact: true }).click();
  await expect(admin.locator('tr').filter({ hasText: accounts.a.email })).toBeVisible();
  await expect(admin.locator('tr').filter({ hasText: accounts.b.email })).toBeVisible();
  await admin.getByLabel('Search vendors').fill(accounts.a.email);
  await expect(admin.locator('tr').filter({ hasText: accounts.a.email })).toBeVisible();
  await expect(admin.locator('tr').filter({ hasText: accounts.b.email })).toHaveCount(0);
  await admin.getByLabel('Search vendors').clear();
  await screenshotBoth(admin, info, 'admin-vendors');
  await admin.getByRole('link', { name: 'Vendor applications', exact: true }).click();
  await screenshotBoth(admin, info, 'admin-applications');
  const allProductsResponse = admin.waitForResponse(response => response.url().endsWith('/admin/products/all') && response.request().method() === 'GET' && response.ok());
  await admin.getByRole('link', { name: 'Manage products', exact: true }).click();
  const allProducts = await (await allProductsResponse).json();
  expect(Array.isArray(allProducts.items), 'Admin catalogue should return product items').toBe(true);
  expect(allProducts.limit).toBeGreaterThan(0);
  expect(typeof allProducts.truncated).toBe('boolean');
  for (const status of ['PUBLISHED', 'PENDING_APPROVAL', 'DRAFT', 'REJECTED']) {
    expect(allProducts.items.some(item => item.status === status), `Seeded admin catalogue should include ${status}`).toBe(true);
  }
  await expect(admin.getByRole('heading', { name: 'Manage products', exact: true })).toBeVisible();
  await expect(admin.locator('tr').filter({ hasText: allProducts.items[0].name }).first()).toBeVisible();
  const draftProduct = allProducts.items.find(item => item.status === 'DRAFT');
  await admin.getByLabel('Search products').fill(draftProduct.name);
  await admin.locator('select').selectOption('DRAFT');
  await expect(admin.locator('tr').filter({ hasText: draftProduct.name })).toHaveCount(1);
  await admin.locator('select').selectOption('REJECTED');
  await expect(admin.locator('tr').filter({ hasText: draftProduct.name })).toHaveCount(0);
  await admin.getByLabel('Search products').clear();
  await admin.locator('select').selectOption('ALL');
  await screenshotBoth(admin, info, 'admin-manage-products');
  await admin.getByRole('link', { name: 'Product reviews', exact: true }).click();
  await expect(admin.getByRole('heading', { name: 'Product reviews' })).toBeVisible();
  await screenshotBoth(admin, info, 'admin-product-reviews');

  const aProducts = await signIn(vendorA, urls.vendor, accounts.a, 'Email', '/vendor/products');
  const bProducts = await signIn(vendorB, urls.vendor, accounts.b, 'Email', '/vendor/products');
  expect(aProducts.length, 'Vendor A needs seeded products').toBeGreaterThan(0);
  expect(bProducts.length, 'Vendor B needs seeded products').toBeGreaterThan(0);
  const aIds = new Set(aProducts.map(item => item.id));
  expect(bProducts.filter(item => aIds.has(item.id)), 'Vendor product lists must not overlap').toEqual([]);
  await expect(vendorA.locator('.stat-card').filter({ hasText: 'All products' }).locator('strong')).toHaveText(String(aProducts.length));
  await screenshotBoth(vendorA, info, 'vendor-dashboard');
  await vendorA.goto(`${urls.vendor}/products`);
  await expect(vendorA.locator('tr').filter({ hasText: aProducts[0].name })).toBeVisible();
  await expect(vendorA.locator('tr').filter({ hasText: bProducts[0].name })).toHaveCount(0);
  await checkImages(vendorA);
  await screenshotBoth(vendorA, info, 'vendor-products');
  await vendorB.goto(`${urls.vendor}/products`);
  await expect(vendorB.locator('tr').filter({ hasText: bProducts[0].name })).toBeVisible();
  await expect(vendorB.locator('tr').filter({ hasText: aProducts[0].name })).toHaveCount(0);
  await checkImages(vendorB);
  await screenshotBoth(vendorB, info, 'vendor-second-products');
  await vendorA.goto(`${urls.vendor}/products/new`);
  await expect(vendorA.getByLabel('Product name')).toBeVisible();
  await screenshotBoth(vendorA, info, 'vendor-add-product');
  const editable = aProducts.find(item => ['PUBLISHED', 'REJECTED'].includes(item.status) && !item.revisionPending);
  expect(editable, 'Vendor A needs an editable product').toBeTruthy();
  await vendorA.goto(`${urls.vendor}/products/${editable.id}/edit`);
  await expect(vendorA.getByLabel('Product name')).toHaveValue(editable.name);
  await screenshotBoth(vendorA, info, 'vendor-edit-product');

  expect(observations, 'Unexpected browser console/network errors').toEqual([]);
  } finally {
    await info.attach('browser-observations.txt', { body: Buffer.from(observations.join('\n') || 'No unexpected browser console errors, failed requests, or HTTP errors observed.'), contentType: 'text/plain' });
    await Promise.all([website.close(), admin.close(), vendorA.close(), vendorB.close()]);
  }
});
