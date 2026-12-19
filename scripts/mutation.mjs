// Each mutant runs in a fresh process. No source files or fixture labels are changed.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

const file = new URL('../core/predicates.ts', import.meta.url)
const source = readFileSync(file, 'utf8')
if (process.env.GYM_MUTATION) {
  const { start, end, replacement } = JSON.parse(process.env.GYM_MUTATION)
  registerHooks({
    load(url, context, next) {
      if (url !== file.href) return next(url, context)
      return {
        format: 'module-typescript',
        shortCircuit: true,
        source: source.slice(0, start) + replacement + source.slice(end),
      }
    },
  })
  await import('../test/property.test.mjs')
} else {
  const { default: ts } = await import('typescript')
  const ast = ts.createSourceFile(file.pathname, source, ts.ScriptTarget.Latest, true)
  const mutations = []
  const operators = new Map(
    Object.entries({
      '===': '!==',
      '!==': '===',
      '==': '!=',
      '!=': '==',
      '&&': '||',
      '||': '&&',
      '-': '+',
      '>': '>=',
      '<': '<=',
      '>=': '>',
      '<=': '<',
    }),
  )
  function add(node, replacement) {
    const start = node.getStart(ast)
    mutations.push({
      start,
      end: node.end,
      replacement,
      line: ast.getLineAndCharacterOfPosition(start).line + 1,
      original: node.getText(ast),
    })
  }
  function visit(node) {
    if (ts.isBinaryExpression(node)) {
      const token = node.operatorToken,
        replacement = operators.get(token.getText(ast))
      if (replacement) add(token, replacement)
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
      add(node, node.operand.getText(ast))
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
      add(node, node.kind === ts.SyntaxKind.TrueKeyword ? 'false' : 'true')
    if (ts.isIfStatement(node)) for (const value of ['true', 'false']) add(node.expression, value)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  function run(mutation) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [import.meta.filename], {
        env: { ...process.env, GYM_MUTATION: JSON.stringify(mutation) },
        timeout: 30000,
      })
      let log = ''
      for (const pipe of [child.stdout, child.stderr])
        pipe.on('data', (d) => {
          log += d
        })
      child.once('error', reject)
      child.once('close', (code) => {
        if (!log.includes(' tests ') || code === null || ![0, 1].includes(code))
          reject(Error('Harness failure ' + log.slice(-500)))
        else resolve(code === 1)
      })
    })
  }
  if (await run({ start: 0, end: 0, replacement: '' })) throw Error('Unmodified tests failed')
  let killed = 0
  const queue = [...mutations]
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const mutation = queue.shift()
        if (await run(mutation)) killed++
        else console.log('Survived', mutation.line, mutation.original, '→', mutation.replacement)
      }
    }),
  )
  const score = killed / mutations.length
  console.log(killed + '/' + mutations.length + ' killed (' + (100 * score).toFixed(2) + '%)')
  if (score < 0.9) process.exitCode = 1
}
