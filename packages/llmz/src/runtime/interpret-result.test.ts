import { z } from '@bpinternal/zui'
import { describe, expect, test } from 'vitest'

import { Iteration, type IterationParameters } from '../context.js'
import { CodeExecutionError, SnapshotSignal, ThinkSignal } from '../errors.js'
import { Exit } from '../exit.js'
import { TranscriptArray } from '../transcript.js'
import { type VMExecutionResult } from '../types.js'
import { applyNextExit, interpretVMResult } from './interpret-result.js'

const makeIteration = (exits: Exit[] = [], variables: Record<string, any> = {}) =>
  new Iteration({
    id: 'iteration_1',
    messages: [],
    variables,
    parameters: {
      transcript: new TranscriptArray(),
      tools: [],
      objects: [],
      exits,
      instructions: undefined,
      components: [],
      model: 'best',
      temperature: 0.7,
    } satisfies IterationParameters,
  })

const successResult = (returnValue: unknown): VMExecutionResult => ({
  success: true,
  variables: {},
  lines_executed: [[1, 1]],
  return_value: returnValue,
})

describe('interpretVMResult', () => {
  test('a returned value with no ■next maps to thinking_requested', async () => {
    const iteration = makeIteration([], { previous: true })

    await interpretVMResult({
      iteration,
      result: successResult({ value: 1 }),
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status).toMatchObject({
      type: 'thinking_requested',
      thinking_requested: {
        variables: { value: 1 },
        reason: 'Code execution completed',
      },
    })
  })

  test('a run with no return value maps to thinking_requested with the iteration variables', async () => {
    const iteration = makeIteration([], { previous: true })

    await interpretVMResult({
      iteration,
      result: successResult(undefined),
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status).toMatchObject({
      type: 'thinking_requested',
      thinking_requested: {
        variables: { previous: true },
      },
    })
  })

  test('an unknown ■next exit maps to exit_error', async () => {
    const iteration = makeIteration([new Exit({ name: 'done', description: 'done' })])
    iteration.next = { name: 'missing', props: {} }

    await applyNextExit({ iteration, controller: new AbortController() })

    expect(iteration.status).toMatchObject({
      type: 'exit_error',
      exit_error: {
        exit: 'missing',
      },
    })
  })

  test('a valid ■next exit maps to exit_success', async () => {
    const done = new Exit({
      name: 'done',
      description: 'done',
      schema: z.object({ greeting: z.string() }),
    })
    const iteration = makeIteration([done])
    iteration.next = { name: 'done', props: { greeting: 'hello' } }

    await applyNextExit({ iteration, controller: new AbortController() })

    expect(iteration.status).toEqual({
      type: 'exit_success',
      exit_success: {
        exit_name: 'done',
        return_value: { greeting: 'hello' },
      },
    })
  })

  test('■next exit names are matched case-insensitively', async () => {
    const done = new Exit({ name: 'done', description: 'done' })
    const iteration = makeIteration([done])
    iteration.next = { name: 'DONE', props: {} }

    await applyNextExit({ iteration, controller: new AbortController() })

    expect(iteration.status).toMatchObject({
      type: 'exit_success',
      exit_success: { exit_name: 'done' },
    })
  })

  test('turns onExit failures into exit_error', async () => {
    const done = new Exit({ name: 'done', description: 'done' })
    const iteration = makeIteration([done])
    iteration.next = { name: 'done', props: {} }

    await applyNextExit({
      iteration,
      controller: new AbortController(),
      onExit: async () => {
        throw new Error('not allowed')
      },
    })

    expect(iteration.status).toMatchObject({
      type: 'exit_error',
      exit_error: {
        exit: 'done',
        message: 'Error executing exit done: not allowed',
      },
    })
  })

  test('maps SnapshotSignal to callback_requested', async () => {
    const iteration = makeIteration()
    const signal = new SnapshotSignal('pause')

    await interpretVMResult({
      iteration,
      result: {
        success: true,
        variables: {},
        signal,
        lines_executed: [[1, 1]],
      },
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status).toEqual({
      type: 'callback_requested',
      callback_requested: {
        signal,
      },
    })
  })

  test('maps CodeExecutionError to execution_error', async () => {
    const iteration = makeIteration()
    const error = new CodeExecutionError('boom', 'await demo()', 'stack trace')

    await interpretVMResult({
      iteration,
      result: {
        success: false,
        variables: {},
        error,
        traces: [],
        lines_executed: [],
      },
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status.type).toBe('execution_error')
    if (iteration.status.type === 'execution_error') {
      expect(iteration.status.execution_error.message).toContain('boom')
    }
  })

  test('■next combined with returning code is ignored (value shown instead)', async () => {
    const done = new Exit({ name: 'done', description: 'done' })
    const iteration = makeIteration([done])
    iteration.code = 'return { some: "value" }'
    iteration.next = { name: 'done', props: {} }

    await interpretVMResult({
      iteration,
      result: successResult({ some: 'value' }),
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status).toMatchObject({
      type: 'thinking_requested',
      thinking_requested: {
        variables: { some: 'value' },
      },
    })
  })

  test('unwraps exit props mistakenly nested under a "props" key', async () => {
    const done = new Exit({
      name: 'done',
      description: 'done',
      schema: z.object({ ticketId: z.string() }),
    })
    const iteration = makeIteration([done])
    iteration.next = { name: 'done', props: { props: { ticketId: 'T-123' } } }

    await applyNextExit({ iteration, controller: new AbortController() })

    expect(iteration.status).toEqual({
      type: 'exit_success',
      exit_success: {
        exit_name: 'done',
        return_value: { ticketId: 'T-123' },
      },
    })
  })

  test('■next combined with side-effect-only code (no return keyword) is honored', async () => {
    const done = new Exit({ name: 'done', description: 'done' })
    const iteration = makeIteration([done])
    iteration.code = 'await simple()'
    iteration.next = { name: 'done', props: {} }

    await interpretVMResult({
      iteration,
      result: successResult(undefined),
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status).toMatchObject({
      type: 'exit_success',
      exit_success: { exit_name: 'done' },
    })
  })

  test('■next combined with code that only mentions "return" in comments/strings is honored', async () => {
    const done = new Exit({ name: 'done', description: 'done' })
    const iteration = makeIteration([done])
    iteration.code = '// return the confirmation to the user\nawait sendEmail({ subject: "Please return the form" })'
    iteration.next = { name: 'done', props: {} }

    await interpretVMResult({
      iteration,
      result: successResult(undefined),
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status).toMatchObject({
      type: 'exit_success',
      exit_success: { exit_name: 'done' },
    })
  })

  test('■next combined with code whose return lives in a nested function is honored', async () => {
    const done = new Exit({ name: 'done', description: 'done' })
    const iteration = makeIteration([done])
    iteration.code = 'const titles = movies.map((m) => { return m.title })\nawait saveTitles(titles)'
    iteration.next = { name: 'done', props: {} }

    await interpretVMResult({
      iteration,
      result: successResult(undefined),
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status).toMatchObject({
      type: 'exit_success',
      exit_success: { exit_name: 'done' },
    })
  })

  test('■next=listen combined with returning code is ignored, even when the value is undefined', async () => {
    const listen = new Exit({ name: 'listen', description: 'listen' })
    const iteration = makeIteration([listen], { previous: true })
    iteration.code = 'const movie = movies.find(m => m.title.includes("x"))\nreturn movie'
    iteration.next = { name: 'listen', props: {} }

    await interpretVMResult({
      iteration,
      result: successResult(undefined),
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status).toMatchObject({
      type: 'thinking_requested',
    })
  })

  test('local variables are surfaced when the code returns nothing', async () => {
    const iteration = makeIteration([])

    await interpretVMResult({
      iteration,
      result: {
        success: true,
        variables: { movies: [{ id: 'Matrix_1124' }], fn: '[[non-primitive]]' },
        lines_executed: [[1, 1]],
        return_value: undefined,
      },
      controller: new AbortController(),
      startedAt: Date.now(),
    })

    expect(iteration.status).toMatchObject({
      type: 'thinking_requested',
      thinking_requested: {
        variables: { movies: [{ id: 'Matrix_1124' }] },
      },
    })
  })

  describe('■next written alongside code that calls tools', () => {
    const answerExit = () => new Exit({ name: 'done', description: 'done', schema: z.object({ answer: z.string() }) })

    const pushToolCall = (iteration: Iteration, output: unknown, input: unknown = {}) =>
      iteration.traces.push({
        type: 'tool_call',
        tool_call_id: 'tcall_1',
        tool_name: 'query',
        input,
        output,
        success: true,
        started_at: Date.now(),
        ended_at: Date.now(),
      })

    const interpret = async ({
      next,
      toolOutputs,
      canDeferExit,
      toolInput,
    }: {
      next: { name: string; props: Record<string, unknown> }
      toolOutputs: unknown[]
      canDeferExit: boolean
      toolInput?: unknown
    }) => {
      const iteration = makeIteration([answerExit(), new Exit({ name: 'listen', description: 'listen' })])
      iteration.code = 'const rows = await query()'
      iteration.next = next
      for (const output of toolOutputs) {
        pushToolCall(iteration, output, toolInput)
      }
      await interpretVMResult({
        iteration,
        result: { success: true, variables: { rows: [1, 2] }, lines_executed: [[1, 1]] },
        controller: new AbortController(),
        startedAt: Date.now(),
        canDeferExit,
      })
      return iteration
    }

    test('holds the exit back when its props were written before a tool returned data', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'rows' } },
        toolOutputs: [[1, 2]],
        canDeferExit: true,
      })
      expect(iteration.status).toEqual({
        type: 'thinking_requested',
        thinking_requested: {
          reason:
            'Code execution completed. The ■next=done exit was NOT applied because its fields were written before this code ran. Verify each field against the tool results below, correct anything wrong or missing, then end your next response with ■next.',
          variables: { rows: [1, 2] },
          heldExit: 'done',
          toolCallsVariable: 'lastResult',
        },
      })
    })

    test('applies the exit when the tools returned nothing', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'saved' } },
        toolOutputs: [undefined],
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ type: 'exit_success', exit_success: { exit_name: 'done' } })
    })

    test('applies the exit when a tool output is only a think signal', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'saved' } },
        toolOutputs: [new ThinkSignal('pause')],
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ type: 'exit_success', exit_success: { exit_name: 'done' } })
    })

    test('applies an exit without props even after a tool returned data', async () => {
      const iteration = await interpret({
        next: { name: 'listen', props: {} },
        toolOutputs: [{ id: 1 }],
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ type: 'exit_success', exit_success: { exit_name: 'listen' } })
    })

    test('holds the exit back when a tool returns a flat record it was not given', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'sunny' } },
        toolOutputs: [{ temperature: 12, condition: 'rain', humidity: 80 }],
        toolInput: { city: 'Paris' },
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ thinking_requested: { heldExit: 'done' } })
    })

    test('applies the exit when a tool only repeats its input with yes/no flags', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'renamed' } },
        toolOutputs: [{ source: './a.jpg', destination: './b.jpg', moved: true }],
        toolInput: { source: './a.jpg', destination: './b.jpg' },
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ type: 'exit_success', exit_success: { exit_name: 'done' } })
    })

    test('applies the exit when a write repeats its input with a byte count', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'written' } },
        toolOutputs: [{ path: 'answer.txt', bytesWritten: 48 }],
        toolInput: { path: 'answer.txt', content: 'x' },
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ type: 'exit_success', exit_success: { exit_name: 'done' } })
    })

    test('applies the exit when the data was read before the last confirmed write', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'written' } },
        toolOutputs: [{ content: 'hello' }, { path: 'answer.txt', bytesWritten: 5 }],
        toolInput: { path: 'answer.txt' },
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ type: 'exit_success', exit_success: { exit_name: 'done' } })
    })

    test('holds the exit back when data was read before a write that returned no rows', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'created' } },
        toolOutputs: [{ rows: [{ id: 1 }] }, { rows: null }],
        toolInput: { sql: 'x' },
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ thinking_requested: { heldExit: 'done' } })
    })

    test('holds the exit back when data was read after the last write', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'written' } },
        toolOutputs: [{ path: 'answer.txt', bytesWritten: 5 }, { content: 'hello' }],
        toolInput: { path: 'answer.txt' },
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ thinking_requested: { heldExit: 'done' } })
    })

    test('holds the exit back when a read repeats its input with a count', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'none' } },
        toolOutputs: [{ id: 'A1', count: 0 }],
        toolInput: { id: 'A1' },
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ thinking_requested: { heldExit: 'done' } })
    })

    test('holds the exit back when the write after a read reports a failure', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'written' } },
        toolOutputs: [{ content: 'hello' }, { path: 'answer.txt', success: false }],
        toolInput: { path: 'answer.txt' },
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ thinking_requested: { heldExit: 'done' } })
    })

    test('holds the exit back when a tool returns only numbers it was not given', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: '3' } },
        toolOutputs: [{ total: 3, pages: 1 }],
        toolInput: { query: 'x' },
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ thinking_requested: { heldExit: 'done' } })
    })

    test('applies the exit when the code made no tool calls', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'rows' } },
        toolOutputs: [],
        canDeferExit: true,
      })
      expect(iteration.status).toMatchObject({ type: 'exit_success', exit_success: { exit_name: 'done' } })
    })

    test('applies the exit on the last iteration', async () => {
      const iteration = await interpret({
        next: { name: 'done', props: { answer: 'rows' } },
        toolOutputs: [[1, 2]],
        canDeferExit: false,
      })
      expect(iteration.status).toMatchObject({
        type: 'exit_success',
        exit_success: { exit_name: 'done', return_value: { answer: 'rows' } },
      })
    })
  })
})
