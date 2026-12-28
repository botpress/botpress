import { describe, expect, it } from 'vitest'
import { MAX_PREAMBLE_LENGTH, MAX_TRAILER_LENGTH, ResponseParser, withoutTrailer } from './response-parser.js'
import type { MessageStreamEvent } from './types.js'

describe('response envelopes', () => {
  it.each([
    '■start\n■send=message\nHello!\n■next=listen\n■end',
    '■start\r\n■send=message\r\nHello!\r\n■next=listen\r\n■end\r\n',
    '"""\n■start\n■send=message\nHello!\n■next=listen\n■end\n"""',
  ])('parses whole responses, characters, and every split without boundary leakage: %s', (raw) => {
    for (const chunks of [
      [...raw],
      ...Array.from({ length: raw.length + 1 }, (_, i) => [raw.slice(0, i), raw.slice(i)]),
    ]) {
      const parser = new ResponseParser()
      const events = chunks.flatMap((chunk) => parser.push(chunk))
      events.push(...parser.finish())
      expect(parser.framed).toBe(true)
      expect(parser.valid).toBe(true)
      expect(parser.items.map((item) => item.kind)).toEqual(['send', 'next'])
      expect(parser.items[0]!.body).toBe('Hello!')
      expect(
        events
          .filter((e) => e.type === 'body-delta')
          .map((e) => e.delta)
          .join('')
      ).toBe('Hello!')
      expect(parser.diagnostics.every((d) => d.code === 'example-delimiter')).toBe(true)
    }
  })

  it.each([
    'Let me check that.■start\n■send=message\nHello!\n■next=listen\n■end',
    'We need follow protocol only. ■start \n■send=message\nHello!\n■next=listen\n■end',
    'thinking\nLet me check that.■start\n■send=message\nHello!\n■next=listen\n■end',
  ])('opens the envelope at a start marker that ends a line of discarded text: %s', (raw) => {
    for (const chunks of [
      [...raw],
      ...Array.from({ length: raw.length + 1 }, (_, i) => [raw.slice(0, i), raw.slice(i)]),
    ]) {
      const parser = new ResponseParser()
      const events = chunks.flatMap((chunk) => parser.push(chunk))
      events.push(...parser.finish())
      expect(parser.valid).toBe(true)
      expect(parser.items.map((item) => item.kind)).toEqual(['send', 'next'])
      expect(
        events
          .filter((e) => e.type === 'body-delta')
          .map((e) => e.delta)
          .join('')
      ).toBe('Hello!')
      expect(parser.diagnostics).toEqual([{ code: 'unexpected-text', message: 'Discarded text before ■start' }])
    }
  })

  it.each(['Let me check that.', 'I will write ■start and then ■send=message\nHello!\n■next=listen\n■end'])(
    'still rejects a response whose start marker never ends a line: %s',
    (raw) => {
      const parser = new ResponseParser()
      for (const char of raw) parser.push(char)
      parser.finish()
      expect(parser.valid).toBe(false)
      expect(parser.items).toEqual([])
    }
  )

  it.each([
    '■start',
    '■start\n■run\nawait charge()',
    '■start\n■run\nawait charge()\n■en',
    '■start\n■send=message\nHello\n■next=listen',
    '■start\nprivate reasoning\n■send=message\nHello\n■next=listen\n■end',
    '■start\n■start\n■run\nawait charge()\n■end',
  ])('rejects incomplete or malformed envelopes without actionable items: %s', (raw) => {
    const parser = new ResponseParser()
    for (const char of raw) parser.push(char)
    parser.finish()
    expect(parser.valid).toBe(false)
    expect(parser.items).toEqual([])
    expect(parser.diagnostics).toContainEqual(expect.objectContaining({ code: 'invalid-envelope' }))
  })

  it.each(['■start\n■send=message\nDiscarded\n■run\nawait charge()\n■end', '\n■end', 'trailing prose'])(
    'discards everything after the first end marker: %s',
    (suffix) => {
      const raw = `■start\n■send=message\nHello!\n■next=listen\n■end${suffix}`
      for (const chunks of [
        [raw],
        [...raw],
        ...Array.from({ length: raw.length + 1 }, (_, i) => [raw.slice(0, i), raw.slice(i)]),
      ]) {
        const parser = new ResponseParser()
        const events = chunks.flatMap((chunk) => parser.push(chunk))
        events.push(...parser.finish())
        expect(parser.valid).toBe(true)
        expect(parser.items.map((item) => item.kind)).toEqual(['send', 'next'])
        expect(
          events
            .filter((event) => event.type === 'body-delta')
            .map((event) => event.delta)
            .join('')
        ).toBe('Hello!')
        expect(parser.diagnostics).toEqual([{ code: 'unexpected-text', message: 'Discarded content after ■end' }])
      }
    }
  )

  it.each(['\n', ''])('truncates code at the first complete end marker (separator=%j)', (separator) => {
    const raw = `■start\n■run\nreturn 42${separator}■end■start\n■run\nawait charge()\n■end`
    for (let split = 0; split <= raw.length; split++) {
      const parser = new ResponseParser()
      parser.push(raw.slice(0, split))
      parser.push(raw.slice(split))
      parser.finish()
      expect(parser.valid).toBe(true)
      expect(parser.items).toEqual([expect.objectContaining({ kind: 'run', body: 'return 42' })])
    }
  })

  it('does not buffer ordinary message text while waiting for the envelope end', () => {
    const parser = new ResponseParser()
    const events: MessageStreamEvent[] = parser.push('■start\n■send=message\nHello')
    expect(
      events
        .filter((e) => e.type === 'body-delta')
        .map((e) => e.delta)
        .join('')
    ).toBe('Hello')
    expect(parser.valid).toBe(false)
    parser.push('!\n■next=listen\n■end')
    parser.finish()
    expect(parser.valid).toBe(true)
  })

  it.each([1, 7, 100000])('preserves literal Bash escapes without correcting the source (chunk=%s)', (size) => {
    // Even invalid Bash is valid message text. The parser must never repair it.
    const body = '```bash\nTIMESTAMP=\\$(date)\nLITERAL_COMMAND="\\$(date)"\n```'
    const raw = `■start\n■send=md\n${body}\n■next=listen\n■end`
    const parser = new ResponseParser()
    const events: MessageStreamEvent[] = []
    for (let i = 0; i < raw.length; i += size) events.push(...parser.push(raw.slice(i, i + size)))
    events.push(...parser.finish())
    expect(parser.valid).toBe(true)
    expect(parser.items[0]!.body).toBe(body)
    expect(
      events
        .filter((e) => e.type === 'body-delta')
        .map((e) => e.delta)
        .join('')
    ).toBe(body)
  })

  it('is done once junk after ■end exceeds the trailer limit, keeping the closed envelope', () => {
    const parser = new ResponseParser()
    parser.push('■start\n■send=message\nHello!\n■next=listen\n■end')
    expect(parser.closed).toBe(true)
    expect(parser.done).toBe(false)
    parser.push('\\\n'.repeat(MAX_TRAILER_LENGTH / 2))
    expect(parser.done).toBe(false)
    parser.push('\\')
    expect(parser.done).toBe(true)
    parser.finish()
    expect(parser.valid).toBe(true)
    expect(parser.items.map((item) => item.kind)).toEqual(['send', 'next'])
  })

  it('is done once junk before ■start exceeds the preamble limit, ignoring a later envelope', () => {
    const parser = new ResponseParser()
    parser.push('x'.repeat(MAX_PREAMBLE_LENGTH))
    expect(parser.done).toBe(false)
    parser.push('x\n■start\n■send=message\nHello!\n■next=listen\n■end')
    expect(parser.done).toBe(true)
    expect(parser.closed).toBe(false)
    parser.finish('stop')
    expect(parser.valid).toBe(false)
    expect(parser.diagnostics).toContainEqual({
      code: 'invalid-envelope',
      message: `Missing ■start: no response envelope within ${MAX_PREAMBLE_LENGTH} characters`,
    })
  })

  it('accepts a long preamble below the limit', () => {
    const parser = new ResponseParser()
    parser.push(`${'thinking out loud\n'.repeat(MAX_PREAMBLE_LENGTH / 20)}■start\n■run\nreturn 42\n■end`)
    parser.finish()
    expect(parser.valid).toBe(true)
  })

  it.each([
    ['■run\nreturn 42\n■end', ['run']],
    ['■next=done {"answer":"42"}\n■end', ['next']],
  ])('frames a response that opens with a command instead of ■start, in any split: %s', (raw, kinds) => {
    for (const chunks of [
      [...raw],
      ...Array.from({ length: raw.length + 1 }, (_, i) => [raw.slice(0, i), raw.slice(i)]),
    ]) {
      const parser = new ResponseParser()
      chunks.forEach((chunk) => parser.push(chunk))
      parser.finish()
      expect(parser.valid).toBe(true)
      expect(parser.items.map((item) => item.kind)).toEqual(kinds)
    }
  })

  it('still rejects a command block after discarded text when ■start is missing', () => {
    const parser = new ResponseParser()
    parser.push('Sure, here it is\n■run\nreturn 42\n■end')
    parser.finish()
    expect(parser.valid).toBe(false)
  })
})

describe('withoutTrailer', () => {
  const envelope = '■start\n■send=message\nHello 👋\n■next=listen\n■end'

  it.each([
    ['a second response', `${envelope}\n${envelope}`, envelope],
    ['a second response on the same line', `${envelope}■start\n■next=listen\n■end`, envelope],
    ['more text than the parser reads', `${envelope}${'junk 👋 '.repeat(MAX_TRAILER_LENGTH)}`, envelope],
    [
      'text after an envelope that follows a quoted ■end',
      `Finish with ■end\n${envelope}\nextra`,
      `Finish with ■end\n${envelope}`,
    ],
  ])('drops %s', (_name, output, expected) => {
    expect(withoutTrailer(output)).toBe(expected)
  })

  it.each([
    ['a complete response', envelope],
    ['a response whose ■end was consumed by the stop sequence', '■start\n■run\nreturn 1'],
    ['a response without an envelope', 'Hello ■end there'],
    ['an empty response', ''],
  ])('keeps %s as is', (_name, output) => {
    expect(withoutTrailer(output)).toBe(output)
  })
})
