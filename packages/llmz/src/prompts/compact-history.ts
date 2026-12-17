import type { LLMzPrompts } from './prompt.js'

const RESULT_CONTEXT = /(\nContext:\n【TRUNCATE[^】]*】)([\s\S]*?)(【\/TRUNCATE】)/g

const RAW_HEADER = String.raw`\/\/ [^\n]+: string, \d+ chars, shown as raw text between the markers\n`

const FIELD_HEADER = String.raw`(?:\/\/ const [^\n]+: [^\n]+\n|${RAW_HEADER})`

const RAW_FIELD = new RegExp(`^${RAW_HEADER}<<<([^\n]+)\n`)

const STARTS_WITH_FIELD = new RegExp(`^${FIELD_HEADER}`)

const NEXT_FIELD = new RegExp(`\n\n(?=${FIELD_HEADER})`)

const COMPACTED_PREFIX = '[older result removed from history'

export type CompactHistoryOptions = {
  keepRecent: number
  minChars: number
  batchChars: number
}

export const DEFAULT_COMPACT_OPTIONS: CompactHistoryOptions = {
  keepRecent: 2,
  minChars: 2000,
  batchChars: 40000,
}

type Replace = (text: string) => string

const mapField = (field: string, replace: Replace): string => {
  const raw = RAW_FIELD.exec(field)
  const close = raw ? `\n>>>${raw[1]}` : undefined
  if (raw && close && field.endsWith(close) && field.length >= raw[0].length + close.length) {
    const text = field.slice(raw[0].length, field.length - close.length)
    return `${raw[0]}${replace(text)}${close}`
  }
  const header = field.indexOf('\n')
  return header === -1 ? field : `${field.slice(0, header + 1)}${replace(field.slice(header + 1))}`
}

const fieldEnd = (text: string): number => {
  const raw = RAW_FIELD.exec(text)
  if (raw) {
    const close = `\n>>>${raw[1]}`
    const end = text.indexOf(close, raw[0].length)
    if (end !== -1) {
      return end + close.length
    }
  }
  const next = text.search(NEXT_FIELD)
  return next === -1 ? text.length : next
}

const mapFields = (body: string, replace: Replace): string => {
  const pieces: string[] = []
  let rest = body
  while (rest.length > 0) {
    if (rest.startsWith('\n\n')) {
      pieces.push('\n\n')
      rest = rest.slice(2)
      continue
    }
    const end = fieldEnd(rest)
    pieces.push(mapField(rest.slice(0, end), replace))
    rest = rest.slice(end)
  }
  return pieces.join('')
}

const mapResults = (content: string, replace: Replace): string =>
  content.replace(RESULT_CONTEXT, (_whole, open: string, body: string, close: string) => {
    const mapped = STARTS_WITH_FIELD.test(body) ? mapFields(body, replace) : replace(body)
    return `${open}${mapped}${close}`
  })

const isRemovable = (body: string, minChars: number) => !body.startsWith(COMPACTED_PREFIX) && body.length >= minChars

const removableSizes = (messages: LLMzPrompts.Message[], minChars: number): number[] =>
  messages.flatMap((message) => {
    if (message.role !== 'user' || typeof message.content !== 'string') {
      return []
    }
    const sizes: number[] = []
    mapResults(message.content, (body) => {
      if (isRemovable(body, minChars)) {
        sizes.push(body.length)
      }
      return body
    })
    return sizes
  })

export const compactHistory = (
  messages: LLMzPrompts.Message[],
  options: CompactHistoryOptions = DEFAULT_COMPACT_OPTIONS
): LLMzPrompts.Message[] => {
  const sizes = removableSizes(messages, options.minChars)
  const firstKept = Math.max(0, sizes.length - options.keepRecent)
  if (sizes.slice(0, firstKept).reduce((sum, size) => sum + size, 0) < options.batchChars) {
    return messages
  }

  let index = 0
  return messages.map((message) => {
    if (message.role !== 'user' || typeof message.content !== 'string') {
      return message
    }
    const content = mapResults(message.content, (body) => {
      if (!isRemovable(body, options.minChars) || index++ >= firstKept) {
        return body
      }
      return `${COMPACTED_PREFIX} to save space (${body.length} chars). Your notes keep what you found; return it again only if you still need it.]`
    })
    return content === message.content ? message : { ...message, content }
  })
}
