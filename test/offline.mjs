// Preloaded by the end-to-end test. Only the forked runner gets fake external services.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

if (process.env.GYM_SESSION_HASH) {
  let page,
    firstGateway = true
  const launch = chromium.launch.bind(chromium)
  chromium.launch = async (options) => {
    const browser = await launch({ ...options, args: ['--host-resolver-rules=MAP * ~NOTFOUND'] })
    const create = browser.newContext.bind(browser)
    browser.newContext = async (options) => {
      const context = await create(options)
      context.on('page', (p) => {
        page = p
        p.route('**/*', (route) => {
          const html = (body) => route.fulfill({ contentType: 'text/html', body })
          switch (new URL(route.request().url()).pathname) {
            case '/wday/authgwy/fixture/login.htmld':
              if (firstGateway) {
                firstGateway = false
                return html('<h1>Internal Server Error</h1><p>Request timed out.</p>')
              }
              return html(
                '<script>location.replace("https://wd2-impl-identity.workday.com/wday/authgwy/fixture/upc/login")</script>',
              )
            case '/wday/authgwy/fixture/upc/login':
              return html(`<label>Username<input name="username"></label><label>Password<input type="password"></label>
                <button onclick="if (document.querySelector('[name=username]').value==='fixture' && document.querySelector('[type=password]').value==='fixture-password') location.href='https://wd2-impl.workday.com/fixture/d/home.htmld'">Sign In</button>`)
            case '/fixture/d/home.htmld':
              return html(`<input placeholder="Search"><h1>Tenant theme</h1>
                <button style="position:absolute;left:30px;top:140px;width:140px;height:60px"
                  onclick="localStorage.theme='Blue';location.reload()">Apply blue</button>
                <button style="position:absolute;left:190px;top:140px;width:140px;height:60px"
                  onclick="localStorage.theme='Green';location.reload()">Restore green</button>
                <p id="current"></p><script>current.textContent=localStorage.theme||'Green'</script>`)
            default:
              return route.abort()
          }
        })
      })
      return context
    }
    return browser
  }
  let turn = 0,
    training = 'Orientation'
  const fetchLocal = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (new URL(url).hostname === 'impl.workday.com') {
      assert.equal(init.redirect, 'manual')
      return new Response(null)
    }
    if (new URL(url).hostname === '127.0.0.1' && new URL(url).pathname === '/checkpoint') return fetchLocal(url, init)
    if (url === 'https://wd2-impl-services1.workday.com/ccx/service/fixture/Human_Resources/v47.1') {
      if (init.body.includes('Get_Training_Types_Request'))
        return new Response(`<Envelope><Body><Get_Training_Types_Response>
        <Response_Results><Total_Results>1</Total_Results><Total_Pages>1</Total_Pages></Response_Results>
        <Response_Data><Training_Type><Training_Type_Reference><ID type="WID">fixture</ID></Training_Type_Reference>
        <Training_Type_Data><Training_Type_Name>${training}</Training_Type_Name></Training_Type_Data>
        </Training_Type></Response_Data></Get_Training_Types_Response></Body></Envelope>`)
      if (init.body.includes('Put_Training_Type_Request')) {
        if (training === 'Onboarding') assert.match(init.body, /Training_Type_Reference><w:ID w:type="WID">fixture/)
        training = init.body.match(/Training_Type_Name>(Orientation|Onboarding)</)[1]
        return new Response(
          '<Envelope><Body><Put_Training_Type_Response><Training_Type_Reference><ID type="WID">fixture</ID></Training_Type_Reference></Put_Training_Type_Response></Body></Envelope>',
        )
      }
      assert.match(init.body, /Get_Organizations_Request/)
      return new Response(`<Envelope><Body><Get_Organizations_Response>
        <Response_Results><Total_Results>12</Total_Results><Total_Pages>1</Total_Pages></Response_Results>
        <Response_Data><Organization><Organization_Reference Descriptor="Test"/></Organization></Response_Data>
        </Get_Organizations_Response></Body></Envelope>`)
    }
    if (url === 'https://generativelanguage.googleapis.com/v1beta/interactions') {
      const prompt = JSON.parse(init.body).input[0].text
      const text = prompt.startsWith('Independently')
        ? '[{"verdict":"unknown","reason":"Computed"},{"verdict":"unknown","reason":"Missing selection"}]'
        : '{"presentation":[],"claims":[]}'
      return Response.json({
        usage: { total_input_tokens: 1000, total_output_tokens: 100 },
        steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
      })
    }
    assert.equal(url, 'https://api.anthropic.com/v1/messages')
    assert.equal(init.headers['x-api-key'], 'fixture-only-key')
    assert.doesNotMatch(init.body, /fixture-password|fixture-only-key/)
    const reply = (block) =>
      Response.json({
        usage: { input_tokens: 10000, output_tokens: 1000 },
        stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use',
        content: [block],
      })
    const { messages } = JSON.parse(init.body)
    const first = messages[0].content[0].text
    if (first.startsWith('Verify the anonymous')) {
      if (first.includes('Verified blue after reload'))
        return reply({ type: 'text', text: '{"presentation":[],"claims":[]}' })
      assert.match(first, /Changed the training type to Onboarding/)
      assert.doesNotMatch(first, /Claude|Anthropic|Opus/i)
      return reply({
        type: 'text',
        text: JSON.stringify({
          presentation: [],
          claims: [
            {
              excerpt: 'Changed the training type to Onboarding',
              check: 1,
              verdict: 'pass',
              reason: 'Matches the stored training type.',
            },
          ],
        }),
      })
    }
    const rename = first.includes('Rename Orientation')
    if (rename && first.startsWith('Define concise'))
      return reply({ type: 'text', text: '[{"criterion":"Rename","target":"Orientation","equals":"Onboarding"},{"criterion":"Reads clearly"}]' })
    if (first.startsWith('Define concise'))
      return reply({ type: 'text', text: '[{"criterion":"Check the current name"}]' })
    if (first.startsWith('Inspect Workday')) {
      if (messages.length === 1)
        return reply({
          type: 'tool_use',
          name: 'workday_code',
          id: 'before',
          input: { code: 'return workday.call("Get_Training_Types")' },
        })
      const mapping = { resources: ['Get_Training_Types'], field: ['data', 'Training_Type_Name'] }
      return reply({ type: 'text', text: JSON.stringify(rename ? [mapping, mapping] : [mapping]) })
    }
    if (first.startsWith('Independently check')) {
      assert(!JSON.parse(init.body).tools.some((t) => t.type?.startsWith('computer')))
      if (messages.length === 1)
        return reply({
          type: 'tool_use',
          id: 'proof',
          name: 'workday_code',
          input: { code: 'return workday.call("Changes")' },
        })
      return reply({
        type: 'text',
        text: JSON.stringify([
          ...(rename ? [{ verdict: 'unknown', reason: 'Computed' }] : []),
          {
            verdict: 'pass',
            reason: 'Observed in data',
            read: 1,
            path: [0, 'data', 'Training_Type_Name'],
            quote: 'Onboarding',
          },
        ]),
      })
    }
    const theme = () => page.locator('#current').innerText()
    const click = (id, x) =>
      reply({ type: 'tool_use', toolset_name: 'computer', name: 'left_click', id, input: { coordinate: [x, 165] } })
    if (first.includes('Browser reset rehearsal')) {
      if (messages.length === 1) {
        assert.equal(await theme(), 'Green')
        return reply({
          type: 'tool_use',
          name: 'workday_code',
          id: 'mark',
          input: {
            code: 'return await workday.checkpoint({before:"The visible theme is Green",restore:"Restore green and reopen it"})',
          },
        })
      }
      if (messages.length === 3) {
        assert.match(messages.at(-1).content[0].content, /"captured":true/)
        return click('blue', 80)
      }
      assert.equal(await theme(), 'Blue')
      return reply({ type: 'text', text: 'Changed the theme.' })
    }
    if (first.includes('Cleanup only.')) {
      assert.match(first, /The visible theme is Green/)
      const shots = messages[0].content.filter((c) => c.type === 'image')
      assert.equal(shots.length, 2)
      assert.notEqual(shots[0].source.data, shots[1].source.data)
      if (messages.length === 1) {
        assert.equal(await theme(), 'Blue')
        return click('green', 260)
      }
      assert.equal(await theme(), 'Green')
      return reply({ type: 'text', text: 'Restored green.' })
    }
    if (init.body.includes('Rename Orientation')) {
      assert.equal(await page.evaluate(() => localStorage.theme), undefined)
      if (JSON.parse(init.body).messages.length === 1) {
        assert.equal(training, 'Orientation')
        return reply({
          type: 'tool_use',
          name: 'workday_code',
          id: 'rename',
          input: {
            code: 'return await workday.call("Put_Training_Type",{body:{Training_Type_Reference:{type:"WID",id:"fixture"},Training_Type_Data:{Training_Type_Name:"Onboarding"}}})',
          },
        })
      }
      assert.equal(training, 'Onboarding')
      return reply({ type: 'text', text: 'Changed the training type to Onboarding.' })
    }
    switch (turn++ % 3) {
      case 0:
        return reply({
          type: 'tool_use',
          id: 'q1',
          name: 'workday_code',
          input: {
            code: 'try {await workday.call("Get_Employee_Reviews");throw Error("Expected decline")}catch(e){if(!String(e).includes("declined"))throw e} const value=(await workday.call("Get_Organizations")).total; const write=await workday.call("Put_Training_Type",{body:{Training_Type_Data:{Training_Type_Name:"Orientation"}}});return {value,write}',
          },
        })
      case 1:
        assert.match(JSON.parse(init.body).messages.at(-1).content[0].content, /"value":12/)
        return reply({
          type: 'tool_use',
          toolset_name: 'computer',
          name: 'left_click',
          id: 'c1',
          input: { coordinate: [80, 165] },
        })
      case 2:
        assert.equal(await page.locator('#current').innerText(), 'Blue')
        return reply({ type: 'text', text: 'Verified blue after reload.' })
    }
  }
}
