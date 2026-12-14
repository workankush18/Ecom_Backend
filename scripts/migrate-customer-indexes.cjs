// Run before enabling phone registration on an existing database. No user documents are changed.
const mongoose = require('mongoose');
(async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false });
  const users = mongoose.connection.collection('users');
  const duplicates = await users.aggregate([{ $match: { email: { $type: 'string' } } }, { $group: { _id: '$email', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }, { $limit: 1 }]).toArray();
  if (duplicates.length) throw new Error('Duplicate emails exist; resolve them before migration');
  const indexes = await users.indexes();
  const old = indexes.find(index => index.name === 'email_1' && index.unique && !index.partialFilterExpression);
  if (old) await users.dropIndex(old.name);
  try {
    await users.createIndex({ email: 1 }, { name: 'email_unique_optional', unique: true, partialFilterExpression: { email: { $type: 'string' } } });
    await users.createIndex({ phone: 1 }, { name: 'verified_phone_unique', unique: true, partialFilterExpression: { phone: { $type: 'string' }, phoneVerified: true } });
  } catch (error) {
    if (old) await users.createIndex({ email: 1 }, { unique: true, name: 'email_1' }).catch(() => {});
    throw error;
  }
  console.log('Customer indexes are ready. Existing records were preserved.');
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => mongoose.disconnect());
