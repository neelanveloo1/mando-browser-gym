// Rebuild with node host/schema.mjs [directory of cached .wsdl files].
// The published artifact contains field signatures only, never service URLs or tenant data.
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { XMLParser } from 'fast-xml-parser'

const version = 'v47.1'
const base = 'https://community.workday.com/sites/default/files/file-hosting/productionapi/'
const directory = process.argv[2]
async function load(file) {
  if (directory) return readFileSync(directory + '/' + file.split('/').at(-1), 'utf8')
  const response = await fetch(base + file)
  if (!response.ok) throw Error(file + ' returned HTTP ' + response.status)
  return response.text()
}
const list = (v) => (v == null ? [] : [v].flat())
const local = (name) => name?.split(':').at(-1)
const index = (items, key) => Object.fromEntries(list(items).map((x) => [x['@_name'], local(x[key])]))
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, processEntities: false })
const services = {}
const links = [...(await load('index.html')).matchAll(/href="(\w+)\/(v[\d.]+)\/\1\.wsdl"/g)]
if (!links.length) throw Error('No services found')
for (const [, service] of links) {
  const wsdl = parser.parse(await load(service + '/' + version + '/' + service + '.wsdl')).definitions
  if (wsdl?.['@_name'] !== service) throw Error('Invalid WSDL for ' + service)
  const schema = wsdl.types.schema
  const roots = index(schema.element, '@_type')
  const messages = Object.fromEntries(wsdl.message.map((m) => [m['@_name'], local(m.part?.['@_element'])]))
  const operations = {}
  for (const op of list(wsdl.portType.operation)) {
    if (!op.output) continue // Incoming Workday notifications have no tenant request endpoint.
    const [input, output] = [op.input, op.output].map((x) => messages[local(x?.['@_message'])])
    if (!roots[input] || (output && !roots[output])) throw Error('Unknown message ' + op['@_name'])
    operations[op['@_name']] = [input, output, roots[input]]
  }

  const types = {},
    enums = {}
  for (const t of list(schema.simpleType)) {
    const values = list(t.restriction?.annotation?.appinfo?.enumeration).map((x) => x['@_value'])
    if (values.length) enums[t['@_name']] = values
  }
  for (const t of list(schema.complexType)) {
    const fields = {}
    const ext = t.complexContent?.extension || t.simpleContent?.extension
    if (t.simpleContent) fields['#text'] = local(ext['@_base'])
    if (t.complexContent) fields['#base'] = local(ext['@_base'])
    function collect(group, optional = false) {
      for (const f of list(group.element)) {
        const name = f['@_name'] || local(f['@_ref'])
        const type = local(f['@_type']) || roots[name] || 'string'
        const many = f['@_maxOccurs'] && f['@_maxOccurs'] !== '1'
        fields[name] = type + (many ? '[]' : '') + (optional || f['@_minOccurs'] === '0' ? '?' : '')
      }
      for (const c of list(group.choice)) collect(c, true)
      for (const s of list(group.sequence)) collect(s, optional || s['@_minOccurs'] === '0')
    }
    collect(ext || t)
    for (const a of list((ext || t).attribute)) {
      const name = a['@_name'] || local(a['@_ref'])
      if (name !== 'version')
        fields['@' + name] = (local(a['@_type']) || 'string') + (a['@_use'] === 'required' ? '' : '?')
    }
    types[t['@_name']] = fields
  }
  services[service] = { operations, types, enums }
}
const data = JSON.stringify({ version, services })
const packed = gzipSync(data, { level: 9 })
writeFileSync(new URL('../workday-schema.json.gz', import.meta.url), packed)
console.log(
  version,
  Object.keys(services).length,
  'services,',
  Object.values(services).reduce((n, s) => n + Object.keys(s.operations).length, 0),
  'operations,',
  packed.length,
  'bytes',
)
