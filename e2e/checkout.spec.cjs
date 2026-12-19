// Checkout tests run against a disposable replica-set database and a test-only
// gateway network stub. They never use the developer's catalogue or credentials.
const { test, expect } = require('@playwright/test');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const dbName = `pahadora_browser_test_${randomBytes(8).toString('hex')}`;
const uri = `mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`;
const port = Number(process.env.E2E_API_PORT || 4000);
const websiteUrl = process.env.E2E_WEBSITE_URL || 'http://localhost:3000';
const adminUrl = process.env.E2E_ADMIN_URL || 'http://localhost:3001';
const vendorUrl = process.env.E2E_VENDOR_URL || 'http://localhost:3002';
const variantId = randomBytes(12).toString('hex');
const slug = 'checkout-isolated-sweater';
const vendorA = new mongoose.Types.ObjectId();
const vendorB = new mongoose.Types.ObjectId();
const password = randomBytes(18).toString('base64url');
const users = {
  admin: `admin-${randomBytes(6).toString('hex')}@example.test`,
  vendorA: `vendor-a-${randomBytes(6).toString('hex')}@example.test`,
  vendorB: `vendor-b-${randomBytes(6).toString('hex')}@example.test`,
  customer: `customer-${randomBytes(6).toString('hex')}@example.test`,
};
let backend;

test.beforeAll(async () => {
  await mongoose.connect(uri);
  const passwordHash = await bcrypt.hash(password, 12);
  await mongoose.connection.collection('users').insertMany([
    { email: users.admin, passwordHash, role: 'admin' },
    { _id: vendorA, email: users.vendorA, passwordHash, role: 'vendor' },
    { _id: vendorB, email: users.vendorB, passwordHash, role: 'vendor' },
    { email: users.customer, passwordHash, role: 'customer' },
  ]);
  await mongoose.connection.collection('products').insertMany([{
    slug, name: 'Checkout test sweater', description: 'Isolated checkout test product',
    pricePaise: 123450, vendorName: 'Checkout test maker', vendorId: vendorA,
    stock: 4, status: 'PUBLISHED', published: true,
    variants: [{ id: variantId, options: [{ name: 'Colour', value: 'Red' }], pricePaise: 123450, stock: 4 }],
  }, {
    slug: 'checkout-other-maker', name: 'Checkout second maker product', description: 'Isolated second vendor product',
    pricePaise: 10000, vendorName: 'Second checkout test maker', vendorId: vendorB,
    stock: 4, status: 'PUBLISHED', published: true,
  }]);
  backend = spawn(process.execPath, ['--require', './e2e/mock-s3.cjs', '--require', './e2e/mock-razorpay.cjs', 'dist/main.js'], {
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), MONGODB_URI: uri,
      JWT_ACCESS_SECRET: randomBytes(48).toString('hex'), CORS_ALLOWED_ORIGINS: [websiteUrl, adminUrl, vendorUrl].join(','),
      PAYMENT_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_browserkey', RAZORPAY_KEY_SECRET: 'browser-test-secret-never-used-outside-tests',
      RAZORPAY_WEBHOOK_SECRET: 'browser-test-webhook-secret', CHECKOUT_DELIVERY_FEE_PAISE: '0', CHECKOUT_TAX_MODE: 'included', CHECKOUT_COD_ENABLED: 'true',
      SHIPPING_PROVIDER: 'disabled', OTP_PROVIDER: 'mock', OTP_STATIC_CODE: '123456',
      AWS_REGION: 'ap-south-1', AWS_S3_BUCKET: 'isolated-test', AWS_ACCESS_KEY_ID: 'test-key', AWS_SECRET_ACCESS_KEY: 'test-secret' },
    stdio: 'ignore',
  });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/v1/health`)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (!ready || backend.exitCode !== null) throw new Error('Isolated test backend did not start');
});

test.afterAll(async () => {
  if (backend && backend.exitCode === null) { backend.kill('SIGTERM'); await new Promise(resolve => backend.once('exit', resolve)); }
  if (mongoose.connection.name === dbName && /^pahadora_browser_test_[a-f0-9]{16}$/.test(dbName)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function cartWithProduct(page) {
  await page.goto(`${websiteUrl}/cart`);
  await page.evaluate(item => localStorage.setItem('pahadora-cart-v1', JSON.stringify([item])), { slug, variantId, quantity: 1 });
  await page.reload();
  await expect(page.getByText('Estimated subtotal: ₹1234.50')).toBeVisible();
}

async function fillDelivery(page) {
  await page.getByLabel('Full name').fill('Test Customer');
  await page.getByLabel('Mobile number').fill('9876543210');
  await page.getByLabel('Address line 1').fill('1 Test Street');
  await page.getByLabel('City').fill('Shimla');
  await page.getByLabel('State').fill('Himachal Pradesh');
  await page.getByLabel('PIN code').fill('171001');
  await page.getByLabel('I have reviewed the total and delivery details.').check();
}

test('COD handles a lost response idempotently and removes cart items only after confirmation', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await cartWithProduct(page);
  await page.evaluate(() => {const items=JSON.parse(localStorage.getItem('pahadora-cart-v1'));items.push({slug:'checkout-other-maker',quantity:1});localStorage.setItem('pahadora-cart-v1',JSON.stringify(items));});
  await page.reload();
  await expect(page.getByText('Estimated subtotal: ₹1334.50')).toBeVisible();
  await fillDelivery(page);
  await expect(page.getByLabel('Cash on delivery')).toBeChecked();
  let droppedResponse = false;
  await page.route('**/checkout/orders', async route => {
    if (!droppedResponse && route.request().method() === 'POST') {
      droppedResponse = true;
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      await route.abort('failed');
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Place order' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pahadora-cart-v1')))).toHaveLength(2);
  await page.getByRole('button', { name: 'Check order status' }).click();
  await expect(page.getByRole('heading', { name: 'Thank you for your order' })).toBeVisible();
  await expect(page.getByText(/Pay on delivery/)).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pahadora-cart-v1')))).toEqual([]);
  const product = await mongoose.connection.collection('products').findOne({ slug });
  expect(product.variants[0].stock).toBe(3);
  await page.close();
});

test('online checkout handles dismissal and verifies a captured payment against the server', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // The widget is simulated. Real server-side signature verification and the
  // gateway fetch adapter still run; this does not prove real UPI/card operation.
  await page.route('https://checkout.razorpay.com/v1/checkout.js', route => route.fulfill({
    status: 200, contentType: 'application/javascript', body: `
      let opened = 0;
      window.Razorpay = class {
        constructor(options) { this.options = options; }
        on() {}
        async open() {
          if (++opened === 1) { this.options.modal.ondismiss(); return; }
          const id = 'pay_browsersuccess';
          const encoder = new TextEncoder();
          const key = await crypto.subtle.importKey('raw', encoder.encode('browser-test-secret-never-used-outside-tests'), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
          const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode(this.options.order_id + '|' + id));
          const signature = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
          this.options.handler({ razorpay_order_id: this.options.order_id, razorpay_payment_id: id, razorpay_signature: signature });
        }
      };`,
  }));
  await cartWithProduct(page);
  await fillDelivery(page);
  await page.getByLabel('Pay online with Razorpay').check();
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  await expect(page.getByText(/Payment window closed/)).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pahadora-cart-v1')))).toHaveLength(1);
  await page.getByRole('button', { name: 'Retry payment' }).click();
  await expect(page.getByRole('heading', { name: 'Thank you for your order' })).toBeVisible();
  await expect(page.getByText(/Payment confirmed/)).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pahadora-cart-v1')))).toEqual([]);
  const product = await mongoose.connection.collection('products').findOne({ slug });
  expect(product.variants[0].stock).toBe(2);
  await page.close();
});

test('unavailable online payments and insufficient stock cannot be submitted', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route('**/checkout/config', async route => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, razorpayEnabled: false } });
  });
  await page.goto(`${websiteUrl}/cart`);
  await page.evaluate(item => localStorage.setItem('pahadora-cart-v1', JSON.stringify([item])), { slug, variantId, quantity: 10 });
  await page.reload();
  await expect(page.getByText('Quantity exceeds current stock.')).toBeVisible();
  await expect(page.getByLabel('Pay online with Razorpay')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Place order' })).toBeDisabled();
  await expect(page.getByText(/Resolve unavailable cart items/)).toBeVisible();
  await page.close();
});

test('order views enforce authentication, role restrictions and vendor isolation', async ({ request }) => {
  const api = `http://127.0.0.1:${port}/api/v1`;
  async function login(email) {
    const response = await request.post(`${api}/auth/login`, { data: { email, password } });
    expect(response.ok()).toBeTruthy();
    return (await response.json()).accessToken;
  }
  const [admin, a, b, customer] = await Promise.all(Object.values(users).map(login));
  const list = (path, token) => request.get(`${api}/${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  expect((await list('admin/orders')).status()).toBe(401);
  expect((await list('vendor/orders')).status()).toBe(401);
  expect((await list('admin/orders', a)).status()).toBe(403);
  expect((await list('admin/orders', customer)).status()).toBe(403);
  expect((await list('vendor/orders', customer)).status()).toBe(403);
  const adminOrders = await (await list('admin/orders', admin)).json();
  const aOrders = await (await list('vendor/orders', a)).json();
  const bOrders = await (await list('vendor/orders', b)).json();
  expect(JSON.stringify(adminOrders.orders)).toContain('Checkout test sweater');
  expect(JSON.stringify(adminOrders.orders)).toContain('Checkout second maker product');
  expect(JSON.stringify(aOrders.orders)).toContain('Checkout test sweater');
  expect(JSON.stringify(aOrders.orders)).not.toContain('Checkout second maker product');
  expect(JSON.stringify(bOrders.orders)).toContain('Checkout second maker product');
  expect(JSON.stringify(bOrders.orders)).not.toContain('Checkout test sweater');
  for (const order of [...aOrders.orders, ...bOrders.orders]) {
    expect(order.totalPaise).toBeUndefined();
    expect(order.gatewayPaymentId).toBeUndefined();
    expect(order.gatewayOrderId).toBeUndefined();
  }
});
