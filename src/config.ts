import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  BIND_HOST: z.string().min(1).default('127.0.0.1'),
  MONGODB_URI: z.string().url().refine((v) => v.startsWith('mongodb://') || v.startsWith('mongodb+srv://'), 'Expected MongoDB URI'),
  CORS_ALLOWED_ORIGINS: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32).refine((value) => value !== 'replace-with-at-least-32-random-characters', 'Generate a unique secret'),
  PAYMENT_PROVIDER: z.enum(['disabled', 'razorpay']).default('disabled'),
  RAZORPAY_KEY_ID: z.string().min(1).optional(),
  RAZORPAY_KEY_SECRET: z.string().min(1).optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1).optional(),
  CHECKOUT_DELIVERY_FEE_PAISE: z.coerce.number().int().min(0).max(100000000).optional(),
  CHECKOUT_TAX_MODE: z.enum(['included']).optional(),
  CHECKOUT_COD_ENABLED: z.enum(['true', 'false']).default('false'),
  SHIPPING_PROVIDER: z.enum(['disabled']).default('disabled'),
  AWS_REGION: z.string().min(1).optional(),
  AWS_S3_BUCKET: z.string().min(1).optional(),
  AWS_ACCESS_KEY_ID: z.string().min(1).optional(),
  AWS_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  SMTP_FROM: z.string().email().optional(),
  EMAIL_VERIFICATION_TEST_CODE: z.string().regex(/^\d{6}$/).optional(),
  OTP_PROVIDER: z.enum(['disabled', 'mock']).default('disabled'),
  OTP_STATIC_CODE: z.string().regex(/^\d{6}$/).optional(),
  OTP_EXPIRY_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  OTP_RESEND_INTERVAL_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),
}).superRefine((value, ctx) => {
  for (const group of [['AWS_REGION', 'AWS_S3_BUCKET', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'], ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM']] as const) {
    if (group.some(key => value[key]) && group.some(key => !value[key]))
      ctx.addIssue({ code: 'custom', message: `Configure all of ${group.join(', ')} or leave them all unset` });
  }
  if (value.PAYMENT_PROVIDER === 'razorpay' && (!value.RAZORPAY_KEY_ID || !value.RAZORPAY_KEY_SECRET || !value.RAZORPAY_WEBHOOK_SECRET))
    ctx.addIssue({ code: 'custom', message: 'Razorpay requires key ID, key secret and webhook secret' });
  if (value.OTP_PROVIDER === 'mock' && (value.NODE_ENV === 'production' || !value.OTP_STATIC_CODE))
    ctx.addIssue({ code: 'custom', message: 'Mock OTP requires a six-digit code and cannot run in production' });
  if (value.EMAIL_VERIFICATION_TEST_CODE && value.NODE_ENV !== 'test')
    ctx.addIssue({ code: 'custom', message: 'Email verification test codes are only available in tests' });
});
export type AppConfig = z.infer<typeof schema>;
export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return schema.parse(env);
}
