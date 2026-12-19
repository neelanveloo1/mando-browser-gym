// D1 holds session routing, reservations and comparison digests.
// Browser requests are never logged or retried.
const headers = {
  'Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'",
}
const json = (data,status=200,more={})=>Response.json(data,{status,headers:{...headers,...more}})
const fail = (error,status=400)=>json({error},status)
const cookie = (id,age,name='gym')=>({'Set-Cookie':'__Host-'+name+'='+id+'; Path=/; Secure; SameSite=Strict; HttpOnly; Max-Age='+age})
const encode = b=>Array.from(new Uint8Array(b), x=>x.toString(16).padStart(2,'0')).join('')
const digest = async id=>encode(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('Bearer '+id)))
const methods=new Set(['/state','/start','/rubric','/regrade','/key','/connect','/signin','/decision','/home','/oauth','/disconnect','/end','/forget'])
const expired = () => json({expired:true,error:'Session ended. Start a fresh browser to continue.'},410,cookie('',0))
const platformMax = 24 * 3600000
const unavailable = 'Could not verify included hosting credits. Saved runs are still available.'
const depleted = 'New browsers are paused until included hosting credits renew. Saved runs are still available.'

// The device holds both halves. Only the Worker sees the HttpOnly key.
const deviceCookie = (key) => cookie(key, key ? 31536000 : 0, 'gym-device')
async function credential(req,path) {
  const data = await req.json()
  const {remember, sealed, ...fields} = data
  const scope = path === '/signin' ? fields.tenant : fields.model
  if (typeof scope !== 'string' || !scope) throw Error()
  const body = JSON.stringify(fields)
  if (body.length > 12000) throw Error()
  if (!sealed && !remember) return {body}
  let id = req.headers.get('Cookie')?.match(/(?:^|; *)__Host-gym-device=([a-f0-9]{64})(?:;|$)/)?.[1]
  if (!id && sealed) throw Error()
  id ||= encode(crypto.getRandomValues(new Uint8Array(32)))
  const bytes = Uint8Array.from(id.match(/../g), pair=>parseInt(pair,16))
  const key = await crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt','decrypt'])
  const utf8 = new TextEncoder()
  const params = {name:'AES-GCM',additionalData:utf8.encode(path+'/'+scope)}
  if (sealed) {
    const value = Uint8Array.from(atob(sealed),c=>c.charCodeAt(0))
    const plain = await crypto.subtle.decrypt({...params,iv:value.slice(0,12)},key,value.slice(12))
    return {body:new TextDecoder().decode(plain)}
  }
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt({...params,iv},key,utf8.encode(body))
  return {body,token:btoa(String.fromCharCode(...iv,...new Uint8Array(ciphertext))),headers:deviceCookie(id)}
}

// D1 serializes reservations before the launcher checks shared credit. Hold each
// interval through its runtime and the delay before Vercel reports the charge.
async function broker(env,hash,{origin,end,renew,check,runner}={}){
  if(env.launch)return env.launch(hash,end,runner)
  const now=Date.now(), ticket=crypto.randomUUID()
  let intervals
  if(!end){
    await env.DB.prepare('DELETE FROM browser_interval WHERE issued<?').bind(now-15*60000).run()
    if(!check)await env.DB.prepare('INSERT INTO browser_interval VALUES(?,?)').bind(ticket,now).run()
    intervals=(await env.DB.prepare('SELECT COUNT(*) AS n FROM browser_interval').bind().first()).n + (check ? 1 : 0)
  }
  const r=await fetch(env.LAUNCHER,{
    method:'POST', redirect:'manual', headers:{Authorization:'Bearer '+env.GYM_BROKER,'Content-Type':'application/json'},
    body:JSON.stringify({hash,end,renew,origin,intervals,check,runner})
  })
  const data=await r.json().catch(()=>({}))
  if(!r.ok){
    if(!end && !check && (r.status===402 || data.phase==='credits' || r.status===409))
      await env.DB.prepare('DELETE FROM browser_interval WHERE id=?').bind(ticket).run()
    if(r.status===402)return {error:depleted,status:429}
    if(r.status===409)return {error:'Vercel reached its 24-hour browser limit. Start a fresh session.',status:409}
    if(data.phase==='credits')return {error:unavailable,status:503}
    throw Error('Launcher HTTP '+r.status)
  }
  if(check)return {}
  if(!end && (!Number.isSafeInteger(data.expires) || data.expires<=now))throw Error()
  if(!end && !renew && !/^https:\/\/[a-z0-9-]+\.vercel\.run$/.test(data.endpoint))throw Error()
  return data
}

// Anonymous status is advisory. Launch and renewal always recheck with the launcher.
let preview, refreshAt=0
async function availability(env) {
  if(env.launch)return {enabled:true}
  if(!env.LAUNCHER || !env.GYM_BROKER)return {enabled:false,paused:unavailable}
  if(Date.now()>=refreshAt){
    refreshAt=Date.now()+60000
    preview=broker(env,undefined,{check:true}).catch(()=>({error:unavailable}))
  }
  const {error}=await preview
  return {enabled:!error,paused:error}
}

async function create(env,origin) {
  const id=encode(crypto.getRandomValues(new Uint8Array(32)))
  const hash=await digest(id), now=Date.now()
  await env.DB.prepare('DELETE FROM browser_session WHERE expires<=?').bind(now).run()
  try{
    const runner=encode(crypto.getRandomValues(new Uint8Array(32)))
    const result=await broker(env,hash,{origin,runner})
    if(result.error)return fail(result.error,result.status)
    const {endpoint,expires=Number.MAX_SAFE_INTEGER}=result
    await env.DB.prepare('INSERT INTO browser_session(hash,started,expires,endpoint,runner) VALUES(?,?,?,?,?)')
      .bind(hash,now,expires,endpoint,await digest(runner)).run()
    return json({expires},200,cookie(id,platformMax/1000))
  }catch{
    return fail('Chrome could not start. Check availability and try again.',503)
  }
}

// This capability belongs to the VM. It can only extend its own live session.
async function extend(req,env) {
  const hash=req.headers.get('X-Gym-Renew')
  if(env.launch || !/^[0-9a-f]{64}$/.test(hash))return fail('Invalid renewal.',403)
  const now=Date.now()
  const row=await env.DB.prepare(
    'UPDATE browser_session SET renew_after=? WHERE hash=? AND expires>? AND renew_after<=? RETURNING expires'
  ).bind(now+20000,hash,now,now).first()
  if(!row)return fail('Session ended.',410)
  if(row.expires-Date.now()>120000)return json({expires:row.expires})
  const result=await broker(env,hash,{renew:row.expires})
  if(result.error)return fail(result.error,result.status)
  await env.DB.prepare('UPDATE browser_session SET expires=? WHERE hash=? AND expires=?')
    .bind(result.expires,hash,row.expires).run()
  return json({expires:result.expires})
}

// Only runners can reserve a tenant. A comparison excludes ordinary runs too.
// The starting digest survives a VM crash. No Workday records are sent here.
async function checkpoint(req,{DB}) {
  const key=req.headers.get('X-Gym-Runner')
  const valid=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x)
  if(!valid(key))return fail('Invalid runner.',403)
  const owner=(await DB.prepare('SELECT hash FROM browser_session WHERE runner=? AND expires>?')
    .bind(await digest(key),Date.now()).first())?.hash
  if(!owner)return fail('Invalid runner.',403)
  const {op,tenant,attempt,exclusive,series,scope,fingerprint,task,resource}=await req.json()
  if(!valid(tenant)||!valid(attempt))return fail('Invalid checkpoint.')
  if(op==='release'){
    await DB.prepare('DELETE FROM gym_run WHERE owner=? AND attempt=?').bind(owner,attempt).run()
    return json({ok:true})
  }
  if(op==='acquire'){
    const lock=await DB.prepare(`INSERT OR IGNORE INTO gym_run(owner,tenant,attempt,exclusive)
      SELECT hash,?,?,? FROM browser_session WHERE hash=? AND expires>? AND NOT EXISTS (
        SELECT 1 FROM gym_run r JOIN browser_session s ON s.hash=r.owner
        WHERE r.tenant=? AND s.expires>? AND (r.exclusive=1 OR ?=1)) RETURNING owner`)
      .bind(tenant,attempt,+!!exclusive,owner,Date.now(),tenant,Date.now(),+!!exclusive).first()
    return lock?json({ok:true}):fail('Another run is using this tenant or the session expired. Try again when it finishes.',409)
  }
  const held=await DB.prepare(`SELECT 1 FROM gym_run JOIN browser_session ON owner=hash
    WHERE owner=? AND attempt=? AND tenant=? AND exclusive=1 AND expires>?`)
    .bind(owner,attempt,tenant,Date.now()).first()
  if(!held)return fail('Reservation expired.',403)
  if(op==='list' && valid(task)){
    // Only public operation names and opaque digests persist. Include unfinished restores across tasks.
    const row=await DB.prepare(`SELECT json_group_array(DISTINCT resource) AS resources FROM gym_baseline
      WHERE tenant=? AND resource IS NOT NULL AND (task=? OR task IS NULL)`).bind(tenant,task).first()
    return json({ok:true,resources:JSON.parse(row.resources)})
  }
  if(!valid(series)||!valid(scope)||!valid(fingerprint)||!['compare','verified','discover'].includes(op))return fail('Invalid checkpoint.')
  if(resource!==undefined && (!valid(task) || typeof resource!=='string' ||
    !/^(browser|[\w-]+\.Get_[\w-]+)$/.test(resource)))return fail('Invalid resource.')
  if(op==='discover'){
    if(!resource || resource==='browser')return fail('Invalid resource.')
    await DB.prepare('INSERT OR IGNORE INTO gym_baseline(series,fingerprint,tenant,task,resource) VALUES(?,?,?,?,?)')
      .bind(series,fingerprint,tenant,task,resource).run()
    return json({ok:true})
  }
  if(op==='verified'){
    await DB.prepare('DELETE FROM gym_baseline WHERE series=? AND fingerprint=?').bind(scope,fingerprint).run()
    return json({ok:true})
  }
  // A rejected task must never pin a new baseline to a dirty tenant.
  const conflict=await DB.prepare('SELECT 1 FROM gym_baseline WHERE series IN (?,?) AND fingerprint<>?')
    .bind(scope,series,fingerprint).first()
  if(conflict)return fail('Workday differs from the saved baseline. Restore the original records before comparing again.',409)
  await DB.prepare(`INSERT OR IGNORE INTO gym_baseline(series,fingerprint,tenant,task,resource)
    VALUES(?,?,?,NULL,?),(?,?,?,?,?)`)
    .bind(scope,fingerprint,resource?tenant:null,resource??null,series,fingerprint,resource?tenant:null,task??null,
      resource==='browser'?null:resource??null).run()
  return json({ok:true})
}

async function route(req,env) {
  const {pathname:path,origin}=new URL(req.url)
  if(path==='/checkpoint' && req.method==='POST')return checkpoint(req,env)
  if(path==='/renew' && req.method==='POST')return extend(req,env)
  const file=Object.hasOwn(assets,path)?assets[path]:null
  if(file && ['GET','HEAD'].includes(req.method)){
    const [type,content]=file
    const body=type==='font/woff2'?Uint8Array.from(atob(content), c=>c.charCodeAt(0)):content
    return new Response(req.method==='HEAD'?null:body,{headers:{...headers,'Content-Type':type}})
  }
  const frame = req.method==='GET' && (path==='/live.jpg' || /^\/[a-f0-9-]{36}-\d+\.png$/.test(path))
  if(!frame && (req.method!=='POST'||req.headers.get('origin')!==origin||req.headers.get('content-type')!=='application/json'))return fail('Same-origin requests only.',403)
  if(!frame && !methods.has(path) && path!=='/session')return fail('Unknown request.',404)
  if(path==='/forget')return json({},200,deviceCookie(''))
  const id=req.headers.get('Cookie')?.match(/(?:^|; *)__Host-gym=([0-9a-f]{64})(?:;|$)/)?.[1]
  if(!id){
    if(path==='/state')return json({...initial,hosted:!env.launch,...await availability(env)})
    if(path==='/session')return create(env,origin)
    return expired()
  }
  const hash=await digest(id)
  const session=await env.DB.prepare('SELECT endpoint,expires,runner FROM browser_session WHERE hash=? AND expires>?').bind(hash,Date.now()).first()
  if(!session?.endpoint)return expired()
  const current=req.headers.get('X-Gym-Replay')==='9'
  if(['/start','/rubric','/regrade'].includes(path) && !current)return fail('Refresh the gym before starting another run.',409)
  if(path==='/start' && !session.runner)return fail('End this older browser in Connections, then run the task again.',409)
  if(path==='/end'){
    // Keep a retry path until the launcher confirms that the browser has stopped.
    const stopped=await broker(env,hash,{end:true}).catch(()=>null)
    if(!stopped?.ended)return fail('Could not confirm that the browser stopped. Try End session again.',503)
    await env.DB.prepare('DELETE FROM browser_session WHERE hash=?').bind(hash).run()
    return json({ended:true,stopped:true},200,cookie('',0))
  }
  if(path==='/session')return json({expires:session.expires})
  if(Number(req.headers.get('Content-Length'))>(['/start','/regrade'].includes(path)?262144:20000))return fail('Request too large.',413)
  let connection
  if (path==='/signin' || path==='/key') {
    try {connection=await credential(req,path)}
    catch {return fail('Could not unlock this saved connection. Enter it again.')}
  }
  // Old runners must reject new starts, even if a visitor bypasses the UI version check.
  const res=await fetch(session.endpoint+(path==='/start'?'/start/9':path),{
    method:req.method,redirect:'manual',headers:{Authorization:'Bearer '+id,'Content-Type':'application/json'},
    duplex:'half',body:frame?undefined:connection?.body ?? req.body
  })
  if(res.status===403||res.status===404||res.status===410)return expired()
  if(frame && res.status===204)return new Response(null,{status:204,headers})
  const type=path==='/live.jpg'?'image/jpeg':'image/png'
  if(frame && res.ok && res.headers.get('Content-Type')===type)return new Response(res.body,{headers:{...headers,'Content-Type':type}})
  if(!res.headers.get('Content-Type')?.includes('application/json'))return fail('Browser temporarily unavailable.',503)
  const result=await res.json()
  if(path==='/state'){
    result.expires=session.expires
    // Older tabs mirror finished runs into the same IndexedDB and discard reset fields.
    if(!current){
      result.supportsReset=false
      result.autoReset=false
      if(result.runs)result.runs=result.runs.filter(r=>!r.reset && !Object.hasOwn(r,'judge'))
    }
  }
  if(res.ok && connection?.token)return json({sealed:connection.token},200,connection.headers)
  return json(result,res.status)
}
export default {async fetch(req,env){
  try {return await route(req,env)}
  catch (error) {console.error('Route failed',error.name);return fail('The browser is unavailable. Please try again.',503)}
}}
