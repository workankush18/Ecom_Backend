const { randomBytes } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { getConnectionToken } = require('@nestjs/mongoose');
const request = require('supertest');

jest.setTimeout(30000);
const dbName = `pahadora_test_${randomBytes(8).toString('hex')}`;
const password = 'catalogue-test-password!';
let app;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = `mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`;
  process.env.JWT_ACCESS_SECRET = randomBytes(48).toString('hex');
  process.env.CORS_ALLOWED_ORIGINS = 'http://localhost:3000';
  process.env.OTP_PROVIDER = 'mock'; process.env.OTP_STATIC_CODE = '123456'; process.env.EMAIL_VERIFICATION_TEST_CODE = '654321';
  const { AppModule } = require('../dist/app.module');
  app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  await Promise.all(['User', 'Category'].map(name => app.get(getConnectionToken()).model(name).init()));
});

afterAll(async () => {
  if (!app) return;
  const connection = app.get(getConnectionToken());
  if (connection.name === dbName && /^pahadora_test_[a-f0-9]{16}$/.test(dbName)) await connection.dropDatabase();
  await app.close();
});

test('categories, illustrative images and drafts obey validation, review and vendor isolation', async () => {
  const api = request(app.getHttpServer());
  const adminEmail = `admin-${randomBytes(5).toString('hex')}@example.test`;
  await app.get(getConnectionToken()).model('User').create({ email: adminEmail, passwordHash: await require('bcryptjs').hash(password, 12), role: 'admin' });
  const admin = (await api.post('/api/v1/auth/login').send({ email: adminEmail, password }).expect(201)).body.accessToken;
  const adminAuth = `Bearer ${admin}`;
  const firstCategory = (await api.post('/api/v1/admin/categories').set('Authorization', adminAuth).send({ name: 'Candles', slug: 'candles' }).expect(201)).body;
  const secondCategory = (await api.post('/api/v1/admin/categories').set('Authorization', adminAuth).send({ name: 'Shawls', slug: 'shawls' }).expect(201)).body;

  const emailA = `maker-a-${randomBytes(5).toString('hex')}@example.test`;
  const emailB = `maker-b-${randomBytes(5).toString('hex')}@example.test`;
  const phoneA = '9876543210', phoneB = '9876543211', duplicatePhone = '9876543212';
  await api.post('/api/v1/vendor/request-phone-code').send({ phone: phoneA }).expect(201);
  await api.post('/api/v1/vendor/request-email-code').send({ email: emailA }).expect(201);
  await api.post('/api/v1/vendor/applications').send({ email: emailA, password, businessName: 'Test Candle Maker', phone: phoneA, code: '123456', emailCode: '654321' }).expect(201);
  await api.post('/api/v1/vendor/request-phone-code').send({ phone: duplicatePhone }).expect(201);
  await app.get(getConnectionToken()).model('VendorEmailChallenge').updateOne({ email: emailA }, { $set: { sentAt: new Date(0) } });
  await api.post('/api/v1/vendor/request-email-code').send({ email: emailA }).expect(201);
  await api.post('/api/v1/vendor/applications').send({ email: emailA.toUpperCase(), password, businessName: 'Duplicate Maker', phone: duplicatePhone, code: '123456', emailCode: '654321' }).expect(409);
  expect((await app.get(getConnectionToken()).model('VendorEmailChallenge').findOne({ email: emailA }).lean()).used).toBe(false);
  await api.post('/api/v1/vendor/request-phone-code').send({ phone: phoneB }).expect(201);
  await api.post('/api/v1/vendor/request-email-code').send({ email: emailB }).expect(201);
  await api.post('/api/v1/vendor/applications').send({ email: emailB, password, businessName: 'Test Wool Maker', phone: phoneB, code: '123456', emailCode: '654321' }).expect(201);
  const vendorA = `Bearer ${(await api.post('/api/v1/auth/login').send({ email: emailA, password }).expect(201)).body.accessToken}`;
  const vendorB = `Bearer ${(await api.post('/api/v1/auth/login').send({ email: emailB, password }).expect(201)).body.accessToken}`;
  const demoReference = '[marketplace-seed:abcdef123456:42]';
  const product = { name: 'Illustrative candle', description: `Fictional test product ${demoReference}`, pricePaise: 49900, stock: 5, categoryId: firstCategory.id, imageUrl: '/images/demo/candles.png' };
  await api.post('/api/v1/vendor/products').send(product).expect(401);
  await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send(product).expect(403);
  const applications = (await api.get('/api/v1/admin/vendor-applications').set('Authorization', adminAuth).expect(200)).body;
  const applicationA = applications.find(item => item.businessName === 'Test Candle Maker');
  const applicationB = applications.find(item => item.businessName === 'Test Wool Maker');
  await api.patch(`/api/v1/admin/vendor-applications/${applicationA.id}/approve`).set('Authorization', adminAuth).expect(200);

  const create = body => api.post('/api/v1/vendor/products').set('Authorization', vendorA).send(body);
  await create({ ...product, pricePaise: -1 }).expect(400);
  await create({ ...product, stock: -1 }).expect(400);
  await create({ ...product, categoryId: 'not-an-object-id' }).expect(400);
  await create({ ...product, categoryId: 'aaaaaaaaaaaaaaaaaaaaaaaa' }).expect(400);
  for (const imageUrl of ['https://example.test/photo.png', '/images/demo/../secret.png', '/images/demo/test.svg', 'javascript:alert(1)']) {
    await create({ ...product, imageUrl }).expect(400);
  }
  await create({ ...product, saveAsDraft: 'true' }).expect(400);

  const draft = (await create({ ...product, saveAsDraft: true }).expect(201)).body;
  expect(draft.status).toBe('DRAFT');
  await api.get(`/api/v1/products/${draft.slug}`).expect(404);
  expect((await api.get('/api/v1/admin/products').set('Authorization', adminAuth).expect(200)).body).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: draft.id })]));
  const own = (await api.get('/api/v1/vendor/products').set('Authorization', vendorA).expect(200)).body;
  expect(own).toEqual(expect.arrayContaining([expect.objectContaining({ id: draft.id, categoryId: firstCategory.id, imageUrl: product.imageUrl, status: 'DRAFT', description: 'Fictional test product', demoReference })]));
  const stored = await app.get(getConnectionToken()).model('Product').findById(draft.id).lean();
  expect(stored.description).toBe(product.description);
  expect(stored.demoReference).toBe(demoReference);
  // Existing seed rows created before demoReference was introduced retain only the marker.
  await app.get(getConnectionToken()).model('Product').updateOne({ _id: draft.id }, { $unset: { demoReference: 1 } });

  await api.patch(`/api/v1/admin/vendor-applications/${applicationB.id}/approve`).set('Authorization', adminAuth).expect(200);
  expect((await api.get('/api/v1/vendor/products').set('Authorization', vendorB).expect(200)).body).toEqual([]);
  const revisionFields = { name: product.name, description: 'Fictional test product', pricePaise: product.pricePaise, stock: product.stock };
  await api.patch(`/api/v1/vendor/products/${draft.id}`).set('Authorization', vendorB).send(revisionFields).expect(404);
  await api.patch(`/api/v1/vendor/products/${draft.id}`).set('Authorization', vendorA).send({ ...revisionFields, categoryId: 'aaaaaaaaaaaaaaaaaaaaaaaa' }).expect(400);
  await api.patch(`/api/v1/vendor/products/${draft.id}`).set('Authorization', vendorA).send({ ...revisionFields, imageUrl: '/images/demo/wool.png' }).expect(400);

  const revised = { ...revisionFields, name: 'Revised illustrative candle', saveAsDraft: false };
  await api.patch(`/api/v1/vendor/products/${draft.id}`).set('Authorization', vendorA).send(revised).expect(200);
  const afterDraftEdit = (await api.get('/api/v1/vendor/products').set('Authorization', vendorA).expect(200)).body.find(item => item.id === draft.id);
  expect(afterDraftEdit).toMatchObject({ description: 'Fictional test product', demoReference });
  const queue = (await api.get('/api/v1/admin/products').set('Authorization', adminAuth).expect(200)).body;
  expect(queue).toEqual(expect.arrayContaining([expect.objectContaining({ id: draft.id, name: revised.name, description: 'Fictional test product' })]));
  await api.patch(`/api/v1/admin/products/${draft.id}/approve`).set('Authorization', vendorB).expect(403);
  await api.patch(`/api/v1/admin/products/${draft.id}/approve`).set('Authorization', adminAuth).expect(200);
  const published = (await api.get(`/api/v1/products/${draft.slug}`).expect(200)).body;
  expect(published).toMatchObject({ name: revised.name, imageUrl: product.imageUrl, categoryId: firstCategory.id, pricePaise: 49900, stock: 5, description: 'Fictional test product' });
  expect(published).not.toHaveProperty('demoReference');
  const quote = (await api.post('/api/v1/cart/quote').send({ items: [{ slug: draft.slug, quantity: 1 }] }).expect(201)).body;
  expect(quote.lines[0].product.description).toBe('Fictional test product');
  await api.patch(`/api/v1/vendor/products/${draft.id}`).set('Authorization', vendorA).send({ ...revisionFields, saveAsDraft: true }).expect(404);

  // A legacy published row also keeps its reference when a clean revision is approved.
  await app.get(getConnectionToken()).model('Product').updateOne({ _id: draft.id }, { $unset: { demoReference: 1 }, $set: { description: product.description } });
  const changed = { ...revisionFields, description: 'Updated candle description' };
  await api.patch(`/api/v1/vendor/products/${draft.id}`).set('Authorization', vendorA).send(changed).expect(200);
  expect((await api.get(`/api/v1/products/${draft.slug}`).expect(200)).body.description).toBe('Fictional test product');
  expect((await api.get('/api/v1/admin/products').set('Authorization', adminAuth).expect(200)).body).toEqual(expect.arrayContaining([expect.objectContaining({ id: draft.id, description: changed.description, isRevision: true })]));
  await api.patch(`/api/v1/admin/products/${draft.id}/approve`).set('Authorization', adminAuth).expect(200);
  const afterApprovedEdit = (await api.get('/api/v1/vendor/products').set('Authorization', vendorA).expect(200)).body.find(item => item.id === draft.id);
  expect(afterApprovedEdit).toMatchObject({ description: changed.description, demoReference });
  expect((await api.get(`/api/v1/products/${draft.slug}`).expect(200)).body.description).toBe(changed.description);

  const another = (await create({ name: 'Illustrative shawl', description: 'Fictional test shawl', pricePaise: 189900, stock: 1, categoryId: secondCategory.id }).expect(201)).body;
  await api.patch(`/api/v1/admin/products/${another.id}/approve`).set('Authorization', adminAuth).expect(200);
  const unclassified = (await create({ name: 'Uncategorised item', description: 'Fictional test item', pricePaise: 10000, stock: 2 }).expect(201)).body;
  await api.patch(`/api/v1/admin/products/${unclassified.id}/approve`).set('Authorization', adminAuth).expect(200);
  expect((await api.get(`/api/v1/products?categoryId=${firstCategory.id}`).expect(200)).body.map(item => item.slug)).toEqual([draft.slug]);
  expect((await api.get(`/api/v1/products?categoryId=${secondCategory.id}`).expect(200)).body.map(item => item.slug)).toEqual([another.slug]);
  await api.get('/api/v1/products?categoryId=invalid').expect(400);
  expect((await api.get('/api/v1/products').expect(200)).body).toHaveLength(3);

  const pending = (await create({ ...revisionFields, name: 'Pending listing' }).expect(201)).body;
  const unsent = (await create({ ...revisionFields, name: 'Draft listing', saveAsDraft: true }).expect(201)).body;
  const rejected = (await create({ ...revisionFields, name: 'Rejected listing' }).expect(201)).body;
  await api.patch(`/api/v1/admin/products/${rejected.id}/reject`).set('Authorization', adminAuth).expect(200);
  await api.get('/api/v1/admin/products/all').expect(401);
  await api.get('/api/v1/admin/products/all').set('Authorization', vendorA).expect(403);
  const all = (await api.get('/api/v1/admin/products/all').set('Authorization', adminAuth).expect(200)).body;
  expect(all.limit).toBe(100);
  expect(all.truncated).toBe(false);
  expect(all.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: draft.id, status: 'PUBLISHED', published: true, categoryId: firstCategory.id, imageUrl: product.imageUrl, vendorName: 'Test Candle Maker' }),
    expect.objectContaining({ id: pending.id, status: 'PENDING_APPROVAL', published: false }),
    expect.objectContaining({ id: unsent.id, status: 'DRAFT', published: false }),
    expect.objectContaining({ id: rejected.id, status: 'REJECTED', published: false }),
  ]));
  expect(JSON.stringify(all)).not.toContain('demoReference');
  expect(JSON.stringify(all)).not.toContain('marketplace-seed:');
  const remainingReview = (await api.get('/api/v1/admin/products').set('Authorization', adminAuth).expect(200)).body;
  expect(remainingReview.map(item => item.id)).toEqual([pending.id]);

  // Legacy media-only listings still need a reviewable gallery. An explicit
  // empty gallery in a pending revision must continue to mean "remove photos".
  const legacyImageId = randomBytes(12).toString('hex');
  const productModel = app.get(getConnectionToken()).model('Product');
  await productModel.updateOne({ _id: pending.id }, { $unset: { images: 1 }, $set: { imageUrl: `/api/v1/media/${legacyImageId}`, imageIsIllustration: true } });
  const legacyReview = (await api.get('/api/v1/admin/products').set('Authorization', adminAuth).expect(200)).body.find(item => item.id === pending.id);
  expect(legacyReview.images).toEqual([{ id: legacyImageId, isIllustration: true }]);
  await productModel.updateOne({ _id: pending.id }, { $set: { status: 'PUBLISHED', published: true, pendingRevision: { id: randomBytes(12).toString('hex'), name: pending.name, description: 'Pending revision', pricePaise: 49900, images: [] } } });
  const emptyRevision = (await api.get('/api/v1/admin/products').set('Authorization', adminAuth).expect(200)).body.find(item => item.id === pending.id);
  expect(emptyRevision).toMatchObject({ isRevision: true, images: [] });

  // Populate only the isolated test database to verify the endpoint advertises its cap.
  const fixtures = Array.from({ length: 101 }, (_, index) => ({ slug: `cap-fixture-${index}`, name: `Fixture ${index}`, description: 'Isolated test fixture', pricePaise: 100, stock: 1, vendorName: 'Fixture vendor', status: 'DRAFT', published: false }));
  await app.get(getConnectionToken()).model('Product').insertMany(fixtures);
  const capped = (await api.get('/api/v1/admin/products/all').set('Authorization', adminAuth).expect(200)).body;
  expect(capped).toMatchObject({ limit: 100, truncated: true });
  expect(capped.items).toHaveLength(100);
  expect(capped.nextCursor).toMatch(/^[a-f0-9]{24}$/);
  const older = (await api.get(`/api/v1/admin/products/all?before=${capped.nextCursor}`).set('Authorization', adminAuth).expect(200)).body;
  expect(older.items.length).toBeGreaterThan(0);
  expect(older.items.some(item => capped.items.some(first => first.id === item.id))).toBe(false);
  await api.get('/api/v1/admin/products/all?before=invalid').set('Authorization', adminAuth).expect(400);
});
