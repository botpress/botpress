import { Models, SttModels } from '@botpress/cognitive'
import { z } from '@bpinternal/zui'
import { cloneDeep, isPlainObject, omit } from 'lodash-es'
import { ulid } from 'ulid'
import { Chat } from './chat.js'
import { assertValidComponent, Component } from './component.js'
import { LoopExceededError, SnapshotSignal } from './errors.js'
import type { Example } from './example.js'
import { Exit } from './exit.js'
import { getValue, ValueOrGetter } from './getter.js'
import { HookedArray } from './handlers.js'
import type { Diagnostic } from './message-stream/types.js'
import { ObjectInstance } from './objects.js'
import { compactHistory } from './prompts/compact-history.js'
import { DualModePrompt } from './prompts/dual-modes.js'
import { summarizeIterations } from './prompts/execution-history.js'
import { LLMzPrompts, ParsedNext, ParsedSend, Prompt } from './prompts/prompt.js'
import { getSavedResultVariables, getToolCalls, MAX_RESULT_CHARS } from './prompts/result-budget.js'
import { Snapshot } from './snapshots.js'
import { Tool } from './tool.js'
import { Transcript, TranscriptArray } from './transcript.js'
import { stripTruncationTags, wrapContent } from './truncator.js'
import { ObjectMutation, Serializable, Trace } from './types.js'
import { getTokenizer } from './utils.js'

/**
 * Tokenizer-measured size of each part of the prompt, before truncation.
 * Useful to understand what is eating up the context window.
 */
export type ContextTokens = {
  /** Total measured size of the prompt (sum of all the parts below). */
  total: number
  /** Static prompt scaffolding: response format, VM rules, security guidelines, recap. */
  framework: number
  /** The identity / instructions section. */
  instructions: number
  /** tools.d.ts — tools, objects and variable typings. */
  tools: number
  /** The conversation transcript. */
  transcript: number
  /** The ■ protocol reference documenting components and exits. */
  protocol: number
  /** Consumer few-shot demonstrations, separate from the live transcript. */
  examples: number
  /** Messages carried over from previous iterations (assistant responses, execution results, errors). */
  iterations: number
}

/** Token usage of a single iteration's LLM call. */
export type TokenUsage = {
  /** Input tokens consumed, as reported by the LLM provider. Zero until the call completes. */
  input: number
  /** Output tokens produced, as reported by the LLM provider. Zero until the call completes. */
  output: number
  /** Total tokens (input + output). */
  total: number
  /**
   * The effective context window limit of this call, in tokens:
   * `min(options.maxTokens, model's max input tokens)`. Use it to compute the
   * percentage of context used (e.g. `context.total / limit`).
   * Undefined until the LLM call starts.
   */
  limit?: number
  /** Measured context size by part of the prompt (pre-truncation). */
  context: ContextTokens
}

export type IterationParameters = {
  transcript: TranscriptArray
  tools: Tool[]
  objects: ObjectInstance[]
  exits: Exit[]
  instructions?: string
  examples?: Example[]
  components: Component[]
  model: Models | Models[]
  temperature: number
  reasoningEffort?: 'low' | 'medium' | 'high' | 'dynamic' | 'none'
}

export type IterationStatus =
  | IterationStatuses.Pending
  | IterationStatuses.GenerationError
  | IterationStatuses.ExecutionError
  | IterationStatuses.InvalidCodeError
  | IterationStatuses.Thinking
  | IterationStatuses.Callback
  | IterationStatuses.ExitSuccess
  | IterationStatuses.ExitError
  | IterationStatuses.Aborted

export namespace IterationStatuses {
  export type Pending = {
    type: 'pending'
  }

  export type GenerationError = {
    type: 'generation_error'
    generation_error: {
      message: string
    }
  }

  export type InvalidCodeError = {
    type: 'invalid_code_error'
    invalid_code_error: {
      message: string
    }
  }

  export type ExecutionError = {
    type: 'execution_error'
    execution_error: {
      message: string
      stack: string
    }
  }

  export type Thinking = {
    type: 'thinking_requested'
    thinking_requested: {
      reason?: string
      /** The value returned by the executed code (or the context provided by a ThinkSignal). */
      variables: unknown
      metadata?: Record<string, unknown>
      /** A tool paused execution; it did not finish or return normally. */
      interrupted?: boolean
      /** The returned value was too large to show; the next code run reads it from this variable. */
      fullValueVariable?: string
      /** An exit written alongside the code was held back until the model checks it against the results. */
      heldExit?: string
      /** With a held exit: the code run's tool calls, in full, for the next code run to read. */
      toolCallsVariable?: string
    }
  }

  export type Callback = {
    type: 'callback_requested'
    callback_requested: {
      signal: SnapshotSignal
    }
  }

  export type ExitSuccess<T = unknown> = {
    type: 'exit_success'
    exit_success: {
      exit_name: string
      return_value: T
    }
  }

  export type ExitError = {
    type: 'exit_error'
    exit_error: {
      exit: string
      return_value: unknown
      message: string
    }
  }

  export type Aborted = {
    type: 'aborted'
    aborted: {
      reason: string
    }
  }
}

/**
 * Built-in exit for requesting thinking time during agent execution.
 *
 * The ThinkExit allows agents to pause execution and reflect on the current situation,
 * variables, and context before continuing. There are two ways to trigger thinking:
 *
 * 1. **Agent-initiated**: Agent calls `return { action: 'think' }` to pause and reflect
 * 2. **Tool/Hook-initiated**: Tools or hooks throw `ThinkSignal` to force agent reflection
 *
 * This exit is automatically available in all LLMz executions and is commonly used for:
 * - Complex decision making that requires analysis
 * - Debugging and understanding current variable state
 * - Planning multi-step operations
 * - Tool feedback and result processing
 * - Reflecting on previous iterations and results
 *
 * @example
 * ```typescript
 * // Agent retrieves web search results and decides to think about them
 * const results = await searchWeb(query)
 *
 * // Agent decides it needs to think (look at the search results) before responding
 * return { action: 'think', results }
 * ```
 *
 * Sometimes, as the author of the tool, you may want to always force the agent to think about the results.
 * In this case, you can throw a `ThinkSignal` from the tool handler to trigger thinking.
 *
 * @example
 * ```typescript
 * // Tool-initiated thinking using ThinkSignal
 * import { ThinkSignal } from 'llmz'
 *
 * const searchTool = new Tool({
 *   name: 'search',
 *   handler: async ({ query }) => {
 *     const results = await performSearch(query)
 *
 *     if (!results.length) {
 *       // Force agent to think about alternative approaches
 *       throw new ThinkSignal(
 *         'No search results found',
 *         'No results were found. Consider rephrasing the query or using a different approach.'
 *       )
 *     }
 *
 *     // Provide context for agent to process results
 *     throw new ThinkSignal(
 *       'Search completed with results',
 *       `Found ${results.length} results. Process them carefully and provide citations.`
 *     )
 *   }
 * })
 * ```
 * When an iteration ends with ThinkExit, the agent will automatically loop and start a new iteration to continue processing, unless iteration limit is reached.
 *
 * The thinking process helps agents:
 * - Avoid rushing into incorrect solutions
 * - Better understand complex problems and tool results
 * - Maintain variable state across iterations
 * - Process feedback from tools and hooks
 * - Provide more thoughtful and accurate responses
 */
export const ThinkExit = new Exit({
  name: 'think',
  description: 'Think about the current situation and provide a response',
})

/**
 * Built-in exit for waiting for user input in chat mode.
 *
 * The ListenExit is automatically available when chat mode is enabled (when a Chat
 * instance is provided to execute()). When an agent calls `return { action: 'listen' }`,
 * the execution pauses and waits for user input before continuing the conversation.
 *
 * This exit is essential for interactive conversational agents and is used to:
 * - Wait for user responses in chat interfaces
 * - Pause execution until user provides input
 * - Enable back-and-forth conversation flow
 * - Allow users to guide the conversation direction
 *
 * The ListenExit is only available in chat mode - it will not be present in
 * worker mode executions where no chat interface is provided.
 *
 * @example
 * ```typescript
 * // Agent generated code using ListenExit in chat mode
 * yield <Message>What would you like me to help you with today?</Message>
 * yield <Button action="postback" label="Get Weather" value="weather" />
 * yield <Button action="postback" label="Set Reminder" value="reminder" />
 *
 * // Wait for user to respond
 * return { action: 'listen' }
 * ```
 *
 * @example
 * ```typescript
 * // Standard chat interaction pattern
 * const calculation = 2 + 8
 * yield <Message>The result of `2 + 8` is **{calculation}**.</Message>
 * return { action: 'listen' }
 * ```
 *
 * @example
 * ```typescript
 * // CLI chat example with ListenExit handling
 * const chat = new CLIChat()
 *
 * while (chat.iterate()) {
 *   const result = await execute({
 *     instructions: 'Help the user with their questions',
 *     chat,
 *     client,
 *   })
 *
 *   if (result.is(ListenExit)) {
 *     // CLIChat handles prompting user automatically
 *     continue
 *   } else {
 *     console.log('Conversation ended')
 *     break
 *   }
 * }
 * ```
 *
 * The ListenExit enables natural conversation flow where:
 * - Agent sends messages and waits for responses
 * - User provides input to guide the conversation
 * - Conversation continues iteratively until completion
 * - Chat interface manages the input/output cycle
 */
export const ListenExit = new Exit({
  name: 'listen',
  description: 'Stop talking and wait for the user to talk next.',
})

/**
 * Default exit used when no custom exits are provided.
 *
 * The DefaultExit is automatically used in worker mode when no custom exits are defined.
 * It provides a standard way to complete execution with either success or failure outcomes.
 * The exit uses a discriminated union schema to ensure type-safe handling of both success
 * and error cases.
 *
 * This exit is commonly used for:
 * - Simple worker mode executions without custom completion logic
 * - Standardized success/failure reporting
 * - Basic task completion with result or error information
 * - Default fallback when no specific exit behavior is needed
 *
 * @example
 * ```typescript
 * // Agent generated code using DefaultExit for successful completion
 * const data = await fetchUserData(userId)
 * const processedResult = processData(data)
 *
 * return {
 *   action: 'done',
 *   success: true,
 *   result: processedResult
 * }
 * ```
 *
 * @example
 * ```typescript
 * // Agent generated code using DefaultExit for error cases
 * try {
 *   const result = await riskyOperation()
 *   return { action: 'done', success: true, result }
 * } catch (error) {
 *   return {
 *     action: 'done',
 *     success: false,
 *     error: `Operation failed: ${error.message}`
 *   }
 * }
 * ```
 *
 * @example
 * ```typescript
 * import { execute, DefaultExit } from 'llmz'
 *
 * // Handling DefaultExit in execution results
 * const result = await execute({
 *   instructions: 'Process the user data and return results',
 *   // No custom exits provided - DefaultExit will be used
 *   client,
 * })
 *
 * if (result.is(DefaultExit)) {
 *   if (result.output.success) {
 *     console.log('Success:', result.output.result)
 *   } else {
 *     console.error('Error:', result.output.error)
 *   }
 * }
 * ```
 *
 * @example
 * ```typescript
 * // Worker mode execution with automatic DefaultExit
 * const result = await execute({
 *   instructions: 'Calculate fibonacci numbers up to 100',
 *   tools: [mathTools],
 *   client,
 *   // No chat provided = worker mode
 *   // No exits provided = DefaultExit automatically added
 * })
 *
 * // Result will use DefaultExit for completion
 * if (result.isSuccess() && result.is(DefaultExit)) {
 *   const { success, result: data, error } = result.output
 *   // Handle success/failure cases
 * }
 * ```
 *
 * The DefaultExit provides a consistent interface for:
 * - Type-safe success/failure handling
 * - Standardized result reporting across different executions
 * - Automatic fallback behavior when no custom exits are defined
 * - Clear separation between successful results and error conditions
 */
export const DefaultExit = new Exit({
  name: 'done',
  description: 'When the execution is sucessfully completed or when error recovery is not possible',
  schema: z.discriminatedUnion('success', [
    z.object({
      success: z.literal(true),
      result: z.any().describe('The result of the execution'),
    }),
    z.object({
      success: z.literal(false),
      error: z.string().describe('The error message if the execution failed'),
    }),
  ]),
})

export namespace Iteration {
  export type JSON = {
    id: string
    messages: LLMzPrompts.Message[]
    code?: string
    traces: Trace[]
    model: Models | Models[]
    temperature: number
    reasoningEffort?: 'low' | 'medium' | 'high' | 'dynamic' | 'none'
    variables: Record<string, any>
    started_ts: number
    ended_ts?: number
    status: IterationStatus
    mutations: ObjectMutation[]
    llm?: {
      started_at: number
      ended_at: number
      status: 'success' | 'error'
      cached: boolean
      tokens: number
      spend: number
      output: string
      diagnostics?: Diagnostic[]
      model: string
      time_to_first_token?: number
      time_to_last_token?: number
    }
    tokens?: TokenUsage
    transcript: Transcript.Message[]
    tools: Tool.JSON[]
    objects: ObjectInstance.JSON[]
    exits: Exit.JSON[]
    instructions?: string
    duration?: string
    error?: string | null
    isChatEnabled?: boolean
  }
}

export class Iteration implements Serializable<Iteration.JSON> {
  public id: string
  public messages: LLMzPrompts.Message[]
  public code?: string
  /** Messages (`■send` blocks) parsed from the assistant response, in order. */
  public sends?: ParsedSend[]
  /** The `■next` exit parsed from the assistant response, if any. */
  public next?: ParsedNext
  public traces: HookedArray<Trace>
  public variables: Record<string, any>

  /**
   * Token usage of this iteration's LLM call. The `context` breakdown is measured
   * when the prompt is assembled; `input`/`output` are filled in once the LLM call
   * completes, from the provider-reported usage.
   */
  public tokens?: TokenUsage

  /** Provider input tokens per local token on this iteration's request, when the provider reported its own usage */
  public providerTokenRatio?: number

  public started_ts: number
  public ended_ts?: number

  public status: IterationStatus

  private _mutations: Map<string, ObjectMutation>

  /**
   * The messages as built, after any onIterationStart changes, while `messages` becomes what was sent. Sent messages
   * have no truncation tags, so the next iteration builds on these to keep older messages truncatable
   */
  public builtMessages?: LLMzPrompts.Message[]

  public get mutations() {
    return [...this._mutations.values()]
  }

  public trackMutation(mutation: ObjectMutation) {
    this._mutations.set(`${mutation.object ?? 'global'}:${mutation.property}`, mutation)
  }

  private _parameters: IterationParameters

  public get components(): Component[] {
    return this._parameters.components
  }
  public get transcript() {
    return this._parameters.transcript
  }

  public get tools() {
    return this._parameters.tools
  }

  public get objects() {
    return this._parameters.objects
  }

  public get model() {
    return this._parameters.model
  }

  public set model(value: Models | Models[]) {
    this._parameters.model = value
  }

  public get temperature() {
    return this._parameters.temperature
  }

  public get reasoningEffort() {
    return this._parameters.reasoningEffort
  }

  public get exits() {
    const exits = [...this._parameters.exits]

    if (this.isChatEnabled) {
      exits.push(ListenExit)
    }

    return exits
  }

  public get instructions() {
    return this._parameters.instructions
  }

  public llm?: {
    started_at: number
    ended_at: number
    status: 'success' | 'error'
    cached: boolean
    tokens: number
    spend: number
    output: string
    /** Syntax diagnostics from the response parser; raw output remains available above. */
    diagnostics?: Diagnostic[]
    model: string
    /** Milliseconds between the LLM call start and the first streamed token. Only set on streaming clients. */
    time_to_first_token?: number
    /** Milliseconds between the LLM call start and the last streamed token. Only set on streaming clients. */
    time_to_last_token?: number
    usage: {
      inputCost: number
      outputCost: number
      inputTokens: number
      outputTokens: number
    }
  }

  public hasExited(this: this): this is this & { status: IterationStatuses.ExitSuccess } {
    return (<IterationStatus['type'][]>['exit_success']).includes(this.status.type)
  }

  public hasExitedWith<R>(this: this, exit: Exit<R>): this is { status: IterationStatuses.ExitSuccess<R> } & this {
    return this.status.type === 'exit_success' && this.status.exit_success.exit_name === exit.name
  }

  public isSuccessful(this: this): this is this & {
    status: IterationStatuses.ExitSuccess | IterationStatuses.Callback | IterationStatuses.Thinking
  } {
    return (<IterationStatus['type'][]>['callback_requested', 'exit_success', 'thinking_requested']).includes(
      this.status.type
    )
  }

  public isFailed(this: this): this is this & {
    status:
      | IterationStatuses.GenerationError
      | IterationStatuses.ExecutionError
      | IterationStatuses.InvalidCodeError
      | IterationStatuses.ExitError
      | IterationStatuses.Aborted
  } {
    return (<IterationStatus['type'][]>[
      'generation_error',
      'invalid_code_error',
      'execution_error',
      'exit_error',
      'aborted',
    ]).includes(this.status.type)
  }

  public get duration() {
    const ms = (this.ended_ts ?? Date.now()) - this.started_ts
    const trailing = this.ended_ts ? '' : ' (still running)'
    return ms.toLocaleString('en-US', { style: 'unit', unit: 'millisecond' }) + trailing
  }

  public get error() {
    if (this.status.type === 'generation_error') {
      return `CodeGenerationError: ${this.status.generation_error.message}`
    }

    if (this.status.type === 'invalid_code_error') {
      return `InvalidCodeError: ${this.status.invalid_code_error.message}`
    }

    if (this.status.type === 'execution_error') {
      return `CodeExecutionError: ${this.status.execution_error.message}`
    }

    if (this.status.type === 'exit_error') {
      return `ExitError: ${this.status.exit_error.message}`
    }

    if (this.status.type === 'aborted') {
      return `Aborted: ${this.status.aborted.reason}`
    }

    return null
  }

  public get isChatEnabled() {
    return this._parameters.components.length > 0
  }

  public constructor(props: {
    id: string
    parameters: IterationParameters
    messages: LLMzPrompts.Message[]
    variables: Record<string, any>
  }) {
    this.id = props.id
    this.status = { type: 'pending' }
    this.traces = new HookedArray<Trace>()
    this._mutations = new Map()
    this.messages = props.messages
    this.variables = props.variables
    this._parameters = props.parameters
    this.started_ts = Date.now()
  }

  public end(status: IterationStatus) {
    if (this.status.type !== 'pending') {
      throw new Error(`Iteration ${this.id} has already ended with status ${this.status.type}`)
    }

    this.ended_ts = Date.now()
    this.status = status
  }

  public toJSON() {
    return {
      id: this.id,
      messages: [...this.messages],
      code: this.code,
      model: this.model,
      temperature: this.temperature,
      reasoningEffort: this.reasoningEffort,
      traces: [...this.traces],
      variables: this.variables,
      started_ts: this.started_ts,
      ended_ts: this.ended_ts,
      status: this.status,
      mutations: [...this._mutations.values()],
      llm: this.llm,
      tokens: this.tokens,
      transcript: [...this._parameters.transcript],
      tools: this._parameters.tools.map((tool) => tool.toJSON()),
      objects: this._parameters.objects.map((obj) => obj.toJSON()),
      exits: this._parameters.exits.map((exit) => exit.toJSON()),
      instructions: this._parameters.instructions,
      duration: this.duration,
      error: this.error,
      isChatEnabled: this.isChatEnabled,
    } satisfies Iteration.JSON
  }
}

export namespace Context {
  export type JSON = {
    id: string
    iterations: Iteration.JSON[]
    iteration: number
    timeout: number
    loop: number
    metadata: Record<string, any>
    snapshot?: Snapshot.JSON
  }
}

const normalizeForRepeat = (text: string): string =>
  text
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '_')
    .replace(/\b[\w$]*[._][\w$.]*\b/g, '_')
    .replace(/\d+/g, '0')
    .replace(/\s+/g, ' ')
    .trim()

const ERROR_WINDOW = 8

const LITERAL_OR_WHITESPACE = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\s+/g

const normalizeCodeWhitespace = (code: string): string =>
  code.replace(LITERAL_OR_WHITESPACE, (_match, literal: string | undefined) => literal ?? ' ').trim()

const withoutLeadingComments = (code: string): string => {
  const lines = code.split('\n')
  const first = lines.findIndex((line) => line.trim() !== '' && !line.trimStart().startsWith('//'))
  return first === -1 ? '' : lines.slice(first).join('\n')
}

const countRecent = (iterations: readonly Iteration[], key: (iteration: Iteration) => string | undefined): number => {
  const last = iterations.at(-1)
  const target = last ? key(last) : undefined
  if (target === undefined) {
    return 0
  }
  return iterations.slice(-ERROR_WINDOW).filter((iteration) => key(iteration) === target).length
}

const countRepeats = (iterations: readonly Iteration[], key: (iteration: Iteration) => string | undefined): number => {
  const last = iterations.at(-1)
  const target = last ? key(last) : undefined
  if (target === undefined) {
    return 0
  }
  let count = 0
  for (let index = iterations.length - 1; index >= 0; index--) {
    if (key(iterations[index]!) !== target) {
      break
    }
    count++
  }
  return count
}

export class Context implements Serializable<Context.JSON> {
  public id: string

  public chat?: Chat
  public instructions?: ValueOrGetter<string, Context>
  public examples?: ValueOrGetter<Example[], Context>
  public objects?: ValueOrGetter<ObjectInstance[], Context>
  public tools?: ValueOrGetter<Tool[], Context>
  public exits?: ValueOrGetter<Exit[], Context>
  public model?: ValueOrGetter<Models | Models[], Context>
  public temperature: ValueOrGetter<number, Context>
  public reasoningEffort?: ValueOrGetter<'low' | 'medium' | 'high' | 'dynamic' | 'none', Context>

  public version: Prompt = DualModePrompt
  public timeout: number = 60_000 // Default timeout of 60 seconds
  public loop: number
  /**
   * Optional cap on the model's context window. The effective limit is
   * `min(maxTokens, model's max input tokens)`.
   */
  public maxTokens?: number
  /** Largest code result shown to the model, in characters; a larger one is previewed and kept in `lastResult`. */
  public maxResultChars: number = MAX_RESULT_CHARS
  /**
   * Maximum time to wait for the first streamed token, in milliseconds,
   * before the cognitive service falls back to the next model/provider.
   */
  public maxTimeToFirstToken?: number
  /**
   * Allow Cognitive to restart a failed stream on another model. Previews remain
   * live and are retracted with a restart delta before replacement output.
   * Completed sends and code always wait for a valid response and successful
   * transport. Streaming-only; defaults to false.
   */
  public midStreamFallback?: boolean
  /**
   * STT model used by the cognitive service to transcribe audio attachments
   * when the target LLM does not support audio natively. Defaults to 'fast'.
   */
  public transcriptionModel?: SttModels
  public metadata: Record<string, any>

  public snapshot?: Snapshot

  // Keep the latest message without its per-request state so old budgets never enter history.
  private _lastMessageWithoutExecutionState?: LLMzPrompts.Message
  // Between the first and last iterations the state is its own last message, so earlier messages are never edited
  // and providers can keep caching the prompt. It is also dropped from history
  private _executionStateMessage?: LLMzPrompts.Message

  public iteration: number = 0
  public iterations: Iteration[]

  public async nextIteration(): Promise<Iteration> {
    if (this.iterations.length >= this.loop) {
      throw new LoopExceededError()
    }

    if (this.snapshot && this.snapshot.status.type === 'pending') {
      throw new Error(
        `Cannot resume execution from a snapshot that is still pending: ${this.snapshot.id}. Please resolve() or reject() it first.`
      )
    }

    const parameters = await this._refreshIterationParameters()
    const { messages, parts } = await this._getIterationMessages(parameters)
    const contextTokens = this._measureContextTokens(messages, parts)

    const iteration = new Iteration({
      id: `${this.id}_${this.iterations.length + 1}`,
      variables: this._getIterationVariables(),
      parameters,
      messages,
    })

    iteration.tokens = { input: 0, output: 0, total: 0, context: contextTokens }

    this.iterations.push(iteration)
    this.iteration = this.iterations.length
    this.snapshot = undefined

    return iteration
  }

  private _getIterationVariables(): Record<string, any> {
    const lastIteration = this.iterations.at(-1)
    const variables: Record<string, any> = {}

    if (lastIteration?.status.type === 'thinking_requested') {
      const lastThinkingVariables = lastIteration.status.thinking_requested.variables
      if (isPlainObject(lastThinkingVariables)) {
        Object.assign(variables, cloneDeep(lastThinkingVariables))
      }
    }

    if (isPlainObject(lastIteration?.variables)) {
      Object.assign(variables, cloneDeep(lastIteration?.variables ?? {}))
    }

    if (this.snapshot?.status.type === 'resolved') {
      for (const v of this.snapshot.variables) {
        if (!v.truncated && v.value !== undefined) {
          variables[v.name] = v.value
        }
      }
    }

    return variables
  }

  /**
   * Measures the token size of each part of the prompt (pre-truncation).
   * The named parts come from the system prompt; everything else in the system
   * message is `framework`. Non-system messages count towards `iterations`,
   * except the very first user message of a fresh execution (task recap),
   * which is prompt scaffolding.
   */
  private _measureContextTokens(messages: LLMzPrompts.Message[], parts: LLMzPrompts.SystemPromptParts): ContextTokens {
    const tokenizer = getTokenizer()

    const countText = (text: string | undefined) => (text?.length ? tokenizer.count(stripTruncationTags(text)) : 0)
    const countMessage = (message: LLMzPrompts.Message): number => {
      if (typeof message.content === 'string') {
        return countText(message.content)
      }
      if (Array.isArray(message.content)) {
        // Images and other non-text parts are not counted
        return message.content.reduce((acc, part) => acc + (part.type === 'text' ? countText(part.text) : 0), 0)
      }
      return 0
    }

    const instructions = countText(parts.instructions)
    const tools = countText(parts.tools)
    const transcript = countText(parts.transcript)
    const protocol = countText(parts.protocol)
    const examples = countText(parts.examples)

    const systemTokens = messages.filter((x) => x.role === 'system').reduce((acc, x) => acc + countMessage(x), 0)
    const otherTokens = messages.filter((x) => x.role !== 'system').reduce((acc, x) => acc + countMessage(x), 0)

    const isFirstIteration = this.iterations.length === 0 && !this.snapshot
    const framework = Math.max(0, systemTokens - (instructions + tools + transcript + protocol + examples))
    const iterations = isFirstIteration ? 0 : otherTokens

    return {
      total:
        framework +
        instructions +
        tools +
        transcript +
        protocol +
        examples +
        iterations +
        (isFirstIteration ? otherTokens : 0),
      framework: framework + (isFirstIteration ? otherTokens : 0),
      instructions,
      tools,
      transcript,
      protocol,
      examples,
      iterations,
    }
  }

  private async _getIterationMessages(
    parameters: IterationParameters
  ): Promise<{ messages: LLMzPrompts.Message[]; parts: LLMzPrompts.SystemPromptParts }> {
    const lastIteration = this.iterations.at(-1)

    const promptProps: LLMzPrompts.InitialStateProps = {
      iteration: {
        current: this.iterations.length + 1,
        limit: this.loop,
        resumed: !!this.snapshot,
        ...summarizeIterations(this.iterations, parameters.components.length > 0),
      },
      globalTools: parameters.tools,
      objects: parameters.objects,
      instructions: parameters.instructions,
      examples: parameters.examples,
      transcript: parameters.transcript,
      // ListenExit is protocol-level in chat mode: it must be documented alongside user-defined exits
      exits: parameters.components.length ? [...parameters.exits, ListenExit] : parameters.exits,
      components: parameters.components,
    }

    const { message: systemMessage, parts } = await this.version.getSystemMessage(promptProps)
    const previousLastMessage = this._lastMessageWithoutExecutionState
    const previousStateMessage = this._executionStateMessage
    // On the first and last iterations the state stays in the latest message, where it reads as part of the task
    const current = this.iterations.length + 1
    const stateInLatestMessage = current === 1 || current >= this.loop
    const withParts = (messages: LLMzPrompts.Message[]) => {
      const last = messages.at(-1)!
      const state = this.version.getExecutionState?.(promptProps) ?? ''
      this._lastMessageWithoutExecutionState = stateInLatestMessage ? last : undefined
      this._executionStateMessage = state && !stateInLatestMessage ? { role: 'user', content: state.trim() } : undefined

      if (this._executionStateMessage) {
        messages.push(this._executionStateMessage)
      } else if (state) {
        messages[messages.length - 1] = Array.isArray(last.content)
          ? { ...last, content: [...last.content, { type: 'text', text: state.trim() }] }
          : { ...last, content: (last.content ?? '') + state }
      }

      return { messages, parts }
    }

    if (this.snapshot?.status.type === 'resolved') {
      return withParts([
        systemMessage,
        this.version.getSnapshotResolvedMessage({
          snapshot: this.snapshot,
        }),
      ])
    }

    if (this.snapshot?.status.type === 'rejected') {
      return withParts([
        systemMessage,
        this.version.getSnapshotRejectedMessage({
          snapshot: this.snapshot,
        }),
      ])
    }

    // TODO: with many iterations (e.g. loop = 100) the history still grows, even truncated
    // summarize the messages / situation and variables as we go, e.g. once 75% of max tokens is reached

    if (!lastIteration) {
      return withParts([systemMessage, await this.version.getInitialUserMessage(promptProps)])
    }

    // Matched by content, since an onIterationStart hook may have replaced the messages with copies
    const appendOnly = parameters.components.length === 0
    const isPreviousState = (message: LLMzPrompts.Message) =>
      !!previousStateMessage &&
      message.role === previousStateMessage.role &&
      message.content === previousStateMessage.content
    const history = (lastIteration.builtMessages ?? lastIteration.messages)
      .filter((message) => appendOnly || !isPreviousState(message))
      .map((message) =>
        appendOnly && isPreviousState(message) && typeof message.content === 'string'
          ? { ...message, content: wrapContent(stripTruncationTags(message.content), { preserve: 'top', flex: 4 }) }
          : message
      )
    if (previousLastMessage && !appendOnly) {
      history[history.length - 1] = previousLastMessage
    }

    const kept = history.filter((x) => x.role !== 'system')
    const lastIterationMessages = [systemMessage, ...(appendOnly ? compactHistory(kept) : kept)]

    if (lastIteration?.status.type === 'thinking_requested') {
      return withParts([
        ...lastIterationMessages,
        {
          role: 'assistant',
          content: wrapContent(lastIteration.llm?.output ?? '', { preserve: 'top', flex: 4, minTokens: 25 }),
        },
        await this.version.getThinkingMessage({
          isChatEnabled: parameters.components.length > 0,
          brief:
            this.iterations
              .slice(0, -1)
              .filter(
                (iteration) =>
                  iteration.status.type === 'thinking_requested' && !iteration.status.thinking_requested.interrupted
              ).length >= 2,
          reason: lastIteration.status.thinking_requested.reason,
          variables: lastIteration.status.thinking_requested.variables,
          interrupted: lastIteration.status.thinking_requested.interrupted,
          discardedMessages: lastIteration.llm?.diagnostics?.some((diagnostic) => diagnostic.code === 'send-after-run'),
          fullValueVariable: lastIteration.status.thinking_requested.fullValueVariable,
          maxResultChars: this.maxResultChars,
          toolCalls: lastIteration.status.thinking_requested.heldExit ? getToolCalls(lastIteration) : undefined,
          toolCallsVariable: lastIteration.status.thinking_requested.toolCallsVariable,
          repeatCount: countRepeats(this.iterations, (iteration) =>
            iteration.status.type === 'thinking_requested' &&
            !iteration.status.thinking_requested.interrupted &&
            iteration.code
              ? normalizeCodeWhitespace(withoutLeadingComments(iteration.code))
              : undefined
          ),
        }),
      ])
    }

    if (lastIteration?.status.type === 'exit_error') {
      return withParts([
        ...lastIterationMessages,
        {
          role: 'assistant',
          content: wrapContent(lastIteration.llm?.output ?? '', { preserve: 'top', flex: 4, minTokens: 25 }),
        },
        await this.version.getInvalidCodeMessage({
          isChatEnabled: parameters.components.length > 0,
          code: lastIteration.next
            ? `■next=${lastIteration.next.name} ${JSON.stringify(lastIteration.next.props)}`
            : (lastIteration.code ?? '// No code generated'),
          message: `Invalid ■next block (${lastIteration.status.exit_error.exit}): ${lastIteration.status.exit_error.message}`,
          variables: omit(lastIteration.variables, getSavedResultVariables(this.iterations)),
          toolCalls: getToolCalls(lastIteration),
        }),
      ])
    }

    if (lastIteration?.status.type === 'invalid_code_error') {
      return withParts([
        ...lastIterationMessages,
        {
          role: 'assistant',
          content: wrapContent(lastIteration.llm?.output ?? '', { preserve: 'top', flex: 4, minTokens: 25 }),
        },
        await this.version.getInvalidCodeMessage({
          isChatEnabled: parameters.components.length > 0,
          code: lastIteration.code ?? '// No code generated',
          message: lastIteration.status.invalid_code_error.message,
        }),
      ])
    }

    if (lastIteration?.status.type === 'execution_error') {
      return withParts([
        ...lastIterationMessages,
        {
          role: 'assistant',
          content: wrapContent(lastIteration.llm?.output ?? '', { preserve: 'top', flex: 4, minTokens: 25 }),
        },
        await this.version.getCodeExecutionErrorMessage({
          isChatEnabled: parameters.components.length > 0,
          variables: omit(lastIteration.variables, getSavedResultVariables(this.iterations)),
          toolCalls: getToolCalls(lastIteration),
          message: lastIteration.status.execution_error.message,
          stacktrace: lastIteration.status.execution_error.stack,
          repeatCount: countRecent(this.iterations, (iteration) =>
            iteration.status.type === 'execution_error'
              ? normalizeForRepeat(iteration.status.execution_error.message)
              : undefined
          ),
        }),
      ])
    }

    throw new Error(
      `Unexpected iteration status: ${lastIteration?.status.type}. This is likely a bug, please report it.`
    )
  }

  private async _refreshIterationParameters(): Promise<IterationParameters> {
    const instructions = await getValue(this.instructions, this)
    const examples = await getValue(this.examples, this)
    const transcript = new TranscriptArray(await getValue(this.chat?.transcript ?? [], this))
    const tools = Tool.withUniqueNames((await getValue(this.tools, this)) ?? [])
    const objects = (await getValue(this.objects, this)) ?? []
    const exits = (await getValue(this.exits, this)) ?? []
    const components = await getValue(this.chat?.components ?? [], this)
    const model = (await getValue(this.model, this)) ?? 'best'
    const temperature = await getValue(this.temperature, this)
    const reasoningEffort = await getValue(this.reasoningEffort, this)

    if (objects && objects.length > 100) {
      throw new Error('Too many objects. Expected at most 100 objects.')
    }

    if (tools && tools.length > 100) {
      throw new Error('Too many tools. Expected at most 100 tools.')
    }

    for (const component of components) {
      assertValidComponent(component.definition)
    }

    const ReservedToolNames = [
      'think',
      'listen',
      'return',
      'exit',
      'action',
      'function',
      'callback',
      'code',
      'execute',
      'jsx',
      'object',
      'string',
      'number',
      'boolean',
      'array',
    ]

    for (const tool of tools) {
      for (let name of [...tool.aliases, tool.name]) {
        name = name.toLowerCase()

        if (ReservedToolNames.includes(name)) {
          throw new Error(`Tool name "${name}" (${tool.name}) is reserved. Please choose a different name.`)
        }

        if (
          components.find(
            (x) =>
              x.definition.name.toLowerCase() === name ||
              x.definition.aliases?.map((x) => x.toLowerCase()).includes(name)
          )
        ) {
          throw new Error(
            `Tool name "${name}" (${tool.name}) is already used by a component. Please choose a different name.`
          )
        }

        if (
          exits.find((x) => x.name.toLowerCase() === name) ||
          exits.find((x) => x.aliases?.map((x) => x.toLowerCase()).includes(name))
        ) {
          throw new Error(
            `Tool name "${name}" (${tool.name}) is already used by an exit. Please choose a different name.`
          )
        }
      }
    }

    if (exits && exits.length > 100) {
      throw new Error('Too many exits. Expected at most 100 exits.')
    }

    if (components && components.length > 100) {
      throw new Error('Too many components. Expected at most 100 components.')
    }

    if (instructions && instructions.length > 1_000_000) {
      throw new Error('Instructions are too long. Expected at most 1,000,000 characters.')
    }

    if (transcript && transcript.length > 250) {
      throw new Error('Too many transcript messages. Expected at most 250 messages.')
    }

    if (!components.length && !exits.length) {
      exits.push(DefaultExit)
    }

    if (typeof temperature !== 'number' || isNaN(temperature) || temperature < 0 || temperature > 2) {
      throw new Error('Invalid temperature. Expected a number between 0 and 2.')
    }

    const isValidModel = (m: unknown): m is string =>
      typeof m === 'string' && (m === 'best' || m === 'fast' || m === 'auto' || m.includes(':'))

    if (Array.isArray(model)) {
      if (model.length === 0 || !model.every(isValidModel)) {
        throw new Error(
          "Invalid model. Expected a non-empty array of model strings ('best'/'fast'/'auto' or 'provider:model')."
        )
      }
    } else if (!isValidModel(model)) {
      throw new Error("Invalid model. Expected 'best'/'fast'/'auto' or 'provider:model'.")
    }

    return {
      transcript,
      tools,
      objects,
      exits,
      instructions,
      examples,
      components,
      model,
      temperature,
      reasoningEffort,
    }
  }

  public constructor(props: {
    chat?: Chat
    instructions?: ValueOrGetter<string, Context>
    examples?: ValueOrGetter<Example[], Context>
    objects?: ValueOrGetter<ObjectInstance[], Context>
    tools?: ValueOrGetter<Tool[], Context>
    exits?: ValueOrGetter<Exit[], Context>
    loop?: number
    temperature?: ValueOrGetter<number, Context>
    reasoningEffort?: ValueOrGetter<'low' | 'medium' | 'high' | 'dynamic' | 'none', Context>
    model?: ValueOrGetter<Models | Models[], Context>
    metadata?: Record<string, any>
    snapshot?: Snapshot
    timeout?: number
    maxTokens?: number
    maxResultChars?: number
    maxTimeToFirstToken?: number
    midStreamFallback?: boolean
    transcriptionModel?: SttModels
  }) {
    this.id = `llmz_${ulid()}`
    this.instructions = props.instructions
    this.examples = props.examples
    this.objects = props.objects
    this.tools = props.tools
    this.exits = props.exits
    this.chat = props.chat

    this.timeout = Math.min(999_999_999, Math.max(0, props.timeout ?? 60_000)) // Default timeout of 60 seconds
    this.loop = props.loop ?? 3
    this.temperature = props.temperature ?? 0.7
    this.reasoningEffort = props.reasoningEffort
    this.model = props.model ?? 'best'
    this.iterations = []
    this.metadata = props.metadata ?? {}
    this.snapshot = props.snapshot
    this.maxTokens = props.maxTokens
    this.maxResultChars = props.maxResultChars ?? MAX_RESULT_CHARS
    this.maxTimeToFirstToken = props.maxTimeToFirstToken
    this.midStreamFallback = props.midStreamFallback
    this.transcriptionModel = props.transcriptionModel

    if (this.loop < 1 || this.loop > 100) {
      throw new Error('Invalid loop. Expected a number between 1 and 100.')
    }

    if (this.maxTokens !== undefined && (!Number.isFinite(this.maxTokens) || this.maxTokens < 1)) {
      throw new Error('Invalid maxTokens. Expected a positive number.')
    }

    if (!Number.isFinite(this.maxResultChars) || this.maxResultChars < 1) {
      throw new Error('Invalid maxResultChars. Expected a positive number.')
    }

    if (
      this.maxTimeToFirstToken !== undefined &&
      (!Number.isFinite(this.maxTimeToFirstToken) || this.maxTimeToFirstToken < 1)
    ) {
      throw new Error('Invalid maxTimeToFirstToken. Expected a positive number of milliseconds.')
    }

    if (this.midStreamFallback !== undefined && typeof this.midStreamFallback !== 'boolean') {
      throw new Error('Invalid midStreamFallback. Expected a boolean.')
    }
  }

  public toJSON() {
    return {
      id: this.id,
      iterations: this.iterations.map((iteration) => iteration.toJSON()),
      iteration: this.iteration,
      timeout: this.timeout,
      loop: this.loop,
      metadata: this.metadata,
      snapshot: this.snapshot?.toJSON(),
    } satisfies Context.JSON
  }
}
