import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { verify, verifyBlocked } from '../evidence/check.mjs'
import { extract } from '../evidence/extract.mjs'

const read = (name) => JSON.parse(readFileSync(new URL('../evidence/' + name + '.json', import.meta.url)))

test('the archive checker detects broken receipts, incomplete usage, cost and timestamp changes', () => {
  for (const change of [
    (r) => {
      r.agentWait = -1
    },
    (r) => {
      r.setupWait = r.waitMs + 1
    },
    (r) => {
      r.steps.at(-2).at = r.agentEnd + 1
    },
    (r) => {
      r.steps[0].type = 'unknown'
    },
    (r) => {
      r.approvals[0] = 'unrecognized'
    },
    (r) => r.journal.pop(),
    (r) => {
      r.journal[1].target = r.exportSHA256
    },
    (r) => {
      r.journal[1].after = r.final
    },
    (r) => {
      r.journal[0].status = 'unverified'
    },
    (r) => {
      r.final = r.taskSHA256
    },
    (r) => {
      r.usage.missing++
    },
    (r) => {
      r.estimatedUSD += 0.01
    },
    (r) => {
      r.steps[1].at = r.start
    },
    (r) => {
      r.steps = r.steps.filter((s) => s.type !== 'code')
    },
  ]) {
    const r = read('handoff-gemini')
    verify(r)
    change(r)
    assert.throws(() => verify(r))
  }
  const legacy = read('calendar-claude')
  legacy.journal.reverse()
  assert.throws(() => verify(legacy, true))
})

test('private fields are omitted and unknown journal operations stop extraction', () => {
  const r = read('calendar-openai')
  const sensitive = 'private canary'
  const input = {
    plan: { task: sensitive, tenant: sensitive },
    metadata: {
      model: r.model,
      integrity: r.status,
      baseline: r.baseline,
      restoration: { scope: 'tracked', before: r.baseline, after: r.final, status: r.status },
      journal: r.journal,
      meter: { missing: 0, usd: r.estimatedUSD },
      user: sensitive,
    },
  }
  input.metadata.journal[0].payload = sensitive
  assert(!JSON.stringify(extract(JSON.stringify(input))).includes(sensitive))
  input.metadata.journal[0].operation = sensitive
  assert.throws(() => extract(JSON.stringify(input)), /Unsupported/)
})

test('the schedule retry keeps its target, the full inverse and the cache charge', () => {
  const r = read('pacific-claude')
  const stats = verify(r)
  assert.equal(stats.uncachedUSD, 1.50646)
  assert.equal(stats.clicks, 9)
  for (const mutate of [
    (x) => {
      x.journal[1].target = x.journal[0].target
    },
    (x) => x.journal.splice(3, 1),
    (x) => x.approvals.push('cleanup'),
    (x) => x.usage.tokens[2]++,
  ]) {
    const copy = structuredClone(r)
    mutate(copy)
    assert.throws(() => verify(copy))
  }
  const reviewed = read('pacific-gemini')
  reviewed.status = 'verified'
  assert.throws(() => verify(reviewed))
})

test('a quarantined attempt has no final fingerprint or completed reset', () => {
  const ref = read('pacific-openai')
  for (const name of ['blocked-gemini', 'blocked-claude']) {
    const r = read(name)
    verifyBlocked(r, ref)
    assert.throws(() => verify(r))
    assert.throws(() => verifyBlocked({ ...r, final: r.baseline }, ref))
    r.journal.at(-1).status = 'verified'
    assert.throws(() => verifyBlocked(r, ref))
  }
})
