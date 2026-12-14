// Build temporary copies so running development servers keep their .next directories.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pahadora-build-'));
const apps = [['website','website/apps/storefront'], ['admin','admin'], ['vendor','vendor']];
function copyApp(source, dest) {
  fs.mkdirSync(dest, {recursive:true});
  for (const name of ['app','public','package.json','tsconfig.json','next.config.ts','next-env.d.ts']) {
    const from=path.join(source,name);
    if(fs.existsSync(from))fs.cpSync(from,path.join(dest,name),{recursive:true});
  }
  fs.symlinkSync(path.join(source,'node_modules'),path.join(dest,'node_modules'),'dir');
}
async function main() {
  for (const [name,relative] of apps) {
    const source=path.join(root,relative),dest=path.join(temp,name);
    copyApp(source,dest);
    const next=require.resolve('next/dist/bin/next',{paths:[source]});
    console.log(`\nBuilding ${name} in an isolated directory`);
    const child=spawn(process.execPath,[next,'build'],{cwd:dest,env:process.env,stdio:'inherit'});
    const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);});
    if(code!==0)throw new Error(`${name} build failed with exit code ${code}`);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>fs.rmSync(temp,{recursive:true,force:true}));
