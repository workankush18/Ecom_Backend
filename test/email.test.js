const mockSendMail = jest.fn();
jest.mock('nodemailer', () => ({ createTransport: jest.fn(() => ({ sendMail: mockSendMail })) }));
const base = { NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/test', JWT_ACCESS_SECRET: 'x'.repeat(40), CORS_ALLOWED_ORIGINS: 'http://localhost:3000' };
beforeEach(() => { Object.assign(process.env, base); mockSendMail.mockReset(); });
afterEach(() => { for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM', 'AWS_REGION', 'AWS_S3_BUCKET', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) delete process.env[key]; });
test('rejects partially configured integrations', () => {
  const { readConfig } = require('../dist/config');
  expect(() => readConfig({ ...base, SMTP_HOST: 'smtp.example.test' })).toThrow();
  expect(() => readConfig({ ...base, AWS_REGION: 'ap-south-1' })).toThrow();
  expect(() => readConfig(base)).not.toThrow();
});
test('escapes names and handles delivery failures without exposing error details', async () => {
  Object.assign(process.env, { SMTP_HOST: 'smtp.example.test', SMTP_USER: 'user@example.test', SMTP_PASSWORD: 'test-secret', SMTP_FROM: 'sender@example.test' });
  const { EmailService } = require('../dist/email');
  const service = new EmailService(); mockSendMail.mockResolvedValueOnce({});
  await service.welcome('recipient@example.test', '<Customer>');
  expect(mockSendMail.mock.calls[0][0].html).toContain('&lt;Customer&gt;');
  expect(mockSendMail.mock.calls[0][0].html).not.toContain('<Customer>');
  mockSendMail.mockRejectedValueOnce(new Error('sensitive details'));
  await expect(service.welcome('recipient@example.test')).resolves.toBeUndefined();
});
