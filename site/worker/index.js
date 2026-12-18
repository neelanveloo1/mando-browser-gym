// All public requests stay on one origin. Only a hash of each session cookie and
// short-lived routing data enter D1. Browser requests are never logged or retried.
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
const enabled = env => !!env.launch || (!!env.GYM_BROKER && !!env.LAUNCHER && Date.now() < Number(env.BROWSER_UNTIL))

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
async function create(env) {
  if(!enabled(env))return fail('Hosted browsers are offline.',503)
  const id=encode(crypto.getRandomValues(new Uint8Array(32)))
  const hash=await digest(id), now=Date.now(),expires=now+25*60000
  // Reserve atomically before allocating a VM. Even failed starts count against
  // the lifetime cap. The hourly limit is for sessions that run or are starting.
  const reserved=await env.DB.prepare(
    `INSERT INTO browser_session(hash,started,expires) SELECT ?,?,?
     WHERE (SELECT COUNT(*) FROM browser_session WHERE expires>?)<2
     AND (SELECT COUNT(*) FROM browser_session WHERE started>? AND (expires>0 OR requests>0))<6
     AND (SELECT COUNT(*) FROM browser_session)<24 RETURNING hash`
  ).bind(hash,now,expires,now,now-3600000).first()
  if(!reserved)return fail('The pilot has reached its browser limit. Saved runs are still available.',429)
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
    if(path==='/state')return json({...initial,hosted:!env.launch,enabled:enabled(env)})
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
