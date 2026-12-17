import { describe, expect, it } from 'vitest'
import { compactHistory } from './compact-history.js'
import { DualModePrompt } from './dual-modes.js'

const text = (label: string, size: number) => `${label}\n${'x'.repeat(size)}`
const result = (variables: unknown) => DualModePrompt.getThinkingMessage({ variables, isChatEnabled: false })
const removed = (size: number) => `older result removed from history to save space (${size} chars)`
const content = (message: { content: unknown }) => String(message.content)

describe('compactHistory', () => {
  const options = { keepRecent: 2, minChars: 2000, batchChars: 10000 }

  it('leaves history alone until older results add up to the batch size', async () => {
    const messages = [
      await result({ page: text('a', 4000) }),
      await result({ page: text('b', 4000) }),
      await result({ page: text('c', 4000) }),
    ]
    expect(compactHistory(messages, options)).toBe(messages)
  })

  it('removes a text field that ends the result, as rendered', async () => {
    const messages = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((label) => result({ page: text(label, 6000) })))
    const compacted = compactHistory(messages, options)
    expect(content(compacted[0]!)).toContain(removed(6002))
    expect(content(compacted[0]!)).toContain('>>>page【/TRUNCATE】')
    expect(content(compacted[2]!)).toContain(removed(6002))
    expect(compacted[3]).toBe(messages[3])
    expect(compacted[4]).toBe(messages[4])
  })

  it('removes plain string results', async () => {
    const messages = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((label) => result(text(label, 6000))))
    const compacted = compactHistory(messages, options)
    expect(content(compacted[0]!)).toContain(removed(6002))
    expect(content(compacted[0]!)).not.toContain('x'.repeat(100))
    expect(compacted[3]).toBe(messages[3])
    expect(compacted[4]).toBe(messages[4])
  })

  it('keeps the two newest large results even when small text fields follow them', async () => {
    const messages = [
      await result({ page: text('a', 6000) }),
      await result({ page: text('b', 6000) }),
      await result({ page: text('c', 6000) }),
      await result({
        first: text('d', 6000),
        second: text('e', 6000),
        note: 'one\ntwo',
        other: 'three\nfour',
        count: 1,
      }),
    ]
    const compacted = compactHistory(messages, options)
    expect(content(compacted[0]!)).toContain(removed(6002))
    expect(content(compacted[2]!)).toContain(removed(6002))
    expect(compacted[3]).toBe(messages[3])
  })

  it('keeps small fields next to a removed one', async () => {
    const messages = await Promise.all(
      ['a', 'b', 'c', 'd'].map((label) => result({ page: text(label, 6000), title: 'line one\nline two', count: 3 }))
    )
    const compacted = compactHistory(messages, options)
    expect(content(compacted[0]!)).toContain(removed(6002))
    expect(content(compacted[0]!)).toContain('line one\nline two')
    expect(content(compacted[0]!)).toContain('<number> 3')
  })

  it('removes a large single-line field next to small raw text fields', async () => {
    const messages = await Promise.all(
      ['a', 'b', 'c', 'd'].map((label) =>
        result({ page: `<html>${label}${'x'.repeat(6000)}</html>`, note: 'one\ntwo', count: 3 })
      )
    )
    const compacted = compactHistory(messages, options)
    const first = content(compacted[0]!)
    expect(first).toContain('// const page: string\n[older result removed from history')
    expect(first).not.toContain('x'.repeat(100))
    expect(first).toContain('<<<note\none\ntwo\n>>>note')
    expect(first).toContain('<number> 3')
    expect(compacted[2]).toBe(messages[2])
    expect(compacted[3]).toBe(messages[3])
  })

  it('removes a returned source file whole, even when comments split it into small sections', async () => {
    const file = (label: string) =>
      Array.from({ length: 10 }, (_, i) => `// section ${label}${i}\n${'const x = 1\n'.repeat(50)}`).join('\n')
    const messages = await Promise.all(['a', 'b', 'c', 'd'].map((label) => result(file(label))))
    const compacted = compactHistory(messages, options)
    expect(content(compacted[0]!)).toContain(removed(file('a').length))
    expect(content(compacted[0]!)).not.toContain('const x = 1')
    expect(compacted[2]).toBe(messages[2])
  })

  it('keeps the markers of removed array items', async () => {
    const messages = await Promise.all(['a', 'b', 'c', 'd'].map((label) => result([text(label, 6000), 'one\ntwo'])))
    const compacted = compactHistory(messages, options)
    const first = content(compacted[0]!)
    expect(first).toContain(`<<<Index 0\n[older result removed from history to save space (6002 chars)`)
    expect(first).toContain('>>>Index 0')
    expect(first).toContain('<<<Index 1\none\ntwo\n>>>Index 1')
  })

  it('does not touch the task message or other wrapped sections', async () => {
    const task = {
      role: 'user' as const,
      content: `Task:\n【TRUNCATE preserve:top 】${text('task', 30000)}【/TRUNCATE】`,
    }
    const messages = [
      task,
      ...(await Promise.all(['a', 'b', 'c', 'd'].map((label) => result({ page: text(label, 6000) })))),
    ]
    const compacted = compactHistory(messages, options)
    expect(compacted[0]).toBe(task)
    expect(content(compacted[1]!)).toContain(removed(6002))
  })

  it('does not count or touch results it already removed', async () => {
    const pages = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((label) => result({ page: text(label, 6000) })))
    const first = compactHistory(pages.slice(0, 4), options)
    expect(compactHistory(first, options)).toBe(first)
    const next = compactHistory([...first, pages[4]!], options)
    expect(next.slice(0, 2)).toEqual(first.slice(0, 2))
  })
})
