import test from 'node:test'
import assert from 'node:assert/strict'
import { openWorkday, connectReports } from '../workday.mjs'

const home = 'https://wd2-impl.workday.com/fixture/d/home.htmld'
const auth = { user: 'test@fixture', password: 'example&<only>' }
const report = `<s:Envelope><s:Body><w:Get_Organizations_Response>
  <w:Response_Results><w:Total_Results>71</w:Total_Results><w:Total_Pages>2</w:Total_Pages></w:Response_Results>
  <w:Response_Data><w:Organization>
    <w:Organization_Reference w:Descriptor="Sales &amp; Marketing"><w:ID w:type="WID">0009</w:ID></w:Organization_Reference>
    <w:Organization_Data>unrelated private fields</w:Organization_Data>
  </w:Organization></w:Response_Data>
</w:Get_Organizations_Response></s:Body></s:Envelope>`
const query = { source: 'Organizations', page: 1, code: 'return records' }
async function fixture(t, read = connectReports(home, 'fixture', auth)) {
  const mcp = await openWorkday(read, new AbortController().signal)
  t.after(() => mcp.close())
  return (args) => mcp.call({ ...query, ...args })
}
test('MCP uses the connected tenant, projects only references and suppresses records for Tenant', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init })
    return new Response(report)
  })
  const run = await fixture(t)
  const result = await run({ code: 'return records.filter(r=>r.name.startsWith("Sales"))' })
  assert.deepEqual(result, {
    total: 71,
    pages: 2,
    page: 1,
    value: [{ name: 'Sales & Marketing', ids: { WID: '0009' } }],
  })
  const [{ url, body, redirect }] = calls
  assert.equal(url, 'https://wd2-impl-services1.workday.com/ccx/service/fixture/Human_Resources/v43.0')
  assert.equal(redirect, 'error')
  assert.match(body, />test@fixture</)
  assert.match(body, />example&amp;&lt;only&gt;</)
  assert.match(body, /Get_Organizations_Request/)
  assert.deepEqual((await run({ source: 'Tenant', code: 'return {tenant,total,records}' })).value, {
    tenant: 'fixture',
    total: 71,
    records: [],
  })
  assert.match(calls[1].body, /<w:Count>1</)
})
test('Shared Home uses the verified identity region without guessing or following redirects', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(report))
  const shared = home.replace('wd2-', '')
  const signal = new AbortController().signal
  for (const id of ['wd2', 'wd17']) {
    const read = connectReports(shared, 'fixture', auth, id + '-impl-identity.workday.com')
    assert.equal((await read('Tenant', 1, signal)).total, 71)
    assert.equal(new URL(request.mock.calls.at(-1).arguments[0]).hostname, id + '-impl-services1.workday.com')
  }
  for (const [h, id] of [
    [shared, 'impl-identity.workday.com'],
    [home, 'wd31-impl-identity.workday.com'],
    [shared, 'wd2-impl-identity.workday.com.invalid'],
  ]) {
    const read = connectReports(h, 'fixture', auth, id)
    assert((await read('Tenant', 1, signal)).error)
  }
  assert.equal(request.mock.callCount(), 2)
})
test('No cross-tenant host, arbitrary request, empty code or no-op source', async (t) => {
  for (const bad of [
    home.replace('/fixture/', '/other/'),
    home.replace('.com', '.com.invalid'),
    home.replace('https', 'http'),
  ])
    assert.equal(connectReports(bad, 'fixture', auth), undefined)
  const read = t.mock.fn()
  const run = await fixture(t, read)
  for (const args of [
    { source: 'None' },
    { source: 'Workers' },
    { source: '../PUT' },
    { page: 0 },
    { page: 101 },
    { page: 1.5 },
    { code: ' ' },
    { code: 'a'.repeat(2501) },
  ]) {
    const result = await run(args)
    assert(result.error)
    assert(!result.unavailable)
  }
  assert.equal(read.mock.callCount(), 0)
})
test('Web service authentication errors stay private and suppress further attempts', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('sensitive details', { status: 401 }))
  const run = await fixture(t)
  for (let i = 0; i < 2; i++) {
    const result = await run()
    assert(result.unavailable)
    assert.match(result.error, /Continue in Chrome/)
    assert(!JSON.stringify(result).includes('sensitive'))
  }
  assert.equal(request.mock.callCount(), 1)
})
test('JavaScript runs in fresh, bounded WASM contexts without host objects', async (t) => {
  const run = await fixture(t, async () => ({ records: [], pages: 1, total: 10 }))
  assert.deepEqual(
    (
      await run({
        code: 'globalThis.x=1; return [typeof process, typeof require, typeof fetch,typeof password,typeof read]',
      })
    ).value,
    Array(5).fill('undefined'),
  )
  for (const code of [
    'while(true){}',
    'return ("x").repeat(7000)',
    'return x',
    'return import("node:fs").then',
    '1+1',
  ]) {
    const result = await run({ code })
    assert(result.error)
    assert(!result.unavailable)
  }
  assert.equal((await run({ code: 'return total + 1' })).value, 11)
})
test('A run cannot exceed its backend query budget', async (t) => {
  const read = t.mock.fn(async () => ({ records: [], pages: 1, total: 0 }))
  const run = await fixture(t, read)
  for (let i = 0; i < 12; i++) assert.deepEqual((await run()).value, [])
  assert.match((await run()).error, /limit/)
  assert.equal(read.mock.callCount(), 12)
})
