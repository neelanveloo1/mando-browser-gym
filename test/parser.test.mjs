import test from 'node:test'
import assert from 'node:assert/strict'
import { connectWorkday, resetPlan } from '../workday.mjs'
import { snapshot } from '../reset.mjs'

const plan = resetPlan('Put_Training_Type')
const valid = '<ID type="WID">a</ID>'
const closing = '</Get_Training_Types_Response></Body></Envelope>'
function soap({ total = '1', ids = valid, meta = '', name = 'X', end = closing }) {
  const row = ids
    ? `<Response_Data>
    <Training_Type>
      <Training_Type_Reference>${ids}</Training_Type_Reference>
      <Training_Type_Data>
        <Training_Type_Name>${name}</Training_Type_Name>
      </Training_Type_Data>
    </Training_Type>
  </Response_Data>`
    : ''
  return `<Envelope><Body><Get_Training_Types_Response>
      <Response_Results>
        <Total_Results>${total}</Total_Results>
        <Total_Pages>${Number(!!ids)}</Total_Pages>
        ${meta}
      </Response_Results>
      ${row}
    ${end}`
}
function fixture(t, body) {
  t.mock.method(globalThis, 'fetch', async () => new Response(body()))
  return connectWorkday('https://wd2-impl.workday.com/fixture/d/home.htmld', 'fixture', {
    user: 'test',
    password: 'fixture',
  })
}
for (const [label, options] of [
  ['empty pagination', { total: '', ids: '' }],
  ['whitespace count', { total: '  ', ids: '' }],
  ['coerced count', { total: '1e0' }],
  ['duplicate WID', { ids: `${valid}<ID type="WID">b</ID>` }],
  ['missing WID value', { ids: '<ID type="WID"></ID>' }],
  ['wrong returned page', { meta: '<Page>3</Page>' }],
  ['wrong page size', { meta: '<Page_Results>5</Page_Results>' }],
  ['ambiguous page', { meta: '<Page>1</Page><Page>2</Page>' }],
  ['truncated envelope', { end: '' }],
  ['mismatched closing tag', { end: closing.replace('Body', 'Other') }],
])
  test(`SOAP evidence rejects ${label}`, async (t) => {
    const call = fixture(t, () => soap(options))
    const result = await call('Get_Training_Types', {}, new AbortController().signal, [], { snapshot: plan })
    assert.ok(result.error)
  })

test('SOAP preserves significant field whitespace without mistaking indentation for data', async (t) => {
  const meta = '<Page>1</Page><Page_Results>1</Page_Results>'
  let name = ' X '
  const call = fixture(t, () => soap({ name, meta }))
  const read = () => snapshot(plan, call, new AbortController().signal)
  const before = await read()
  assert.deepEqual(before.rows.get('a').data, { Training_Type_Name: name })
  name = 'X'
  assert.notEqual((await read()).fingerprint, before.fingerprint)
})
