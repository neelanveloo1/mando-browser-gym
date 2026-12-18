// D1 holds short-lived routing data and the last signed credit check.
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
const methods=new Set(['/state','/start','/key','/connect','/signin','/decision','/home','/disconnect','/end','/forget'])
const expired = () => json({expired:true,error:'Session ended. Start a fresh browser to continue.'},410,cookie('',0))
const enabled = env => !!env.launch || !!(env.GYM_BROKER && env.LAUNCHER && env.GYM_CREDIT_KEY)
const hour = 3600000
const decode = s => Uint8Array.from(atob(s), c => c.charCodeAt(0))

async function updateCredits(req, env) {
  const signature = req.headers.get('X-Gym-Signature')
  if (!env.GYM_CREDIT_KEY || signature?.length !== 88 || Number(req.headers.get('Content-Length')) > 256)
    return fail('Invalid credit update.',403)
  const body = await req.text()
  try {
    const key = await crypto.subtle.importKey('spki',decode(env.GYM_CREDIT_KEY),
      {name:'ECDSA',namedCurve:'P-256'},false,['verify'])
    if (body.length > 256 || !await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,
      decode(signature),new TextEncoder().encode(body))) return fail('Invalid credit update.',403)
  } catch {return fail('Invalid credit update.',403)}
  const {checked,allowed} = JSON.parse(body)
  const now = Date.now()
  if (!Number.isSafeInteger(checked) || typeof allowed!=='boolean' ||
      checked > now + 60000 || checked <= now - hour) return fail('Invalid credit update.')
  const saved = await env.DB.prepare(
    `INSERT INTO browser_credit(id,checked,allowed) VALUES(1,?,?)
     ON CONFLICT(id) DO UPDATE SET checked=excluded.checked,allowed=excluded.allowed
     WHERE excluded.checked>browser_credit.checked RETURNING checked`
  ).bind(checked,allowed?1:0).first()
  if (!saved) return fail('Outdated credit update.',409)
  await env.DB.prepare('DELETE FROM browser_session WHERE started<=? AND expires<=?').bind(now-hour,now).run()
  return json(saved)
}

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

async function broker(env,hash,end=false){
  if(env.launch)return env.launch(hash,end)
  const r=await fetch(env.LAUNCHER,{
    method:'POST', redirect:'manual', headers:{Authorization:'Bearer '+env.GYM_BROKER,'Content-Type':'application/json'},
    body:JSON.stringify({hash,end})
  })
  if (!r.ok)throw Error('Launcher HTTP '+r.status)
  const data=await r.json()
  if(!end && !/^https:\/\/[a-z0-9-]+\.vercel\.run$/.test(data.endpoint))throw Error()
  return data
}
async function launchPause(env) {
  if(env.launch)return
  if(!enabled(env))return {status:503,message:'Hosted browsers are offline. Saved runs are still available.'}
  const credit=await env.DB.prepare('SELECT allowed FROM browser_credit WHERE checked>?').bind(Date.now()-hour).first()
  if(!credit)return {status:503,message:'Waiting for a fresh hosting credit check. Saved runs are still available.'}
  if(!credit.allowed)return {status:429,message:'New browsers are paused to stay within included hosting credits. Saved runs are still available.'}
}

async function create(env) {
  if(!enabled(env))return fail('Hosted browsers are offline.',503)
  const id=encode(crypto.getRandomValues(new Uint8Array(32)))
  const hash=await digest(id), now=Date.now(),expires=now+25*60000
  // Reserve atomically. Each allocated VM can serve many tasks within its session.
  const reserved=await env.DB.prepare(
    `INSERT INTO browser_session(hash,started,expires) SELECT ?,?,?
     WHERE (SELECT COUNT(*) FROM browser_session WHERE expires>?)<2
     AND (SELECT COUNT(*) FROM browser_session WHERE started>?)<6
     AND (? OR EXISTS (SELECT 1 FROM browser_credit WHERE checked>? AND allowed=1))
     RETURNING hash`
  ).bind(hash,now,expires,now,now-hour,env.launch?1:0,now-hour).first()
  if(!reserved){
    const pause=await launchPause(env)
    if(pause)return fail(pause.message,pause.status)
    return fail('Browsers are busy. Reuse an open session or try again later.',429)
  }
  try{
    const {endpoint}=await broker(env,hash)
    await env.DB.prepare('UPDATE browser_session SET endpoint=? WHERE hash=?').bind(endpoint,hash).run()
    return json({expires},200,cookie(id,Math.max(1, Math.floor((expires-Date.now())/1000))))
  }catch(error){
    console.error('Browser launch failed',/^Launcher HTTP \d+$/.test(error.message)?error.message:error.name)
    await env.DB.prepare('UPDATE browser_session SET expires=0 WHERE hash=?').bind(hash).run()
    return fail('Chrome could not start. Check availability and try again.',503)
  }
}

async function route(req,env) {
  const {pathname:path,origin}=new URL(req.url)
  if(path==='/credits' && req.method==='POST')return updateCredits(req,env)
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
    if(path==='/state'){
      const pause=await launchPause(env)
      return json({...initial,hosted:!env.launch,enabled:!pause,paused:pause?.message})
    }
    if(path==='/session')return create(env)
    return expired()
  }
  const hash=await digest(id)
  const session=await env.DB.prepare('UPDATE browser_session SET requests=requests+1 WHERE hash=? AND expires>? RETURNING endpoint,expires,requests').bind(hash,Date.now()).first()
  if(!session?.endpoint)return expired()
  if(path==='/end' || session.requests>4800){
    // Keep a retry path until the launcher confirms that the browser has stopped.
    const stopped=await broker(env,hash,true).catch(()=>null)
    if(!stopped?.ended)return fail('Could not confirm that the browser stopped. Try End session again.',503)
    await env.DB.prepare('UPDATE browser_session SET expires=0,endpoint=NULL WHERE hash=?').bind(hash).run()
    return path==='/end'?json({ended:true,stopped:true},200,cookie('',0)):expired()
  }
  if(path==='/session')return json({expires:session.expires})
  if(Number(req.headers.get('Content-Length'))>20000)return fail('Request too large.',413)
  let connection
  if (path==='/signin' || path==='/key') {
    try {connection=await credential(req,path)}
    catch {return fail('Could not unlock this saved connection. Enter it again.')}
  }
  const res=await fetch(session.endpoint+path,{
    method:req.method,redirect:'manual',headers:{Authorization:'Bearer '+id,'Content-Type':'application/json'},
    duplex:'half',body:frame?undefined:connection?.body ?? req.body
  })
  if(res.status===403||res.status===404||res.status===410)return expired()
  if(frame && res.status===204)return new Response(null,{status:204,headers})
  const type=path==='/live.jpg'?'image/jpeg':'image/png'
  if(frame && res.ok && res.headers.get('Content-Type')===type)return new Response(res.body,{headers:{...headers,'Content-Type':type}})
  if(!res.headers.get('Content-Type')?.includes('application/json'))return fail('Browser temporarily unavailable.',503)
  const result=await res.json()
  if(path==='/state' && res.status===429 && result.error==='This session reached its transfer limit.')
    return json({...initial,hosted:!env.launch,expires:session.expires,enabled:false,transferLimit:true})
  if(path==='/state')result.expires=session.expires
  if(res.ok && connection?.token)return json({sealed:connection.token},200,connection.headers)
  return json(result,res.status)
}
export default {async fetch(req,env){
  try {return await route(req,env)}
  catch (error) {console.error('Route failed',error.name);return fail('The browser is unavailable. Please try again.',503)}
}}
