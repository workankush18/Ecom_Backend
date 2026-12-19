const { test, expect } = require('@playwright/test');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const path = require('node:path');
const dbName = `pahadora_browser_test_${randomBytes(8).toString('hex')}`;
const uri = `mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`;
const port = Number(process.env.E2E_API_PORT || 4000);
const adminUrl = process.env.E2E_ADMIN_URL || 'http://localhost:3001';
const vendorUrl = process.env.E2E_VENDOR_URL || 'http://localhost:3002';
const websiteUrl = process.env.E2E_WEBSITE_URL || 'http://localhost:3000';
const suffix = randomBytes(5).toString('hex');
const password = randomBytes(18).toString('base64url');
const adminEmail = `admin-${suffix}@example.test`;
const vendorEmail = `vendor-${suffix}@example.test`;
let backend;
test.beforeAll(async () => {
  await mongoose.connect(uri);
  const { UserSchema } = require('../dist/auth/models');
  const users = mongoose.model('User', UserSchema);
  const passwordHash = await bcrypt.hash(password, 12);
  const [,vendor] = await users.create([{email:adminEmail,passwordHash,role:'admin'},{email:vendorEmail,passwordHash,role:'vendor'}]);
  await mongoose.connection.collection('vendorapplications').insertOne({userId:vendor._id,businessName:'Sweater test maker',status:'APPROVED'});
  backend = spawn(process.execPath,['--require','./e2e/mock-s3.cjs','dist/main.js'],{env:{...process.env,NODE_ENV:'test',PORT:String(port),MONGODB_URI:uri,JWT_ACCESS_SECRET:randomBytes(48).toString('hex'),CORS_ALLOWED_ORIGINS:[websiteUrl,adminUrl,vendorUrl].join(','),PAYMENT_PROVIDER:'disabled',SHIPPING_PROVIDER:'disabled',OTP_PROVIDER:'mock',OTP_STATIC_CODE:'123456',AWS_REGION:'ap-south-1',AWS_S3_BUCKET:'isolated-test',AWS_ACCESS_KEY_ID:'test-key',AWS_SECRET_ACCESS_KEY:'test-secret'},stdio:'ignore'});
  let ready=false;
  for(let i=0;i<100;i++){try{if((await fetch(`http://127.0.0.1:${port}/api/v1/health`)).ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,200));}
  if(!ready || backend.exitCode!==null) throw new Error('Test backend did not start');
});
test.afterAll(async () => {
  if(backend && backend.exitCode===null){backend.kill('SIGTERM');await new Promise(resolve=>backend.once('exit',resolve));}
  if(mongoose.connection.name===dbName && /^pahadora_browser_test_[a-f0-9]{16}$/.test(dbName)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});
test('vendor creates, saves and publishes a six-combination sweater', async ({browser})=>{
  test.setTimeout(180000);
  const admin=await browser.newPage({viewport:{width:1440,height:900}});
  admin.on('dialog',dialog=>dialog.accept());
  await admin.goto(adminUrl);
  await admin.getByLabel('Email').fill(adminEmail);
  await admin.getByLabel('Password').fill(password);
  await admin.getByRole('button',{name:'Sign in'}).click();
  await expect(admin).toHaveURL(/\/dashboard$/);
  await admin.getByRole('link',{name:'Categories and variants'}).click();
  await admin.getByLabel('Name',{exact:true}).fill('Clothing');
  await admin.getByLabel('Slug',{exact:true}).fill('clothing');
  await admin.getByRole('button',{name:'Create category'}).click();
  await admin.getByRole('button',{name:'Add option for Clothing'}).click();
  await admin.getByLabel('Option 1 name for Clothing').fill('Size');
  await admin.getByLabel('Value 1 for option 1 in Clothing').fill('Small');
  await admin.getByRole('button',{name:'Add value to option 1 in Clothing'}).click();
  await admin.getByLabel('Value 2 for option 1 in Clothing').fill('Medium');
  await admin.getByRole('button',{name:'Add option for Clothing'}).click();
  await admin.getByLabel('Option 2 name for Clothing').fill('Colour');
  await admin.getByLabel('Value 1 for option 2 in Clothing').fill('Red');
  await admin.getByRole('button',{name:'Add value to option 2 in Clothing'}).click();
  await admin.getByLabel('Value 2 for option 2 in Clothing').fill('Green');
  await admin.getByRole('button',{name:'Add value to option 2 in Clothing'}).click();
  await admin.getByLabel('Value 3 for option 2 in Clothing').fill('Black');
  await admin.getByRole('button',{name:'Save options for Clothing'}).click();
  await expect(admin.getByText('Category options saved.')).toBeVisible();
  const vendor=await browser.newPage({viewport:{width:1440,height:900}});
  await vendor.goto(vendorUrl);
  await vendor.getByLabel('Email').fill(vendorEmail);
  await vendor.getByLabel('Password').fill(password);
  await vendor.getByRole('button',{name:'Sign in'}).click();
  await expect(vendor).toHaveURL(/\/dashboard$/);
  await vendor.locator('main').getByRole('link',{name:'Add product',exact:true}).click();
  await vendor.getByLabel('Product name').fill('Six variant browser sweater');
  await vendor.getByLabel('Description').fill('Illustrative isolated browser test sweater.');
  await vendor.getByLabel('Category').selectOption({label:'Clothing'});
  const productPhotos = vendor.locator('section').filter({has:vendor.getByRole('heading',{name:'Product photos'})});
  await productPhotos.getByLabel('These photos are illustrations').check();
  await vendor.getByLabel('Upload photos').setInputFiles(['red','green'].map(name=>path.resolve(__dirname,`../../website/assets/generated-sample-sweater/${name}.png`)));
  await expect(productPhotos.getByLabel('These photos are illustrations')).not.toBeChecked();
  await expect(productPhotos.getByText('Illustration',{exact:true})).toHaveCount(2);
  await expect(vendor.getByRole('button',{name:'Remove photo 2'})).toBeVisible();
  // Removing an earlier unsaved variant must not transfer the later upload's illustration setting.
  await vendor.getByRole('button',{name:'Add variant'}).click();
  await vendor.getByRole('button',{name:'Add variant'}).click();
  await vendor.getByRole('group',{name:'Variant 2'}).getByLabel('These photos are illustrations').check();
  await vendor.getByRole('button',{name:'Remove variant 1'}).click();
  await expect(vendor.getByRole('group',{name:'Variant 1'}).getByLabel('These photos are illustrations')).toBeChecked();
  await vendor.getByRole('button',{name:'Remove variant 1'}).click();
  const choices=[['Small','Red','1299','3',1],['Medium','Red','1399','2',1],['Small','Green','1499','1',2],['Medium','Green','1599','2',2],['Small','Black','1399','0',3],['Medium','Black','1499','2',3]];
  for(let i=0;i<choices.length;i++){
    await vendor.getByRole('button',{name:'Add variant'}).click();
    const row=vendor.getByRole('group',{name:`Variant ${i+1}`});
    const [size,colour,price,stock,photo]=choices[i];
    await row.getByRole('combobox',{name:'Size'}).selectOption(size);
    await row.getByRole('combobox',{name:'Colour'}).selectOption(colour);
    await row.getByLabel('Variant price in rupees').fill(price);
    await row.getByLabel('Variant stock').fill(stock);
    if(i===4) {
      await row.getByLabel('These photos are illustrations').check();
      await row.getByLabel('Upload photos for variant 5').setInputFiles(path.resolve(__dirname,'../../website/assets/generated-sample-sweater/black.png'));
      await expect(row.getByRole('checkbox',{name:'Photo 3'})).toBeChecked();
      await expect(row.getByLabel('These photos are illustrations')).not.toBeChecked();
    } else await row.getByRole('checkbox',{name:`Photo ${photo}`}).check();
  }
  const photos=await Promise.all([1,2,3].map(n=>vendor.getByAltText(`Product image ${n}`).getAttribute('src')));
  await vendor.getByRole('button',{name:'Save draft'}).click();
  await expect(vendor).toHaveURL(/\/products\?saved=draft$/);
  const draft=vendor.locator('tr').filter({hasText:'Six variant browser sweater'});
  await expect(draft).toContainText(/draft/i);
  await expect(draft.locator('img')).toHaveAttribute('src',photos[0]);
  await expect(draft).toContainText('Illustrative image');
  await draft.getByRole('link',{name:'Edit'}).click();
  for(let i=0;i<choices.length;i++){
    const row=vendor.getByRole('group',{name:`Variant ${i+1}`});
    const [size,colour,price,stock,photo]=choices[i];
    await expect(row.getByRole('combobox',{name:'Size'})).toHaveValue(size);
    await expect(row.getByRole('combobox',{name:'Colour'})).toHaveValue(colour);
    await expect(row.getByLabel('Variant price in rupees')).toHaveValue(`${price}.00`);
    await expect(row.getByLabel('Variant stock')).toHaveValue(stock);
    await expect(row.getByRole('checkbox',{name:`Photo ${photo}`})).toBeChecked();
  }
  await vendor.getByRole('button',{name:'Submit product for review'}).click();
  await expect(vendor).toHaveURL(/\/products\?submitted=1$/);
  await admin.getByRole('link',{name:'Product reviews',exact:true}).click();
  const review=admin.locator('tr').filter({hasText:'Six variant browser sweater'});
  await review.getByText('Review photos and variants').click();
  for(const [size,colour,,,photo] of choices){
    const label=`Photos for Size: ${size} · Colour: ${colour}`;
    await expect(review.locator(`[aria-label="${label}"] img`).first()).toHaveAttribute('src',photos[photo-1]);
  }
  await expect(review.getByText('Illustration',{exact:true}).first()).toBeVisible();
  await review.getByRole('button',{name:'Approve product'}).click();
  await expect(review).toHaveCount(0);
  await vendor.getByRole('button',{name:'Refresh',exact:true}).click();
  const published=vendor.locator('tr').filter({hasText:'Six variant browser sweater'});
  await expect(published).toContainText(/published/i);
  await expect(published.locator('img')).toHaveAttribute('src',photos[0]);
  const shop=await browser.newPage({viewport:{width:390,height:844}});
  await shop.goto(`${websiteUrl}/shop`);
  await shop.getByRole('link',{name:'Six variant browser sweater',exact:true}).click();
  for(const [size,colour,price,stock,photo] of choices){
    await shop.getByRole('radio',{name:`Size: ${size}`}).click();
    await shop.getByRole('radio',{name:`Colour: ${colour}`}).click();
    await expect(shop.getByRole('radio',{name:`Size: ${size}`})).toBeChecked();
    await expect(shop.locator('.detail-placeholder img')).toHaveAttribute('src',photos[photo-1]);
    await expect(shop.locator('.detail-placeholder')).toContainText('Illustrative image');
    await expect(shop.locator('.purchase .price')).toContainText(`₹${Number(price).toLocaleString('en-IN')}.00`);
    if(stock==='0') await expect(shop.getByRole('button',{name:'Out of stock'})).toBeDisabled();
    else await expect(shop.getByRole('button',{name:'Add to cart'})).toBeEnabled();
  }
  await shop.getByRole('button',{name:'Add to cart'}).click();
  await shop.getByRole('link',{name:'View cart'}).click();
  await expect(shop.getByText('Size: Medium · Colour: Black')).toBeVisible();
  await expect(shop.locator('article').filter({hasText:'Size: Medium · Colour: Black'}).locator('.cart-line-image img')).toHaveAttribute('src',photos[2]);
  await Promise.all([admin.close(),vendor.close(),shop.close()]);
});
