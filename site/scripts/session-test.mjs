// Exercise the bundled Worker and actual D1 schema without provisioning browsers.
import { DB } from './database.mjs'
import worker from '../dist/server/index.js'
import assert from 'node:assert/strict'
import { createHash, createCipheriv, randomBytes } from 'node:crypto'

const origin = 'https://gym.example.chatgpt.site'
const identity={'oai-authenticated-user-id':'test'}
const env = { DB, GYM_VAULT_KEY:randomBytes(32).toString('hex'), BUCKET:{}, GYM_BROKER:'test', LAUNCHER:'https://test.invalid/launch' }
const post = (path,cookie='',from=origin,body={}) => worker.fetch(new Request(origin+path,{
  method:'POST', headers:{...identity,origin:from,cookie,'content-type':'application/json'}, body:JSON.stringify(body)
}),env)
const live = cookie => worker.fetch(new Request(origin+'/live.jpg',{headers:{...identity,cookie}}),env)
const launches = new Set()
const runners = []
let checks=0
let canStop = false, creditStatus = 200, extended = 0
const received = []
globalThis.fetch = async (url, init) => {
  assert.equal(init.redirect,'manual')
  if (url===env.LAUNCHER) {
    assert.equal(init.headers.Authorization,'Bearer test')
    const {hash,end,renew,intervals,check}=JSON.parse(init.body)
    if (end) return Response.json({ended:canStop && launches.delete(hash)})
    assert(intervals >= 1)
    if (creditStatus!==200)return Response.json({phase:'credits'},{status:creditStatus})
    if(check){ checks++; return Response.json({}) }
    if(renew){
      assert(launches.has(hash))
      extended++
      return Response.json({expires:renew+300000})
    }
    launches.add(hash)
    runners.push(JSON.parse(init.body).runner)
    return Response.json({endpoint:'https://'+hash+'.vercel.run',expires:Date.now()+300000})
  }
  const hash=new URL(url).hostname.split('.')[0]
  assert(launches.has(hash))
  if(url.endsWith('.png'))return new Response(null,{status:404})
  if(url.includes('/start'))return Response.json({compatible:url.endsWith('/start/13')})
  if (url.endsWith('/signin') || url.endsWith('/key')) {
    const value = JSON.parse(init.body)
    assert(!init.headers.Cookie && !value.sealed && !value.remember)
    received.push(value)
    if(value.password==='rejected')return Response.json({error:'Rejected'},{status:400})
    return Response.json({})
  }
  if (url.endsWith('live.jpg'))return new Response('image',{headers:{'Content-Type':'image/jpeg'}})
  if (url.endsWith('/state')) return Response.json({hosted:true,supportsReset:true,
    runs:[{id:'normal'},{id:'test',reset:{status:'verified'}}]})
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
creditStatus=503
assert.match((await (await post('/session')).json()).error,/verify included/)
creditStatus=402
assert.match((await (await post('/session')).json()).error,/included hosting/)
assert.equal(launches.size,0)
creditStatus=200
// Concurrent requests may share the value but never depend on another request's I/O.
const states=await Promise.all([post('/state'),post('/state')])
for(const res of states)assert.equal((await res.json()).enabled,true)
assert(checks>=1 && checks<=2)
const cached=checks
assert.equal((await (await post('/state')).json()).enabled,true)
assert.equal(checks,cached)
const [first,second]=await Promise.all([start(),start()])
assert.notEqual(first,second)
const missing=await worker.fetch(new Request(origin+'/'+'a'.repeat(36)+'-1.png',{headers:{...identity,cookie:first}}),env)
assert.equal(missing.status,404)
assert.equal(missing.headers.get('set-cookie'),null)
const oldTab=await (await post('/state',first)).json()
assert.equal((await post('/start',first)).status,409)
const launch=await worker.fetch(new Request(origin+'/start',{method:'POST',
  headers:{...identity,origin,cookie:first,'content-type':'application/json','X-Gym-Replay':'13'},body:'{}'}),env)
assert((await launch.json()).compatible)
assert.deepEqual(oldTab.runs,[])
assert(!oldTab.supportsReset)
// A previous tab must not overwrite the shared archive with a stripped copy.
const stale=await worker.fetch(new Request(origin+'/state',{method:'POST',
  headers:{...identity,origin,cookie:first,'content-type':'application/json','X-Gym-Replay':'11'},body:'{}'}),env)
assert.deepEqual((await stale.json()).runs,[])
const modern=await (await worker.fetch(new Request(origin+'/state',{method:'POST',
  headers:{...identity,origin,cookie:first,'content-type':'application/json','X-Gym-Replay':'13'},body:'{}'}),env)).json()
assert.equal(modern.runs[1].reset.status,'verified')
assert(modern.supportsReset)
// Private replay routes use the same identity as the live browser. Losing
// the runner exposes an interrupted checkpoint, never a successful reset.
const account=(await (await post('/state')).json()).account
const objects=new Map()
env.BUCKET={put:(k,v)=>objects.set(k,v),get:k=>new Response(objects.get(k))}
const record=(key)=>worker.fetch(new Request(origin+'/record/run/progress',{method:'POST',
  headers:{'X-Gym-Runner':key},body:JSON.stringify({id:'run',model:'openai',task:'Verify',steps:[],start:1,
    password:'private',result:'Done',reset:{status:'verified',integrity:{ok:true}}})}),env)
const history=async(path='',data={})=>(await worker.fetch(new Request(origin+'/history'+path,{method:'POST',
  headers:{...identity,origin,'content-type':'application/json','X-Gym-Account':account},body:JSON.stringify(data)}),env)).json()
assert.equal((await record('invalid')).status,403)
assert.equal((await record(runners[0])).status,200)
assert.deepEqual((await history()).runs,[])
const other=await worker.fetch(new Request(origin+'/live.jpg',{headers:{cookie:first,'oai-authenticated-user-id':'other'}}),env)
assert.equal(other.status,410)
const [one,two]=runners, tenant='a'.repeat(64), series='b'.repeat(64), fingerprint='c'.repeat(64)
const checkpoint = (runner,op,extra={}) => worker.fetch(new Request(origin+'/checkpoint',{
  method:'POST',headers:{'X-Gym-Runner':runner},
  body:JSON.stringify({op,tenant,attempt:runner,exclusive:true,series,scope:'d'.repeat(64),fingerprint,...extra})
}),env)
const check = async (...args) => (await checkpoint(...args)).status
assert.equal((await post('/checkpoint',first)).status,403)
assert.equal(await check(first.split('=')[1],'acquire'),403)
assert.equal(await check(one,'acquire'),200)
assert.equal(await check(two,'acquire',{exclusive:false}),409)
assert.equal(await check(two,'compare'),403)
assert.equal(await check(one,'compare'),200)
assert.equal(await check(one,'release',{attempt:two}),200)
assert.equal(await check(two,'acquire'),409)
assert.equal(await check(one,'release'),200)
assert.equal(await check(two,'acquire'),200)
assert.equal(await check(two,'compare',{fingerprint:tenant}),409)
const watch={resource:'Financial_Management.Get_Cost_Centers',task:tenant,series:'e'.repeat(64),scope:'f'.repeat(64)}
const list=async task=>(await (await checkpoint(two,'list',{task})).json()).resources
assert.equal(await check(two,'compare',{...watch,resource:'sensitive text'}),400)
assert.equal(await check(two,'compare',watch),200)
assert.deepEqual(await list(tenant),[watch.resource])
assert.deepEqual(await list(series),[watch.resource])
assert.equal(await check(two,'verified',watch),200)
assert.deepEqual(await list(series),[])
assert.deepEqual(await list(tenant),[watch.resource])
const browser={resource:'browser',task:series,series:one,scope:two}
const late={...watch,series:'7'.repeat(64),task:'8'.repeat(64),resource:'Compensation.Get_Compensation_Grades'}
assert.equal(await check(two,'discover',late),200)
assert.deepEqual(await list(late.task),[late.resource])
assert.deepEqual(await list(series),[])
assert.equal(await check(two,'compare',{...late,series:'9'.repeat(64),fingerprint:tenant}),200)
assert.equal(await check(two,'verified',{...late,series:'9'.repeat(64),fingerprint:tenant}),200)
assert.equal(await check(two,'compare',browser),200)
assert.deepEqual(await list(series),['browser'])
assert.equal(await check(two,'verified',browser),200)
assert.deepEqual(await list(series),[])
assert.equal(await check(two,'compare',{series:one,fingerprint:tenant}),409)
assert.equal(await check(two,'compare'),200)
assert.equal(await check(two,'verified'),200)
assert.equal(await check(two,'compare',{series:one}),200)
assert.equal(await check(two,'verified',{series:one}),200)
assert.equal(await check(two,'compare',{fingerprint:tenant}),409)
assert.equal(await check(two,'release'),200)
assert.equal(await check(one,'acquire',{exclusive:false}),200)
assert.equal(await check(two,'acquire'),409)
assert.equal(await check(two,'acquire',{exclusive:false}),200)
assert.equal(await check(two,'release'),200)
assert.equal((await post('/grade',first)).status,404)
assert.equal((await post('/import',first)).status,404)
const others=await Promise.all(Array.from({length:7},()=>start()))
assert.equal(launches.size,9)
canStop=true
for(const cookie of others)assert.equal((await post('/end',cookie)).status,200)
canStop=false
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
const retry = await post('/end',first)
assert.equal(retry.status,503)
assert(!retry.headers.has('set-cookie'))
assert.equal(launches.size,2)
canStop = true
assert.equal((await post('/end', first)).status,200)
assert.equal(await check(one,'acquire'),403)
assert.equal((await record(one)).status,403)
const interrupted=await history('/run/trace')
assert.equal(interrupted.reset.status,'blocked')
assert(!interrupted.reset.integrity && !interrupted.result && !interrupted.password)
assert.match((await history()).runs[0].error,/interrupted/)
for(let i=0;i<102;i++){
  const id='run-'+i
  DB.prepare("INSERT INTO replay(account,id,source,started,summary,complete) VALUES(?,?,'import',1,?,1)")
    .bind(account,id,JSON.stringify({id})).run()
}
const batch=await history(), remainder=await history('',{before:batch.before})
assert.equal(new Set([...batch.runs,...remainder.runs].map(r=>r.id)).size,103)
console.log('Verified identity binding, interrupted replay recovery and paging through tied timestamps.')
assert.equal(await check(two,'acquire'),200)
assert.equal(await check(two,'compare',{fingerprint:tenant}),409)
assert.equal(await check(two,'release'),200)
assert.deepEqual(await (await post('/signin',attach(second),origin,replay)).json(),{})
assert.deepEqual(await (await post('/key',attach(second),origin,{model:'claude',sealed:modelToken})).json(),{})
assert.deepEqual(received.slice(n),[login,key])

// The sign-in cookie and the current account must agree. Device cookies
// are only required when transferring a previous browser's encrypted saves.
const vault = (path,body={},cookie=second,who=identity,guard=account) =>
  worker.fetch(new Request(origin+path,{method:'POST',headers:{...who,origin,cookie,
    'content-type':'application/json','X-Gym-Account':guard},body:JSON.stringify(body)}),env)
const listSaved = async()=> (await (await vault('/connections')).json()).saved
const use = {vault:'use',tenant:login.tenant}
const foreign={'oai-authenticated-user-id':'other'}
const foreignAccount=(await (await vault('/state',{},'',foreign)).json()).account
assert.equal((await post('/connections')).status,403)
assert.equal((await vault('/connections',{},'',{})).status,403)
assert.equal((await vault('/signin',{...login,vault:'save',password:'rejected'})).status,400)
assert.deepEqual(await listSaved(),[])
const link=[{id:'login',...replay},{id:'claude',sealed:modelToken}]
assert.equal((await vault('/connections',{link})).status,400)
assert.equal((await vault('/connections',{link},attach(second),foreign,foreignAccount)).status,400)
assert.equal((await vault('/connections',{link},attach(second))).status,200)
assert.deepEqual(await listSaved(),[{id:'claude',tenant:null},{id:'login',tenant:'example'}])
assert.equal((await vault('/connections',{remove:'login'},second,foreign)).status,403)
assert.deepEqual((await (await vault('/connections',{},'',foreign,foreignAccount)).json()).saved,[])
assert.equal((await vault('/signin',use,second,foreign,foreignAccount)).status,410)
assert.equal((await vault('/signin',use,second,identity,foreignAccount)).status,400)
assert.equal((await vault('/signin',{...use,tenant:'wrong'})).status,400)
assert.equal((await vault('/key',{model:'openai',vault:'use'})).status,400)
assert.deepEqual(await (await vault('/signin',use)).json(),{})
assert.deepEqual(await (await vault('/key',{model:'claude',vault:'use'})).json(),{})
assert.deepEqual(received.slice(n+3),[login,key])
const replacement={...key,key:'replacement-test-only'}
assert.deepEqual(await (await vault('/key',{...replacement,vault:'save'})).json(),{saved:true})
assert.deepEqual((await (await vault('/connections',{link},attach(second))).json()).linked,[])
assert.equal((await vault('/key',{model:'claude',vault:'use'})).status,200)
assert.deepEqual(received.at(-1),replacement)
const stored=DB.prepare('SELECT * FROM gym_connection WHERE account=?').bind(account).all().results
assert.doesNotMatch(JSON.stringify(stored),/fictional|test-only|example-only-not-real/)
DB.prepare("UPDATE gym_connection SET sealed=? WHERE account=? AND id='login'").bind(stored.find(r=>r.id==='claude').sealed,account).run()
assert.equal((await vault('/signin',use)).status,400)
await vault('/connections',{remove:'claude'})
assert.equal((await vault('/key',{model:'claude',vault:'use'})).status,400)
await vault('/connections',{remove:'login'})
assert.deepEqual(await listSaved(),[])
// The original, pre-account format lacks an account prefix. Only one
// account may claim it, even on a shared browser.
const iv=randomBytes(12)
const cipher=createCipheriv('aes-256-gcm',Buffer.from(device.split(';')[0].split('=')[1],'hex'),iv)
cipher.setAAD(Buffer.from('/signin/example'))
const legacy=Buffer.concat([iv,cipher.update(JSON.stringify(login)),cipher.final(),cipher.getAuthTag()]).toString('base64')
const transfer={link:[{id:'login',tenant:login.tenant,sealed:legacy,legacy:true}]}
assert.equal((await vault('/connections',transfer,attach(second))).status,200)
assert.equal((await vault('/connections',transfer,attach(second),foreign,foreignAccount)).status,400)
assert.equal((await vault('/signin',use)).status,200)
assert.deepEqual(received.at(-1),login)
console.log('Verified private account saves, cross-device use, legacy transfer, rejection, replacement and removal.')
assert.equal((await post('/forget',attach(second),'https://foreign.example')).status,403)
assert.match((await post('/forget',attach(second))).headers.get('set-cookie'),/^__Host-gym-device=; .*Max-Age=0/)
console.log('Verified saved login and keys, opt-out, rejection, tamper detection, scope and device isolation, reuse and forgetting.')
assert.equal((await live(first)).status,410)
assert.equal((await live(second)).status,200)
const digest=createHash('sha256').update('Bearer '+second.split('=')[1]).digest('hex')
const extend=(hash)=>worker.fetch(new Request(origin+'/renew',{method:'POST',headers:{'X-Gym-Renew':hash}}),env)
assert.equal((await extend('invalid')).status,403)
assert.equal((await extend('0'.repeat(64))).status,410)
assert.equal((await post('/renew',second)).status,403)
await DB.prepare('UPDATE browser_session SET requests=4801,started=?').bind(Date.now()-3600000).run()
assert.equal((await post('/state',second)).status,200)
const later=()=>DB.prepare('UPDATE browser_session SET renew_after=0,expires=?').bind(Date.now()+90000).run()
await later()
const renewals=await Promise.all([extend(digest),extend(digest)])
assert.equal(renewals.filter(r=>r.ok).length,1)
assert.equal(extended,1)
assert((await (await post('/state',second)).json()).expires>Date.now()+300000)
for(let i=0;i<7;i++){
  await later()
  assert((await extend(digest)).ok)
}
creditStatus=402
await later()
assert.equal((await extend(digest)).status,429)
assert.equal((await post('/state',second)).status,200)
assert.equal((await post('/end',second)).status,200)
assert.equal((await extend(digest)).status,410)
creditStatus=200
for(let i=0;i<30;i++)await post('/end',await start())
assert.equal(launches.size,0)
console.log('Verified concurrent browsers, rolling credit checks, renewal, closure, and more than 24 launches.')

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
for (const icon of ['mic', 'wallet', 'trash-2', 'pause', 'play', 'maximize-2', 'shield-check', 'x', 'check'])
  await asset('/icons/' + icon + '.svg', 'image/svg+xml')
const html=await (await asset('/','text/html')).text()
assert.match(html, /rel="icon"[^>]*href="\/favicon\.svg"/)
for(const path of ['/favicon.svg','/gym.svg','/runs.svg']) await asset(path,'image/svg+xml')
assert.doesNotMatch(html,/practice|sample replay|example1|demo/i)
for (const path of ['/configuration.json','/sample.json']) assert.equal((await worker.fetch(new Request(origin+path),env)).status,403)
console.log('Verified Workday-only UI and assets.')
