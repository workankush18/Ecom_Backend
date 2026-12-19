const { randomBytes } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { getConnectionToken } = require('@nestjs/mongoose');
const request = require('supertest');

jest.setTimeout(30000);
const dbName = `pahadora_test_${randomBytes(8).toString('hex')}`;
const password = 'category-test-password!';
let app;

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = `mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`;
  process.env.JWT_ACCESS_SECRET = randomBytes(48).toString('hex');
  process.env.CORS_ALLOWED_ORIGINS = 'http://localhost:3000';
  const { AppModule } = require('../dist/app.module');
  app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  await app.get(getConnectionToken()).model('Category').init();
});

afterAll(async () => {
  if (!app) return;
  const connection = app.get(getConnectionToken());
  if (connection.name === dbName && /^pahadora_test_[a-f0-9]{16}$/.test(dbName)) await connection.dropDatabase();
  await app.close();
});

test('only administrators can create categories and hierarchy and uniqueness are enforced', async () => {
  const api = request(app.getHttpServer());
  const body = { name: 'Wool Clothing', slug: 'wool-clothing' };
  await api.get('/api/v1/categories').expect(200, []);
  await api.get('/api/v1/admin/categories').expect(401);
  await api.post('/api/v1/admin/categories').send(body).expect(401);

  const email = `customer-${randomBytes(5).toString('hex')}@example.test`;
  const customer = (await api.post('/api/v1/auth/register').send({ email, password }).expect(201)).body.accessToken;
  await api.get('/api/v1/admin/categories').set('Authorization', `Bearer ${customer}`).expect(403);
  await api.post('/api/v1/admin/categories').set('Authorization', `Bearer ${customer}`).send(body).expect(403);

  const adminEmail = `admin-${randomBytes(5).toString('hex')}@example.test`;
  await app.get(getConnectionToken()).model('User').create({ email: adminEmail, passwordHash: await require('bcryptjs').hash(password, 12), role: 'admin' });
  const token = (await api.post('/api/v1/auth/login').send({ email: adminEmail, password }).expect(201)).body.accessToken;
  const post = category => api.post('/api/v1/admin/categories').set('Authorization', `Bearer ${token}`).send(category);

  await post({ name: '  ', slug: 'valid-slug' }).expect(400);
  await post({ name: 'Caps', slug: 'Bad Slug' }).expect(400);
  await post({ name: 'Caps', slug: 'caps', parentId: 'bad-id' }).expect(400);
  await post({ name: 'Caps', slug: 'caps', parentId: 'aaaaaaaaaaaaaaaaaaaaaaaa' }).expect(400);
  await post({ ...body, extra: true }).expect(400);

  const root = (await post(body).expect(201)).body;
  expect(root).toEqual({ id: expect.any(String), name: body.name, slug: body.slug, parentId: null, variantOptions: [] });
  const child = (await post({ name: 'Himachali Caps', slug: 'himachali-caps', parentId: root.id }).expect(201)).body;
  expect(child.parentId).toBe(root.id);
  await post({ name: ' wool   clothing ', slug: 'another-slug' }).expect(409);
  await post({ name: 'Other category', slug: body.slug }).expect(409);
  const publicRows = (await api.get('/api/v1/categories').expect(200)).body;
  expect(publicRows).toEqual(expect.arrayContaining([root, child]));
  expect((await api.get('/api/v1/admin/categories').set('Authorization', `Bearer ${token}`).expect(200)).body).toEqual(publicRows);
  expect(publicRows).toHaveLength(2);
  expect(JSON.stringify(publicRows)).not.toContain('normalizedName');
});
