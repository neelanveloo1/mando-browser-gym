// Exercise the bundled Worker and actual D1 schema without provisioning browsers.
import { DB } from './database.mjs'
import worker from '../dist/server/index.js'
import assert from 'node:assert/strict'

const origin = 'https://gym.example'
const env = { DB, GYM_BROKER:'test', LAUNCHER:'https://test.invalid/launch', BROWSER_UNTIL:Date.now()+60000 }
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
const [first,second]=await Promise.all([start(),start()])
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
env.BROWSER_UNTIL=0
const state = await post('/state')
assert.equal(state.status,200)
assert.equal((await state.json()).hosted,true)
assert.equal((await post('/session')).status,503)
console.log('Verified same-origin launches, private frames, termination, concurrency, hourly limits and pilot expiry.')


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
