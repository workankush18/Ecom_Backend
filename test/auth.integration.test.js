const { randomBytes } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { getConnectionToken } = require('@nestjs/mongoose');
const request = require('supertest');

jest.setTimeout(30000);
let app;
const dbName = `pahadora_test_${randomBytes(8).toString('hex')}`;
const email = `customer-${randomBytes(6).toString('hex')}@example.test`;
const password = 'a-long-test-password!';
let accessToken, refreshToken;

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
});
afterAll(async () => {
  if (!app) return;
  const connection = app.get(getConnectionToken());
  if (connection.name === dbName && /^pahadora_test_[a-f0-9]{16}$/.test(dbName)) await connection.dropDatabase();
  await app.close();
});
test('rejects invalid registration and unexpected properties', async () => {
  await request(app.getHttpServer()).post('/api/v1/auth/register').send({ email: 'invalid', password: 'short', role: 'admin' }).expect(400);
});
test('registers a customer without exposing password hashes', async () => {
  const result = await request(app.getHttpServer()).post('/api/v1/auth/register').send({ email, password }).expect(201);
  expect(result.body.user.role).toBe('customer');
  expect(JSON.stringify(result.body)).not.toContain('passwordHash');
  accessToken = result.body.accessToken; refreshToken = result.body.refreshToken;
});
test('rejects invalid credentials and unauthenticated requests', async () => {
  await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email, password: 'wrong-password-123' }).expect(401);
  await request(app.getHttpServer()).get('/api/v1/auth/me').expect(401);
  await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', 'Bearer invalid').expect(401);
});
test('allows a valid session and rotates the refresh token only once', async () => {
  const me = await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`).expect(200);
  expect(me.body.email).toBe(email);
  const rotated = await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken }).expect(201);
  await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken }).expect(401);
  accessToken = rotated.body.accessToken; refreshToken = rotated.body.refreshToken;
});
test('revokes access and refresh tokens on logout', async () => {
  await request(app.getHttpServer()).post('/api/v1/auth/logout').set('Authorization', `Bearer ${accessToken}`).expect(201);
  await request(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`).expect(401);
  await request(app.getHttpServer()).post('/api/v1/auth/refresh').send({ refreshToken }).expect(401);
});

test('vendor application is private to the vendor and review requires an admin', async () => {
  const vendorEmail = `vendor-${randomBytes(5).toString('hex')}@example.test`;
  const vendorDetails = { email: vendorEmail, password, businessName: 'Fictional test studio', phone: '9876543210', code: '123456', emailCode: '654321' };
  await request(app.getHttpServer()).post('/api/v1/vendor/applications').send({ email: vendorEmail, password, businessName: 'Fictional test studio' }).expect(400);
  await request(app.getHttpServer()).post('/api/v1/vendor/applications').send(vendorDetails).expect(401);
  await request(app.getHttpServer()).post('/api/v1/vendor/request-phone-code').send({ phone: '123' }).expect(400);
  await request(app.getHttpServer()).post('/api/v1/vendor/request-phone-code').send({ phone: vendorDetails.phone }).expect(201);
  await request(app.getHttpServer()).post('/api/v1/vendor/request-email-code').send({ email: vendorEmail }).expect(201);
  await request(app.getHttpServer()).post('/api/v1/vendor/applications').send({ ...vendorDetails, code: '000000' }).expect(401);
  await request(app.getHttpServer()).post('/api/v1/vendor/applications').send(vendorDetails).expect(201);
  await request(app.getHttpServer()).post('/api/v1/vendor/applications').send(vendorDetails).expect(401);
  const storedVendor = await app.get(getConnectionToken()).model('User').findOne({ email: vendorEmail }).lean();
  expect(storedVendor).toMatchObject({ phone: '+919876543210', phoneVerified: true, countryCode: '+91', emailVerified: true });
  const vendor = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: vendorEmail, password }).expect(201);
  expect(vendor.body.user.role).toBe('vendor');
  const token = vendor.body.accessToken;
  const own = await request(app.getHttpServer()).get('/api/v1/vendor/application').set('Authorization', `Bearer ${token}`).expect(200);
  expect(own.body.status).toBe('SUBMITTED');
  await request(app.getHttpServer()).get('/api/v1/admin/vendor-applications').set('Authorization', `Bearer ${token}`).expect(403);
  await request(app.getHttpServer()).get('/api/v1/admin/vendor-applications').expect(401);
  const adminEmail = `admin-${randomBytes(5).toString('hex')}@example.test`;
  const users = app.get(getConnectionToken()).model('User');
  await users.create({ email: adminEmail, passwordHash: await require('bcryptjs').hash(password, 12), role: 'admin' });
  const admin = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: adminEmail, password }).expect(201);
  const adminToken = admin.body.accessToken;
  const list = await request(app.getHttpServer()).get('/api/v1/admin/vendor-applications').set('Authorization', `Bearer ${adminToken}`).expect(200);
  const id = list.body[0].id;
  await request(app.getHttpServer()).patch(`/api/v1/admin/vendor-applications/${id}/approve`).set('Authorization', `Bearer ${token}`).expect(403);
  await request(app.getHttpServer()).patch(`/api/v1/admin/vendor-applications/${id}/approve`).set('Authorization', `Bearer ${adminToken}`).expect(200);
  await request(app.getHttpServer()).patch(`/api/v1/admin/vendor-applications/${id}/approve`).set('Authorization', `Bearer ${adminToken}`).expect(409);
  const reviewed = await request(app.getHttpServer()).get('/api/v1/vendor/application').set('Authorization', `Bearer ${token}`).expect(200);
  expect(reviewed.body.status).toBe('APPROVED');
});
