// Development-only API seed. All marketplace writes use authenticated HTTP endpoints.
// The private manifest allows safe resumption and is never committed.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const root = path.resolve(__dirname, '..');
const manifestPath = path.join(root, '.env.demo-marketplace.json');
const qaPath = path.join(root, '.env.demo-marketplace.qa');
const base = 'http://127.0.0.1:4000/api/v1';
let cancelled = false;
const db = new URL(process.env.MONGODB_URI || 'mongodb://invalid');
if (process.env.NODE_ENV !== 'development' || !['127.0.0.1','localhost'].includes(db.hostname) || db.port !== '27018' || db.pathname !== '/pahadora') throw new Error('Refusing seed: expected NODE_ENV=development and the local pahadora development database on port 27018.');
if (!process.env.DEV_ADMIN_EMAIL || !process.env.DEV_ADMIN_PASSWORD) throw new Error('DEV_ADMIN_EMAIL and DEV_ADMIN_PASSWORD are required in backend/.env or environment.');
const pass = () => crypto.randomBytes(21).toString('base64url');
const makers = [
  ['Himalayan Candle Studio','himalayan-candle'],['Kullu Wool House','kullu-wool'],['Mountain Knitwear','mountain-knit'],['Pahadi Canvas','pahadi-canvas'],['Devbhoomi Natural Foods','devbhoomi-foods'],['Himalayan Handicrafts','himalayan-handicrafts'],['The Wooden Nest','wooden-nest'],['Pahadi Threads','pahadi-threads'],
  ['Demo Pending Artisan One','pending-one'],['Demo Pending Artisan Two','pending-two'],['Demo Rejected Artisan','rejected-one'],
];
const categories = [
 ['Candles','candles'],['Handmade Sweaters','handmade-sweaters'],['Machine-Knitted Sweaters','machine-knitted-sweaters'],['Shawls and Stoles','shawls-and-stoles'],['Himachali Caps','himachali-caps'],['Paintings and Art','paintings-and-art'],['Ghee and Natural Foods','ghee-and-natural-foods'],['Home Decor','home-decor'],['Handicrafts','handicrafts'],['Gift Hampers','gift-hampers'],
 ['Soy Candles','soy-candles','candles'],['Pillar Candles','pillar-candles','candles'],['Wool Shawls','wool-shawls','shawls-and-stoles'],['Landscape Art','landscape-art','paintings-and-art'],['Honey','honey','ghee-and-natural-foods'],['Wooden Decor','wooden-decor','home-decor'],
];
// Name, price in rupees, category slug, vendor index. Details are explicitly fictional.
const products = [
 ['Himalayan Pine Soy Candle',499,'candles',0],['Lavender Handmade Candle',599,'candles',0],['Cedarwood Scented Candle',699,'candles',0],
 ['Handmade Pure Wool Sweater',2499,'handmade-sweaters',1],['Traditional Kullu Shawl',1899,'shawls-and-stoles',1],['Machine-Knitted Winter Sweater',999,'machine-knitted-sweaters',2],['Himachali Traditional Cap',649,'himachali-caps',7],
 ['Mountain Landscape Painting',2999,'paintings-and-art',3],['Hand-Painted Himalayan Village Artwork',3499,'paintings-and-art',3],['Pahadi Desi Ghee — 500g',799,'ghee-and-natural-foods',4],['Himalayan Wildflower Honey',549,'ghee-and-natural-foods',4],['Handcrafted Wooden Tray',899,'home-decor',6],['Traditional Woollen Muffler',749,'shawls-and-stoles',7],['Himalayan Premium Gift Hamper',2499,'gift-hampers',5],
 ['Deodar Evening Candle',549,'candles',0],['Warm Amber Candle',649,'candles',0],['Mountain Mist Soy Candle',575,'candles',0],['Cedar Pillar Candle',449,'candles',0],
 ['Hand-Knit Wool Cardigan',2799,'handmade-sweaters',1],['Kullu Weave Winter Stole',1599,'shawls-and-stoles',1],['Ivory Wool Wrap',2199,'shawls-and-stoles',1],['Textured Wool Pullover',2299,'handmade-sweaters',1],
 ['Cable Knit Winter Pullover',1199,'machine-knitted-sweaters',2],['Ribbed Knit Cardigan',1399,'machine-knitted-sweaters',2],['Everyday Knit Sweater',1099,'machine-knitted-sweaters',2],['Classic Winter Knit',1299,'machine-knitted-sweaters',2],
 ['Mountain Dawn Art Print',1299,'paintings-and-art',3],['Valley Watercolour Study',2599,'paintings-and-art',3],['Himalayan Meadow Painting',3199,'paintings-and-art',3],['Woodland Sketch Print',1199,'paintings-and-art',3],
 ['Wildflower Honey — 250g',349,'ghee-and-natural-foods',4],['Mountain Honey Gift Jar',699,'ghee-and-natural-foods',4],['Traditional Ghee — 250g',449,'ghee-and-natural-foods',4],['Ghee and Honey Gift Set',1099,'gift-hampers',4],
 ['Carved Keepsake Box',1299,'handicrafts',5],['Woven Craft Basket',999,'handicrafts',5],['Artisan Craft Gift Box',1899,'gift-hampers',5],['Handmade Decorative Basket',1199,'handicrafts',5],
 ['Wooden Serving Board',799,'home-decor',6],['Carved Wooden Coasters',599,'home-decor',6],['Wooden Desk Organiser',1099,'home-decor',6],['Wooden Decorative Bowl',999,'home-decor',6],
 ['Woollen Mountain Cap',599,'himachali-caps',7],['Winter Wool Scarf',699,'shawls-and-stoles',7],['Woven Wool Beanie',549,'himachali-caps',7],['Classic Woollen Stole',1299,'shawls-and-stoles',7],
 ['Crafted Home Gift Hamper',2199,'gift-hampers',5],['Candle and Home Gift Box',1799,'gift-hampers',0],['Knitwear Winter Gift Set',1999,'gift-hampers',2],['Handwoven Shawl Gift Set',2399,'gift-hampers',1],
];
if (products.length !== 50) throw new Error('Invalid seed specification');
function save() { const tmp = `${manifestPath}.tmp`; fs.writeFileSync(tmp, JSON.stringify(manifest,null,2), {mode:0o600}); fs.renameSync(tmp,manifestPath); fs.chmodSync(manifestPath,0o600); }
let manifest;
if (fs.existsSync(manifestPath)) {
  manifest = JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  if (manifest.version !== 1 || !/^[a-f0-9]{12}$/.test(manifest.seedId)) throw new Error('Unrecognized private seed manifest; refusing to continue.');
} else {
  const seedId=crypto.randomBytes(6).toString('hex');
  manifest={version:1,seedId,vendors:makers.map(([businessName,tag])=>({businessName,email:`demo.${tag}.${seedId}@example.test`,password:pass(),created:false,decisionDone:false})),customers:Array.from({length:20},(_,i)=>({email:`demo.customer${String(i+1).padStart(2,'0')}.${seedId}@example.test`,password:pass(),created:false})),products:{}};
  save();
}
async function request(route, {method='GET',token,body,retries=0}={}) {
  if (cancelled) throw new Error('Seed cancelled after another operation failed');
  let response;
  try { response=await fetch(`${base}${route}`,{method,headers:{...(token?{Authorization:`Bearer ${token}`} : {}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)}); }
  catch { throw new Error(`${method} ${route}: network failure (check the local backend)`); }
  if (response.status===429 && retries<12) {
    const seconds=Math.max(5,Number(response.headers.get('retry-after'))||61);
    console.log(`Rate limit reached for ${route}; waiting ${seconds} seconds.`);
    await delay(seconds*1000+250);
    return request(route,{method,token,body,retries:retries+1});
  }
  let data; try {data=await response.json();} catch {data={};}
  if (!response.ok) { const error=new Error(`${method} ${route}: HTTP ${response.status}`); error.status=response.status; throw error; }
  return data;
}
async function login(email,password) { return request('/auth/login',{method:'POST',body:{email,password}}); }
async function logout(token) { if(token) await request('/auth/logout',{method:'POST',token}); }
function intended(i) { return i<35?'PUBLISHED':i<41?'PENDING_APPROVAL':i<46?'DRAFT':'REJECTED'; }
async function ensureCategories(admin) {
  let existing=await request('/admin/categories',{token:admin}); const ids={};
  for (const [name,slug,parentSlug] of categories) {
    const parentId=parentSlug ? ids[parentSlug] : null;
    let hit=existing.find(c=>c.slug===slug);
    if (hit && (hit.name!==name || (hit.parentId||null)!==parentId)) throw new Error(`Category conflict for ${slug}; existing data left untouched.`);
    if(!hit) { hit=await request('/admin/categories',{method:'POST',token:admin,body:{name,slug,...(parentId?{parentId}:{})}}); existing.push(hit); }
    ids[slug]=hit.id;
  }
  console.log(`Categories checked: ${Object.keys(ids).length}.`); return ids;
}
async function ensureCustomers() {
  let made=0;
  for (const customer of manifest.customers) {
    if (customer.created) continue;
    let auth;
    try { auth=await request('/auth/register',{method:'POST',body:{email:customer.email,password:customer.password}}); }
    catch(error) { if(error.status!==409)throw error; auth=await login(customer.email,customer.password); if(auth.user.role!=='customer') throw new Error('Customer account collision; refusing to continue.'); }
    customer.created=true; save(); made++; await logout(auth.accessToken);
    console.log(`Customer accounts ready: ${manifest.customers.filter(c=>c.created).length}/20.`);
  }
  return made;
}
async function ensureVendorsAndProducts(admin,ids) {
  let madeVendors=0, madeProducts=0;
  for (let vi=0;vi<manifest.vendors.length;vi++) {
    const vendor=manifest.vendors[vi];
    if(!vendor.created) {
      try { await request('/vendor/applications',{method:'POST',body:{businessName:vendor.businessName,email:vendor.email,password:vendor.password}}); }
      catch(error) { if(error.status!==409)throw error; }
    }
    const auth=await login(vendor.email,vendor.password);
    if(auth.user.role!=='vendor') throw new Error('Vendor account collision; refusing to continue.');
    const own=await request('/vendor/application',{token:auth.accessToken});
    if(own.businessName!==vendor.businessName) throw new Error('Vendor business name does not match private manifest; refusing to continue.');
    if(!vendor.created){vendor.created=true; madeVendors++;save();}
    const desired=vi<8?'APPROVED':vi<10?'SUBMITTED':'REJECTED';
    const list=await request('/admin/vendor-applications',{token:admin});
    const hits=list.filter(a=>a.email===vendor.email && a.businessName===vendor.businessName);
    if(hits.length!==1) throw new Error('Could not uniquely verify vendor application; refusing decision.');
    if(!vendor.decisionDone && desired!=='SUBMITTED') {
      if(hits[0].status==='SUBMITTED') await request(`/admin/vendor-applications/${hits[0].id}/${desired==='APPROVED'?'approve':'reject'}`,{method:'PATCH',token:admin});
      else if(hits[0].status!==desired) throw new Error('Application has an unexpected reviewed status; left untouched.');
      vendor.decisionDone=true; save();
    }
    if(vi<8){
      const ownProducts=await request('/vendor/products',{token:auth.accessToken});
      for(let i=0;i<products.length;i++){
        const [name,rupees,categorySlug,owner]=products[i]; if(owner!==vi)continue;
        const marker=`[marketplace-seed:${manifest.seedId}:${i}]`; const matching=ownProducts.filter(p=>p.demoReference===marker || p.description.includes(marker));
        let entry=manifest.products[i];
        if(matching.length>1 || (entry && matching.length===1 && matching[0].id!==entry.id)) throw new Error(`Duplicate or mismatched demo product ${i}; left untouched.`);
        if(entry && matching.length===0) throw new Error(`Tracked demo product ${i} is missing or its marker changed; left untouched.`);
        let product=matching[0];
        if(!product){
          const body={name,description:`Fictional development listing for marketplace testing. ${marker}`,pricePaise:rupees*100,stock:i===2?0:i===5?2:5+(i%24),categoryId:ids[categorySlug],imageUrl:'/images/demo/craft-still-life-dev.png',...(intended(i)==='DRAFT'?{saveAsDraft:true}:{})};
          product=await request('/vendor/products',{method:'POST',token:auth.accessToken,body}); madeProducts++;
        }
        if(!entry){entry={id:product.id,decisionDone:false};manifest.products[i]=entry;save();}
        if(!entry.decisionDone) {
          const target=intended(i);
          if(target==='PUBLISHED'||target==='REJECTED'){
            if(product.status==='PENDING_APPROVAL') await request(`/admin/products/${product.id}/${target==='PUBLISHED'?'approve':'reject'}`,{method:'PATCH',token:admin});
            else if(product.status!==target) throw new Error(`Unexpected demo product status for ${i}; left untouched.`);
          } else if(product.status!==target) throw new Error(`Unexpected demo product status for ${i}; left untouched.`);
          entry.decisionDone=true;save();
        }
      }
    }
    await logout(auth.accessToken);
    console.log(`Vendor applications ready: ${vi+1}/${manifest.vendors.length}; products tracked: ${Object.keys(manifest.products).length}/50.`);
  }
  return {madeVendors,madeProducts};
}
async function main(){
  const adminAuth=await login(process.env.DEV_ADMIN_EMAIL,process.env.DEV_ADMIN_PASSWORD);
  if(adminAuth.user.role!=='admin') throw new Error('Configured administrator credentials do not belong to an admin.');
  const target=await request('/admin/vendors/development-target',{token:adminAuth.accessToken});
  if(target.environment!=='development'||!['127.0.0.1','localhost'].includes(target.host)||target.port!==27018||target.database!=='pahadora') throw new Error('Running API is not connected to the expected local development database; refusing all writes.');
  const ids=await ensureCategories(adminAuth.accessToken);
  // Separate throttled routes progress concurrently without bypassing throttling.
  let vendors, customers;
  try { [vendors,customers]=await Promise.all([ensureVendorsAndProducts(adminAuth.accessToken,ids),ensureCustomers()]); }
  catch (error) { cancelled=true; throw error; }
  const stats={vendorsTracked:manifest.vendors.length,approvedVendors:8,pendingApplications:2,rejectedApplications:1,productsTracked:Object.keys(manifest.products).length,requestedProducts:{published:35,pending:6,draft:5,rejected:4},customersTracked:manifest.customers.filter(c=>c.created).length,newVendors:vendors.madeVendors,newProducts:vendors.madeProducts,newCustomers:customers,categories:categories.length};
  const qa=`DEMO_LIVE_BROWSER_TEST=1\nDEMO_ADMIN_EMAIL=${process.env.DEV_ADMIN_EMAIL}\nDEMO_ADMIN_PASSWORD=${process.env.DEV_ADMIN_PASSWORD}\nDEMO_VENDOR_A_EMAIL=${manifest.vendors[0].email}\nDEMO_VENDOR_A_PASSWORD=${manifest.vendors[0].password}\nDEMO_VENDOR_B_EMAIL=${manifest.vendors[1].email}\nDEMO_VENDOR_B_PASSWORD=${manifest.vendors[1].password}\n`;
  fs.writeFileSync(qaPath,qa,{mode:0o600}); fs.chmodSync(qaPath,0o600);
  await logout(adminAuth.accessToken);
  console.log(`Seed summary (tracked requested states, not an inventory recount): ${JSON.stringify(stats)}`);
  console.log('Private development account details are in backend/.env.demo-marketplace.json (mode 600); never commit or use in production.');
}
main().catch(error=>{console.error(`Seed stopped: ${error.message}. Existing records were not rolled back; rerun after resolving the cause.`);process.exitCode=1;});
