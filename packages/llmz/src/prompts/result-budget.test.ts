import { describe, expect, it } from 'vitest'
import { inspect } from '../inspect.js'
import { DualModePrompt } from './dual-modes.js'
import { MAX_RESULT_CHARS, MAX_TOOL_CALL_FIELD_CHARS, renderCodeResult, renderWithinBudget } from './result-budget.js'

const NOTICE = /\[truncated: showing (\d+) of (\d+) chars — return a smaller slice or filter to see the rest\]/
const RESULT_INSPECTION = { tokens: 100_000, maxStringLength: Infinity }

const html = (n: number) => `<html><body>${'<div class="row"><p>cell</p></div>\n'.repeat(n)}</body></html>`

const thinking = async (variables: unknown, isChatEnabled: boolean) =>
  String((await DualModePrompt.getThinkingMessage({ variables, isChatEnabled })).content)

describe.each([
  { mode: 'worker', isChatEnabled: false },
  { mode: 'chat', isChatEnabled: true },
])('code result budget ($mode mode)', ({ isChatEnabled }) => {
  it('renders small results exactly as the unbounded inspector does', async () => {
    const variables = {
      total: 4,
      name: 'Ada "Lovelace"',
      rows: Array.from({ length: 40 }, (_, i) => ({ id: i, label: `row ${i}` })),
      nested: { a: { b: { c: [1, 2, 3] } }, when: new Date(0) },
    }
    const content = await thinking(variables, isChatEnabled)
    const inspection = RESULT_INSPECTION
    const expected = Object.entries(variables)
      .map(([key, value]) => inspect(value, key, inspection))
      .join('\n\n')

    expect(expected.length).toBeLessThan(MAX_RESULT_CHARS)
    expect(content).toContain(expected)
    expect(content).not.toMatch(NOTICE)
  })

  it('truncates a huge string result with an explicit notice', async () => {
    const page = html(20_000)
    const content = await thinking({ page }, isChatEnabled)
    const match = content.match(NOTICE)

    expect(match).not.toBeNull()
    expect(Number(match![1])).toBeLessThanOrEqual(MAX_RESULT_CHARS)
    expect(Number(match![2])).toBeGreaterThan(page.length)
    expect(content).toContain('<<<page')
    expect(content).toContain('<html><body>')
    expect(content.length).toBeLessThan(MAX_RESULT_CHARS + 5_000)
  })

  it('shows multi-line text as raw text and single-line text as a string literal', async () => {
    const page = '- banner [ref=e1]:\n  - link "Sign In" [ref=e2]'
    const content = await thinking({ url: 'http://x', page }, isChatEnabled)

    expect(content).toContain(`<<<page\n${page}\n>>>page`)
    expect(content).toContain("<string> 'http://x'")
  })

  it('picks a marker that does not appear as a line inside the text', async () => {
    const page = 'line 1\n>>>page\nline 3'
    const content = await thinking({ page }, isChatEnabled)

    expect(content).toContain(`<<<page_2\n${page}\n>>>page_2`)
  })

  it('keeps most of the budget when many multi-line texts share it', async () => {
    const pages = Array.from({ length: 50 }, (_, i) => `page ${i}\n${'x'.repeat(MAX_RESULT_CHARS / 47)}`)
    const content = await thinking(Object.fromEntries(pages.map((page, i) => [`p${i}`, page])), isChatEnabled)
    const match = content.match(NOTICE)

    expect(match).not.toBeNull()
    expect(Number(match![1])).toBeGreaterThan(MAX_RESULT_CHARS * 0.9)
  })

  it('renders a large result only a few times while fitting it to the budget', async () => {
    let renders = 0
    const page = html(MAX_RESULT_CHARS / 30)
    const output = renderWithinBudget(
      (limits) => {
        renders++
        return renderCodeResult({ page }, limits, { fullPreviewHeader: true })
      },
      MAX_RESULT_CHARS,
      undefined,
      true
    )

    expect(output).toMatch(NOTICE)
    expect(renders).toBeLessThanOrEqual(10)
  })

  it('keeps most of the budget for one large text just over it instead of its first 4,000 chars', async () => {
    const page = html(MAX_RESULT_CHARS / 30)
    const content = await thinking({ url: 'http://x', page }, isChatEnabled)
    const match = content.match(NOTICE)

    expect(page.length).toBeGreaterThan(MAX_RESULT_CHARS)
    expect(match).not.toBeNull()
    expect(Number(match![1])).toBeGreaterThan(MAX_RESULT_CHARS * 0.9)
  })

  it('asks for a short working note at the top of each code block in worker mode only', async () => {
    const content = await thinking({ total: 1 }, isChatEnabled)
    if (isChatEnabled) {
      expect(content).not.toContain('// found:')
      expect(content).toContain('Keep internal deliberation private')
      return
    }
    expect(content).toContain('// found: <key facts so far>; left: <what is still needed>')
    expect(content).toContain('never as text before ■run')
    expect(content).not.toContain('Keep internal deliberation private')
  })

  it('replaces the full continue instructions with a short reminder only when brief in worker mode', async () => {
    const full = String((await DualModePrompt.getThinkingMessage({ variables: 1, isChatEnabled })).content)
    const brief = String(
      (await DualModePrompt.getThinkingMessage({ variables: 1, isChatEnabled, brief: true })).content
    )
    const interrupted = String(
      (await DualModePrompt.getThinkingMessage({ variables: 1, isChatEnabled, brief: true, interrupted: true })).content
    )
    expect(full).toContain('Do not re-run successful code or tools')
    expect(interrupted).not.toContain('under the same rules as after earlier results')
    if (isChatEnabled) {
      expect(brief).toBe(full)
      return
    }
    expect(brief).toContain('under the same rules as after earlier results')
    expect(brief).not.toContain('Do not re-run successful code or tools')
    expect(brief.length).toBeLessThan(full.length)
  })

  it('truncates a huge raw string result', async () => {
    const content = await thinking('x'.repeat(500_000), isChatEnabled)
    expect(content).toMatch(NOTICE)
    expect(content.length).toBeLessThan(MAX_RESULT_CHARS + 5_000)
  })

  it('bounds a large array while keeping its summary and leading items', async () => {
    const files = Array.from({ length: 5_000 }, (_, i) => ({ path: `/repo/src/file-${i}.ts`, content: html(20) }))
    const content = await thinking({ files }, isChatEnabled)

    expect(content).toMatch(NOTICE)
    expect(content).toContain('Total Items:     5000')
    expect(content).toContain('/repo/src/file-0.ts')
    expect(content).toMatch(/\.\.\. \(\d+ more items\)/)
    expect(content.length).toBeLessThan(MAX_RESULT_CHARS + 5_000)
  })

  it('renders only the items a smaller preview can show when a top-level array is too large', async () => {
    const rows = Array.from({ length: 5_000 }, (_, i) => ({ id: i, content: html(20) }))
    const content = await thinking(rows, isChatEnabled)

    expect(content).toMatch(NOTICE)
    expect(content).toContain('Index 0')
    expect(content).toMatch(/\.\.\. \(\d+ more items\)/)
    expect(content.length).toBeLessThan(MAX_RESULT_CHARS + 5_000)
  })

  it('bounds large nested arrays and strings inside an object structurally', async () => {
    const report = { title: 'Inventory', items: Array.from({ length: 3_000 }, (_, i) => `sku-${i}`), body: html(5_000) }
    const content = await thinking({ report }, isChatEnabled)

    expect(content).toMatch(NOTICE)
    expect(content).toContain('"title": "Inventory"')
    expect(content).toMatch(/"items": \["sku-0", "sku-1", .*\.\.\. \(\d+ more items\)\]/)
    expect(content).toContain('<truncated>')
    expect(content.length).toBeLessThan(MAX_RESULT_CHARS + 5_000)
  })

  it('leaves a tool ThinkSignal context to the request budget', async () => {
    const page = `${html(5_000)}END-OF-PAGE`
    const message = await DualModePrompt.getThinkingMessage({ variables: { page }, interrupted: true, isChatEnabled })
    const content = String(message.content)
    expect(page.length).toBeGreaterThan(MAX_RESULT_CHARS)
    expect(content).toContain('END-OF-PAGE')
    expect(content).not.toMatch(NOTICE)
  })
})

describe.each([
  { mode: 'worker', isChatEnabled: false },
  { mode: 'chat', isChatEnabled: true },
])('execution error budget ($mode mode)', ({ isChatEnabled }) => {
  const stacktrace = 'Error: Cannot read properties of undefined\n  at line 7\n  007 | const title = page.title.trim()'

  it('bounds huge variables and tool outputs but keeps the error, stack and every call', async () => {
    const page = html(20_000)
    const toolCalls = [
      { tool: 'fs.readFile', input: { path: '/site/index.html' }, success: true, output: page },
      { tool: 'fs.readFile', input: { path: '/site/about.html' }, success: true, output: page },
      {
        tool: 'fs.writeFile',
        input: { path: '/out.json', content: html(500) },
        success: false,
        error: 'EACCES: permission denied',
      },
    ]
    const message = await DualModePrompt.getCodeExecutionErrorMessage({
      isChatEnabled,
      message: 'TypeError: Cannot read properties of undefined (reading trim)',
      stacktrace,
      variables: { index: page, about: page, listing: Array.from({ length: 2_000 }, (_, i) => `/site/p${i}.html`) },
      toolCalls,
    })
    const content = String(message.content)

    expect(content.length).toBeLessThan(MAX_RESULT_CHARS + 10_000)
    expect(content).toContain('TypeError: Cannot read properties of undefined (reading trim)')
    expect(content).toContain('at line 7')
    expect(content).toContain('007 | const title = page.title.trim()')
    for (const name of ['fs.readFile', 'fs.writeFile']) expect(content).toContain(name)
    expect(content).toContain('/site/index.html')
    expect(content).toContain('/site/about.html')
    expect(content).toContain('/out.json')
    expect(content).toContain('EACCES: permission denied')
    expect(content).toContain(`<truncated, ${page.length} chars total>`)
    expect(content).toMatch(NOTICE)
  })

  it('suggests reading the real shape of a tool output when parsing it failed', async () => {
    const shapeHint = "parsing a tool's output in a shape you assumed"
    const toolCalls = [{ tool: 'browser_snapshot', input: {}, success: true, output: '- heading "Orders"' }]
    const error = async (message: string, calls?: unknown) =>
      String(
        (await DualModePrompt.getCodeExecutionErrorMessage({ isChatEnabled, message, stacktrace, toolCalls: calls }))
          .content
      )

    expect(await error("TypeError: Cannot read properties of undefined (reading 'rows')", toolCalls)).toContain(
      shapeHint
    )
    expect(await error('TypeError: rows.map is not a function', toolCalls)).toContain(shapeHint)
    expect(await error('SyntaxError: Unexpected end of JSON input', toolCalls)).toContain(shapeHint)
    expect(await error("SyntaxError: Expected property name or '}' in JSON at position 1", toolCalls)).toContain(
      shapeHint
    )
    expect(await error('SyntaxError: Unexpected token \'a\', "abc" is not valid JSON', toolCalls)).toContain(shapeHint)
    expect(await error("TypeError: Cannot read properties of undefined (reading 'rows')")).not.toContain(shapeHint)
    expect(await error('Error: quota exceeded', toolCalls)).not.toContain(shapeHint)
  })

  it('says the sandbox has no Node.js globals when code used one', async () => {
    const hint = 'The sandbox has no Node.js or browser globals'
    const error = async (message: string) =>
      String((await DualModePrompt.getCodeExecutionErrorMessage({ isChatEnabled, message, stacktrace })).content)

    expect(await error('ReferenceError: Buffer is not defined')).toContain(hint)
    expect(await error("ReferenceError: 'btoa' is not defined")).toContain(hint)
    expect(await error('ReferenceError: require is not defined')).toContain(hint)
    expect(await error('ReferenceError: rows is not defined')).not.toContain(hint)
  })

  it('caps each tool output preview', async () => {
    const output = 'y'.repeat(50_000)
    const message = await DualModePrompt.getCodeExecutionErrorMessage({
      isChatEnabled,
      message: 'Error: failed later',
      stacktrace,
      toolCalls: [{ tool: 'fetch', input: 'https://example.com', success: true, output }],
    })
    const content = String(message.content)
    expect(content).toContain('y'.repeat(MAX_TOOL_CALL_FIELD_CHARS))
    expect(content).not.toContain('y'.repeat(MAX_TOOL_CALL_FIELD_CHARS + 1))
    expect(content).toContain('<truncated, 50000 chars total>')
  })

  it('keeps the variables beside an error short when many large variables were preserved', async () => {
    const pageLines = Array.from(
      { length: 300 },
      (_, i) => `- listitem [ref=e${i}]: product number ${i} with a long title`
    )
    const variables = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`page${i}`, i % 2 ? pageLines : pageLines.join('\n')])
    )
    const message = await DualModePrompt.getCodeExecutionErrorMessage({
      isChatEnabled,
      message: "TypeError: cannot read property '1' of undefined",
      stacktrace,
      variables,
    })
    const content = String(message.content)
    expect(content).toContain('page19')
    expect(content.length).toBeLessThan(10_000)
  })

  it('keeps every call name when many calls ran', async () => {
    const toolCalls = Array.from({ length: 40 }, (_, i) => ({
      tool: `tool_${i}`,
      input: { i },
      success: i !== 39,
      ...(i === 39 ? { error: 'boom at the end' } : { output: 'z'.repeat(5_000) }),
    }))
    const message = await DualModePrompt.getCodeExecutionErrorMessage({
      isChatEnabled,
      message: 'Error: boom at the end',
      stacktrace,
      toolCalls,
    })
    const content = String(message.content)
    for (const { tool } of toolCalls) expect(content).toContain(`"${tool}"`)
    expect(content).toContain('boom at the end')
    expect(content.length).toBeLessThan(MAX_RESULT_CHARS)
  })

  it('shows a circular tool output instead of failing to build the message', async () => {
    const output: Record<string, unknown> = { id: 'order-1' }
    output.self = output
    const message = await DualModePrompt.getCodeExecutionErrorMessage({
      isChatEnabled,
      message: 'Error: failed later',
      stacktrace,
      toolCalls: [{ tool: 'getOrder', input: { id: 1 }, success: true, output }],
    })
    const content = String(message.content)
    expect(content).toContain('getOrder')
    expect(content).toContain('order-1')
  })

  it('caps a stack trace that repeats a huge error message, keeping the location', async () => {
    const huge = `Error: ${'x'.repeat(200_000)}`
    const message = await DualModePrompt.getCodeExecutionErrorMessage({
      isChatEnabled,
      message: huge,
      stacktrace: `${huge}\n  at line 7\n  007 | const title = page.title.trim()`,
    })
    const content = String(message.content)
    const stack = content.slice(content.indexOf('Stack Trace:'))
    expect(stack).toContain('[the error message above]')
    expect(stack).toContain('at line 7')
    expect(stack).toContain('007 | const title = page.title.trim()')
    expect(content.length).toBeLessThan(MAX_RESULT_CHARS / 2 + 10_000)
  })

  it('renders small errors exactly as the unbounded inspector does', async () => {
    const variables = { count: 3, names: ['a', 'b'] }
    const toolCalls = [
      { tool: 'lookup', input: { id: 1 }, success: true, output: { name: 'a' } },
      { tool: 'lookup', input: { id: 2 }, success: false, error: 'Not found' },
    ]
    const message = await DualModePrompt.getCodeExecutionErrorMessage({
      isChatEnabled,
      message: 'Error: Not found',
      stacktrace,
      variables,
      toolCalls,
    })
    const content = String(message.content)
    expect(content).toContain(inspect(variables))
    expect(content).toContain(inspect(toolCalls))
    expect(content).not.toMatch(NOTICE)
  })

  it('bounds the invalid-response recovery message the same way', async () => {
    const message = await DualModePrompt.getInvalidCodeMessage({
      isChatEnabled,
      code: '■next=done {}',
      message: 'Invalid ■next block (done): missing summary',
      variables: { page: html(20_000) },
      toolCalls: [{ tool: 'fs.readFile', input: { path: '/a.html' }, success: true, output: html(20_000) }],
    })
    const content = String(message.content)
    expect(content).toContain('fs.readFile')
    expect(content).toContain('/a.html')
    expect(content).toMatch(NOTICE)
    expect(content.length).toBeLessThan(MAX_RESULT_CHARS + 10_000)
  })
})

describe('full value variable', () => {
  it.each([false, true])('names the variable holding a truncated result (chat=%s)', async (isChatEnabled) => {
    const message = await DualModePrompt.getThinkingMessage({
      variables: { page: html(20_000) },
      isChatEnabled,
      fullValueVariable: 'lastResult',
    })
    expect(String(message.content)).toMatch(
      /\[truncated: showing \d+ of \d+ chars\. The full value is in the variable `lastResult`; process it in code \(filter, slice, count\) and return only what you need\]/
    )
  })

  it('leaves small results untouched', async () => {
    const variables = { total: 4 }
    const message = await DualModePrompt.getThinkingMessage({
      variables,
      isChatEnabled: false,
      fullValueVariable: 'lastResult',
    })
    expect(String(message.content)).not.toContain('lastResult')
  })
})
