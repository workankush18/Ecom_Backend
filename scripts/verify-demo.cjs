// Read-only counts for records belonging to the local private demo manifest.
const fs=require('node:fs');
const mongoose=require('mongoose');
const uri=new URL(process.env.MONGODB_URI || 'mongodb://invalid');
if(process.env.NODE_ENV!=='development'||!['localhost','127.0.0.1'].includes(uri.hostname)||uri.port!=='27018'||uri.pathname!=='/pahadora')throw new Error('Refusing non-local development database');
const m=JSON.parse(fs.readFileSync('.env.demo-marketplace.json','utf8'));
if(!/^[a-f0-9]{12}$/.test(m.seedId))throw new Error('Invalid manifest');
(async()=>{await mongoose.connect(process.env.MONGODB_URI);try{
 const db=mongoose.connection.db;
 const users=await db.collection('users').find({email:{$in:m.vendors.map(v=>v.email)}}).project({_id:1}).toArray();
 const ids=users.map(u=>u._id);
 const apps=await db.collection('vendorapplications').aggregate([{$match:{userId:{$in:ids}}},{$group:{_id:'$status',count:{$sum:1}}}]).toArray();
 const products=await db.collection('products').aggregate([{$match:{$or:[{description:{$regex:`\\[marketplace-seed:${m.seedId}:[0-9]+\\]`}},{demoReference:{$regex:`^\\[marketplace-seed:${m.seedId}:[0-9]+\\]$`}}]}},{$group:{_id:'$status',count:{$sum:1},low:{$sum:{$cond:[{$lte:['$stock',2]},1,0]}}}}]).toArray();
 const customers=await db.collection('users').countDocuments({email:{$in:m.customers.map(c=>c.email)},role:'customer'});
 const categories=await db.collection('categories').countDocuments({slug:{$in:['candles','handmade-sweaters','machine-knitted-sweaters','shawls-and-stoles','himachali-caps','paintings-and-art','ghee-and-natural-foods','home-decor','handicrafts','gift-hampers','soy-candles','pillar-candles','wool-shawls','landscape-art','honey','wooden-decor']}});
 console.log(JSON.stringify({matchedVendorAccounts:users.length,applications:apps,products,customers,categories},null,2));
}finally{await mongoose.disconnect();}})().catch(error=>{console.error(error.message);process.exitCode=1;});
