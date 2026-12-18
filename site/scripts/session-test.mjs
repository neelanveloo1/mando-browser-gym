// Exercise the bundled Worker and actual D1 schema without provisioning browsers.
import { DB } from './database.mjs'
import worker from '../dist/server/index.js'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'

const origin = 'https://gym.example'
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'P-256'})
const env = { DB, GYM_BROKER:'test', LAUNCHER:'https://test.invalid/launch',
  GYM_CREDIT_KEY:publicKey.export({format:'der',type:'spki'}).toString('base64') }
const clock=Date.now()
let checked=clock-10000
const credit=(allowed,at=++checked,tamper=false)=>{
  const body=JSON.stringify({checked:at,allowed})
  const sig=sign('sha256',Buffer.from(body),{key:privateKey,dsaEncoding:'ieee-p1363'})
  return worker.fetch(new Request(origin+'/credits',{method:'POST',headers:{'X-Gym-Signature':sig.toString('base64')},
    body:tamper?body+' ':body}),env)
}
const post = (path,cookie='',from=origin,body={}) => worker.fetch(new Request(origin+path,{
  method:'POST', headers:{origin:from,cookie,'content-type':'application/json'}, body:JSON.stringify(body)
}),env)
const live = cookie => worker.fetch(new Request(origin+'/live.jpg',{headers:{cookie}}),env)
const launches = new Set()
let canStop = false, overTransferLimit = false
const received = []
globalThis.fetch = async (url, init) => {
  assert.equal(init.redirect,'manual')
  if (url===env.LAUNCHER) {
    assert.equal(init.headers.Authorization,'Bearer test')
    const {hash,end}=JSON.parse(init.body)
    if (end) return Response.json({ended:canStop && launches.delete(hash)})
    launches.add(hash)
    return Response.json({endpoint:'https://'+hash+'.vercel.run'})
  }
  const hash=new URL(url).hostname.split('.')[0]
  assert(launches.has(hash))
  if (url.endsWith('/signin') || url.endsWith('/key')) {
    const value = JSON.parse(init.body)
    assert(!init.headers.Cookie && !value.sealed && !value.remember)
    received.push(value)
    if(value.password==='rejected')return Response.json({error:'Rejected'},{status:400})
    return Response.json({})
  }
  if(overTransferLimit && url.endsWith('/state'))return Response.json({error:'This session reached its transfer limit.'},{status:429})
  if (url.endsWith('live.jpg'))return new Response('image',{headers:{'Content-Type':'image/jpeg'}})
  return Response.json({hosted:true})
}
assert.equal((await post('/session','','https://foreign.example')).status,403)
assert.equal((await live('')).status,410)
assert.equal(launches.size,0)
const start = async () => {
  const r=await post('/session')
  assert.equal(r.status,200)
  const cookie = r.headers.get('set-cookie')
  assert.match(cookie,/Secure; SameSite=Strict; HttpOnly/)
  return cookie.split(';')[0]
}
assert.equal((await post('/session')).status,503)
assert.equal((await post('/credits')).status,403)
assert.match((await (await post('/state')).json()).paused,/credit check/)
assert.equal((await credit(true,checked,true)).status,403)
assert.equal((await credit(true,clock-3600001)).status,400)
assert.equal((await credit('yes')).status,400)
assert.equal((await credit(false)).status,200)
assert.equal((await credit(true,checked-1)).status,409)
assert.match((await (await post('/session')).json()).error,/included hosting/)
assert.equal(launches.size,0)
assert.equal((await credit(true)).status,200)
// More historical reservations than the entire old pilot must not block a new browser.
for(let i=0;i<32;i++)await DB.prepare('INSERT INTO browser_session(hash,started,expires) VALUES(?,?,0)').bind('old'+i,clock-7200000).run()
const [first,second]=await Promise.all([start(),start()])
assert.equal((await credit(false)).status,200)
const paused=await (await post('/state')).json()
assert.equal(paused.enabled,false)
assert.match(paused.paused,/included hosting/)
assert.equal((await post('/session',first)).status,200)
assert.equal((await post('/state',first)).status,200)
assert.equal((await credit(true)).status,200)
assert.equal((await (await post('/state')).json()).enabled,true)
assert.notEqual(first,second)
assert.equal((await post('/grade',first)).status,404)
assert.equal((await post('/import',first)).status,404)
assert.equal((await post('/session')).status,429)
assert.equal((await live(first)).headers.get('content-type'),'image/jpeg')
// A credential is saved only after success. Each record requires the device
// cookie and the exact same endpoint and tenant or model.
const login = {tenant:'example',user:'fictional',password:'test-only'}
const key = {model:'claude',key:'example-only-not-real'}
const save = (path,cookie,fields) => post(path,cookie,origin,{...fields,remember:true})
const once = await post('/signin',first,origin,login)
assert.deepEqual(await once.json(),{})
assert(!once.headers.has('set-cookie'))
const rejected = await save('/signin',first,{...login,password:'rejected'})
assert.equal(rejected.status,400)
assert(!rejected.headers.has('set-cookie'))
assert(!(await rejected.json()).sealed)
const accepted = await save('/signin',first,login)
const device = accepted.headers.get('set-cookie')
assert.match(device,/^__Host-gym-device=[a-f0-9]{64}; Path=\/; Secure; SameSite=Strict; HttpOnly; Max-Age=31536000/)
const attach = session => session+'; '+device.split(';')[0]
const token = (await accepted.json()).sealed
assert(token && !token.includes(login.password))
const modelToken = (await (await save('/key',attach(first),key)).json()).sealed
assert(modelToken && !modelToken.includes(key.key))
const replay = {tenant:login.tenant,sealed:token}
const n = received.length
assert.equal((await post('/signin',second,origin,replay)).status,400)
assert.equal((await post('/signin',attach(second),origin,{...replay,tenant:'another'})).status,400)
assert.equal((await post('/signin',attach(second),origin,{...replay,sealed:token.slice(4)})).status,400)
assert.equal((await post('/key',attach(second),origin,{model:'openai',sealed:modelToken})).status,400)
assert.equal((await post('/key',attach(second),origin,{model:'example',sealed:token})).status,400)
assert.equal(received.length,n)
overTransferLimit = true
const archived = await (await post('/state',first)).json()
assert(archived.transferLimit && archived.expires && !archived.enabled)
assert.deepEqual(archived.runs,[])
overTransferLimit = false
const retry = await post('/end',first)
assert.equal(retry.status,503)
assert(!retry.headers.has('set-cookie'))
assert.equal(launches.size,2)
canStop = true
assert.equal((await post('/end', first)).status,200)
assert.deepEqual(await (await post('/signin',attach(second),origin,replay)).json(),{})
assert.deepEqual(await (await post('/key',attach(second),origin,{model:'claude',sealed:modelToken})).json(),{})
assert.deepEqual(received.slice(n),[login,key])
assert.equal((await post('/forget',attach(second),'https://foreign.example')).status,403)
assert.match((await post('/forget',attach(second))).headers.get('set-cookie'),/^__Host-gym-device=; .*Max-Age=0/)
console.log('Verified saved login and keys, opt-out, rejection, tamper detection, scope and device isolation, reuse and forgetting.')
assert.equal((await live(first)).status,410)
assert.equal((await live(second)).status,200)
await DB.prepare('UPDATE browser_session SET requests=? WHERE expires>0').bind(4800).run()
assert.equal((await post('/state',second)).status,410)
assert.equal(launches.size,0)
for (let n=0;n<4;n++)await post('/end',await start())
assert.equal((await post('/session')).status,429)
assert.equal(launches.size,0)
// A stale approval freezes new starts. A fresh approval restores service.
await DB.prepare('UPDATE browser_session SET started=?').bind(clock-7200000).run()
await DB.prepare('UPDATE browser_credit SET checked=?').bind(clock-3600001).run()
assert.equal((await post('/session')).status,503)
assert.equal((await credit(true)).status,200)
const active=await start()
const pair=await Promise.all([post('/session'),post('/session')])
assert.deepEqual(pair.map(r=>r.status).sort(),[200,429])
assert.equal((await post('/end',active)).status,200)
assert.equal((await post('/end',pair.find(r=>r.ok).headers.get('set-cookie').split(';')[0])).status,200)
assert.equal((await credit(true)).status,200)
for(let i=0;i<30;i++){
  await DB.prepare('UPDATE browser_session SET started=?').bind(clock-7200000).run()
  await post('/end',await start())
}
assert.equal(launches.size,0)
delete env.GYM_CREDIT_KEY
assert.equal((await post('/session')).status,503)
console.log('Verified signed credit checks, renewals, concurrent reservations, session cleanup and launches past 24.')


const asset = async (path, mime) => {
  const response = await worker.fetch(new Request(origin + path),env)
  assert.equal(response.status,200,path)
  assert(response.headers.get('content-type').startsWith(mime), path)
  return response
}
const app=await (await asset('/app.js','text/javascript')).text()
assert.doesNotMatch(app,/^import\s/m)
assert.match(app,/apiWrites/)
assert.equal((await worker.fetch(new Request(origin+'/runs.js'),env)).status,403)
for (const icon of ['mic', 'wallet', 'trash-2', 'pause', 'play', 'maximize-2', 'shield-check', 'arrow-up', 'check'])
  await asset('/icons/' + icon + '.svg', 'image/svg+xml')
const html=await (await asset('/','text/html')).text()
assert.match(html, /rel="icon"[^>]*href="\/favicon\.svg"/)
await asset('/favicon.svg','image/svg+xml')
assert.doesNotMatch(html,/practice|sample replay|example1|demo/i)
for (const path of ['/configuration.json','/sample.json']) assert.equal((await worker.fetch(new Request(origin+path),env)).status,403)
console.log('Verified Workday-only UI and assets.')
