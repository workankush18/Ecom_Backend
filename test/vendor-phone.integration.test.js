const { randomBytes } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { getConnectionToken } = require('@nestjs/mongoose');
const request = require('supertest');

jest.setTimeout(30000);
const dbName = `pahadora_test_${randomBytes(8).toString('hex')}`;
let app;
beforeAll(async () => {
  Object.assign(process.env, { NODE_ENV: 'test', MONGODB_URI: `mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`, JWT_ACCESS_SECRET: randomBytes(48).toString('hex'), CORS_ALLOWED_ORIGINS: 'http://localhost:3000', OTP_PROVIDER: 'mock', OTP_STATIC_CODE: '123456', EMAIL_VERIFICATION_TEST_CODE: '654321' });
  const { AppModule } = require('../dist/app.module');
  app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  await app.get(getConnectionToken()).model('VendorPhoneChallenge').init();
});
afterAll(async () => {
  if (!app) return;
  const connection = app.get(getConnectionToken());
  if (connection.name === dbName && /^pahadora_test_[a-f0-9]{16}$/.test(dbName)) await connection.dropDatabase();
  await app.close();
});
test('vendor codes are tied to the phone, expire, and enforce resend and attempt limits', async () => {
  const api = request(app.getHttpServer());
  const phone = '9876543210';
  const application = { email: 'vendor@example.test', password: 'long-test-password!', businessName: 'Fixture maker', phone, code: '123456', emailCode: '654321' };
  await api.post('/api/v1/vendor/request-phone-code').send({ phone }).expect(201);
  await api.post('/api/v1/vendor/request-phone-code').send({ phone }).expect(400);
  await api.post('/api/v1/vendor/verify-phone-code').send({ phone, code: '000000' }).expect(401);
  await api.post('/api/v1/vendor/verify-phone-code').send({ phone: '9876543211', code: '123456' }).expect(401);
  expect((await api.post('/api/v1/vendor/verify-phone-code').send({ phone, code: '123456' }).expect(201)).body).toEqual({ verified: true });
  await api.post('/api/v1/vendor/applications').send({ ...application, phone: '9876543211' }).expect(401);
  const challenges = app.get(getConnectionToken()).model('VendorPhoneChallenge');
  await challenges.updateOne({ phone: '+919876543210' }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
  await api.post('/api/v1/vendor/verify-phone-code').send({ phone, code: '123456' }).expect(401);
  await api.post('/api/v1/vendor/applications').send(application).expect(401);
  await challenges.updateOne({ phone: '+919876543210' }, { $set: { expiresAt: new Date(Date.now() + 60000), attempts: 5 } });
  await api.post('/api/v1/vendor/applications').send(application).expect(401);
  expect(await app.get(getConnectionToken()).model('User').countDocuments({ email: application.email })).toBe(0);
});
