// The account comes from Sites or the VM's session, never the submitted trace.
// The index is small enough to search without downloading screenshots or code.
import { snapshot, clickCount } from '../../public/runs.js'

function summary(r) {
  const { steps, diff, approvals, reset, result, ...fields } = r
  return JSON.stringify({
    ...fields,
    stepCount: steps.length,
    clicks: clickCount(r),
    changed: diff?.reduce((sum, set) => sum + set.rows.length, 0),
    approvalCount: approvals?.length,
    reset: reset && { ...reset, journal: undefined, integrity: undefined, changes: undefined },
  })
}
function grade(value) {
  if (!value || !['pass', 'fail'].includes(value.verdict) || typeof value.note !== 'string' || value.note.length > 2000)
    return null
  const { verdict, note, wrong } = value
  return JSON.stringify({
    verdict,
    note,
    wrong: verdict === 'fail' && Number.isSafeInteger(wrong) && wrong > 0 ? wrong : null,
    at: Date.now(),
  })
}
export async function archive(req, { DB, BUCKET }, account, source, { json, fail, headers }) {
  if (!account) return fail('Sign in to access your runs.', 401)
  const path = new URL(req.url).pathname
  if (path === '/history') {
    const { before } = await req.json()
    const { results } = await DB.prepare(
      `SELECT id,started,summary,review FROM replay
      WHERE account=? AND (started,id)<(?,?) AND (complete=1 OR
        (source!='import' AND NOT EXISTS(SELECT 1 FROM browser_session WHERE hash=source AND expires>?)))
      ORDER BY started DESC,id DESC LIMIT 100`,
    )
      .bind(account, before?.started ?? Number.MAX_SAFE_INTEGER, before?.id ?? '', Date.now())
      .all()
    const last = results.at(-1)
    return json({
      runs: results.map((row) => ({ ...JSON.parse(row.summary), review: JSON.parse(row.review) })),
      before: results.length === 100 ? { started: last.started, id: last.id } : null,
    })
  }
  const match = /^\/(record|history)\/([a-zA-Z0-9_-]{1,80})\/(progress|trace|review|delete|\d{1,8})$/.exec(path)
  const missing = () => fail('Replay unavailable.', 404)
  if (!match) return missing()
  const [, route, id, part] = match
  const prefix = account + '/' + id + '/'
  const row = await DB.prepare('SELECT source, complete, review, summary FROM replay WHERE account=? AND id=?')
    .bind(account, id)
    .first()
  if (route === 'record') {
    if (!source || (row && row.source !== source)) return fail('Replay already exists.', 409)
    if (row?.complete) return json({ saved: true })
    if (part === 'progress' || part === 'trace') {
      const value = await req.json()
      if (
        value.id !== id ||
        !['claude', 'openai', 'gemini'].includes(value.model) ||
        !Number.isSafeInteger(value.start) ||
        typeof value.task !== 'string' ||
        value.task.length > 2000 ||
        !Array.isArray(value.steps) ||
        (value.frame != null && (!Number.isInteger(value.frame) || value.frame > value.steps.length))
      )
        return fail('Invalid replay.')
      const r = snapshot(value)
      delete r.review
      if (typeof r.oauth !== 'boolean') delete r.oauth
      const complete = part === 'trace'
      if (complete && !Number.isSafeInteger(r.end)) return fail('Missing run end.')
      if (!complete) {
        r.end = r.steps.at(-1)?.at || r.start
        r.error = 'Recording interrupted. Check Workday before retrying.'
        if (r.reset) r.reset = { ...r.reset, status: 'blocked', integrity: undefined, message: r.error }
        delete r.result
      }
      const index = summary(r)
      if (index.length > 250000) return fail('Run summary too large.', 413)
      await BUCKET.put(prefix + part, JSON.stringify(r))
      await DB.prepare(
        `INSERT INTO replay(account,id,source,started,summary,complete,review) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(account,id) DO UPDATE SET summary=excluded.summary,complete=excluded.complete,review=excluded.review
        WHERE replay.source=excluded.source AND replay.complete=0`,
      )
        .bind(account, id, source, r.start, index, +complete, complete ? grade(value.review) : null)
        .run()
      if (complete && row) await BUCKET.delete(prefix + 'progress')
      return json({ saved: complete })
    }
    if (!row || !/^\d+$/.test(part)) return missing()
    if (source === 'import' && !(+part <= JSON.parse(row.summary).frame)) return missing()
    const image = await req.arrayBuffer()
    if (image.byteLength < 8 || new DataView(image).getUint32(0) !== 0x89504e47) return fail('Invalid screen.')
    await BUCKET.put(prefix + part, image)
    return json({})
  }
  if (!row) return missing()
  if (part === 'delete') {
    if (
      !row.complete &&
      (await DB.prepare('SELECT 1 FROM browser_session WHERE hash=? AND expires>?')
        .bind(row.source, Date.now())
        .first())
    )
      return fail('Wait for recording to finish.', 409)
    for (;;) {
      const { objects, truncated } = await BUCKET.list({ prefix, limit: 500 })
      if (objects.length) await BUCKET.delete(objects.map((o) => o.key))
      if (!truncated) break
    }
    await DB.prepare('DELETE FROM replay WHERE account=? AND id=?').bind(account, id).run()
    return json({})
  }
  if (part === 'review') {
    const review = grade(await req.json())
    if (!review) return fail('Invalid grade.')
    const changed = await DB.prepare('UPDATE replay SET review=? WHERE account=? AND id=? RETURNING id')
      .bind(review, account, id)
      .first()
    return changed ? json(JSON.parse(review)) : missing()
  }
  if (part === 'progress') return missing()
  const trace = part === 'trace'
  const object = await BUCKET.get(prefix + (trace && !row.complete ? 'progress' : part))
  if (!object) return missing()
  if (trace) return json({ ...(await object.json()), review: JSON.parse(row.review) })
  return new Response(object.body, { headers: { ...headers, 'Content-Type': 'image/png' } })
}
