// A session-scoped Workday Web Services client. The model controls neither the URL
// nor the XML. Only projected configuration references cross into the JS guest.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { XMLParser } from 'fast-xml-parser'
import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'

const reports = [
  'Organizations',
  'Locations',
  'Job_Profiles',
  'Job_Families',
  'Job_Family_Groups',
  'Job_Categories',
  'Job_Classification_Groups',
  'Holiday_Calendars',
  'Work_Schedule_Calendars',
  'Work_Shifts',
  'Frequencies',
]
export const tool = {
  name: 'workday_code',
  description:
    'Read a page of Workday configuration references and run a short JavaScript function body on it. Use return. Available variables: records (array of {name,ids}), page, pages, total. Example: return records.filter(r => /sales/i.test(r.name)). Up to 50 records per page. For settings outside these reports, use Tenant, page 1, return {tenant, total} to verify the tenant and organization count, then inspect the setting in Chrome. No network, file system or browser access. Use Chrome for edits and any other tasks.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['source', 'page', 'code'],
    properties: {
      source: { type: 'string', enum: ['Tenant', ...reports] },
      page: { type: 'integer', minimum: 1, maximum: 100 },
      code: { type: 'string' },
    },
  },
}

let runtime
async function compute(code, data) {
  // A new WASM guest for each call. No host callbacks or environment bindings.
  runtime ??= newQuickJSWASMModuleFromVariant(variant)
  const vm = (await runtime).newContext()
  const expires = Date.now() + 200
  vm.runtime.setMemoryLimit(8 * 1024 * 1024)
  vm.runtime.setMaxStackSize(256 * 1024)
  vm.runtime.setInterruptHandler(() => Date.now() > expires)
  try {
    const program =
      'JSON.stringify((({tenant,records,page,pages,total})=>{\n' + code + '\n})(' + JSON.stringify(data) + '))'
    const result = vm.evalCode(program)
    if (result.error) {
      result.error.dispose()
      return { error: 'JavaScript failed or exceeded limits. Simplify the code and return a JSON value.' }
    }
    const value = result.value
    try {
      if (vm.typeof(value) !== 'string') return { error: 'Use return with a JSON value.' }
      const output = vm.getString(value)
      if (output.length > 6000) return { error: 'Result too large. Return a smaller summary.' }
      return { value: JSON.parse(output) }
    } finally {
      value.dispose()
    }
  } finally {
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
  const records = items.map((item) => {
    const ref = Object.entries(item).find(([k]) => k.endsWith('_Reference'))?.[1]
    const ids = Object.fromEntries(
      list(ref?.ID)
        .filter((x) => x['@_type'])
        .map((x) => [x['@_type'], String(x['#text'])]),
    )
    return { name: String(ref?.['@_Descriptor'] || ''), ids }
  })
  const { Total_Results, Total_Pages } = report.Response_Results
  if (
    !Number.isSafeInteger(+Total_Results) ||
    !Number.isSafeInteger(+Total_Pages) ||
    (Total_Results > 0 && !records.length)
  )
    throw Error()
  return { records, total: +Total_Results, pages: +Total_Pages }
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
  if (!region || (identity?.[1] && region !== identity[1]))
    return async () => ({ error: 'Workday service region unavailable. Continue in Chrome.' })
  const url = 'https://' + region + 'impl-services1.workday.com/ccx/service/' + tenant + '/Human_Resources/v43.0'
  const login = user.trim()
  const username = login.toLowerCase().endsWith('@' + tenant.toLowerCase()) ? login : login + '@' + tenant
  const header = `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:w="urn:com.workday/bsvc" xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
    <s:Header><wsse:Security s:mustUnderstand="1"><wsse:UsernameToken>
    <wsse:Username>${xml(username)}</wsse:Username><wsse:Password>${xml(password)}</wsse:Password>
    </wsse:UsernameToken></wsse:Security><w:Workday_Common_Header>
    <w:Include_Reference_Descriptors_In_Response>true</w:Include_Reference_Descriptors_In_Response>
    </w:Workday_Common_Header></s:Header>`
  let disabled = false
  return async (source, page, signal) => {
    if (disabled) return { error: 'Web services unavailable. Continue in Chrome.' }
    const summary = source === 'Tenant'
    if (summary) source = 'Organizations'
    if (!reports.includes(source) || !Number.isInteger(page) || page < 1 || page > 100) throw Error()
    const body =
      header +
      `<s:Body><w:Get_${source}_Request w:version="v43.0">
      <w:Response_Filter><w:Page>${page}</w:Page><w:Count>${summary ? 1 : 50}</w:Count></w:Response_Filter>
      </w:Get_${source}_Request></s:Body></s:Envelope>`
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      body,
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    })
    const result = await parse(response, source)
    if (result.denied) disabled = true
    if (summary && !result.error) return { tenant, total: result.total, records: [], pages: 1 }
    return result
  }
}

// One linked MCP pair per run. Neither the endpoint nor credentials are exposed to providers.
export async function openWorkday(read, signal) {
  const server = new Server({ name: 'workday', version: '1.0.0' }, { capabilities: { tools: {} } })
  const client = new Client({ name: 'gym', version: '1.0.0' })
  const [local, remote] = InMemoryTransport.createLinkedPair()
  const { name, description, parameters: inputSchema } = tool
  let remaining = 12
  async function query({ source, page, code } = {}) {
    if (remaining-- <= 0) return { error: 'Code limit reached. Continue in Chrome.' }
    if (
      !inputSchema.properties.source.enum.includes(source) ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 100 ||
      (source === 'Tenant' && page !== 1)
    )
      return { error: 'Choose a supported source and page.' }
    if (typeof code !== 'string' || !code.trim() || code.length > 2500)
      return { error: 'Use up to 2500 characters of JavaScript.' }
    let data
    try {
      signal.throwIfAborted()
      data = await read(source, page, signal)
    } catch {
      signal.throwIfAborted()
      return { unavailable: true, error: 'Workday did not return the query. Continue in Chrome.' }
    }
    if (data.error) return { unavailable: true, error: data.error }
    signal.throwIfAborted()
    return { page, pages: data.pages, total: data.total, ...(await compute(code, { ...data, page })) }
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
