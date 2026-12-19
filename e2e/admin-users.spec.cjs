const { test, expect } = require('@playwright/test');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

// A separate, disposable database ensures the browser tests exercise the real
// admin API without changing accounts in the developer's database.
const database = `pahadora_users_e2e_${randomBytes(8).toString('hex')}`;
const uri = `mongodb://127.0.0.1:27018/${database}?replicaSet=rs0&directConnection=true`;
const port = Number(process.env.E2E_API_PORT || 4000);
const adminUrl = process.env.E2E_ADMIN_URL || 'http://localhost:3001';
const vendorUrl = process.env.E2E_VENDOR_URL || 'http://localhost:3002';
const websiteUrl = process.env.E2E_WEBSITE_URL || 'http://localhost:3000';
const adminEmail = `admin-${randomBytes(5).toString('hex')}@example.test`;
const password = randomBytes(20).toString('base64url');
let backend;

test.beforeAll(async () => {
  await mongoose.connect(uri);
  const { UserSchema } = require('../dist/auth/models');
  const User = mongoose.model('UsersPageFixture', UserSchema, 'users');
  await User.create({ email: adminEmail, passwordHash: await bcrypt.hash(password, 12), role: 'admin' });
  await User.insertMany(Array.from({ length: 30 }, (_, index) => {
    const number = String(index + 1).padStart(2, '0');
    return { fullName: `Sample Customer ${number}`, email: `account${number}@example.test`, phone: `+91980000${number}00`, phoneVerified: true, role: 'customer', suspended: index === 29 };
  }));
  backend = spawn(process.execPath, ['--require', './e2e/mock-s3.cjs', 'dist/main.js'], {
    env: { ...process.env, NODE_ENV: 'test', PORT: String(port), MONGODB_URI: uri, JWT_ACCESS_SECRET: randomBytes(48).toString('hex'), CORS_ALLOWED_ORIGINS: [websiteUrl, adminUrl, vendorUrl].join(','), PAYMENT_PROVIDER: 'disabled', SHIPPING_PROVIDER: 'disabled', OTP_PROVIDER: 'mock', OTP_STATIC_CODE: '123456', EMAIL_VERIFICATION_TEST_CODE: '654321', AWS_REGION: 'ap-south-1', AWS_S3_BUCKET: 'isolated-test', AWS_ACCESS_KEY_ID: 'test-key', AWS_SECRET_ACCESS_KEY: 'test-secret' },
    stdio: 'ignore',
  });
  let ready = false;
  for (let index = 0; index < 100; index++) {
    if (backend.exitCode !== null) break;
    try { if ((await fetch(`http://127.0.0.1:${port}/api/v1/health`)).ok) { ready = true; break; } } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  if (!ready || backend.exitCode !== null) throw new Error('Isolated customer test backend could not start');
});

test.afterAll(async () => {
  if (backend && backend.exitCode === null) { backend.kill('SIGTERM'); await new Promise(resolve => backend.once('exit', resolve)); }
  if (mongoose.connection.name === database && /^pahadora_users_e2e_[a-f0-9]{16}$/.test(database)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('admin can search and paginate customers and recover from errors', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto(adminUrl);
  await page.getByLabel('Email').fill(adminEmail);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.getByRole('link', { name: 'Manage users', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Manage users' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next customers' })).toBeEnabled();
  await expect(page.getByText('Page 1 · Showing 25 customers.')).toBeVisible();
  const suspended = page.locator('tr').filter({ hasText: 'Sample Customer 30' });
  await expect(suspended).toContainText('Suspended');
  await expect(suspended.getByRole('button', { name: /Open customer account/ })).toBeDisabled();
  await page.getByRole('button', { name: 'Next customers' }).click();
  await expect(page.getByText('Page 2 · Showing 5 customers.')).toBeVisible();
  await expect(page.locator('tr').filter({ hasText: 'Sample Customer 01' })).toBeVisible();
  await page.getByRole('button', { name: 'Previous customers' }).click();
  await expect(page.getByText('Page 1 · Showing 25 customers.')).toBeVisible();

  // Customer 01 is on page two; finding them from page one verifies that the
  // backend, not only the currently displayed page, performs the search.
  await page.getByLabel('Search users').fill('account01@example.test');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('Page 1 · Showing 1 customers.')).toBeVisible();
  await expect(page.locator('tr').filter({ hasText: 'Sample Customer 01' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next customers' })).toBeDisabled();
  await page.getByLabel('Search users').fill('no such customer');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('No customers found')).toBeVisible();
  await page.getByLabel('Search users').fill('');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('Page 1 · Showing 25 customers.')).toBeVisible();

  let unauthorized = 0;
  const failAuth = route => { unauthorized++; return route.fulfill({ status: 401, headers: { 'access-control-allow-origin': adminUrl, 'content-type': 'application/json' }, body: '{"message":"Unauthorized"}' }); };
  await page.route('**/admin/users*', failAuth);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('p[role="alert"]')).toContainText('Your session has expired');
  expect(unauthorized).toBeGreaterThan(0);
  await page.unroute('**/admin/users*', failAuth);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('Page 1 · Showing 25 customers.')).toBeVisible();

  const failService = route => route.fulfill({ status: 503, headers: { 'access-control-allow-origin': adminUrl, 'content-type': 'application/json' }, body: '{"message":"Unavailable"}' });
  await page.route('**/admin/users*', failService);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('p[role="alert"]')).toContainText('Unable to load customers');
  await page.unroute('**/admin/users*', failService);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('Page 1 · Showing 25 customers.')).toBeVisible();
});
