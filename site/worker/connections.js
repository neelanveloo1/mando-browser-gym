// The original device key lives in an HttpOnly cookie. Hosted account saves
// use a separate Sites secret that never enters D1 or the browser runner.
const deviceKey = (req) => req.headers.get('Cookie')?.match(/(?:^|; *)__Host-gym-device=([a-f0-9]{64})(?:;|$)/)?.[1]
const utf8 = new TextEncoder()
const ids = ['login', 'claude', 'openai', 'gemini']
const scope = (account, id, tenant) => (account || '') + (id === 'login' ? '/signin/' + tenant : '/key/' + id)

async function crypt(secret, context, { body, sealed }) {
  if (!/^[a-f0-9]{64}$/.test(secret)) throw Error()
  const bytes = Uint8Array.from(secret.match(/../g), (pair) => parseInt(pair, 16))
  const key = await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
  const params = { name: 'AES-GCM', additionalData: utf8.encode(context) }
  if (sealed !== undefined) {
    const value = Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0))
    const plain = await crypto.subtle.decrypt({ ...params, iv: value.slice(0, 12) }, key, value.slice(12))
    return new TextDecoder().decode(plain)
  }
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt({ ...params, iv }, key, utf8.encode(body))
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(ciphertext)))
}

function validate(id, tenant, data) {
  if (!ids.includes(id)) throw Error()
  if (id === 'login') {
    if (
      typeof tenant !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(tenant) ||
      data.tenant !== tenant ||
      typeof data.user !== 'string' ||
      !data.user.trim() ||
      typeof data.password !== 'string' ||
      !data.password
    )
      throw Error()
    return JSON.stringify({ tenant, user: data.user, password: data.password })
  }
  if (data.model !== id || typeof data.key !== 'string' || !/^[!-~]{12,1024}$/.test(data.key)) throw Error()
  return JSON.stringify({ model: id, key: data.key })
}

const context = (account, id, tenant) => 'gym/v1/' + scope(account, id, tenant)
async function prepareSave(env, account, id, tenant, data, replace) {
  const body = validate(id, tenant, data)
  const sealed = await crypt(env.GYM_VAULT_KEY, context(account, id, tenant), { body })
  // Persist only after the private runner accepts the connection.
  const conflict = replace ? 'DO UPDATE SET tenant=excluded.tenant,sealed=excluded.sealed' : 'DO NOTHING'
  const save = () =>
    env.DB.prepare(
      'INSERT INTO gym_connection(account,id,tenant,sealed) VALUES(?,?,?,?) ON CONFLICT(account,id) ' +
        conflict +
        ' RETURNING id',
    )
      .bind(account, id, tenant, sealed)
      .first()
  return { body, save }
}

export async function credential(req, path, account, env) {
  const { remember, sealed, vault, ...fields } = await req.json()
  const login = path === '/signin',
    id = login ? 'login' : fields.model,
    tenant = login ? fields.tenant : null
  if (!login && id === 'login') throw Error()
  if (typeof (login ? tenant : id) !== 'string' || !(login ? tenant : id)) throw Error()
  const body = JSON.stringify(fields)
  if (body.length > 12000) throw Error()
  if (vault) {
    if (!account || req.headers.get('X-Gym-Account') !== account || sealed || remember) throw Error()
    if (vault === 'save') return prepareSave(env, account, id, tenant, fields, true)
    if (vault !== 'use') throw Error()
    const row = await env.DB.prepare('SELECT tenant,sealed FROM gym_connection WHERE account=? AND id=?')
      .bind(account, id)
      .first()
    if (!row || row.tenant !== tenant) throw Error()
    const value = await crypt(env.GYM_VAULT_KEY, context(account, id, tenant), row)
    return { body: validate(id, tenant, JSON.parse(value)) }
  }
  if (!sealed && !remember) return { body }
  const device = deviceKey(req)
  const label = scope(account, id, tenant)
  if (sealed) return { body: await crypt(device, label, { sealed }) }
  const secret =
    device || Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
  return { body, token: await crypt(secret, label, { body }), secret }
}

// Only saved status and the selected tenant go back to the signed-in user.
export async function connections(req, env, account, digest) {
  const { remove, link } = await req.json()
  const { DB } = env
  const linked = []
  if (remove && link) throw Error()
  if (ids.includes(remove))
    await DB.prepare('DELETE FROM gym_connection WHERE account=? AND id=?').bind(account, remove).run()
  if (link) {
    const device = deviceKey(req)
    if (!device || !Array.isArray(link) || link.length > 4) throw Error()
    const saves = []
    for (const { id, tenant = null, sealed, legacy } of link) {
      if (!sealed || !ids.includes(id) || (id !== 'login' && tenant !== null)) throw Error()
      const label = scope(legacy ? null : account, id, tenant)
      const body = await crypt(device, label, { sealed })
      const { save } = await prepareSave(env, account, id, tenant, JSON.parse(body), false)
      saves.push(save)
    }
    if (link.some((r) => r.legacy)) {
      const owner = await DB.prepare(
        `INSERT INTO gym_device_claim(device,account) VALUES(?,?)
        ON CONFLICT(device) DO UPDATE SET account=excluded.account WHERE account=excluded.account RETURNING account`,
      )
        .bind(await digest('legacy/' + device), account)
        .first()
      if (!owner) throw Error()
    }
    for (const save of saves) {
      const inserted = await save()
      if (inserted) linked.push(inserted.id)
    }
  }
  const { results } = await DB.prepare('SELECT id,tenant FROM gym_connection WHERE account=?').bind(account).all()
  return { enabled: /^[a-f0-9]{64}$/.test(env.GYM_VAULT_KEY), saved: results, linked }
}
