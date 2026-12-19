const { randomBytes } = require('node:crypto');
const { Readable: mockReadable } = require('node:stream');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { getConnectionToken } = require('@nestjs/mongoose');
const { hash } = require('bcryptjs');
const request = require('supertest');
const mockObjects = new Map();
jest.mock('@aws-sdk/client-s3', () => {
  const real = jest.requireActual('@aws-sdk/client-s3');
  return { ...real, S3Client: class { async send(command) {
    if (command instanceof real.PutObjectCommand) { mockObjects.set(command.input.Key, command.input.Body); return {}; }
    if (command instanceof real.DeleteObjectCommand) { mockObjects.delete(command.input.Key); return {}; }
    if (command instanceof real.GetObjectCommand) return { Body: mockReadable.from(mockObjects.get(command.input.Key)) };
    throw new Error('Unexpected S3 command');
  } } };
});
jest.setTimeout(30000);
const dbName = `pahadora_test_${randomBytes(8).toString('hex')}`;
const password = 'test-password-long';
const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
let app, api, admin, vendorA, vendorB, categoryId;
beforeAll(async () => {
  Object.assign(process.env, { NODE_ENV: 'test', MONGODB_URI: `mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`, JWT_ACCESS_SECRET: randomBytes(48).toString('hex'), CORS_ALLOWED_ORIGINS: 'http://localhost:3000', AWS_REGION: 'ap-south-1', AWS_S3_BUCKET: 'test-bucket', AWS_ACCESS_KEY_ID: 'test-key', AWS_SECRET_ACCESS_KEY: 'test-secret' });
  const { AppModule } = require('../dist/app.module'); app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('api/v1'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })); await app.init();
  const db = app.get(getConnectionToken()), users = db.model('User'), applications = db.model('VendorApplication');
  for (const [email, role] of [['admin@example.test', 'admin'], ['a@example.test', 'vendor'], ['b@example.test', 'vendor'], ['pending@example.test', 'vendor']]) {
    const user = await users.create({ email, passwordHash: await hash(password, 4), role });
    if (role === 'vendor') await applications.create({ userId: user._id, businessName: email, status: email.startsWith('pending') ? 'SUBMITTED' : 'APPROVED' });
  }
  api = request(app.getHttpServer());
  const login = async email => `Bearer ${(await api.post('/api/v1/auth/login').send({ email, password }).expect(201)).body.accessToken}`;
  admin = await login('admin@example.test'); vendorA = await login('a@example.test'); vendorB = await login('b@example.test');
  const pending = await login('pending@example.test');
  await api.post('/api/v1/vendor/media').attach('files', png, { filename: 'x.png', contentType: 'image/png' }).expect(401);
  await api.post('/api/v1/vendor/media').set('Authorization', pending).attach('files', png, { filename: 'x.png', contentType: 'image/png' }).expect(403);
  categoryId = (await api.post('/api/v1/admin/categories').set('Authorization', admin).send({ name: 'Clothing', slug: 'clothing' }).expect(201)).body.id;
  const variantOptions = [{ name: 'Size', values: ['Small', 'Medium', 'Large'] }, { name: 'Colour', values: ['Red', 'Blue'] }];
  await api.patch(`/api/v1/admin/categories/${categoryId}/variant-options`).set('Authorization', vendorA).send({ variantOptions }).expect(403);
  await api.patch(`/api/v1/admin/categories/${categoryId}/variant-options`).set('Authorization', admin).send({ variantOptions }).expect(200);
});
afterAll(async () => { if (!app) return; const db = app.get(getConnectionToken()); if (db.name === dbName && /^pahadora_test_[a-f0-9]{16}$/.test(dbName)) await db.dropDatabase(); await app.close(); });
test('category option parents and children persist and govern new product variants without rewriting existing products', async () => {
  const category = (await api.post('/api/v1/admin/categories').set('Authorization', admin).send({ name: 'Option editing', slug: 'option-editing' }).expect(201)).body;
  const path = `/api/v1/admin/categories/${category.id}/variant-options`;
  const save = variantOptions => api.patch(path).set('Authorization', admin).send({ variantOptions });
  await api.patch(path).send({ variantOptions: [] }).expect(401);
  await api.patch(path).set('Authorization', vendorA).send({ variantOptions: [] }).expect(403);
  const saved = (await save([{ name: ' Size ', values: [' Small ', ' Medium ', 'Large'] }, { name: ' Colour ', values: ['Red', 'Blue'] }]).expect(200)).body;
  expect(saved.variantOptions).toEqual([{ name: 'Size', values: ['Small', 'Medium', 'Large'] }, { name: 'Colour', values: ['Red', 'Blue'] }]);
  const readOptions = async () => (await api.get('/api/v1/categories').expect(200)).body.find(item => item.id === category.id).variantOptions;
  expect(await readOptions()).toEqual(saved.variantOptions);
  for (const invalid of [
    [{ name: 'Size', values: [] }],
    [{ name: 'Size', values: ['Small', ' small '] }],
    [{ name: 'Size', values: ['  '] }],
    [{ name: 'Size', values: ['Small'] }, { name: ' size ', values: ['Large'] }],
  ]) await save(invalid).expect(400);
  expect(await readOptions()).toEqual(saved.variantOptions);

  const product = { name: 'Option test product', description: 'Option editing test', categoryId: category.id, pricePaise: 500, stock: 0, variants: [{ options: [{ name: 'Size', value: 'Small' }, { name: 'Colour', value: 'Red' }], pricePaise: 500, stock: 2 }] };
  const created = (await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send(product).expect(201)).body;
  await api.patch(`/api/v1/admin/products/${created.id}/approve`).set('Authorization', admin).expect(200);
  const before = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  const changedOptions = [{ name: 'Size', values: ['Medium', 'Large', 'Extra large'] }, { name: 'Colour', values: ['Red', 'Blue', 'Green'] }];
  await save(changedOptions).expect(200);
  expect(await readOptions()).toEqual(changedOptions);
  const after = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  expect(after.variants).toEqual(before.variants);
  expect((await api.post('/api/v1/cart/quote').send({ items: [{ slug: created.slug, variantId: before.variants[0].id, quantity: 1 }] }).expect(201)).body.subtotalPaise).toBe(500);
  // An old combination remains editable even if an administrator has removed one of its values.
  await api.patch(`/api/v1/admin/products/${created.id}/options`).set('Authorization', admin).send({ categoryId: category.id, pricePaise: 500, stock: 0, variants: before.variants.map(variant => ({ ...variant, pricePaise: 600, stock: 3 })) }).expect(200);
  const retained = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body.variants;
  expect(retained[0]).toMatchObject({ id: before.variants[0].id, options: before.variants[0].options, pricePaise: 600, stock: 3 });
  expect((await api.post('/api/v1/cart/quote').send({ items: [{ slug: created.slug, variantId: retained[0].id, quantity: 2 }] }).expect(201)).body.subtotalPaise).toBe(1200);
  await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send({ ...product, name: 'Stale option' }).expect(400);
  await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send({ ...product, name: 'New option', variants: [{ ...product.variants[0], options: [{ name: 'Size', value: 'Extra large' }, { name: 'Colour', value: 'Green' }] }] }).expect(201);
  await save([]).expect(200);
  expect(await readOptions()).toEqual([]);
  expect((await api.get(`/api/v1/products/${created.slug}`).expect(200)).body.variants).toEqual(retained);
});
test('vendor images and variants are isolated, reviewed, quoted and remain compatible with existing products', async () => {
  const uploaded = (await api.post('/api/v1/vendor/media').set('Authorization', vendorA).attach('files', png, { filename: 'one.png', contentType: 'image/png' }).attach('files', png, { filename: 'two.png', contentType: 'image/png' }).expect(201)).body;
  const imageIds = uploaded.map(image => image.id);
  const variant = (size, colour, pricePaise, stock) => ({ options: [{ name: 'Size', value: size }, { name: 'Colour', value: colour }], pricePaise, stock });
  const body = { name: 'Sweater', description: 'Test sweater', categoryId, pricePaise: 100, stock: 1, imageIds, variants: [variant('Small', 'Red', 10000, 2), variant('Large', 'Blue', 20000, 4)] };
  await api.post('/api/v1/vendor/products').set('Authorization', vendorB).send(body).expect(400);
  await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send({ ...body, imageIds: null }).expect(400);
  await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send({ ...body, variants: [body.variants[0], body.variants[0]] }).expect(400);
  await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send({ ...body, variants: [{ ...body.variants[0], options: [{ name: 'Weight', value: '1 kg' }] }] }).expect(400);
  await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send({ ...body, variants: [variant('Extra Large', 'Red', 10000, 2)] }).expect(400);
  const created = (await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send(body).expect(201)).body;
  await api.get(`/api/v1/products/${created.slug}`).expect(404);
  const review = (await api.get('/api/v1/admin/products').set('Authorization', admin).expect(200)).body.find(p => p.id === created.id);
  expect(review.images).toHaveLength(2); expect(review.variants).toHaveLength(2);
  await api.patch(`/api/v1/admin/products/${created.id}/approve`).set('Authorization', admin).expect(200);
  let published = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  expect(published.images).toHaveLength(2); expect(published.pricePaise).toBe(10000); expect(published.stock).toBe(6);
  const [small, large] = published.variants;
  const items = [{ slug: created.slug, variantId: small.id, quantity: 2 }, { slug: created.slug, variantId: large.id, quantity: 1 }];
  expect((await api.post('/api/v1/cart/quote').send({ items }).expect(201)).body.subtotalPaise).toBe(40000);
  expect((await api.post('/api/v1/cart/quote').send({ items: [{ ...items[0], quantity: 3 }] }).expect(201)).body.lines[0].status).toBe('INSUFFICIENT_STOCK');
  expect((await api.post('/api/v1/cart/quote').send({ items: [{ slug: created.slug, quantity: 1 }] }).expect(201)).body.lines[0].status).toBe('UNAVAILABLE');
  await api.post('/api/v1/cart/quote').send({ items: [items[0], items[0]] }).expect(400);
  const changes = { ...body, variants: [{ ...body.variants[0], id: small.id, pricePaise: 12000, stock: 1 }, { ...body.variants[1], id: large.id }] };
  await api.patch(`/api/v1/vendor/products/${created.id}`).set('Authorization', vendorB).send(changes).expect(404);
  await api.patch(`/api/v1/vendor/products/${created.id}`).set('Authorization', vendorA).send(changes).expect(200);
  published = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  expect(published.variants[0].pricePaise).toBe(10000);
  await api.patch(`/api/v1/admin/products/${created.id}/approve`).set('Authorization', admin).expect(200);
  published = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  expect(published.variants[0]).toMatchObject({ id: small.id, pricePaise: 12000, stock: 1 });
  expect((await api.post('/api/v1/cart/quote').send({ items }).expect(201)).body.lines[0].status).toBe('INSUFFICIENT_STOCK');
  const legacy = (await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send({ name: 'Ghee', description: 'Existing style product', pricePaise: 30000, stock: 3 }).expect(201)).body;
  await api.patch(`/api/v1/admin/products/${legacy.id}/approve`).set('Authorization', admin).expect(200);
  expect((await api.post('/api/v1/cart/quote').send({ items: [{ slug: legacy.slug, quantity: 2 }] }).expect(201)).body.subtotalPaise).toBe(60000);
  const gheeCategory = (await api.post('/api/v1/admin/categories').set('Authorization', admin).send({ name: 'Ghee', slug: 'ghee' }).expect(201)).body.id;
  await api.patch(`/api/v1/admin/categories/${gheeCategory}/variant-options`).set('Authorization', admin).send({ variantOptions: [{ name: 'Weight', values: ['500 g', '1 kg'] }] }).expect(200);
  const revised = { name: 'Ghee', description: 'Existing style product', pricePaise: 30000, stock: 3, categoryId: gheeCategory, imageIds, variants: [{ options: [{ name: 'Weight', value: '500 g' }], pricePaise: 30000, stock: 2 }, { options: [{ name: 'Weight', value: '1 kg' }], pricePaise: 55000, stock: 1 }] };
  await api.patch(`/api/v1/vendor/products/${legacy.id}`).set('Authorization', vendorA).send(revised).expect(200);
  await api.patch(`/api/v1/admin/products/${legacy.id}/options`).set('Authorization', admin).send({ pricePaise: 30000, stock: 3, variants: [] }).expect(409);
  expect((await api.get(`/api/v1/products/${legacy.slug}`).expect(200)).body.variants).toEqual([]);
  await api.patch(`/api/v1/admin/products/${legacy.id}/media`).set('Authorization', admin).send({ mediaId: imageIds[0] }).expect(409);
  await api.patch(`/api/v1/admin/products/${legacy.id}/reject`).set('Authorization', admin).expect(200);
  expect((await api.get(`/api/v1/products/${legacy.slug}`).expect(200)).body.variants).toEqual([]);
  await api.patch(`/api/v1/vendor/products/${legacy.id}`).set('Authorization', vendorA).send(revised).expect(200);
  await api.patch(`/api/v1/admin/products/${legacy.id}/approve`).set('Authorization', admin).expect(200);
  const updatedLegacy = (await api.get(`/api/v1/products/${legacy.slug}`).expect(200)).body;
  expect(updatedLegacy.variants.map(item => item.options[0].value)).toEqual(['500 g', '1 kg']);
  expect(updatedLegacy.images).toHaveLength(2);
  expect((await api.post('/api/v1/cart/quote').send({ items: [{ slug: legacy.slug, quantity: 1 }] }).expect(201)).body.lines[0].status).toBe('UNAVAILABLE');
  const adminChanges = { categoryId: gheeCategory, variants: updatedLegacy.variants.map(item => ({ ...item, pricePaise: item.pricePaise + 100 })), pricePaise: 30000, stock: 0, imageIds: [imageIds[1]] };
  await api.patch(`/api/v1/admin/products/${legacy.id}/options`).set('Authorization', vendorB).send(adminChanges).expect(403);
  await api.patch(`/api/v1/admin/products/${legacy.id}/options`).set('Authorization', admin).send(adminChanges).expect(200);
  const adminUpdated = (await api.get(`/api/v1/products/${legacy.slug}`).expect(200)).body;
  expect(adminUpdated.images).toHaveLength(1);
  expect(adminUpdated.variants[0]).toMatchObject({ id: updatedLegacy.variants[0].id, pricePaise: 30100 });
  expect(await app.get(getConnectionToken()).model('ProductReviewAudit').countDocuments({ productId: legacy.id, decision: 'ADMIN_OPTIONS_UPDATED' })).toBe(1);
  await api.patch(`/api/v1/admin/categories/${gheeCategory}/variant-options`).set('Authorization', admin).send({ variantOptions: [{ name: 'Weight', values: ['500 g', '1 kg', '2 kg'] }] }).expect(200);
  const changedWeight = adminUpdated.variants.map((item, index) => index === 0 ? { ...item, options: [{ name: 'Weight', value: '2 kg' }] } : item);
  await api.patch(`/api/v1/admin/products/${legacy.id}/options`).set('Authorization', admin).send({ categoryId: gheeCategory, variants: changedWeight, pricePaise: 30000, stock: 0 }).expect(200);
  const afterChange = (await api.get(`/api/v1/products/${legacy.slug}`).expect(200)).body;
  expect(afterChange.variants[0].id).not.toBe(updatedLegacy.variants[0].id);
  expect((await api.post('/api/v1/cart/quote').send({ items: [{ slug: legacy.slug, variantId: updatedLegacy.variants[0].id, quantity: 1 }] }).expect(201)).body.lines[0].status).toBe('UNAVAILABLE');
});

test('existing variants and galleries remain consistent when options and photos change', async () => {
  const id = (await api.post('/api/v1/admin/categories').set('Authorization', admin).send({ name: 'Test preserves', slug: 'test-preserves' }).expect(201)).body.id;
  const config = values => ({ variantOptions: [{ name: 'Weight', values }] });
  await api.patch(`/api/v1/admin/categories/${id}/variant-options`).set('Authorization', admin).send(config(['500 g', '1 kg'])).expect(200);
  await api.patch(`/api/v1/admin/categories/${id}/variant-options`).set('Authorization', admin).send(config(['500 g', '500 G'])).expect(400);
  const uploads = (await api.post('/api/v1/vendor/media').set('Authorization', vendorA).attach('files', png, { filename: 'front.png', contentType: 'image/png' }).attach('files', png, { filename: 'back.png', contentType: 'image/png' }).expect(201)).body;
  const imageIds = uploads.map(image => image.id);
  const body = { name: 'Test preserve', description: 'Existing product for gallery checks', categoryId: id, pricePaise: 50000, stock: 0, imageIds, variants: [
    { options: [{ name: 'Weight', value: '500 g' }], pricePaise: 50000, stock: 0 },
    { options: [{ name: 'Weight', value: '1 kg' }], pricePaise: 90000, stock: 3 },
  ] };
  const created = (await api.post('/api/v1/vendor/products').set('Authorization', vendorA).send(body).expect(201)).body;
  await api.patch(`/api/v1/admin/products/${created.id}/approve`).set('Authorization', admin).expect(200);
  const original = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  const emptyStock = (await api.post('/api/v1/cart/quote').send({ items: [{ slug: created.slug, variantId: original.variants[0].id, quantity: 1 }] }).expect(201)).body;
  expect(emptyStock.lines[0].status).toBe('INSUFFICIENT_STOCK');
  expect(emptyStock.subtotalPaise).toBeNull();

  // Removing an allowed value must not erase existing product combinations.
  await api.patch(`/api/v1/admin/categories/${id}/variant-options`).set('Authorization', admin).send(config(['1 kg'])).expect(200);
  const options = { categoryId: id, pricePaise: 50000, stock: 0, variants: original.variants };
  await api.patch(`/api/v1/admin/products/${created.id}/options`).set('Authorization', admin).send({ ...options, variants: [...original.variants, { options: [{ name: 'Weight', value: '500 g' }], pricePaise: 60000, stock: 1 }] }).expect(400);
  await api.patch(`/api/v1/admin/products/${created.id}/options`).set('Authorization', admin).send({ ...options, variants: [{ ...original.variants[0], stock: -1 }] }).expect(400);
  await api.patch(`/api/v1/admin/products/${created.id}/options`).set('Authorization', admin).send({ ...options, imageIds: [imageIds[0], imageIds[0]] }).expect(400);
  await api.patch(`/api/v1/admin/products/${created.id}/options`).set('Authorization', admin).send({ ...options, imageIds: ['ffffffffffffffffffffffff'] }).expect(400);
  await api.patch(`/api/v1/admin/products/${created.id}/options`).set('Authorization', admin).send({ ...options, imageIds: [imageIds[1], imageIds[0]] }).expect(200);
  const reordered = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  expect(reordered.variants).toEqual(original.variants);
  expect(reordered.images.map(image => image.url)).toEqual(imageIds.slice().reverse().map(image => `/api/v1/media/${image}`));
  expect(reordered.imageUrl).toBe(`/api/v1/media/${imageIds[1]}`);

  await api.patch(`/api/v1/admin/products/${created.id}/options`).set('Authorization', admin).send({ ...options, imageIds: [] }).expect(200);
  const removed = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  expect(removed.images).toEqual([]);
  expect(removed.imageUrl).toBeUndefined();
  expect(removed.variants).toEqual(original.variants);
  expect((await api.post('/api/v1/cart/quote').send({ items: [{ slug: created.slug, variantId: original.variants[1].id, quantity: 2 }] }).expect(201)).body.subtotalPaise).toBe(180000);
});

test('variant photos are restricted to the gallery, reviewed, preserved and quoted by selection', async () => {
  const uploads = (await api.post('/api/v1/vendor/media').set('Authorization', vendorA).attach('files', png, { filename: 'red.png', contentType: 'image/png' }).attach('files', png, { filename: 'blue.png', contentType: 'image/png' }).expect(201)).body;
  const [red, blue] = uploads.map(image => image.id);
  const foreign = (await api.post('/api/v1/vendor/media').set('Authorization', vendorB).attach('files', png, { filename: 'other.png', contentType: 'image/png' }).expect(201)).body[0].id;
  const body = { name: 'Photo variations', description: 'Variant photo selection', categoryId, pricePaise: 1000, stock: 0, imageIds: [red, blue], variants: [
    { options: [{ name: 'Size', value: 'Small' }, { name: 'Colour', value: 'Red' }], pricePaise: 1000, stock: 2, imageIds: [red] },
    { options: [{ name: 'Size', value: 'Medium' }, { name: 'Colour', value: 'Blue' }], pricePaise: 1500, stock: 3, imageIds: [blue] },
  ] };
  const create = data => api.post('/api/v1/vendor/products').set('Authorization', vendorA).send(data);
  await create({ ...body, variants: [{ ...body.variants[0], imageIds: [foreign] }] }).expect(400);
  await create({ ...body, imageIds: [red, foreign], variants: [body.variants[0]] }).expect(400);
  await create({ ...body, variants: [{ ...body.variants[0], imageIds: [red, red] }] }).expect(400);
  await create({ ...body, variants: [{ ...body.variants[0], imageIds: null }] }).expect(400);
  const created = (await create(body).expect(201)).body;
  let own = (await api.get('/api/v1/vendor/products').set('Authorization', vendorA).expect(200)).body.find(product => product.id === created.id);
  expect(own.variants.map(item => item.imageIds)).toEqual([[red], [blue]]);
  await api.patch(`/api/v1/admin/products/${created.id}/approve`).set('Authorization', admin).expect(200);
  const get = async () => (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  let product = await get();
  expect(product.variants.map(item => item.images[0].url)).toEqual([`/api/v1/media/${red}`, `/api/v1/media/${blue}`]);
  const quote = (await api.post('/api/v1/cart/quote').send({ items: [{ slug: created.slug, variantId: product.variants[1].id, quantity: 1 }] }).expect(201)).body;
  expect(quote.lines[0].product.imageUrl).toBe(`/api/v1/media/${blue}`);
  expect(quote.lines[0].product.pricePaise).toBe(1500);

  const revise = variants => api.patch(`/api/v1/vendor/products/${created.id}`).set('Authorization', vendorA).send({ ...body, variants });
  const changed = product.variants.map((item, index) => ({ ...item, imageIds: index ? [] : [blue] }));
  await revise(changed).expect(200);
  expect((await get()).variants[0].imageIds).toEqual([red]);
  const pending = (await api.get('/api/v1/admin/products').set('Authorization', admin).expect(200)).body.find(item => item.id === created.id);
  expect(pending.variants.map(item => item.imageIds)).toEqual([[blue], []]);
  await api.patch(`/api/v1/admin/products/${created.id}/reject`).set('Authorization', admin).expect(200);
  expect((await get()).variants[0].imageIds).toEqual([red]);
  await revise(changed).expect(200);
  await api.patch(`/api/v1/admin/products/${created.id}/approve`).set('Authorization', admin).expect(200);
  product = await get();
  expect(product.variants.map(item => item.imageIds)).toEqual([[blue], []]);
  const fallback = (await api.post('/api/v1/cart/quote').send({ items: [{ slug: created.slug, variantId: product.variants[1].id, quantity: 1 }] }).expect(201)).body;
  expect(fallback.lines[0].product.imageUrl).toBe(`/api/v1/media/${red}`);

  // Older editors omit variant imageIds; associations survive unrelated edits.
  const omitted = product.variants.map(({ imageIds, images, ...variant }) => variant);
  const update = data => api.patch(`/api/v1/admin/products/${created.id}/options`).set('Authorization', admin).send({ categoryId, pricePaise: 1000, stock: 0, variants: omitted, ...data });
  await update({}).expect(200);
  expect((await get()).variants[0].imageIds).toEqual([blue]);
  await update({ imageIds: [red] }).expect(200);
  expect((await get()).variants[0].imageIds).toEqual([]);
  await update({ imageIds: [red], variants: [{ ...omitted[0], imageIds: [blue] }] }).expect(400);
  await update({ variants: [{ ...omitted[0], imageIds: [red] }, omitted[1]] }).expect(200);
  await api.patch(`/api/v1/admin/products/${created.id}/media`).set('Authorization', admin).send({ mediaId: null }).expect(200);
  const afterMainRemoval = await get();
  expect(afterMainRemoval.images).toEqual([]);
  expect(afterMainRemoval.variants[0].imageIds).toEqual([]);
  expect(afterMainRemoval.variants[0].stock).toBe(2);
});

test('vendor illustration disclosure survives approval and variants keep correct image, price and zero stock', async () => {
  const upload = (token, query = '') => api.post(`/api/v1/vendor/media${query}`).set('Authorization', token).attach('files', png, { filename: 'sample.png', contentType: 'image/png' });
  await upload(vendorA, '?illustration=invalid').expect(400);
  const red = (await upload(vendorA, '?illustration=true').expect(201)).body[0];
  const blue = (await upload(vendorA).expect(201)).body[0];
  const explicitlyReal = (await upload(vendorA, '?illustration=false').expect(201)).body[0];
  expect(red.isIllustration).toBe(true);
  expect(blue.isIllustration).toBe(false);
  expect(explicitlyReal.isIllustration).toBe(false);
  const adminImage = (await api.post('/api/v1/admin/media?folder=products&illustration=true').set('Authorization', admin).attach('files', png, { filename: 'admin.png', contentType: 'image/png' }).expect(201)).body[0];
  const body = { name: 'Test illustrated sweater', description: 'Illustrative test', categoryId, pricePaise: 1000, stock: 0, imageIds: [red.id, blue.id], variants: [
    { options: [{ name: 'Size', value: 'Small' }, { name: 'Colour', value: 'Red' }], pricePaise: 1000, stock: 0, imageIds: [red.id] },
    { options: [{ name: 'Size', value: 'Medium' }, { name: 'Colour', value: 'Blue' }], pricePaise: 2000, stock: 2, imageIds: [blue.id] },
  ] };
  const create = data => api.post('/api/v1/vendor/products').set('Authorization', vendorA).send(data);
  await create({ ...body, imageIds: [adminImage.id] }).expect(400);
  await create({ ...body, imageIds: Array.from({ length: 11 }, (_, i) => i.toString(16).padStart(24, '0')) }).expect(400);
  const created = (await create(body).expect(201)).body;
  await api.patch(`/api/v1/admin/products/${created.id}/approve`).set('Authorization', admin).expect(200);
  const product = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  expect(product.variants.map(v => [v.pricePaise, v.stock, v.images[0].isIllustration])).toEqual([[1000, 0, true], [2000, 2, false]]);
  const zero = (await api.post('/api/v1/cart/quote').send({ items: [{ slug: created.slug, variantId: product.variants[0].id, quantity: 1 }] }).expect(201)).body;
  expect(zero.lines[0].status).toBe('INSUFFICIENT_STOCK');
  expect(zero.subtotalPaise).toBeNull();
  const available = (await api.post('/api/v1/cart/quote').send({ items: [{ slug: created.slug, variantId: product.variants[1].id, quantity: 1 }] }).expect(201)).body;
  expect(available.lines[0]).toMatchObject({ status: 'AVAILABLE', product: { pricePaise: 2000, imageUrl: `/api/v1/media/${blue.id}` } });

  // A vendor can retain and use an admin-owned photo already assigned to this product,
  // but cannot attach it to a new product or use another vendor's images.
  const adminEdit = { categoryId, pricePaise: 1000, stock: 0, imageIds: [red.id, blue.id, adminImage.id], variants: product.variants };
  await api.patch(`/api/v1/admin/products/${created.id}/options`).set('Authorization', admin).send(adminEdit).expect(200);
  const revised = { ...body, imageIds: adminEdit.imageIds, variants: product.variants.map((v, i) => ({ ...v, imageIds: i === 0 ? [adminImage.id] : [blue.id] })) };
  await api.patch(`/api/v1/vendor/products/${created.id}`).set('Authorization', vendorA).send(revised).expect(200);
  expect((await api.get(`/api/v1/products/${created.slug}`).expect(200)).body.variants[0].imageIds).toEqual([red.id]);
  await api.patch(`/api/v1/admin/products/${created.id}/approve`).set('Authorization', admin).expect(200);
  const approved = (await api.get(`/api/v1/products/${created.slug}`).expect(200)).body;
  expect(approved.variants[0].images).toEqual([{ url: `/api/v1/media/${adminImage.id}`, isIllustration: true }]);
  await api.patch(`/api/v1/vendor/products/${created.id}`).set('Authorization', vendorB).send(revised).expect(404);
});
