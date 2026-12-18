import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { XMLParser } from 'fast-xml-parser'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'

import { catalog } from './workday-schema.mjs'

const maxCalls = 12
const maxOutput = 6000
export const tool = {
  name: 'workday_code',
  description: `Run an async JavaScript function body with an authenticated read-only Workday client. Return JSON.
workday.searchOperations('job family') lists supported Get_* operations (empty search lists all).
workday.describe(name) lists ID types, criteria, response flags and data fields for that operation.
await workday.call(name, options) returns {records:[{name,ids,data}],page,pages,total}. Options are optional: page, count (1-50), asOf (YYYY-MM-DD), refs:[{type,id}], criteria:{field:value}, include:[flag]. A reference criterion takes {type,id}. Use exact field names from describe. You can paginate and join calls. Example: const page = await workday.call('Get_Locations',{count:10}); return page.records.map(r=>r.name)
Limit: ${maxCalls} workday.call attempts per run. Scripts can use 2500 characters and return ${maxOutput} JSON characters. Filter and project inside the script before returning. No other network, file or browser access. Use Chrome for edits and unsupported operations.`,
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['code'],
    properties: { code: { type: 'string' } },
  },
}

// A fresh QuickJS guest per script. Only JSON crosses the boundary. The host checks
// every request against its own schema, independently of the copy in the guest.
let runtime
async function compute(code, call, signal) {
  runtime ??= newQuickJSWASMModuleFromVariant(variant)
  const vm = (await runtime).newContext()
  const queue = []
  let deadline = Date.now() + 200
  vm.runtime.setMemoryLimit(8 * 1024 * 1024)
  vm.runtime.setMaxStackSize(256 * 1024)
  vm.runtime.setInterruptHandler(() => signal.aborted || Date.now() > deadline)
  const send = vm.newFunction('request', (text) => {
    if (!text || vm.typeof(text) !== 'string' || queue.length >= maxCalls) throw Error('Invalid request')
    const request = vm.getString(text)
    if (request.length > 8000) throw Error('Request too large')
    const promise = vm.newPromise()
    queue.push({ request, promise })
    return promise.handle
  })
  vm.setProp(vm.global, 'request', send)
  send.dispose()
  let task
  try {
    const program = `(async (schema) => {
      const workday = {
        searchOperations(q='') {
          const terms=q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(s=>s.replace(/ies$/, 'y').replace(/s$/, ''))
          return Object.keys(schema).filter(k=>terms.every(t=>(k+' '+schema[k].service).toLowerCase().replace(/ies/g,'y').includes(t)))
        },
        describe: name=>Object.hasOwn(schema,name) ? schema[name] : null,
        async call(name,options={}) {
          const reply=JSON.parse(await request(JSON.stringify([name,options])))
          if(reply.error) throw Error(reply.error)
          return reply
        }
      }
      try {
        const value=await (async()=>{\n${code}\n})()
        return JSON.stringify(value===undefined ? {error:'Return a JSON value.'} : {value})
      } catch(e) {return JSON.stringify({error:String(e).slice(0,240)})}
    })(${JSON.stringify(catalog)})`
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
        if (output.length > maxOutput)
          return { error: `Result too large (${output.length}/${maxOutput} characters). Return fewer fields or rows.` }
        const data = JSON.parse(output)
        return Object.hasOwn(data, 'value') ? { value: data.value } : { error: String(data.error).slice(0, 240) }
      }
      if (!queue.length || Date.now() > deadline) throw Error()
      const { request, promise } = queue[0]
      const start = Date.now()
      const answer = await call(JSON.parse(request))
      deadline += Date.now() - start
      const json = JSON.stringify(answer)
      const value = vm.newString(json.length > 500000 ? '{"error":"Use a smaller page."}' : json)
      promise.resolve(value)
      value.dispose()
      queue.shift()
    }
  } catch {
    signal.throwIfAborted()
    return { error: 'JavaScript did not finish within limits. Simplify the code and await Workday calls.' }
  } finally {
    for (const { promise } of queue) promise.dispose()
    if (task?.alive) task.dispose()
    vm.dispose()
  }
}

const xml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v])
const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  parseTagValue: false,
  processEntities: true,
})
async function parse(response, source) {
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.length
    if (length > 4_000_000) throw Error()
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks).toString('utf8')
  if (/<!DOCTYPE|<!ENTITY/i.test(body)) throw Error()
  const data = parser.parse(body)?.Envelope?.Body
  const report = data?.['Get_' + source + '_Response']
  if (!response.ok || !report) {
    const fault = String(data?.Fault?.faultstring || '')
    const denied =
      [401, 403].includes(response.status) || /authentication|credential|password|username|login/i.test(fault)
    return {
      denied,
      error: denied
        ? 'Web services sign-in unavailable. Continue in Chrome.'
        : 'Workday could not return this report. Continue in Chrome.',
    }
  }

  const items = Object.values(report.Response_Data || {}).flatMap(list)
  const { Total_Results, Total_Pages } = report.Response_Results || {}
  if (
    !Number.isSafeInteger(+Total_Results) ||
    !Number.isSafeInteger(+Total_Pages) ||
    (Total_Results > 0 && !items.length)
  )
    throw Error()
  const records = items.map((item) => {
    const ref = Object.entries(item).find(([k]) => k.endsWith('_Reference'))?.[1]
    const raw = Object.entries(item).find(([k]) => k.endsWith('_Data'))?.[1] || {}
    const data = {}
    for (const field of catalog['Get_' + source].fields)
      if (Object.hasOwn(raw, field)) data[field] = project(raw[field])
    return { ...reference(ref), data }
  })
  return { records, total: +Total_Results, pages: +Total_Pages }
}

function reference(ref) {
  const ids = Object.fromEntries(
    list(ref?.ID)
      .filter((x) => x?.['@_type'])
      .map((x) => [x['@_type'], String(x['#text'])]),
  )
  return { name: String(ref?.['@_Descriptor'] || ''), ids }
}
// Only expose configuration values, even when Workday embeds other business objects.
function project(value) {
  if (Array.isArray(value)) return value.map(project)
  if (!value || typeof value !== 'object') return value
  if (value['@_Descriptor'] || value.ID?.['@_type'] || Array.isArray(value.ID)) return reference(value)
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) =>
        /^(ID|Name|Summary|Description|Inactive|Effective_Date|Start_Date|End_Date|Date|Job_(Profile|Family|Category|Level)_Reference|Job_Profile_Basic_Data|Organization_Name|Organization_Code|Superior_Organization_Reference|Condition_Rule_Reference|Job_Title|Title|Code)$/.test(
          key,
        ),
      )
      .map(([key, v]) => [key, project(v)]),
  )
}

const validText = (v) => typeof v === 'string' && v.length > 0 && v.length <= 200 && !/[\x00-\x1f]/.test(v)
const tag = (name, value) => (value ? '<w:' + name + '>' + value + '</w:' + name + '>' : '')
function refXML(value, types) {
  if (!types.includes(value?.type) || !validText(value?.id)) throw Error()
  return '<w:ID w:type="' + value.type + '">' + xml(value.id) + '</w:ID>'
}
function requestXML(spec, options) {
  const { page = 1, count = 50, asOf, refs = [], criteria = {}, include = [], ...unknown } = options
  if (
    Object.keys(unknown).length ||
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 50
  )
    throw Error()
  if (asOf !== undefined && (typeof asOf !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(asOf))) throw Error()
  if (
    !Array.isArray(refs) ||
    refs.length > 50 ||
    !Array.isArray(include) ||
    include.some((k) => !spec.include.includes(k))
  )
    throw Error()
  if (
    !criteria ||
    typeof criteria !== 'object' ||
    Array.isArray(criteria) ||
    Object.keys(criteria).some((k) => !Object.hasOwn(spec.criteria, k))
  )
    throw Error()
  const match = Object.entries(spec.criteria)
    .map(([key, type]) => {
      if (!Object.hasOwn(criteria, key)) return ''
      const v = criteria[key]
      if (Array.isArray(type)) return tag(key, refXML(v, type))
      if (type === 'boolean' ? typeof v !== 'boolean' : !validText(v)) throw Error()
      return tag(key, xml(String(v)))
    })
    .join('')
  return (
    tag('Request_References', refs.map((ref) => tag(spec.reference, refXML(ref, spec.ids))).join('')) +
    tag('Request_Criteria', match) +
    tag('Response_Filter', tag('As_Of_Effective_Date', asOf) + tag('Page', page) + tag('Count', count)) +
    tag(
      'Response_Group',
      spec.include
        .filter((k) => include.includes(k))
        .map((k) => tag(k, 'true'))
        .join(''),
    )
  )
}

export function connectReports(home, tenant, { user, password }, identityHost) {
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
  const base = 'https://' + region + 'impl-services1.workday.com/ccx/service/' + tenant + '/'
  const login = user.trim()
  const username = login.toLowerCase().endsWith('@' + tenant.toLowerCase()) ? login : login + '@' + tenant
  const header = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:w="urn:com.workday/bsvc" xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
    <s:Header><wsse:Security s:mustUnderstand="1"><wsse:UsernameToken>
    <wsse:Username>${xml(username)}</wsse:Username><wsse:Password>${xml(password)}</wsse:Password>
    </wsse:UsernameToken></wsse:Security><w:Workday_Common_Header>
    <w:Include_Reference_Descriptors_In_Response>true</w:Include_Reference_Descriptors_In_Response>
    </w:Workday_Common_Header></s:Header>`

  let disabled = false
  return async (operation, options, signal, trace) => {
    if (disabled) return { error: 'Web services sign-in unavailable. Use Chrome.' }
    if (typeof operation !== 'string' || !Object.hasOwn(catalog, operation))
      return { error: 'Unsupported operation. Use workday.searchOperations().' }
    const spec = catalog[operation]
    let request
    try {
      request = requestXML(spec, options)
    } catch {
      return { error: 'Invalid parameters. Check workday.describe("' + operation + '").' }
    }
    const body =
      header +
      '<s:Body><w:' +
      operation +
      '_Request w:version="v43.0">' +
      request +
      '</w:' +
      operation +
      '_Request></s:Body></s:Envelope>'
    const entry = { service: spec.service, operation, page: options.page ?? 1 }
    trace.push(entry)
    try {
      const response = await fetch(base + spec.service + '/v43.0', {
        method: 'POST',
        redirect: 'error',
        body,
        headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      })
      const result = await parse(response, operation.slice(4))
      if (result.denied) disabled = true
      if (result.error) entry.error = result.error
      else entry.rows = result.records.length
      return { ...result, page: entry.page }
    } catch {
      signal.throwIfAborted()
      entry.error = 'Workday did not return that page. Try fewer records or use Chrome.'
      return { error: entry.error }
    }
  }
}

// One linked MCP pair per run. Neither the endpoint nor credentials are exposed to providers.
export async function openWorkday(read, signal) {
  const server = new Server({ name: 'workday', version: '1.0.0' }, { capabilities: { tools: {} } })
  const client = new Client({ name: 'gym', version: '1.0.0' })
  const [local, remote] = InMemoryTransport.createLinkedPair()
  const { name, description, parameters: inputSchema } = tool

  let remaining = maxCalls
  async function query({ code } = {}) {
    if (typeof code !== 'string' || !code.trim() || code.length > 2500)
      return { error: 'Use up to 2500 characters of JavaScript.' }
    const calls = []
    const result = await compute(
      code,
      async ([name, options]) => {
        if (!read) return { error: 'Workday APIs unavailable for this connection. Use Chrome.' }
        if (!remaining) return { error: 'API call limit reached. Use Chrome.' }
        remaining--
        return read(name, options, signal, calls)
      },
      signal,
    )
    return { ...result, calls, callsRemaining: remaining }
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
      const result = await client.callTool({ name, arguments: args }, undefined, { signal })
      return JSON.parse(result.content[0].text)
    },
    close: () => client.close(),
  }
}
