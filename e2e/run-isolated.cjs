// Run browser tests without stopping or changing existing development servers.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pahadora-e2e-'));
// Each run needs independent Playwright outputs: parallel runs must not delete
// each other's active traces or overwrite their HTML report.
const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'pahadora-e2e-artifacts-'));
const children = [];
function freePort(){return new Promise((resolve,reject)=>{const server=net.createServer();server.on('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});}
async function waitFor(url, child){for(let i=0;i<120;i++){if(child.exitCode!==null)throw new Error(`Server exited before starting: ${url}`);try{const response=await fetch(url);if(response.status<500)return;}catch{}await new Promise(resolve=>setTimeout(resolve,500));}throw new Error(`Timed out waiting for ${url}`);}
function copyApp(source, dest){fs.mkdirSync(dest,{recursive:true});for(const name of ['app','public','package.json','tsconfig.json','next.config.ts','next-env.d.ts']){const from=path.join(source,name);if(fs.existsSync(from))fs.cpSync(from,path.join(dest,name),{recursive:true});}fs.symlinkSync(path.join(source,'node_modules'),path.join(dest,'node_modules'),'dir');}
async function main(){
  const [apiPort,websitePort,adminPort,vendorPort]=await Promise.all([freePort(),freePort(),freePort(),freePort()]);
  const env={...process.env,PLAYWRIGHT_HTML_OUTPUT_DIR:path.join(artifacts,'report'),NEXT_PUBLIC_API_URL:`http://127.0.0.1:${apiPort}/api/v1`,NEXT_PUBLIC_ADMIN_URL:`http://127.0.0.1:${adminPort}`,NEXT_PUBLIC_VENDOR_URL:`http://127.0.0.1:${vendorPort}`,NEXT_PUBLIC_STOREFRONT_URL:`http://127.0.0.1:${websitePort}`,E2E_API_PORT:String(apiPort),E2E_WEBSITE_URL:`http://127.0.0.1:${websitePort}`,E2E_ADMIN_URL:`http://127.0.0.1:${adminPort}`,E2E_VENDOR_URL:`http://127.0.0.1:${vendorPort}`};
  const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if(!env.PLAYWRIGHT_CHROMIUM_PATH && fs.existsSync(chrome))env.PLAYWRIGHT_CHROMIUM_PATH=chrome;
  const apps=[['website',path.join(root,'website/apps/storefront'),websitePort],['admin',path.join(root,'admin'),adminPort],['vendor',path.join(root,'vendor'),vendorPort]];
  for(const [name,source,port] of apps){const dest=path.join(temp,name);copyApp(source,dest);const next=require.resolve('next/dist/bin/next',{paths:[source]});const child=spawn(process.execPath,[next,'dev','-H','127.0.0.1','-p',String(port)],{cwd:dest,env,stdio:['ignore','pipe','pipe']});child.stdout.on('data',data=>process.stdout.write(`[${name}] ${data}`));child.stderr.on('data',data=>process.stderr.write(`[${name}] ${data}`));children.push(child);}
  await Promise.all(apps.map(([, ,port],index)=>waitFor(`http://127.0.0.1:${port}`,children[index])));
  const cli=require.resolve('@playwright/test/cli');
  const test=spawn(process.execPath,[cli,'test',...(process.env.E2E_SPEC ? [process.env.E2E_SPEC] : ['e2e/onboarding.spec.cjs','e2e/admin-users.spec.cjs','e2e/impersonation.spec.cjs','e2e/vendor-colour-sweater.spec.cjs']),'--output',path.join(artifacts,'results')],{cwd:path.join(root,'backend'),env,stdio:'inherit'});children.push(test);
  const code=await new Promise((resolve,reject)=>{test.on('error',reject);test.on('exit',resolve);});
  if(code!==0)process.exitCode=code || 1;
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{for(const child of children)if(child.exitCode===null)child.kill('SIGTERM');if(process.exitCode)console.error(`Browser test artifacts: ${artifacts}`);else fs.rmSync(artifacts,{recursive:true,force:true});setTimeout(()=>{fs.rmSync(temp,{recursive:true,force:true});},1000).unref();});
