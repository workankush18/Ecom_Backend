const { test, expect } = require('@playwright/test');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const dbName = `pahadora_browser_test_${randomBytes(8).toString('hex')}`;
const port = Number(process.env.E2E_API_PORT || 4000);
const adminUrl = process.env.E2E_ADMIN_URL || 'http://localhost:3001';
const vendorUrl = process.env.E2E_VENDOR_URL || 'http://localhost:3002';
const websiteUrl = process.env.E2E_WEBSITE_URL || 'http://localhost:3000';
const suffix = randomBytes(5).toString('hex');
const password = randomBytes(18).toString('base64url');
const emails = { admin:`admin-${suffix}@example.test`, vendorA:`vendor-a-${suffix}@example.test`, vendorB:`vendor-b-${suffix}@example.test`, customerA:`customer-a-${suffix}@example.test`, customerB:`customer-b-${suffix}@example.test` };
let backend;
test.beforeAll(async () => {
  await mongoose.connect(`mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`);
  const { UserSchema } = require('../dist/auth/models');
  const users = mongoose.model('User', UserSchema);
  const passwordHash = await bcrypt.hash(password, 12);
  const [, vendorA, vendorB] = await users.create([
    {email:emails.admin,passwordHash,role:'admin'},
    {email:emails.vendorA,passwordHash,role:'vendor'},
    {email:emails.vendorB,passwordHash,role:'vendor'},
    {email:emails.customerA,passwordHash,role:'customer',fullName:'First Test Customer'},
    {email:emails.customerB,passwordHash,role:'customer',fullName:'Second Test Customer'},
  ]);
  await mongoose.connection.collection('vendorapplications').insertMany([{userId:vendorA._id,businessName:'First Test Vendor',status:'APPROVED'},{userId:vendorB._id,businessName:'Second Test Vendor',status:'APPROVED'}]);
  backend = spawn(process.execPath, ['--require','./e2e/mock-s3.cjs','dist/main.js'], {env:{...process.env,NODE_ENV:'test',PORT:String(port),MONGODB_URI:`mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`,JWT_ACCESS_SECRET:randomBytes(48).toString('hex'),CORS_ALLOWED_ORIGINS:[websiteUrl,adminUrl,vendorUrl].join(','),PAYMENT_PROVIDER:'disabled',SHIPPING_PROVIDER:'disabled',OTP_PROVIDER:'mock',OTP_STATIC_CODE:'123456',EMAIL_VERIFICATION_TEST_CODE:'654321',AWS_REGION:'ap-south-1',AWS_S3_BUCKET:'isolated-test',AWS_ACCESS_KEY_ID:'test-key',AWS_SECRET_ACCESS_KEY:'test-secret'},stdio:'ignore'});
  let ready=false;
  for(let i=0;i<100;i++){try{if((await fetch(`http://127.0.0.1:${port}/api/v1/health`)).ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,200));}
  if(!ready || backend.exitCode!==null) throw new Error('Test backend did not start');
});
test.afterAll(async () => {
  if(backend && backend.exitCode===null){backend.kill('SIGTERM');await new Promise(resolve=>backend.once('exit',resolve));}
  if(mongoose.connection.name===dbName && /^pahadora_browser_test_[a-f0-9]{16}$/.test(dbName)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
test('administrator can open vendor and customer accounts in isolated tabs', async ({browser}) => {
  test.setTimeout(120000);
  const context=await browser.newContext();
  const admin=await context.newPage();
  await admin.goto(adminUrl);
  await admin.getByLabel('Email').fill(emails.admin);
  await admin.getByLabel('Password').fill(password);
  await admin.getByRole('button',{name:'Sign in'}).click();
  await expect(admin).toHaveURL(/\/dashboard$/);
  const normalVendor=await context.newPage();
  await normalVendor.goto(vendorUrl);
  await normalVendor.getByLabel('Email').fill(emails.vendorB);
  await normalVendor.getByLabel('Password').fill(password);
  await normalVendor.getByRole('button',{name:'Sign in'}).click();
  await expect(normalVendor.getByRole('heading',{name:'Welcome, Second Test Vendor.'})).toBeVisible();
  const normalCustomer=await context.newPage();
  await normalCustomer.goto(`${websiteUrl}/account`);
  await normalCustomer.getByRole('button',{name:'Sign in with an existing email account'}).click();
  await normalCustomer.getByLabel('Email').fill(emails.customerB);
  await normalCustomer.getByLabel('Password').fill(password);
  await normalCustomer.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(normalCustomer.getByText(`Signed in · ${emails.customerB}.`)).toBeVisible();
  await admin.getByRole('link',{name:'Manage vendors',exact:true}).click();
  const [firstVendor]=await Promise.all([admin.waitForEvent('popup'),admin.getByRole('button',{name:'Open vendor account for First Test Vendor'}).click()]);
  await expect(firstVendor).toHaveURL(/\/dashboard$/, {timeout:30000});
  await expect(firstVendor.getByRole('heading',{name:'Welcome, First Test Vendor.'})).toBeVisible();
  await expect(firstVendor.getByText(/Administrator access:/)).toBeVisible();
  expect(firstVendor.url()).not.toContain('ticket');
  await normalVendor.reload();
  await expect(normalVendor.getByRole('heading',{name:'Welcome, Second Test Vendor.'})).toBeVisible();
  const [secondVendor]=await Promise.all([admin.waitForEvent('popup'),admin.getByRole('button',{name:'Open vendor account for Second Test Vendor'}).click()]);
  await expect(secondVendor).toHaveURL(/\/dashboard$/, {timeout:30000});
  await expect(secondVendor.getByRole('heading',{name:'Welcome, Second Test Vendor.'})).toBeVisible();
  await firstVendor.reload();
  await expect(firstVendor.getByRole('heading',{name:'Welcome, First Test Vendor.'})).toBeVisible();
  await admin.getByRole('link',{name:'Manage users',exact:true}).click();
  await expect(admin.getByRole('heading',{name:'Manage users'})).toBeVisible();
  const [customer]=await Promise.all([admin.waitForEvent('popup'),admin.getByRole('button',{name:'Open customer account for First Test Customer'}).click()]);
  await expect(customer).toHaveURL(/\/account$/, {timeout:30000});
  await expect(customer.getByText(`Signed in · ${emails.customerA}.`)).toBeVisible();
  await expect(customer.getByText(/Administrator access:/)).toBeVisible();
  expect(customer.url()).not.toContain('ticket');
  await normalCustomer.reload();
  await expect(normalCustomer.getByText(`Signed in · ${emails.customerB}.`)).toBeVisible();
  await admin.getByRole('button',{name:'Sign out'}).click();
  await firstVendor.reload();
  await expect(firstVendor).toHaveURL(new RegExp(`${vendorUrl.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}/?$`));
  await customer.reload();
  await expect(customer.getByText(`Signed in · ${emails.customerA}.`)).toHaveCount(0);
  await context.close();
});
