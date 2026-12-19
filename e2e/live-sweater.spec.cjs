// Opt-in checks for the local illustrative sweater; each browser test gets a
// fresh anonymous context, so adding to its cart does not alter another cart.
const { test, expect } = require('@playwright/test');

const slug = process.env.DEMO_SWEATER_SLUG;
const storefront = process.env.DEMO_STOREFRONT_URL || 'http://localhost:3000';
const api = process.env.DEMO_API_URL || 'http://localhost:4000/api/v1';
const cases = [
  { size: 'Small', colour: 'Red', price: 129900, stock: 3 },
  { size: 'Medium', colour: 'Red', price: 139900, stock: 2 },
  { size: 'Small', colour: 'Green', price: 149900, stock: 1 },
  { size: 'Medium', colour: 'Green', price: 159900, stock: 2 },
  { size: 'Small', colour: 'Black', price: 139900, stock: 0 },
  { size: 'Medium', colour: 'Black', price: 149900, stock: 2 },
];

test.skip(!slug, 'Set DEMO_SWEATER_SLUG to run against the local sample product.');
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

function localUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw new Error('The live sample check only runs against local services.');
  }
  return value.replace(/\/$/, '');
}

function matches(variant, item) {
  const value = name => variant.options.find(option => name.test(option.name))?.value.toLowerCase();
  return value(/^size(?:\s*\(sample\))?$/i) === item.size.toLowerCase() && value(/^colou?r(?:\s*\(sample\))?$/i) === item.colour.toLowerCase();
}

async function productData(request) {
  const response = await request.get(`${localUrl(api)}/products/${encodeURIComponent(slug)}`);
  expect(response.ok()).toBeTruthy();
  const product = await response.json();
  expect(product.variants).toHaveLength(cases.length);
  for (const item of cases) {
    const variant = product.variants.find(entry => matches(entry, item));
    expect(variant, `Missing ${item.size} ${item.colour}`).toBeTruthy();
    expect(variant.pricePaise).toBe(item.price);
    expect(variant.stock).toBe(item.stock);
    expect(variant.images?.[0]?.url).toBeTruthy();
    expect(variant.images[0].isIllustration).toBe(true);
  }
  const urls = ['Red', 'Green', 'Black'].map(colour => product.variants.find(entry => matches(entry, { size: 'Small', colour })).images[0].url);
  expect(new Set(urls).size, 'Each colour needs a different image').toBe(3);
  return product;
}

test('sample data and server-side sold-out cart quote', async ({ request }) => {
  const product = await productData(request);
  const soldOut = product.variants.find(entry => matches(entry, { size: 'Small', colour: 'Black' }));
  const response = await request.post(`${localUrl(api)}/cart/quote`, { data: { items: [{ slug, variantId: soldOut.id, quantity: 1 }] } });
  expect(response.ok()).toBeTruthy();
  const quote = await response.json();
  expect(quote.lines[0].status).toBe('INSUFFICIENT_STOCK');
  expect(quote.subtotalPaise).toBeNull();
});

for (const [label, viewport] of [['mobile', { width: 390, height: 844 }], ['desktop', { width: 1440, height: 900 }]]) {
  test(`variant selection, availability and cart on ${label}`, async ({ page, request }) => {
    const product = await productData(request);
    await page.setViewportSize(viewport);
    await page.goto(`${localUrl(storefront)}/products/${encodeURIComponent(slug)}`);
    await expect(page.getByRole('heading', { level: 1, name: product.name })).toBeVisible();
    const colourName = product.variants[0].options.find(option => /^colou?r(?:\s*\(sample\))?$/i.test(option.name)).name;
    const sizeName = product.variants[0].options.find(option => /^size(?:\s*\(sample\))?$/i.test(option.name)).name;

    for (const item of cases) {
      const variant = product.variants.find(entry => matches(entry, item));
      await page.getByRole('radio', { name: `${sizeName}: ${item.size}` }).click();
      await page.getByRole('radio', { name: `${colourName}: ${item.colour}` }).click();
      await expect(page.getByRole('radio', { name: `${sizeName}: ${item.size}` })).toBeChecked();
      const colourChoice = page.getByRole('radio', { name: `${colourName}: ${item.colour}` });
      await expect(colourChoice).toBeChecked();
      await expect(page.locator('.purchase .price')).toHaveText(`₹${(item.price / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`);
      const photo = page.locator('.detail-placeholder img');
      await expect.poll(async () => (await photo.getAttribute('src'))?.endsWith(variant.images[0].url)).toBe(true);
      await expect.poll(() => photo.evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
      await expect.poll(async () => (await colourChoice.locator('img').getAttribute('src'))?.endsWith(variant.images[0].url)).toBe(true);
      if (item.stock === 0) {
        await expect(colourChoice).toContainText('Out of stock');
        await expect(page.getByText('Currently out of stock')).toBeVisible();
        await expect(page.getByRole('button', { name: 'Out of stock' })).toBeDisabled();
      } else {
        await expect(page.getByText(`${item.stock} available`, { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Add to cart' })).toBeEnabled();
      }
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    for (const colour of ['Red', 'Green']) {
      await page.getByRole('radio', { name: `${sizeName}: Small` }).click();
      await page.getByRole('radio', { name: `${colourName}: ${colour}` }).click();
      await page.getByRole('button', { name: 'Add to cart' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Added to your cart.' })).toBeVisible();
    }
    await page.getByRole('link', { name: 'View cart' }).click();
    for (const colour of ['Red', 'Green']) {
      const variant = product.variants.find(entry => matches(entry, { size: 'Small', colour }));
      const line = page.locator('article').filter({ hasText: `${colourName}: ${colour}` });
      await expect(line).toContainText(`${sizeName}: Small`);
      await expect(line).toContainText(`₹${(variant.pricePaise / 100).toFixed(2)} each`);
      await expect.poll(async () => (await line.locator('.cart-line-image img').getAttribute('src'))?.endsWith(variant.images[0].url)).toBe(true);
    }
    await expect(page.getByText('Estimated subtotal: ₹2798.00')).toBeVisible();
  });
}
