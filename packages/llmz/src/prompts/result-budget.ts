import { isPlainObject } from 'lodash-es'
import type { Iteration } from '../context.js'
import { inspect, type PreviewLimits } from '../inspect.js'
import { wrapContent } from '../truncator.js'
import { getErrorMessage } from '../utils.js'

/** Largest rendered code result (~37K tokens) sent to the model in one message. */
export const MAX_RESULT_CHARS = 150_000

/** Holds the full value of the latest code result that was too large to show, for the next code run. */
export const LAST_RESULT_VARIABLE = 'lastResult'

/** Names llmz itself used to hold results earlier in this run; generated code owns every other name. */
export const getSavedResultVariables = (iterations: readonly Iteration[]): string[] =>
  iterations.flatMap((iteration) => {
    if (iteration.status.type !== 'thinking_requested') {
      return []
    }
    const { fullValueVariable, toolCallsVariable } = iteration.status.thinking_requested
    return [fullValueVariable, toolCallsVariable].filter((name) => name !== undefined)
  })

/** The tool calls of an iteration's code run, in call order. */
export const getToolCalls = (iteration: Iteration) =>
  iteration.traces
    .filter((trace) => trace.type === 'tool_call')
    .map((trace) => ({
      tool: trace.tool_name,
      input: trace.input,
      success: trace.success,
      ...(trace.success ? { output: trace.output } : { error: getErrorMessage(trace.error) }),
    }))

type PickResultVariableProps = {
  /** Variables the next code run receives */
  variables: Record<string, unknown>
  /** Names llmz created earlier in this run to hold too-large results; it may reuse them */
  saved: readonly string[]
  /** Tool names, tool aliases and object names, which replace variables of the same name in the VM */
  reserved: readonly string[]
}

/** `lastResult`, or `lastResult2`, `lastResult3`... when generated code, a tool or an object already uses that name. */
export const pickResultVariable = ({ variables, saved, reserved }: PickResultVariableProps): string => {
  for (let index = 1; ; index++) {
    const name = index === 1 ? LAST_RESULT_VARIABLE : `${LAST_RESULT_VARIABLE}${index}`
    if (!reserved.includes(name) && (!(name in variables) || saved.includes(name))) {
      return name
    }
  }
}

/** Largest preview of a single tool call input, output or error inside an error message. */
export const MAX_TOOL_CALL_FIELD_CHARS = 2_000

const MIN_TOOL_CALL_FIELD_CHARS = 100
const INSPECT_TOKENS = 100_000

/** Progressively tighter structural limits, tried in order until the rendering fits. */
const SHRINK_LEVELS: PreviewLimits[] = [
  { maxStringLength: 4_000, maxArrayItems: 50, compact: true },
  { maxStringLength: 1_000, maxArrayItems: 20, compact: true },
  { maxStringLength: 200, maxArrayItems: 10, compact: true },
]

const UNBOUNDED_TOOL_CALL_KEYS = new Set(['tool', 'success'])

type Render = (limits: PreviewLimits | undefined) => string

export type CodeResultFormat = {
  /** Keeps the "Full ... Preview" heading above complete object and array previews. */
  fullPreviewHeader: boolean
}

const stringify = (value: unknown): string | undefined =>
  JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? `${item.toString()}n` : item))

const truncationNotice = (shown: number, total: number, fullValueVariable: string | undefined) =>
  fullValueVariable
    ? `[truncated: showing ${shown} of ${total} chars. The full value is in the variable \`${fullValueVariable}\`; process it in code (filter, slice, count) and return only what you need]`
    : `[truncated: showing ${shown} of ${total} chars — return a smaller slice or filter to see the rest]`

/**
 * Renders unlimited first, so results within the budget stay byte-identical. Larger results are
 * re-rendered with tighter string/array limits before a final cut, and end with a truncation notice
 * that names the variable holding the full value, when there is one.
 */
export const renderWithinBudget = (
  render: Render,
  maxChars: number = MAX_RESULT_CHARS,
  fullValueVariable?: string,
  fit: boolean = false
): string => {
  const full = render(undefined)
  if (full.length <= maxChars) {
    return full
  }

  let output = full
  const fitted = fit ? fitStringLength(render, maxChars) : undefined
  if (fitted !== undefined) {
    const shown = fitted.output
    return `${shown}\n${truncationNotice(shown.length, full.length, fullValueVariable)}`
  }
  for (const limits of SHRINK_LEVELS) {
    output = render(limits)
    if (output.length <= maxChars) {
      break
    }
  }

  const shown = output.slice(0, maxChars)
  return `${shown}\n${truncationNotice(shown.length, full.length, fullValueVariable)}`
}

const fitStringLength = (render: Render, maxChars: number): { output: string } | undefined => {
  const probe = (maxStringLength: number) => render({ ...SHRINK_LEVELS[0], maxStringLength })
  let low = 1_000
  let best = probe(low)
  if (best.length > maxChars) {
    return undefined
  }
  let high = maxChars
  const target = maxChars - Math.floor(maxChars / 64)
  while (high - low > 1 && best.length < target) {
    const middle = Math.floor((low + high) / 2)
    const output = probe(middle)
    if (output.length <= maxChars) {
      best = output
      low = middle
    } else {
      high = middle
    }
  }
  return { output: best }
}

const rawMarker = (text: string, name: string): string => {
  const lines = new Set(text.split('\n'))
  let marker = name
  for (let n = 2; lines.has(`>>>${marker}`) || lines.has(`<<<${marker}`); n++) {
    marker = `${name}_${n}`
  }
  return marker
}

const describeRawText = (item: unknown, name: string, maxLength: number | undefined): string | undefined => {
  if (typeof item !== 'string' || !item.includes('\n')) {
    return undefined
  }
  const cut = maxLength !== undefined && item.length > maxLength
  const text = cut ? `${item.slice(0, maxLength)}\n... <truncated, ${item.length} chars total>` : item
  const marker = rawMarker(text, name)
  return `// ${name}: string, ${item.length} chars, shown as raw text between the markers\n<<<${marker}\n${text}\n>>>${marker}`
}

/** Renders a code result (returned value or local variables) with each top-level entry named. */
export const renderCodeResult = (
  value: unknown,
  limits: PreviewLimits | undefined,
  format: CodeResultFormat
): string => {
  // Strings stay whole unless the result budget supplies tighter limits.
  const inspection = { tokens: INSPECT_TOKENS, maxStringLength: Infinity, ...format, ...limits }
  const describe = (item: unknown, name: string, fallback: string) =>
    describeRawText(item, name, limits?.maxStringLength) ??
    (inspect(item, name, inspection) || `${fallback} is ${wrapContent(JSON.stringify(item, null, 2))}`)

  // A smaller preview only renders the entries it can show, instead of rendering every one and cutting afterwards
  const shown = <T>(entries: T[], unit: string): { entries: T[]; more: string[] } => {
    const max = limits?.maxArrayItems ?? Infinity
    return entries.length > max
      ? { entries: entries.slice(0, max), more: [`... (${entries.length - max} more ${unit})`] }
      : { entries, more: [] }
  }

  if (isPlainObject(value) && typeof value === 'object' && value !== null) {
    const { entries, more } = shown(Object.entries(value), 'entries')
    return [...entries.map(([key, item]) => describe(item, key, `Value of ${key}`)), ...more].join('\n\n')
  }
  if (Array.isArray(value)) {
    const { entries, more } = shown(value, 'items')
    return [...entries.map((item, index) => describe(item, `Index ${index}`, `Value at index ${index}`)), ...more].join(
      '\n\n'
    )
  }
  if (typeof value === 'string') {
    return value
  }
  return inspect(value, undefined, inspection) ?? JSON.stringify(value, null, 2)
}

/** True when a code result cannot be shown whole within the result budget. */
export const exceedsResultBudget = (
  value: unknown,
  format: CodeResultFormat,
  maxChars: number = MAX_RESULT_CHARS
): boolean => renderCodeResult(value, undefined, format).length > maxChars

/** Inspects a value with the default preview options, bounded to the budget. */
export const inspectWithinBudget = (value: unknown, maxChars: number = MAX_RESULT_CHARS): string =>
  renderWithinBudget(
    (limits) => (limits ? inspect(value, undefined, { tokens: INSPECT_TOKENS, ...limits }) : inspect(value)),
    maxChars
  )

/** Cuts plain text (e.g. an error message) to the budget with a truncation notice. */
export const clipText = (text: string, maxChars: number = MAX_RESULT_CHARS): string =>
  renderWithinBudget(() => text, maxChars)

const clipField = (value: unknown, maxChars: number): unknown => {
  if (typeof value === 'string') {
    return value.length > maxChars ? `${value.slice(0, maxChars)} ... <truncated, ${value.length} chars total>` : value
  }

  const json = safeStringify(value)
  if (json instanceof Error) {
    // A circular value stays in the call trace as the tool returned it: print it with the loop marked
    const preview = stringifyWithoutCycles(value)
    return preview.length > maxChars
      ? `${preview.slice(0, maxChars)} ... <truncated JSON, ${preview.length} chars total>`
      : preview
  }
  if (json === undefined || json.length <= maxChars) {
    return value
  }
  return `${json.slice(0, maxChars)} ... <truncated JSON, ${json.length} chars total>`
}

const safeStringify = (value: unknown): string | undefined | Error => {
  try {
    return stringify(value)
  } catch (thrown) {
    return thrown instanceof Error ? thrown : new Error(String(thrown))
  }
}

const stringifyWithoutCycles = (value: unknown): string => {
  const ancestors: object[] = []
  try {
    return (
      JSON.stringify(value, function (this: unknown, _key, item: unknown) {
        if (typeof item === 'bigint') {
          return `${item.toString()}n`
        }
        if (typeof item !== 'object' || item === null) {
          return item
        }
        while (ancestors.length > 0 && ancestors.at(-1) !== this) {
          ancestors.pop()
        }
        if (ancestors.includes(item)) {
          return '[Circular]'
        }
        ancestors.push(item)
        return item
      }) ?? `<unserializable ${typeof value}>`
    )
  } catch {
    return `<unserializable ${typeof value}>`
  }
}

const boundToolCalls = (toolCalls: unknown, maxFieldChars: number): unknown => {
  if (!Array.isArray(toolCalls)) {
    return toolCalls
  }

  return toolCalls.map((call: unknown) => {
    if (!isPlainObject(call) || typeof call !== 'object' || call === null) {
      return call
    }
    return Object.fromEntries(
      Object.entries(call).map(([key, value]) => [
        key,
        UNBOUNDED_TOOL_CALL_KEYS.has(key) ? value : clipField(value, maxFieldChars),
      ])
    )
  })
}

/**
 * Inspects tool calls with each input, output and error preview capped, keeping every call's tool
 * name and success flag. When the section still exceeds the budget, field previews shrink with
 * the number of calls, then long call lists are shortened.
 */
export const inspectToolCallsWithinBudget = (toolCalls: unknown, maxChars: number = MAX_RESULT_CHARS): string => {
  const count = Array.isArray(toolCalls) ? Math.max(toolCalls.length, 1) : 1
  const scaledFieldChars = Math.max(
    MIN_TOOL_CALL_FIELD_CHARS,
    Math.min(MAX_TOOL_CALL_FIELD_CHARS, Math.floor(maxChars / (count * 3)))
  )

  return renderWithinBudget((limits) => {
    if (!limits) {
      return inspect(boundToolCalls(toolCalls, MAX_TOOL_CALL_FIELD_CHARS))
    }
    const fieldChars = Math.min(scaledFieldChars, limits.maxStringLength ?? scaledFieldChars)
    return inspect(boundToolCalls(toolCalls, fieldChars), undefined, {
      tokens: INSPECT_TOKENS,
      maxArrayItems: limits.maxArrayItems,
      compact: limits.compact,
    })
  }, maxChars)
}
