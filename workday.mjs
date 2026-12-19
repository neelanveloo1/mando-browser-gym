import { getHeapStatistics } from 'node:v8'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { XMLParser } from 'fast-xml-parser'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'

import { resolve as soap, search, describe, xml, requestXML, version } from './workday-schema.mjs'
export { resetPlan, requestXML } from './workday-schema.mjs'

const guestMemory = 64 * 1024 * 1024
export const tool = {
  name: 'workday_code',
  description: `Run an async JavaScript function body. Return JSON. Each script has a fresh sandbox and an authenticated Workday Web Services client. No other network, file or browser access.
Large results include a step and preview. Use (await workday.result(step)).value to filter the saved result locally, or await workday.result(step,offset) for {text,nextOffset} JSON pages. Neither repeats a request.
Use await workday.save(key,json), await workday.load(key), await workday.keys() and await workday.forget(key) for notes or datasets across scripts in this run only. Never store secrets.
Additional reviewed connections: await workday.report(owner,name,prompts) runs a published JSON custom report. If workday.hasOAuth, await workday.rest("service/v1/resource",{method:"GET",query,body}) supports GET, POST, PUT and PATCH; omit tenant, host and headers. await workday.wql(query) queries WQL. Use only authorized configuration data.
workday.searchOperations(query) finds read and write operations by keywords. workday.describe(name, optionalDotPath) shows the request fields. ? means optional, [] repeats, @ denotes an attribute. Use Service.Operation to select a specific service.
await workday.call(name,{body:{...}}) sends the named operation's request fields as JSON. Use {type,id} for references. Put_* creates or updates real tenant data. When updating, supply the target reference and preserve unrelated fields. Writes return {saved,response}. Do not repeat an uncertain write.
For Get_* you can also use await workday.call(name,{page,count,asOf,refs,criteria,include}) with any subset of options. refs is a list of {type,id}, criteria is an object, and include is a list of flag names or a map of names to booleans. Paged results have {records:[{name,ids,data}],page,pages,total}. Count is 1-999. Scripts may combine calls.`,
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['code'],
    properties: { code: { type: 'string' } },
  },
}

const pageSize = 12000
export function modelResult(steps) {
  const { output, action } = steps.at(-1)
  if (output.length <= pageSize) return output
  return JSON.stringify({
    step: steps.length,
    chars: output.length,
    action: action.slice(0, 240),
    preview: output.slice(0, pageSize),
    nextOffset: pageSize,
  })
}
function savedResult(steps, step, offset) {
  const s = Number.isSafeInteger(step) && step > 0 && steps?.[step - 1]
  if (s?.type !== 'code') return { error: 'Unknown code step.' }
  if (offset === null) return JSON.parse(s.output)
  if (!Number.isSafeInteger(offset) || offset < 0) return { error: 'Invalid offset.' }
  // Leave room for JSON escaping and the outer tool response.
  const end = offset + 1800
  return { text: s.output.slice(offset, end), nextOffset: end < s.output.length ? end : null }
}

// A fresh QuickJS guest per script. Only JSON crosses the boundary.
let runtime
async function compute(code, call, signal, oauth) {
  runtime ??= newQuickJSWASMModuleFromVariant(variant)
  const vm = (await runtime).newContext()
  const queue = []
  let deadline = Date.now() + 200
  let queuedBytes = 0
  vm.runtime.setMemoryLimit(guestMemory)
  vm.runtime.setMaxStackSize(256 * 1024)
  vm.runtime.setInterruptHandler(() => signal.aborted || Date.now() > deadline)
  const send = vm.newFunction('request', (text) => {
    if (!text || vm.typeof(text) !== 'string') throw Error('Invalid request')
    const request = vm.getString(text)
    // Requests waiting on the host must also fit inside the sandbox's memory allowance.
    if (queuedBytes + Buffer.byteLength(request) > guestMemory) throw Error('Request queue exceeds sandbox memory')
    queuedBytes += Buffer.byteLength(request)
    const promise = vm.newPromise()
    queue.push({ request, promise })
    return promise.handle
  })
  vm.setProp(vm.global, 'request', send)
  send.dispose()
  // Catalog lookup is synchronous and local. Only the requested signatures enter QuickJS.
  const lookup = vm.newFunction('lookup', (query) => {
    if (!query || vm.typeof(query) !== 'string') throw Error()
    const [mode, name, path] = JSON.parse(vm.getString(query))
    const value = mode === 'search' ? search(name) : describe(name, path)
    return vm.newString(JSON.stringify(value))
  })
  vm.setProp(vm.global, 'lookup', lookup)
  lookup.dispose()
  let task
  try {
    const program = `(async () => {
      const send=async (...args)=>{
        const reply=JSON.parse(await request(JSON.stringify(args)))
        if(reply.error) throw Error(reply.error)
        return reply
      }
      const workday = {
        hasOAuth:${!!oauth},
        save:(key,value)=>send(false,'save',key,value),
        load:async key=>(await send(false,'load',key)).value,
        keys:async ()=>(await send(false,'keys')).value,
        forget:key=>send(false,'forget',key),
        report:(owner,name,prompts={})=>send('RaaS.Report',{owner,name,prompts}),
        rest:(path,{method='GET',query={},body}={})=>send('REST.'+method+' '+path,{query,body}),
        wql:query=>send('REST.GET wql/v1/data',{query:{query}}),
        result:async(step,offset=null)=>JSON.parse(await request(JSON.stringify([null,step,offset]))),
        async checkpoint(options) {
          const reply=JSON.parse(await request(JSON.stringify([null,options])))
          if(reply.error) throw Error(reply.error)
          return reply
        },
        searchOperations:(q='')=>JSON.parse(lookup(JSON.stringify(['search',q]))),
        describe:(name,path='')=>JSON.parse(lookup(JSON.stringify(['describe',name,path]))),
        call:(name,options={})=>send(name,options)
      }
      try {
        const value=await (async()=>{\n${code}\n})()
        return JSON.stringify(value===undefined ? {error:'Return a JSON value.'} : {value})
      } catch(e) {return JSON.stringify({error:String(e).slice(0,240)})}
    })()`
    const result = vm.evalCode(program)
    if (result.error) {
      result.error.dispose()
      return { error: 'Check JavaScript syntax.' }
    }
    task = result.value
    while (true) {
      signal.throwIfAborted()
      const jobs = vm.runtime.executePendingJobs(512)
      if (jobs.error) {
        jobs.error.dispose()
        throw Error()
      }
      const state = vm.getPromiseState(task)
      if (state.type === 'rejected') {
        state.error.dispose()
        throw Error()
      }
      if (state.type === 'fulfilled') {
        const output = state.value.consume((h) => (vm.typeof(h) === 'string' ? vm.getString(h) : ''))
        if (queue.length) return { error: 'Await each workday.call before returning.' }
        const data = JSON.parse(output)
        return Object.hasOwn(data, 'value') ? { value: data.value } : { error: String(data.error).slice(0, 240) }
      }
      if (!queue.length || Date.now() > deadline) throw Error()
      const { request, promise } = queue[0]
      const start = Date.now()
      const answer = await call(JSON.parse(request))
      deadline += Date.now() - start
      const json = JSON.stringify(answer)
      const value = vm.newString(json)
      promise.resolve(value)
      value.dispose()
      queuedBytes -= Buffer.byteLength(request)
      queue.shift()
    }
  } catch {
    signal.throwIfAborted()
    return { error: 'JavaScript did not finish within limits. Simplify the code and await Workday calls.' }
  } finally {
    for (const { promise } of queue) promise.dispose()
    if (task?.alive) task.dispose()
    try {
      vm.dispose()
    } catch {
      // Teardown can abort the WASM module after a result is already serialized.
      // Keep that result and its receipts. Never replay a script to recover it.
      runtime = undefined
    }
  }
}

const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v])
const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  parseTagValue: false,
  trimValues: false,
  // Preserve exact scalar values, not indentation between XML elements.
  tagValueProcessor: (_tag, text, _path, _attrs, leaf) => (leaf || text.trim() ? text : ''),
  processEntities: true,
})
const validCount = (s) => typeof s === 'string' && /^\d+$/.test(s) && Number.isSafeInteger(Number(s))
async function parse(response, spec, snapshot, requestedPage) {
  // Reserve space for the decoded objects before parsing either format.
  if (spec.json && (!response.ok || response.status === 202 || response.status === 204))
    return jsonResult(response, spec.write)
  const available = Math.min(process.availableMemory(), getHeapStatistics().total_available_size)
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.length
    if (length * 16 > available)
      return {
        error: 'Insufficient runner memory for this ' + (spec.json ? 'JSON' : 'XML') + ' page.',
        uncertain: spec.write,
      }
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks).toString('utf8')
  if (spec.json) return jsonResult(response, spec.write, body)
  if (response.status === 401) return { denied: true, error: 'Web services sign-in unavailable.' }
  if (/<!DOCTYPE|<!ENTITY/i.test(body)) throw Error()
  // Validate the entire envelope before trusting any rows or write receipt.
  const data = parser.parse(body, true)?.Envelope?.Body
  const report = data?.[spec.output]
  if (!response.ok || data?.Fault || (spec.output ? report === undefined : data !== '')) {
    const fault = String(data?.Fault?.faultstring || '')
    const denied = /authentication|credential|password|username|login/i.test(fault)
    const rejected =
      denied ||
      /validation|not authorized|security|permission/i.test(fault) ||
      [400, 403, 404].includes(response.status)
    return {
      denied,
      uncertain: spec.write && !rejected,
      error: denied
        ? 'Web services sign-in unavailable.'
        : response.status === 403 || /not authorized|security|permission/i.test(fault)
          ? 'Workday denied access to this operation.'
          : /validation/i.test(fault)
            ? 'Workday rejected the request fields or references.'
            : 'Workday did not confirm this operation.',
    }
  }
  if (spec.write) return { saved: true, response: project(report) }
  if (individualReview.test(spec.operation)) {
    // Even after consent expose only counts. Free text and participant IDs stay out of replays.
    const count = report?.Response_Results?.Total_Results
    return validCount(count)
      ? { total: Number(count), redacted: true }
      : { error: 'Individual review details withheld.' }
  }
  if (!report?.Response_Results) return { response: project(report) }
  const items = Object.values(report.Response_Data || {}).flatMap(list)
  const { Total_Results, Total_Pages, Page, Page_Results } = report.Response_Results
  if (
    !validCount(Total_Results) ||
    !validCount(Total_Pages) ||
    (Page !== undefined && (!validCount(Page) || Number(Page) !== Number(requestedPage))) ||
    (Page_Results !== undefined && (!validCount(Page_Results) || Number(Page_Results) !== items.length)) ||
    (snapshot && items.length > Number(Total_Results)) ||
    (Total_Results > 0 && !items.length)
  )
    return { error: 'Workday returned incomplete pagination data.' }
  const records = items.map((item) => {
    if (snapshot) {
      // Never invert a lossy projection or substitute the first reference of an unrelated object.
      const audit = {}
      const data = project(item[snapshot.data], audit)
      if (audit.filtered || !data || !item[snapshot.ref]) throw Error('Incomplete snapshot')
      return { ...reference(item[snapshot.ref], true), data }
    }
    const ref = Object.entries(item).find(([k]) => k.endsWith('_Reference'))?.[1]
    const raw = Object.entries(item).find(([k]) => k.endsWith('_Data'))?.[1] ?? item
    return { ...reference(ref), data: project(raw) }
  })
  return { records, total: +Total_Results, pages: +Total_Pages }
}

function reference(ref, strict = false) {
  const pairs = []
  const seen = new Set()
  for (const item of list(ref?.ID)) {
    const type = item?.['@_type'],
      id = item?.['#text']
    if (!type || typeof id !== 'string' || !id.trim() || seen.has(type)) {
      if (strict || type === 'WID') throw Error('Ambiguous Workday reference')
      continue
    }
    seen.add(type)
    pairs.push([type, id])
  }
  const ids = Object.fromEntries(pairs)
  return { name: String(ref?.['@_Descriptor'] || ''), ids }
}
// Never pass secrets, attachments or embedded personal records into the guest.
const restricted =
  /password|credential|authentication|private_?key|secret|access_?token|refresh_?token|security_?group|api_?key|attachment|file_?content|base64|national_?id|government_?id|bank_?account|payment_?election|tax_?id|social_?security/i
function project(value, audit) {
  if (Array.isArray(value)) return value.map((v) => project(v, audit))
  if (!value || typeof value !== 'object') return value
  if (value['@_Descriptor'] || value.ID?.['@_type'] || Array.isArray(value.ID)) {
    if (audit && Object.keys(value).some((k) => k !== 'ID' && k !== '@_Descriptor')) audit.filtered = true
    return reference(value, !!audit)
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => {
        const hidden =
          restricted.test(key) ||
          /^(Worker_Data|Manager_Reference|Personal_?Data|Contact_?Data|Home_?Address|Birth_?Date|Date_?of_?Birth|token|authorization|cookie)$/i.test(
            key,
          )
        if (hidden && audit) audit.filtered = true
        return !hidden
      })
      .map(([key, v]) => [key, project(v, audit)]),
  )
}

const individualReview =
  /^Get_(Employee_Reviews|Update_Employee_Review_Ratings|Interview_Feedbacks|Interviews|Scheduled_Assessments|Assess_Candidate|Assess_Talent|Web_Conference_Interview_Data|Job_Application_Additional_Data)$/i
function needsReview({ service, operation, write }, request) {
  const personal =
    /^(Get_Workers|Get_Employees|Get_Candidates|Get_Applicants|Get_Contingent_Workers)$|Payroll|Medical|Personal_Information|Employee_Compensation|Worker_Documents/i
  if (individualReview.test(operation) || personal.test(service) || personal.test(operation)) return true
  if (!write) return false
  return (
    !operation.startsWith('Put_') ||
    /(?:^|_)(?:worker|employee|candidate|payment|payroll|invoice|account|journal|integration|supplier|beneficiary|enrollment|benefits|user|notification|security|role|permission|access|attachment|email|message)(?:_|$)/i.test(
      operation,
    ) ||
    /<w:(?:Delete|Remove|Rescind|Terminate|Approve|Reject|Send|Publish|Deactivate|Inactive|Replace_All|Run_Now|Auto_Complete)(?:_|>| )[^<]*?(?:true|1|<w:)|w:(?:Delete|Replace_All)="(?:true|1)"/i.test(
      request,
    )
  )
}

// The host owns the origin, tenant, method and authorization. No arbitrary URLs.
export function resolve(name) {
  if (name === 'RaaS.Report') return { service: 'RaaS', operation: 'Report', write: false, json: true }
  const route =
    typeof name === 'string' &&
    /^REST\.(GET|POST|PUT|PATCH) ([a-zA-Z][\w-]*)\/(v\d+)\/([\w-]+(?:\/[\w-]+)*)$/.exec(name)
  if (!route) return soap(name)
  const [, method, service, v, path] = route
  return {
    service: 'REST',
    operation: name.slice(5),
    method,
    path,
    root: service + '/' + v,
    write: method !== 'GET',
    json: true,
  }
}

function jsonRequest(spec, options, tenant, login, token) {
  const report = spec.service === 'RaaS'
  const { owner, name, prompts = {}, query = {}, body } = options
  const params = report ? prompts : query
  if (
    !params ||
    Array.isArray(params) ||
    typeof params !== 'object' ||
    Object.values(params).some((x) => !['string', 'number', 'boolean'].includes(typeof x))
  )
    throw Error()
  if (report && ![owner, name].every((v) => typeof v === 'string' && /^[\w@-][\w .@-]*$/.test(v))) throw Error()
  if (!spec.write && body !== undefined) throw Error()
  const path = report
    ? 'service/customreport2/' + tenant + '/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name)
    : 'api/' + spec.root + '/' + tenant + '/' + spec.path
  const search = new URLSearchParams(params)
  if (report) search.set('format', 'json')
  const auth = report ? 'Basic ' + login : 'Bearer ' + token
  return {
    path: path + '?' + search,
    method: spec.method || 'GET',
    headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}
function jsonResult(res, write, body) {
  if (!res.ok || res.status === 202)
    return {
      error: 'Workday returned HTTP ' + res.status + '.',
      uncertain: write && ![400, 401, 403, 404, 405, 422].includes(res.status),
    }
  const response = res.status === 204 ? null : project(JSON.parse(body))
  return write ? { saved: true, response } : { response }
}

export function connectWorkday(home, tenant, { user, password }, identityHost) {
  const urlParts = new URL(home)
  if (
    urlParts.protocol !== 'https:' ||
    !urlParts.pathname.startsWith('/' + tenant + '/') ||
    urlParts.port ||
    urlParts.username ||
    urlParts.password
  )
    return
  const match = /^(wd\d+-)?impl(?:-services\d*)?\.workday\.com$/.exec(urlParts.hostname)
  if (!match || !/^[a-z0-9_-]+$/i.test(tenant) || !user || !password) return
  const identity = /^(wd\d+-)?impl-identity\.workday\.com$/.exec(identityHost)
  const region = match[1] || identity?.[1]
  if (!region || (identity?.[1] && region !== identity[1])) return
  const root = 'https://' + region + 'impl-services1.workday.com/ccx/'
  const base = root + 'service/' + tenant + '/'
  const login = user.trim()
  const username = login.toLowerCase().endsWith('@' + tenant.toLowerCase()) ? login : login + '@' + tenant
  const header = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:w="urn:com.workday/bsvc" xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
    <s:Header><wsse:Security s:mustUnderstand="1"><wsse:UsernameToken>
    <wsse:Username>${xml(username)}</wsse:Username><wsse:Password>${xml(password)}</wsse:Password>
    </wsse:UsernameToken></wsse:Security><w:Workday_Common_Header>
    <w:Include_Reference_Descriptors_In_Response>true</w:Include_Reference_Descriptors_In_Response>
    </w:Workday_Common_Header></s:Header>`

  const basic = Buffer.from(username + ':' + password).toString('base64')
  let disabled = false,
    token
  async function dispatch(name, options, signal, trace, hooks = {}) {
    if (disabled) return { error: 'Web services sign-in unavailable.' }
    const spec = resolve(name)
    if (!spec) return { error: 'Unknown operation. Check workday.searchOperations().' }
    const { service, operation, write } = spec
    if (spec.service === 'REST' && !token) return { error: 'Workday OAuth is not connected.' }
    let request, extra
    try {
      if (spec.json) extra = jsonRequest(spec, options, tenant, basic, token)
      request = extra ? JSON.stringify(options) : requestXML(spec, options)
    } catch {
      return { error: 'Invalid request fields. Check workday.describe("' + name + '").' }
    }
    if (
      restricted.test(operation) ||
      (extra &&
        /(?:oauth|security|accounts?|permissions?|integrations?|notifications?|messages?|interviewfeedback|employeereviews)/i.test(
          operation,
        )) ||
      restricted.test(request) ||
      /^(Launch_Integration|Put_Integration|Put_Workday_Account|Put_Security|Send_|Import_File)/i.test(operation)
    )
      return { error: 'Credential, security, file and external delivery operations are unavailable.' }
    const review = spec.json || hooks.review || needsReview(spec, request)
    if (review || write) {
      if (!hooks.authorize) return { error: 'This request requires a connected reviewer session.' }
      if ((await hooks.authorize({ service, operation, options, review, write })) === false)
        return { error: 'Reviewer declined this request. No request was sent.' }
    }
    signal.throwIfAborted()
    const entry = { service, operation, kind: write ? 'write' : 'read' }
    if (write) Object.assign(entry, { request: options, status: 'pending' })
    else entry.page = options.page ?? options.body?.Response_Filter?.Page ?? 1
    if (review) entry.approved = true
    trace.push(entry)
    hooks.update?.(trace)
    let result
    try {
      if (extra) {
        const { path, ...init } = extra
        const res = await fetch(root + path, { ...init, signal, redirect: 'error' })
        result = await parse(res, spec)
      } else {
        const response = await fetch(base + service + '/' + version, {
          method: 'POST',
          redirect: 'error',
          signal,
          body: header + '<s:Body>' + request + '</s:Body></s:Envelope>',
          headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""' },
        })
        result = await parse(response, spec, hooks.snapshot, entry.page).catch(() => ({
          error: 'Could not parse the Workday response.',
          uncertain: write,
        }))
      }
    } catch {
      result = { error: 'The Workday connection ended before a response arrived.', uncertain: write }
    }
    if (result.denied) disabled = true
    if (write) {
      entry.status = result.uncertain ? 'unverified' : result.saved ? 'confirmed' : 'rejected'
      if (result.saved) entry.response = result.response
      if (result.uncertain)
        result.error = 'Unverified API write. It may have taken effect. Check Workday before retrying.'
    }
    if (result.error) entry.error = result.error
    if (result.records) entry.rows = result.records.length
    hooks.update?.(trace)
    return { ...result, page: entry.page }
  }
  dispatch.oauth = (value) => {
    token = value
  }
  dispatch.hasOAuth = () => !!token
  return dispatch
}

// One linked MCP pair per run. Neither the endpoint nor credentials are exposed to providers.
export async function openWorkday(dispatch, signal, hooks = {}) {
  const notes = new Map()
  let bytes = 0
  function workspace(op, key, value) {
    if (op === 'keys') return { value: [...notes.keys()] }
    if (typeof key !== 'string' || !key) return { error: 'Use a nonempty string key.' }
    if (op === 'load') return { value: notes.get(key)?.value ?? null }
    if (op !== 'save' && op !== 'forget') return { error: 'Unknown workspace action.' }
    const size = op === 'save' ? Buffer.byteLength(JSON.stringify([key, value])) : 0
    const next = bytes - (notes.get(key)?.size || 0) + size
    if (next > guestMemory) return { error: 'Workspace full. Remove unused entries.' }
    bytes = next
    if (size) notes.set(key, { value, size })
    else notes.delete(key)
    return { ok: true }
  }
  const server = new Server({ name: 'workday', version: '1.0.0' }, { capabilities: { tools: {} } })
  const client = new Client({ name: 'gym', version: '1.0.0' })
  const [local, remote] = InMemoryTransport.createLinkedPair()
  const { name, description, parameters: inputSchema } = tool

  async function query({ code } = {}) {
    if (typeof code !== 'string' || !code.trim()) return { error: 'Expected JavaScript.' }
    const calls = []
    const result = await compute(
      code,
      async ([name, options, offset, value]) => {
        if (name === false) return workspace(options, offset, value)
        if (name === null && offset !== undefined) return savedResult(hooks.steps, options, offset)
        if (!dispatch) return { error: 'Workday APIs unavailable for this connection.' }
        if (calls.some((c) => c.status === 'unverified'))
          return { error: 'Unverified write. No more requests were dispatched.' }
        if (name === null) return hooks.checkpoint ? hooks.checkpoint(options) : { error: 'Reset is not enabled.' }
        return dispatch(name, options, signal, calls, hooks)
      },
      signal,
      hooks.oauth,
    )
    return { ...result, calls }
  }
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name, description, inputSchema }] }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (params.name !== name) throw Error('Unknown tool')
    const result = await query(params.arguments)
    return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !!result.error }
  })
  await server.connect(remote)
  await client.connect(local)
  return {
    async call(args) {
      // A single script may paginate for longer than MCP's one-minute default.
      const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 24 * 60 * 60_000 })
      return JSON.parse(result.content[0].text)
    },
    close: () => {
      notes.clear()
      return client.close()
    },
  }
}
