// Build from a clean VM with no ports, cookies, user inputs or tenant state.
import {Sandbox} from '@vercel/sandbox'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const box=await Sandbox.create({persistent:false,timeout:18*60*1000,resources:{vcpus:1},region:'iad1'})
async function run(cmd,args,sudo=false){
  const result=await box.runCommand({cmd,args,sudo})
  console.log(args[0],result.exitCode)
  if(result.exitCode!==0)throw Error((await result.stderr()).slice(-900))
}
try {
  await box.writeFiles(['package.json','package-lock.json'].map(path=>({path,content:readFileSync('runner/'+path)})))
  await run('npm',['ci','--ignore-scripts','--no-audit','--no-fund'])
  await run('./node_modules/.bin/playwright-core',['install-deps','chromium'],true)
  await run('./node_modules/.bin/playwright-core',['install','chromium','--only-shell'])
  await run('node',['--input-type=module','-e',"import {chromium} from 'playwright-core'; const b=await chromium.launch({headless:true});await b.close()"])
  const shot=await box.snapshot({expiration:14*86400000})
  console.log(shot.snapshotId,shot.status,shot.sizeBytes,shot.expiresAt)
} catch(e) {
  await box.stop().catch(()=>{})
  console.error(String(e.message).slice(-1000))
  process.exitCode=1
}
