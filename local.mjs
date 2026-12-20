// Loopback-only entry point. The public Worker still owns all routing and cookies.
import http from 'node:http'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runnerSource } from './host/assets.mjs'
import worker from './site/dist/server/index.js'
import { DB } from './site/scripts/database.mjs'

const sessions = new Map()
async function launch(hash, end, runner) {
  if (end) {
    const child = sessions.get(hash)
    if (child) {
      child.kill()
      await once(child, 'exit')
    }
    return { ended: true }
  }
  const dir = mkdtempSync(join(tmpdir(), 'mando-gym-'))
  const { HOME, PATH, GYM_CHROME, PLAYWRIGHT_BROWSERS_PATH, USERPROFILE, LOCALAPPDATA, SystemRoot } = process.env
  const child = fork(new URL('./server.mjs', import.meta.url), {
    env: {
      HOME,
      PATH,
      GYM_CHROME,
      PLAYWRIGHT_BROWSERS_PATH,
      USERPROFILE,
      LOCALAPPDATA,
      SystemRoot,
      GYM_SESSION_HASH: hash,
      GYM_RUNNER_SHA256: runnerSource(import.meta.dirname, true).sha256,
      GYM_RUNNER: runner,
      GYM_CHECKPOINT_URL: 'http://127.0.0.1:' + server.address().port + '/checkpoint',
      GYM_DATA: dir,
    },
  })
  sessions.set(hash, child)
  child.once('exit', () => {
    sessions.delete(hash)
    DB.prepare('DELETE FROM browser_session WHERE hash=?').bind(hash).run()
    rmSync(dir, { recursive: true, force: true })
  })
  const [port] = await Promise.race([
    once(child, 'message'),
    once(child, 'exit').then(() => {
      throw Error('Runner exited during startup')
    }),
  ])
  return { endpoint: 'http://127.0.0.1:' + port }
}

const server = http.createServer(async (req, res) => {
  // A dedicated hostname keeps the session cookie off unrelated localhost apps.
  const host = 'mando-gym.localhost:' + server.address().port
  const internal = req.url === '/checkpoint' && req.headers.host === '127.0.0.1:' + server.address().port
  if ((!internal && req.headers.host !== host) || !req.url.startsWith('/')) return res.writeHead(403).end()
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > 20000) return res.writeHead(413).end()
      chunks.push(chunk)
    }
    const request = new Request('http://' + host + req.url, {
      method: req.method,
      headers: req.headers,
      body: size ? Buffer.concat(chunks) : undefined,
    })
    const response = await worker.fetch(request, { DB, launch })
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()))
  } catch {
    res.writeHead(400).end()
  }
})
server.listen(Number(process.env.PORT || 4317), '127.0.0.1', () => {
  console.log('Mando CONFIG Gym  http://mando-gym.localhost:' + server.address().port)
})
function shutdown() {
  server.close()
  for (const child of sessions.values()) child.kill()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
