import test from 'node:test'
import assert from 'node:assert/strict'
import { QuickJSContext, QuickJSWASMModule } from 'quickjs-emscripten-core'
import { openWorkday, connectWorkday, modelResult } from '../workday.mjs'

const home = 'https://wd2-impl.workday.com/fixture/d/home.htmld'
const auth = { user: 'test@fixture', password: 'example&<only>' }
const report = `<s:Envelope><s:Body><w:Get_Organizations_Response>
  <w:Response_Results><w:Total_Results>71</w:Total_Results><w:Total_Pages>2</w:Total_Pages></w:Response_Results>
  <w:Response_Data><w:Organization>
    <w:Organization_Reference w:Descriptor="Sales &amp; Marketing"><w:ID w:type="WID">0009</w:ID></w:Organization_Reference>
    <w:Organization_Data><w:Inactive>0</w:Inactive><w:Manager_Reference w:Descriptor="private"/><w:Worker_Data>private</w:Worker_Data></w:Organization_Data>
  </w:Organization></w:Response_Data>
</w:Get_Organizations_Response></s:Body></s:Envelope>`

async function fixture(t, read = connectWorkday(home, 'fixture', auth), hooks) {
  const workspace = openWorkday(read, new AbortController().signal, hooks)
  t.after(() => workspace.close())
  return (code) => workspace.call({ code })
}
const code = 'return (await workday.call("Get_Organizations")).records'
test('six nested pages grow the WASM heap without leaving contexts behind', async (t) => {
  // Test disposal independently of the execution watchdog on slower CI machines.
  t.mock.timers.enable({ apis: ['Date'] })
  const nested = Array.from({ length: 48 }, (_, id) => ({ ref: { ids: { WID: 'id' + id }, name: 'Team' } }))
  const records = Array.from({ length: 999 }, (_, i) => ({ data: { i, nested } }))
  const read = t.mock.fn(async () => ({ records }))
  const run = await fixture(t, read)
  const result = await run(`
    let count = 0
    for (let page = 1; page <= 6; page++) {
      const {records} = await workday.call('Get_Organizations', {page, count: 999})
      count += records.filter(r => r.data.i % 3 === 0 && r.data.nested.length === 48).length
    }
    return count`)
  assert.equal(result.value, 1998)
  assert.equal(result.warning, undefined)
  assert.equal(read.mock.callCount(), 6)
})
test('workspace spans scripts in one run only, with value semantics and independent deletion', async (t) => {
  const a = await fixture(t),
    b = await fixture(t)
  await a('return workday.save("plan",{ids:[1,2],goal:"test"})')
  assert.deepEqual((await a('return workday.keys()')).value, ['plan'])
  assert.deepEqual((await a('return workday.load("plan")')).value, { ids: [1, 2], goal: 'test' })
  assert.equal((await b('return workday.load("plan")')).value, null)
  await a('return workday.forget("plan")')
  assert.equal((await a('return workday.load("plan")')).value, null)
})
test('scoped REST, WQL and published reports require review, never pass credentials into model output', async (t) => {
  const wd = connectWorkday(home, 'fixture', auth)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init })
    return Response.json({ data: [{ value: 'row', password: 'hidden' }] })
  })
  const denied = await fixture(t, wd)
  assert.match((await denied('return workday.rest("common/v1/types")')).error, /OAuth/)
  wd.oauth('fake-oauth-token')
  assert.match((await denied('return workday.wql("SELECT a FROM b")')).error, /reviewer/)
  const run = await fixture(t, wd, { oauth: true, authorize: async (info) => info.review })
  for (const invalid of ['https://other.com', 'a/v1/../bad', 'a/v1/%2f', 'a/v1/a?x=1'])
    assert((await run('return workday.rest("' + invalid + '")')).error)
  assert((await run('return workday.report("../bad","R")')).error)
  const result = await run(
    'return [workday.hasOAuth,await workday.report("owner","Report name",{P:"a&b"}),await workday.wql("SELECT a FROM b"),await workday.rest("common/v1/types",{method:"PATCH",body:{label:"New"}})]',
  )
  assert.equal(result.value[0], true)
  assert.equal(result.calls[2].status, 'confirmed')
  assert.equal(requests.length, 3)
  assert.equal(
    requests[0].url,
    'https://wd2-impl-services1.workday.com/ccx/service/customreport2/fixture/owner/Report%20name?P=a%26b&format=json',
  )
  assert.match(requests[0].init.headers.Authorization, /^Basic /)
  assert.match(requests[1].url, /api\/wql\/v1\/fixture\/data\?query=SELECT/)
  assert.equal(requests[2].init.headers.Authorization, 'Bearer fake-oauth-token')
  assert.equal(requests[2].init.method, 'PATCH')
  assert(requests.every((x) => x.init.redirect === 'error'))
  assert.doesNotMatch(JSON.stringify(result), /hidden|fake-oauth-token|Basic /)
})
test('review and interview reads require consent on every request and never return comments', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    const op = init.body.match(/w:(Get_\w+)_Request/)[1]
    return new Response(
      report
        .replaceAll('Get_Organizations', op)
        .replace('<w:Inactive>0</w:Inactive>', '<w:Comment>private</w:Comment>'),
    )
  })
  const run = await fixture(t, undefined, {
    authorize: async (info) => {
      assert(info.review)
      return false
    },
  })
  const allowed = await fixture(t, undefined, { authorize: async () => true })
  for (const op of ['Get_Employee_Reviews', 'Get_Interview_Feedbacks']) {
    const script = 'return workday.call("' + op + '")'
    const denied = await run(script)
    assert.match(denied.error, /declined/)
    assert.equal(denied.calls.length, 0)
    const result = await allowed(script)
    assert.deepEqual(result.value, { total: 71, page: 1, redacted: true })
    assert(!JSON.stringify(result).includes('private'))
  }
  assert.equal(fetch.mock.callCount(), 2)
})
test('multi-megabyte tool output is available to later scripts without repeating operations', async (t) => {
  const output = JSON.stringify({ value: 'x'.repeat(3249452), calls: [] })
  const steps = [{ type: 'code', action: 'JavaScript', output }]
  const preview = JSON.parse(modelResult(steps))
  assert(preview.preview.length < 15000)
  assert.equal(preview.chars, output.length)
  const run = await fixture(t, () => assert.fail(), { steps })
  assert.equal((await run('return (await workday.result(1)).value.length')).value, 3249452)
  const { value } = await run('return workday.result(1,' + preview.nextOffset + ')')
  assert.equal(value.text, output.slice(preview.nextOffset, value.nextOffset))
  assert.deepEqual(JSON.parse(modelResult([{ output: JSON.stringify({ value, calls: [] }) }])).value, value)
  assert((await run('return workday.result(2)')).value.error)
})
test('discovery is local, scripts can set request parameters and join live responses across services', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, ...init })
    return new Response(
      url.includes('/Financial_Management/') ? report.replaceAll('Organizations', 'Cost_Centers') : report,
    )
  })
  const run = await fixture(t)
  const listing = await run('return workday.searchOperations("job family")')
  assert.deepEqual(listing.value, [
    'Get_Job_Families',
    'Put_Job_Family',
    'Get_Job_Family_Groups',
    'Put_Job_Family_Group',
  ])
  const description = await run('return workday.describe("Get_Organizations")')
  assert.equal(description.value.criteria.Include_Inactive, 'boolean')
  assert.equal(requests.length, 0)
  const result = await run(`
    const orgs=await workday.call("Get_Organizations",{page:2,count:10,asOf:"2026-10-31",criteria:{Include_Inactive:true}})
    const cost=await workday.call("Get_Cost_Centers",{refs:[{type:"WID",id:orgs.records[0].ids.WID}],include:["Include_Reference"]})
    return {org:orgs.records[0],total:cost.total}
  `)
  assert.deepEqual(result.value, {
    org: { name: 'Sales & Marketing', ids: { WID: '0009' }, data: { Inactive: '0' } },
    total: 71,
  })
  assert.deepEqual(
    result.calls.map((c) => c.operation),
    ['Get_Organizations', 'Get_Cost_Centers'],
  )
  assert(!JSON.stringify(result).includes('private'))
  const [a, b] = requests
  assert.equal(a.url, 'https://wd2-impl-services1.workday.com/ccx/service/fixture/Human_Resources/v47.1')
  assert.equal(a.redirect, 'error')
  assert.match(a.body, />test@fixture</)
  assert.match(a.body, />example&amp;&lt;only&gt;</)
  assert.match(a.body, /Include_Inactive>true.*As_Of_Effective_Date>2026-10-31.*Page>2.*Count>10/)
  assert.match(b.url, /Financial_Management/)
  assert.match(b.body, /Include_Reference>true.*Cost_Center_Reference><w:ID w:type="WID">0009/)
})
test('a script can combine pages, catch a bad call and pass a reference criterion', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    requests.push(init.body)
    return new Response(report.replaceAll('Organizations', 'Job_Profiles'))
  })
  const run = await fixture(t)
  const result = await run(`
    try{await workday.call("Get_Nothing")}catch{}
    const pages=await Promise.all([1,2].map(page=>workday.call("Get_Job_Profiles",{page,
      criteria:{Job_Family_Reference:{type:"Job_Family_ID",id:"A&B"}}})))
    return pages.flatMap(p=>p.records.map(r=>r.name))
  `)
  assert.deepEqual(result.value, ['Sales & Marketing', 'Sales & Marketing'])
  assert.equal(requests.length, 2)
  assert.match(requests[1], /Job_Family_Reference><w:ID w:type="Job_Family_ID">A&amp;B.*Page>2/)
})
test('Shared Home uses the verified identity region without guessing or following redirects', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response(report))
  const shared = home.replace('wd2-', '')
  const identity = 'wd17-impl-identity.workday.com'
  const run = await fixture(t, connectWorkday(shared, 'fixture', auth, identity))
  assert((await run(code)).value)
  assert.equal(new URL(requests.mock.calls[0].arguments[0]).hostname, 'wd17-impl-services1.workday.com')
  for (const [h, id] of [
    [shared, 'impl-identity.workday.com'],
    [home, identity],
    [shared, identity + '.invalid'],
    [home.replace('/fixture/', '/other/'), identity],
    [home.replace('.com', '.com.invalid'), identity],
    [home.replace('https', 'http'), identity],
  ])
    assert.equal(connectWorkday(h, 'fixture', auth, id), undefined)
})
test('the host validates operation, input names, IDs and pagination even if the guest changes its schema', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected call'))
  const run = await fixture(t)
  for (const js of [
    'return workday.call("Put_Job_Family")',
    'return workday.call("Get_Workers")',
    'return workday.call("constructor")',
    'return workday.call("https://other.invalid")',
    'return workday.call("Get_Organizations",{url:"url"})',
    'return workday.call("Get_Organizations",{count:1000})',
    'return workday.call("Get_Locations",{page:0})',
    'return workday.call("Get_Locations",{criteria:{Unknown:true}})',
    'return workday.call("Get_Locations",{include:["Include_Workers"]})',
    'workday.describe("Get_Locations").ids.push("tag");return workday.call("Get_Locations",{refs:[{type:"tag",id:"key"}]})',
    ' ',
  ])
    assert((await run(js)).error, js)
  assert.equal(requests.mock.callCount(), 0)
})
test('auth errors stay private, disable further sign-in attempts and leave discovery available', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('private details', { status: 401 }))
  const run = await fixture(t)
  for (let i = 0; i < 2; i++) {
    const result = await run(code)
    assert.match(result.error, /sign-in unavailable/)
    assert(!JSON.stringify(result).includes('private'))
  }
  assert.equal(request.mock.callCount(), 1)
  assert((await run('return workday.searchOperations("calendar")')).value.length)
})
test('JavaScript runs in fresh, bounded WASM contexts without network or credential access', async (t) => {
  const run = await fixture(t, async () => ({ records: [], total: 12 }))
  assert.deepEqual(
    (await run('globalThis.x=1;return [typeof process,typeof require,typeof fetch,typeof password,typeof read]')).value,
    Array(5).fill('undefined'),
  )
  for (const js of [
    'while(true){}',
    'return x',
    'return import("node:fs").then',
    '1+1',
    'return new Promise(()=>{})',
    'await workday.call("x");while(true){}',
    'workday.call("x");return 1',
  ])
    assert((await run(js)).error, js)
  assert.equal((await run('return 1+2')).value, 3)
})
test('no quota across sequential, simultaneous and later calls or script and result character cutoffs', async (t) => {
  const read = t.mock.fn(async () => ({ records: [] }))
  const run = await fixture(t, read)
  const large = 'x'.repeat(20000)
  const result = await run(`const payload="${large}"
    await Promise.all(Array.from({length:20},()=>workday.call('Get_Job_Families')))
    for(let i=0;i<20;i++) await workday.call('Get_Job_Families')
    return payload`)
  assert.equal(result.value, large)
  assert(!('callsRemaining' in result))
  assert.deepEqual((await run(code)).value, [])
  assert.equal(read.mock.callCount(), 41)
})

test('large SOAP pages reach the script intact and memory errors are explicit', async (t) => {
  const payload = report.replace('<w:Worker_Data>private', '<w:Worker_Data>' + 'x'.repeat(10_020_058))
  t.mock.method(globalThis, 'fetch', async () => new Response(payload))
  const memory = t.mock.method(process, 'availableMemory', () => 512 * 1024 * 1024)
  const run = await fixture(t)
  assert.equal((await run(code)).value[0].name, 'Sales & Marketing')
  memory.mock.mockImplementation(() => 100)
  const result = await run(code)
  assert.match(result.error, /memory for this XML page/)
  assert.match(result.calls[0].error, /memory for this XML page/)
})

test('Workday controls pagination past the old page 100 and count 50 cutoffs', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(report))
  const run = await fixture(t)
  await run(code)
  await run('return workday.call("Get_Organizations", {page:101,count:999})')
  assert.match(fetch.mock.calls[0].arguments[1].body, /Count>100</)
  assert.match(fetch.mock.calls[1].arguments[1].body, /Page>101.*Count>999</)
})

const put = 'Put_Work_Schedule_Calendar_Group'
const fields = {
  Work_Schedule_Calendar_Group_Data: { Comment: 'A < B & C', Inactive: false, Name: 'Test' },
  Work_Schedule_Calendar_Group_Reference: { type: 'WID', id: 'sample' },
}
const save = 'workday.call("' + put + '",{body:' + JSON.stringify(fields) + '})'
const receipt =
  '<Envelope><Body><Put_Work_Schedule_Calendar_Group_Response><Work_Schedule_Calendar_Group_Reference Descriptor="Test"><ID type="WID">sample</ID></Work_Schedule_Calendar_Group_Reference></Put_Work_Schedule_Calendar_Group_Response></Body></Envelope>'
test('both directions use signed WSDL messages and a successful transfer yields a write receipt', async (t) => {
  const req = t.mock.method(globalThis, 'fetch', async () => new Response(receipt))
  const authorize = t.mock.fn(async () => {})
  const run = await fixture(t, undefined, { authorize })
  const { value } = await run('return workday.describe("' + put + '")')
  assert.equal(value.write, true)
  assert.equal(value.request.Work_Schedule_Calendar_Group_Data.fields.Name, 'string')
  assert((await run('return workday.searchOperations().length')).value > 3000)
  const result = await run('return await ' + save)
  assert.equal(result.value.saved, true)
  assert.equal(result.value.response.Work_Schedule_Calendar_Group_Reference.ids.WID, 'sample')
  assert.equal(result.calls[0].status, 'confirmed')
  assert.deepEqual(result.calls[0].request.body, fields)
  assert.equal(authorize.mock.calls[0].arguments[0].review, false)
  const [url, options] = req.mock.calls[0].arguments
  assert.equal(url, 'https://wd2-impl-services1.workday.com/ccx/service/fixture/Human_Resources/v47.1')
  assert.match(
    options.body,
    /<w:Put_Work_Schedule_Calendar_Group_Request w:version="v47.1">.*Reference>.*type="WID">sample.*Name>Test.*Inactive>false.*Comment>A &lt; B &amp; C/,
  )
  assert(!JSON.stringify(result).includes('example&'))
})
test('no unreviewed sensitive writes, unsupported service names, field injection or credential operations', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected request'))
  const run = await fixture(t)
  for (const code of [
    save,
    save.replace('Put_Work', 'https://example.org/Put_Work'),
    save.replace('Comment', 'Bad><Injected'),
    save.replace('sample', 'X').replace('WID', 'type\\" evil'),
    'workday.call("Put_Workday_Account",{body:{}})',
  ]) {
    assert((await run('return ' + code)).error)
  }
  const authorize = t.mock.fn(async ({ review }) => {
    assert.equal(review, true)
    throw Error('not allowed')
  })
  const review = await fixture(t, undefined, { authorize })
  assert((await review('return ' + save.replace('false', 'true'))).error)
  assert.equal(authorize.mock.callCount(), 1)
  assert.equal(fetch.mock.callCount(), 0)
})
test('a dropped reply cannot resubmit even if a script catches the error', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('network')
  })
  const run = await fixture(t, undefined, { authorize: async () => {} })
  const result = await run('try{await ' + save + '}catch{};return ' + save)
  assert.equal(fetch.mock.callCount(), 1)
  assert.match(result.error, /Unverified/)
  assert.equal(result.calls[0].status, 'unverified')
})
test('a validation fault is distinct from a confirmed save and from uncertain delivery', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        '<Envelope><Body><Fault><faultstring>Validation fault private-test</faultstring></Fault></Body></Envelope>',
        { status: 500 },
      ),
  )
  const run = await fixture(t, undefined, { authorize: async () => {} })
  const r = await run('return ' + save)
  assert.equal(r.calls[0].status, 'rejected')
  assert(!JSON.stringify(r).includes('private-test'))
  assert.match(r.error, /rejected/)
})

test('unreadable write receipts are unverified, even on HTTP 200', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(receipt))
  t.mock.method(process, 'availableMemory', () => 100)
  const run = await fixture(t, undefined, { authorize: async () => {} })
  const result = await run('return ' + save)
  assert.equal(result.calls[0].status, 'unverified')
  assert.match(result.error, /may have taken effect/)
})

test('a teardown fault preserves a completed write and replaces the runtime without repeating the script', async (t) => {
  const contexts = t.mock.method(QuickJSWASMModule.prototype, 'newContext')
  const dispose = QuickJSContext.prototype.dispose
  t.mock.method(
    QuickJSContext.prototype,
    'dispose',
    function () {
      dispose.call(this)
      throw Error('failed teardown')
    },
    { times: 1 },
  )
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(receipt))
  const run = await fixture(t, undefined, { authorize: async () => {} })
  const result = await run('return await ' + save)
  assert.equal(result.value.saved, true)
  assert.equal(result.calls[0].status, 'confirmed')
  assert.match(result.warning, /teardown failed/)
  assert.equal((await run('return 42')).value, 42)
  assert.equal(fetch.mock.callCount(), 1)
  const [first, next] = contexts.mock.calls
  assert.notEqual(first.this, next.this)
})

test('response flags accept both names and boolean maps without bypassing validation or review', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response(report))
  const run = await fixture(t)
  const get = (include) => run('return workday.call("Get_Organizations",{include:' + JSON.stringify(include) + '})')
  await get(['Include_Hierarchy_Data'])
  await get({ Include_Hierarchy_Data: true })
  assert.equal(requests.mock.calls[0].arguments[1].body, requests.mock.calls[1].arguments[1].body)
  await get({ Include_Hierarchy_Data: false })
  assert.match(requests.mock.calls[2].arguments[1].body, /Include_Hierarchy_Data>false</)
  assert((await get({ Unknown: true })).error)
  assert((await get({ Include_Hierarchy_Data: 'on' })).error)
  const denied = await run('return workday.call("Get_Workers",{include:{Include_Organizations:true}})')
  assert.match(denied.error, /reviewer/)
  assert.equal(requests.mock.callCount(), 3)
})

test('scripts can reduce a large multilingual Workday page inside the sandbox', async (t) => {
  const records = Array.from({ length: 100 }, (_, i) => ({ name: 'Org ' + i, data: { label: '界'.repeat(16000) } }))
  const run = await fixture(t, async () => ({ records }))
  const result = await run(
    'const rows = (await workday.call("Get_Organizations")).records; return rows.reduce((n,r) => n+r.data.label.length,0)',
  )
  assert.equal(result.value, 1_600_000, result.error)
})

test('SOAP names may contain "secret" while sensitive selectors remain blocked', async (t) => {
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(receipt.replaceAll('Work_Schedule_Calendar_Group', 'Job_Family')),
  )
  const wd = connectWorkday(home, 'fixture', auth)
  wd.oauth('fixture')
  const run = await fixture(t, wd, { authorize: async () => true })
  const result = await run('return workday.call("Put_Job_Family",{body:{Job_Family_Data:{Name:"Secretarial Pool"}}})')
  assert.equal(result.value.saved, true)
  assert.match(fetch.mock.calls[0].arguments[1].body, /<w:Name>Secretarial Pool</)
  for (const code of [
    'workday.call("Get_External_Student_Transcripts",{include:["Include_External_Credential_Data"]})',
    'workday.wql("SELECT password FROM accounts")',
    'workday.report("owner","Access_Tokens")',
    'workday.rest("common/v1/types",{method:"PATCH",body:{nested:{access_token:"fake"}}})',
  ])
    assert.match((await run('return ' + code)).error, /Credential/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('closing a workspace revokes its dispatch function', async (t) => {
  const dispatch = t.mock.fn()
  const workspace = openWorkday(dispatch, new AbortController().signal)
  workspace.close()
  await assert.rejects(workspace.call({ code }), { name: 'AbortError' })
  assert.equal(dispatch.mock.callCount(), 0)
})

test('a Workday deadline starts after approval and never retries a timed out write', async (t) => {
  const deadline = new AbortController()
  const order = []
  t.mock.method(AbortSignal, 'timeout', () => {
    order.push('deadline')
    return deadline.signal
  })
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    order.push('sent')
    deadline.abort()
    signal.throwIfAborted()
    return new Response('unexpected')
  })
  const run = await fixture(t, undefined, { authorize: async () => order.push('authorized') })
  const result = await run('return ' + save)
  assert.deepEqual(order, ['authorized', 'deadline', 'sent'])
  assert.equal(result.calls[0].status, 'unverified')
  assert.match(result.error, /Unverified/)
})
