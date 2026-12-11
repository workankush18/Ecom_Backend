import { hash } from 'bcryptjs';
import mongoose from 'mongoose';
import { readConfig } from './config';
import { User, UserSchema } from './auth/models';

async function main() {
  const config = readConfig();
  if (config.NODE_ENV !== 'development') throw new Error('Admin seed is only available in development');
  const email = process.env.DEV_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.DEV_ADMIN_PASSWORD;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password || password.length < 12 || Buffer.byteLength(password) > 72) throw new Error('Set DEV_ADMIN_EMAIL and a DEV_ADMIN_PASSWORD of 12–72 UTF-8 bytes');
  await mongoose.connect(config.MONGODB_URI);
  const users = mongoose.model(User.name, UserSchema);
  const existing = await users.findOne({ email });
  if (existing) {
    if (existing.role !== 'admin') throw new Error('Email belongs to a non-admin account; no changes made');
    console.log('Development admin already exists; no changes made');
  } else {
    await users.create({ email, passwordHash: await hash(password, 12), role: 'admin' });
    console.log('Development admin created');
  }
  await mongoose.disconnect();
}
main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Seed failed'); process.exitCode = 1; });
