import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  BIND_HOST: z.string().min(1).default('127.0.0.1'),
  MONGODB_URI: z.string().url().refine((v) => v.startsWith('mongodb://') || v.startsWith('mongodb+srv://'), 'Expected MongoDB URI'),
  CORS_ALLOWED_ORIGINS: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32).refine((value) => value !== 'replace-with-at-least-32-random-characters', 'Generate a unique secret'),
  PAYMENT_PROVIDER: z.enum(['disabled']).default('disabled'),
  SHIPPING_PROVIDER: z.enum(['disabled']).default('disabled'),
});
export type AppConfig = z.infer<typeof schema>;
export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return schema.parse(env);
}
