// The public site sends a session digest only. GMS and provider secrets never pass through this launcher.
import { Sandbox } from '@vercel/sandbox'
import { readFileSync } from 'node:fs'
import { runnerFiles } from '../assets.mjs'
import { setTimeout as sleep } from 'node:timers/promises'
const port = 4242
const allow = ['*.workday.com', '*.workdaycdn.com', '*.myworkdaycdn.com',
  'api.openai.com','api.anthropic.com','generativelanguage.googleapis.com']

export default async function session(req, res) {
  res.setHeader('Cache-Control','private, no-store')
  if (req.method !== 'POST' || !process.env.GYM_BROKER || req.headers.authorization !== 'Bearer '+process.env.GYM_BROKER)
    return res.status(403).end()
  const {hash, end} = req.body || {}
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return res.status(400).end()
  const name = 'gym-'+hash.slice(0,28)
  let box, phase = 'capacity'
  try {
    if (end) {
      const running = await Sandbox.get({name})
      if (running.tags?.gym !== hash) return res.status(403).end()
      if (running.status === 'running') await running.stop()
      return res.json({ended:true})
    }
    const snapshotId=process.env.CHROME_SNAPSHOT
    if (!snapshotId) throw Error('Browser image required')
    box = await Sandbox.create({name, persistent:false, ports:[port], tags:{gym:hash},
      source:{type:'snapshot',snapshotId}, networkPolicy:{allow},
      resources:{vcpus:1},timeout:25*60*1000, region:'iad1'})
    phase='source'
    const dir = process.cwd()+'/runner'
    await box.writeFiles(runnerFiles.map(path=>({path,content:readFileSync(dir+'/'+path)})))
    phase='browser'
    const check=await box.runCommand({cmd:'node',args:['--input-type=module','-e',
      "import {chromium} from 'playwright-core';const browser=await chromium.launch();await browser.close()"
    ]})
    if(check.exitCode)throw Error()
    phase='startup'
    await box.runCommand({cmd:'node',args:['server.mjs'],env:{GYM_SESSION_HASH:hash},detached:true})
    const endpoint = box.domain(port)
    for(let attempt=0;attempt<15;attempt++){
      await sleep(400)
      const r = await fetch(endpoint+'/state',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(4000)}).catch(()=>null)
      if (r?.status===403)return res.json({endpoint})
    }
    throw Error()
  } catch (e) {
    if(box) await box.stop().catch(()=>{})
    console.warn('Browser unavailable',phase,e?.status ?? '')
    return res.status(503).json({phase})
  }
}
