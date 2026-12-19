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
    const key = command.input.Key;
    if (command instanceof real.PutObjectCommand) { mockObjects.set(key, command.input.Body); return {}; }
    if (command instanceof real.DeleteObjectCommand) { mockObjects.delete(key); return {}; }
    if (command instanceof real.GetObjectCommand) return { Body: mockReadable.from(mockObjects.get(key)) };
    throw new Error('Unexpected S3 command');
  } } };
});
jest.setTimeout(30000);
let app, api, token, productId;
const dbName = `pahadora_test_${randomBytes(8).toString('hex')}`;
const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
beforeAll(async () => {
  Object.assign(process.env, { NODE_ENV: 'test', MONGODB_URI: `mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`, JWT_ACCESS_SECRET: randomBytes(48).toString('hex'), CORS_ALLOWED_ORIGINS: 'http://localhost:3000', AWS_REGION: 'ap-south-1', AWS_S3_BUCKET: 'test-bucket', AWS_ACCESS_KEY_ID: 'test-key', AWS_SECRET_ACCESS_KEY: 'test-secret' });
  const { AppModule } = require('../dist/app.module');
  app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('api/v1'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })); await app.init();
  const connection = app.get(getConnectionToken());
  await connection.model('User').create({ email: 'admin@example.test', passwordHash: await hash('test-password-long', 4), role: 'admin' });
  const product = await connection.model('Product').create({ slug: 'test-product', name: 'Test product', description: 'Fixture', pricePaise: 100, vendorName: 'Fixture', stock: 1, published: true }); productId = product.id;
  api = request(app.getHttpServer());
  token = (await api.post('/api/v1/auth/login').send({ email: 'admin@example.test', password: 'test-password-long' }).expect(201)).body.accessToken;
});
afterAll(async () => { if (!app) return; const connection = app.get(getConnectionToken()); if (connection.name === dbName && /^pahadora_test_[a-f0-9]{16}$/.test(dbName)) await connection.dropDatabase(); await app.close(); });
test('restricts uploads and validates file contents', async () => {
  await api.post('/api/v1/admin/media?folder=products').attach('files', png, { filename: 'a.png', contentType: 'image/png' }).expect(401);
  await api.post('/api/v1/admin/media?folder=products').set('Authorization', `Bearer ${token}`).attach('files', Buffer.from('not an image'), { filename: 'bad.png', contentType: 'image/png' }).expect(400);
  await api.post('/api/v1/admin/media?folder=../bad').set('Authorization', `Bearer ${token}`).attach('files', png, { filename: 'a.png', contentType: 'image/png' }).expect(400);
});
test('uploads multiple files and assigns, serves and removes a product image', async () => {
  const response = await api.post('/api/v1/admin/media?folder=products&illustration=true').set('Authorization', `Bearer ${token}`).attach('files', png, { filename: 'a.png', contentType: 'image/png' }).attach('files', png, { filename: 'b.png', contentType: 'image/png' }).expect(201);
  expect(response.body).toHaveLength(2); expect(response.body[0].key).not.toBe(response.body[1].key);
  const id = response.body[0].id;
  await api.get(`/api/v1/media/${id}`).expect(200).expect('Content-Type', /image\/png/).expect('Cross-Origin-Resource-Policy', 'cross-origin');
  await api.patch(`/api/v1/admin/products/${productId}/media`).send({ mediaId: id }).expect(401);
  await api.patch(`/api/v1/admin/products/${productId}/media`).set('Authorization', `Bearer ${token}`).send({}).expect(400);
  await api.patch(`/api/v1/admin/products/${productId}/media`).set('Authorization', `Bearer ${token}`).send({ mediaId: id }).expect(200);
  const product = (await api.get('/api/v1/products/test-product').expect(200)).body;
  expect(product.imageUrl).toBe(`/api/v1/media/${id}`);
  expect(product.imageIsIllustration).toBe(true);
  await api.patch(`/api/v1/admin/products/${productId}/media`).set('Authorization', `Bearer ${token}`).send({ mediaId: null }).expect(200);
  expect((await api.get('/api/v1/products/test-product').expect(200)).body.imageUrl).toBeUndefined();
});
test('documents remain private', async () => {
  const result = await api.post('/api/v1/admin/media?folder=documents').set('Authorization', `Bearer ${token}`).attach('files', Buffer.from('%PDF-1.4\nfixture'), { filename: 'a.pdf', contentType: 'application/pdf' }).expect(201);
  const id = result.body[0].id;
  await api.get(`/api/v1/media/${id}`).expect(404);
  await api.get(`/api/v1/admin/media/${id}/download`).expect(401);
  await api.get(`/api/v1/admin/media/${id}/download`).set('Authorization', `Bearer ${token}`).expect(200);
  await api.patch(`/api/v1/admin/products/${productId}/media`).set('Authorization', `Bearer ${token}`).send({ mediaId: id }).expect(400);
});
test('pages through eligible product images without exposing private or other media', async () => {
  const media = app.get(getConnectionToken()).model('Media');
  await media.insertMany(Array.from({ length: 25 }, (_, index) => ({ key: `products/paging-${index}.png`, folder: 'products', mime: 'image/png', size: 1, isPublic: true })));
  await media.create({ key: 'documents/hidden.png', folder: 'documents', mime: 'image/png', size: 1, isPublic: false });
  await media.create({ key: 'products/private.png', folder: 'products', mime: 'image/png', size: 1, isPublic: false });
  await media.create({ key: 'products/video.mp4', folder: 'products', mime: 'video/mp4', size: 1, isPublic: true });
  await api.get('/api/v1/admin/media/product-images').expect(401);
  await api.get('/api/v1/admin/media/product-images?before=invalid').set('Authorization', `Bearer ${token}`).expect(400);
  const seen = [];
  let cursor = null;
  do {
    const response = await api.get(`/api/v1/admin/media/product-images${cursor ? `?before=${cursor}` : ''}`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(response.body.items.length).toBeLessThanOrEqual(12);
    expect(response.body.items.every(item => item.folder === 'products' && item.isPublic && item.mime === 'image/png')).toBe(true);
    seen.push(...response.body.items.map(item => item.id));
    cursor = response.body.nextCursor;
  } while (cursor);
  expect(seen).toHaveLength(27);
  expect(new Set(seen).size).toBe(27);
});
