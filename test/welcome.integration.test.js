const { randomBytes } = require('node:crypto');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { getConnectionToken } = require('@nestjs/mongoose');
const request = require('supertest');
jest.setTimeout(30000);
const dbName = `pahadora_test_${randomBytes(8).toString('hex')}`;
let app, api, welcome;
beforeAll(async () => {
  Object.assign(process.env, { NODE_ENV: 'test', MONGODB_URI: `mongodb://127.0.0.1:27018/${dbName}?replicaSet=rs0&directConnection=true`, JWT_ACCESS_SECRET: randomBytes(48).toString('hex'), CORS_ALLOWED_ORIGINS: 'http://localhost:3000', OTP_PROVIDER: 'mock', OTP_STATIC_CODE: '123456' });
  const { EmailService } = require('../dist/email');
  welcome = jest.spyOn(EmailService.prototype, 'welcome').mockResolvedValue(undefined);
  const { AppModule } = require('../dist/app.module');
  app = await NestFactory.create(AppModule, { logger: false }); app.setGlobalPrefix('api/v1'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })); await app.init(); api = request(app.getHttpServer());
});
afterAll(async () => { if (!app) return; const connection = app.get(getConnectionToken()); if (connection.name === dbName && /^pahadora_test_[a-f0-9]{16}$/.test(dbName)) await connection.dropDatabase(); await app.close(); welcome.mockRestore(); });
test('sends one welcome on successful password registration and none for a duplicate', async () => {
  const body = { email: 'password@example.test', password: 'long-test-password' };
  await api.post('/api/v1/auth/register').send(body).expect(201);
  await api.post('/api/v1/auth/register').send(body).expect(409);
  expect(welcome.mock.calls.filter(call => call[0] === body.email)).toHaveLength(1);
});
test('sends one welcome after phone onboarding and none on proof replay', async () => {
  const phone = { country: 'IN', phone: '9876543210' };
  await api.post('/api/v1/auth/customer/request-otp').send(phone).expect(201);
  const proof = await api.post('/api/v1/auth/customer/verify-otp').send({ ...phone, code: '123456' }).expect(201);
  const body = { profileToken: proof.body.profileToken, fullName: 'Test Customer', email: 'phone@example.test', termsAccepted: true, marketingConsent: false, preferredLanguage: 'en' };
  await api.post('/api/v1/auth/customer/complete-profile').send(body).expect(201);
  await api.post('/api/v1/auth/customer/complete-profile').send(body).expect(401);
  expect(welcome.mock.calls.filter(call => call[0] === body.email)).toHaveLength(1);
});
