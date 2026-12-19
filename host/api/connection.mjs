// Only managed connections pass through this endpoint. Ordinary keys stay in the runner.
import { createDecipheriv, createHmac, timingSafeEqual } from 'node:crypto'
import { Sandbox } from '@vercel/sandbox'

export function ticket(hash, broker) {
  return createHmac('sha256', broker)
    .update('connection/v1/' + hash)
    .digest('hex')
}

export function unseal({ value, model, tenant, user }, secret) {
  if (!tenant || !user || !model || !/^gym1\.[\w-]{39,1024}$/.test(value)) throw Error()
  const packet = Buffer.from(value.slice(5), 'base64url')
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'base64url'), packet.subarray(0, 12))
  cipher.setAAD(Buffer.from(JSON.stringify([tenant, user, model])))
  cipher.setAuthTag(packet.subarray(-16))
  const plain = Buffer.concat([cipher.update(packet.subarray(12, -16)), cipher.final()])
  const { key, expires } = JSON.parse(plain.toString())
  if (
    !Number.isSafeInteger(expires) ||
    expires <= Date.now() ||
    typeof key !== 'string' ||
    !/^[!-~]{12,1024}$/.test(key)
  )
    throw Error()
  return key
}

export default async function connection(req, res) {
  res.setHeader('Cache-Control', 'private, no-store')
  try {
    const { hash } = req.body
    const auth = req.headers.authorization
    if (
      req.method !== 'POST' ||
      !/^[a-f0-9]{64}$/.test(hash) ||
      !/^Bearer [a-f0-9]{64}$/.test(auth) ||
      !timingSafeEqual(Buffer.from(auth.slice(7)), Buffer.from(ticket(hash, process.env.GYM_BROKER)))
    )
      throw Error()
    const running = await Sandbox.get({ name: 'gym-' + hash.slice(0, 28) })
    if (running.tags?.gym !== hash || running.status !== 'running') throw Error()
    return res.json({ key: unseal(req.body, process.env.GYM_CONNECTION_WRAP) })
  } catch {
    return res.status(403).end()
  }
}
