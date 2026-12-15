import type { CognitiveMetadata, CognitiveStreamChunk, Model } from '@botpress/cognitive'
import { clamp } from 'lodash-es'

import { createJoinedAbortController } from '../abort-signal.js'
import type { MessageDelta, MessageMetadata } from '../chat.js'
import { Context, Iteration } from '../context.js'
import { CognitiveError } from '../errors.js'
import { ResponseParser } from '../message-stream/response-parser.js'
import type { MessageStreamEvent, ParsedItem } from '../message-stream/types.js'
import { toParsedAssistantResponse } from '../prompts/common.js'
import type { LLMzPrompts, ParsedAssistantResponse, ParsedSend } from '../prompts/prompt.js'
import { truncateWrappedContent } from '../truncator.js'
import { getErrorMessage, getTokenizer } from '../utils.js'
import { RuntimeCognitive } from './types.js'

const RESPONSE_LENGTH_BUFFER = {
  MIN_TOKENS: 1_000,
  MAX_TOKENS: 16_000,
  PERCENTAGE: 0.1,
} as const

/** Maximum time to wait between two stream chunks before considering the stream stalled. */
const STREAM_INACTIVITY_TIMEOUT = 180_000

/**
 * How long to keep reading after ■end for the provider's final chunk. Models
 * that ignore the stop sequence can otherwise stream junk until the caller's deadline.
 */
const STREAM_END_GRACE_PERIOD = 1_000

/** A syntactically valid prefix must not execute when generation did not finish successfully. */
const assertSuccessfulGeneration = (metadata: CognitiveMetadata) => {
  // Cognitive's stream error envelope ends normally with provider "unknown".
  // Transport EOF plus metadata alone therefore does not prove success.
  if (metadata.provider === 'unknown') {
    throw new CognitiveError('LLM generation failed: received error metadata with unknown provider')
  }
  if (
    metadata.stopReason === 'max_tokens' ||
    metadata.stopReason === 'content_filter' ||
    metadata.stopReason === 'other'
  ) {
    throw new CognitiveError(`LLM generation did not complete: stopReason=${metadata.stopReason}`)
  }
}

const EMPTY_REPLY_RETRIES = 2

const EMPTY_REPLY_NUDGE =
  'Your last reply was empty, so nothing ran. Reply now with ■ blocks. Do not copy long passages of text from earlier results into your reply: work with the values your code stored in variables.'

const withEmptyReplyNudge = (messages: LLMzPrompts.Message[]): LLMzPrompts.Message[] => {
  const last = messages.at(-1)
  if (last?.role === 'user' && typeof last.content === 'string') {
    return [...messages.slice(0, -1), { ...last, content: `${last.content}\n\n${EMPTY_REPLY_NUDGE}` }]
  }
  return [...messages, { role: 'user', content: EMPTY_REPLY_NUDGE }]
}

const withEarlierAttempts = (last: CognitiveMetadata, earlier: CognitiveMetadata[]): CognitiveMetadata => {
  const all = [...earlier, last]
  const sum = (pick: (metadata: CognitiveMetadata) => number) =>
    all.reduce((total, metadata) => total + pick(metadata), 0)
  return {
    ...last,
    cost: sum((metadata) => metadata.cost ?? metadata.usage.inputCost + metadata.usage.outputCost),
    usage: {
      ...last.usage,
      inputTokens: sum((metadata) => metadata.usage.inputTokens),
      outputTokens: sum((metadata) => metadata.usage.outputTokens),
      inputCost: sum((metadata) => metadata.usage.inputCost),
      outputCost: sum((metadata) => metadata.usage.outputCost),
    },
  }
}

/**
 * Cognitive sends usage only in the final chunk, which is never read when the
 * stream is closed early. Estimate it from the messages sent and the output.
 */
const estimateMetadata = (model: Model, messages: LLMzPrompts.Message[], output: string): CognitiveMetadata => {
  const tokenizer = getTokenizer()
  const countMessage = (message: LLMzPrompts.Message): number => {
    if (typeof message.content === 'string') {
      return tokenizer.count(message.content)
    }
    // Images and other non-text parts are not counted
    const texts = (message.content ?? []).map((part) => (part.type === 'text' ? (part.text ?? '') : ''))
    return texts.reduce((sum, text) => sum + tokenizer.count(text), 0)
  }
  const inputTokens = messages.reduce((total, message) => total + countMessage(message), 0)
  const outputTokens = tokenizer.count(output)
  const inputCost = (inputTokens * model.input.costPer1MTokens) / 1_000_000
  const outputCost = (outputTokens * model.output.costPer1MTokens) / 1_000_000
  const [provider, ...name] = model.id.split(':')
  return {
    provider: provider!,
    model: name.join(':'),
    usage: { inputTokens, inputCost, outputTokens, outputCost },
    cost: inputCost + outputCost,
    stopReason: 'stop',
  }
}

/** Ratios up to this are treated as the same count; above it, it is the margin on top of the measured ratio */
const PROVIDER_TOKEN_RATIO_MARGIN = 1.05

/** Provider tokens per local token on a text-only request (Claude counts ~1.5x more), or undefined for other requests */
const measureProviderTokenRatio = (messages: LLMzPrompts.Message[], inputTokens: number): number | undefined => {
  const contents = messages.map((message) => message.content)
  if (inputTokens <= 0 || !contents.every((content): content is string => typeof content === 'string')) {
    return undefined
  }
  const tokenizer = getTokenizer()
  const localTokens = contents.reduce((sum, content) => sum + tokenizer.count(content), 0)
  return localTokens > 0 ? inputTokens / localTokens : undefined
}

/** The highest ratio measured on earlier requests for the same model, so a fallback chain gets its strictest one */
const getProviderTokenRatio = (iteration: Iteration, iterations: Iteration[]): number => {
  const model = JSON.stringify(iteration.model)
  const ratios = iterations
    .filter((other) => other !== iteration && JSON.stringify(other.model) === model)
    .map((other) => other.providerTokenRatio ?? 1)
  const ratio = Math.max(1, ...ratios)
  // Providers that count like the local tokenizer (OpenAI) keep their whole window
  return ratio > PROVIDER_TOKEN_RATIO_MARGIN ? ratio * PROVIDER_TOKEN_RATIO_MARGIN : 1
}

const getModelOutputLimit = (inputLength: number) =>
  clamp(
    RESPONSE_LENGTH_BUFFER.PERCENTAGE * inputLength,
    RESPONSE_LENGTH_BUFFER.MIN_TOKENS,
    RESPONSE_LENGTH_BUFFER.MAX_TOKENS
  )

type GenerateCodeProps = {
  iteration: Iteration
  ctx: Context
  cognitive: RuntimeCognitive
  controller: AbortController
  metadata?: Record<string, string>
  /**
   * Called for each send after a complete, valid response and successful transport.
   */
  onSend?: (send: ParsedSend, metadata: MessageMetadata) => Promise<void>
  /**
   * Called for each `■send` body chunk as it is parsed from the stream
   * (streaming clients only), or with a restart delta before replacement output.
   * Text errors are best-effort; restart errors terminate generation.
   */
  onSendDelta?: (delta: MessageDelta) => Promise<void> | void
  /**
   * Called as soon as the model opens a `■run` block, while the code is still
   * being generated (streaming clients only). Used to pre-warm the VM.
   */
  onRunStart?: () => void
}

export const generateCode = async ({
  iteration,
  ctx,
  cognitive,
  controller,
  metadata,
  onSend,
  onSendDelta,
  onRunStart,
}: GenerateCodeProps) => {
  const startedAt = Date.now()
  const traces = iteration.traces

  controller.signal.throwIfAborted()
  const modelRefs = Array.isArray(iteration.model) ? iteration.model : [iteration.model]
  const models = await Promise.all(
    modelRefs.map((modelRef) =>
      cognitive.getModelDetails(modelRef).catch((thrown: unknown) => {
        throw new CognitiveError(`Failed to fetch model details for model "${modelRef}": ${getErrorMessage(thrown)}`)
      })
    )
  )
  controller.signal.throwIfAborted()
  const model = models[0]!
  const modelLimit = Math.min(...models.map((model) => model.input.maxTokens), ctx.maxTokens ?? Infinity)
  // Leave room for input even on small windows; never increase a provider's limit.
  const responseLengthBuffer = Math.min(getModelOutputLimit(modelLimit), Math.floor(modelLimit / 2))

  if (iteration.tokens) {
    iteration.tokens.limit = modelLimit
  }

  const providerTokenRatio = getProviderTokenRatio(iteration, ctx.iterations)

  let messages: typeof iteration.messages
  try {
    messages = truncateWrappedContent({
      messages: iteration.messages,
      tokenLimit: Math.floor(modelLimit / providerTokenRatio) - responseLengthBuffer,
      throwOnFailure: true,
    }).filter((x) => typeof x.content !== 'string' || x.content.trim().length > 0)
  } catch (thrown: unknown) {
    // A prompt that doesn't fit the context window is a terminal configuration
    // error: the failure happens before any LLM call and the prompt only grows
    // across iterations, so retrying can never succeed. CognitiveError stops
    // the execution loop instead of burning iterations until the loop limit.
    const cap = ctx.maxTokens
      ? ` (context window capped at ${modelLimit} tokens by options.maxTokens — consider raising or removing it)`
      : ` (model context window: ${modelLimit} tokens)`
    throw new CognitiveError(`The prompt does not fit in the context window${cap}: ${getErrorMessage(thrown)}`)
  }
  iteration.builtMessages = iteration.messages
  iteration.messages = messages

  traces.push({
    type: 'llm_call_started',
    started_at: startedAt,
    ended_at: startedAt,
    model: model.id,
  })

  // Only set when the prompt carries audio (voice messages): tells cognitive
  // which STT model to transcribe with when the LLM lacks native audio support
  const hasAudioParts = messages.some(
    (message) => Array.isArray(message.content) && message.content.some((part) => part.type === 'audio')
  )

  const input: Parameters<RuntimeCognitive['generateText']>[0] = {
    model: iteration.model,
    temperature: iteration.temperature,
    responseFormat: 'text',
    reasoningEffort: iteration.reasoningEffort,
    messages,
    stopSequences: ctx.version.getStopTokens(),
    meta: metadata ? { metadata } : undefined,
    options: hasAudioParts ? { transcriptionModel: ctx.transcriptionModel ?? 'fast' } : undefined,
  }

  let responseMetadata: CognitiveMetadata | undefined
  let finalInputTokens: number | undefined
  let usageEstimated = false
  let raw: string
  let assistantResponse: ParsedAssistantResponse

  /** Milliseconds between the stream request and the first/last streamed tokens. */
  let timeToFirstToken: number | undefined
  let timeToLastToken: number | undefined

  const midStreamFallback = ctx.midStreamFallback === true
  let attempt = 1
  const messageMetadata = (itemId: string): MessageMetadata => ({
    iterationId: iteration.id,
    id: midStreamFallback ? `${iteration.id}:${attempt}:${itemId}` : `${iteration.id}:${itemId}`,
  })
  // Previews are always live, including reset-only deltas. Await the callback
  // so consumers observe the reset before replacement text, even when async.
  const preview = async (delta: MessageDelta) => {
    try {
      await onSendDelta?.(delta)
    } catch (err: unknown) {
      // Retraction is required for safe replacement delivery. Treat its failure
      // as terminal so the execution loop cannot start another generation.
      if (delta.restart) {
        throw new CognitiveError(`LLM stream restart handler failed: ${getErrorMessage(err)}`)
      }
      // Ordinary text previews remain best-effort.
      void err
    }
  }
  const liveItems = new Map<string, ParsedItem>()
  const liveContent = new Map<string, string>()
  let codeGenerationTraced = false
  let runCompleted = false

  let completions: Array<() => void | Promise<void>> = []
  const dispatchSends = async (events: MessageStreamEvent[]) => {
    for (const event of events) {
      if (event.type === 'item-start') {
        liveItems.set(event.item.id, event.item)
        if (event.item.kind === 'run' && !codeGenerationTraced) {
          // The model just opened a ■run block: signal that code is being
          // generated so consumers can show progress while waiting for the
          // code to complete and execute
          codeGenerationTraced = true
          traces.push({ type: 'code_generation_started', started_at: Date.now() })
          onRunStart?.()
        }
      } else if (event.type === 'body-delta' && onSendDelta) {
        const item = liveItems.get(event.itemId)
        if (item?.kind !== 'send' || runCompleted) {
          continue
        }
        const content = (liveContent.get(item.id) ?? '') + event.delta
        liveContent.set(item.id, content)
        const delta: MessageDelta = {
          restart: false,
          ...messageMetadata(item.id),
          component: item.name,
          props: item.props,
          delta: event.delta,
          content,
        }
        await preview(delta)
      } else if (event.type === 'item-complete') {
        if (event.item.kind === 'send' && onSend && !runCompleted) {
          const send = {
            name: event.item.name,
            props: event.item.props,
            body: event.item.body,
          }
          const metadata = messageMetadata(event.item.id)
          completions.push(() => onSend(send, metadata))
        } else if (event.item.kind === 'run' && event.item.status === 'complete' && !runCompleted) {
          // No message after code can be based on the result; suppress even its previews.
          runCompleted = true
        }
      }
    }
  }

  if (typeof cognitive.generateTextStream === 'function') {
    // Only explicit sends may reach either preview or completed-message callbacks.
    let parser = new ResponseParser()

    // Guard against stalled streams: the transport has no timeout of its own
    // when a signal is provided, so a silent connection would hang forever.
    const streamController = createJoinedAbortController([controller.signal])
    const requestedAt = Date.now()
    const stream = cognitive.generateTextStream(
      {
        ...input,
        // Passed through to the cognitive request: fall back to the next
        // model/provider when the first token takes too long
        ...(ctx.maxTimeToFirstToken || midStreamFallback
          ? {
              options: {
                ...input.options,
                ...(ctx.maxTimeToFirstToken ? { maxTimeToFirstToken: ctx.maxTimeToFirstToken } : {}),
                ...(midStreamFallback ? { midStreamFallback: true } : {}),
              },
            }
          : {}),
      },
      { signal: streamController.signal }
    )

    // The client-side stall guard must leave room for the server-side
    // maxTimeToFirstToken fallback chain to run through its models
    const inactivityTimeout = Math.max(STREAM_INACTIVITY_TIMEOUT, ctx.maxTimeToFirstToken ?? 0)

    /** Resolves to undefined when no chunk arrives within the timeout. */
    const nextChunk = async (timeout: number) => {
      let timer: NodeJS.Timeout | undefined
      const expired = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeout)
      })
      try {
        return await Promise.race([stream.next(), expired])
      } finally {
        clearTimeout(timer)
      }
    }

    raw = ''
    let streamCompleted = false
    let accepted = false
    let closedAt: number | undefined
    let servedModel = model.id

    try {
      while (true) {
        let chunk: IteratorResult<CognitiveStreamChunk, unknown> | undefined
        try {
          chunk = await nextChunk(
            closedAt === undefined ? inactivityTimeout : closedAt + STREAM_END_GRACE_PERIOD - Date.now()
          )
        } catch (thrown: unknown) {
          throw new CognitiveError(`LLM generation failed: ${getErrorMessage(thrown)}`)
        }

        if (!chunk && closedAt !== undefined) break
        if (!chunk) {
          streamController.abort('LLM stream stalled')
          throw new CognitiveError(
            `LLM generation failed: LLM stream stalled: no data received for ${inactivityTimeout}ms`
          )
        }

        if (chunk.done) {
          streamCompleted = true
          break
        }

        if (chunk.value?.restart && !midStreamFallback) {
          streamController.abort('Unexpected LLM stream restart')
          throw new CognitiveError('LLM stream restarted without options.midStreamFallback enabled')
        }

        if (chunk.value?.restart) {
          traces.push({ type: 'llm_call_restarted', started_at: Date.now(), ...chunk.value.restart })
          raw = ''
          completions = []
          accepted = false
          parser = new ResponseParser()
          closedAt = undefined
          liveItems.clear()
          liveContent.clear()
          codeGenerationTraced = false
          runCompleted = false
          responseMetadata = undefined
          attempt = chunk.value.restart.attempt
          servedModel = chunk.value.restart.toModel
          // Emit even when the replacement has no sends: previous previews
          // must disappear immediately, not wait for another text delta.
          await preview({ ...chunk.value.restart, restart: true, iterationId: iteration.id })
          // Keep request-relative timing (including handoff latency), but only
          // report tokens from the surviving attempt.
          timeToFirstToken = undefined
          timeToLastToken = undefined
          continue
        }

        if (chunk.value?.metadata) {
          responseMetadata = chunk.value.metadata
        }

        const delta = chunk.value?.output
        if (!delta) {
          continue
        }

        timeToLastToken = Date.now() - requestedAt
        timeToFirstToken ??= timeToLastToken

        raw += delta
        const events = parser.push(delta)
        await dispatchSends(events)
        if (parser.done) break
        if (parser.closed) closedAt ??= Date.now()
      }

      if (!responseMetadata && !streamCompleted) {
        const served =
          models.find((details) => details.id === servedModel) ??
          (await cognitive.getModelDetails(servedModel).catch(() => model))
        responseMetadata = estimateMetadata(served, messages, raw)
        usageEstimated = true
      }
      if (!responseMetadata) {
        throw new CognitiveError('LLM streaming completed without metadata')
      }
      assertSuccessfulGeneration(responseMetadata)

      const events = parser.finish(responseMetadata.stopReason)
      await dispatchSends(events)
      if (parser.valid) {
        for (const complete of completions) await complete()
        accepted = true
      }

      assistantResponse = toParsedAssistantResponse(parser.items, raw, parser.diagnostics)
    } catch (error) {
      // Keep failed/truncated output for debugging, without dispatching any final parser events.
      parser.finish()
      const usage = responseMetadata?.usage ?? { inputTokens: 0, outputTokens: 0, inputCost: 0, outputCost: 0 }
      iteration.llm = {
        started_at: startedAt,
        ended_at: Date.now(),
        status: 'error',
        cached: responseMetadata?.cached ?? false,
        tokens: usage.inputTokens + usage.outputTokens,
        spend: responseMetadata?.cost ?? usage.inputCost + usage.outputCost,
        output: raw,
        diagnostics: parser.diagnostics,
        model: responseMetadata?.model ?? model.id,
        time_to_first_token: timeToFirstToken,
        time_to_last_token: timeToLastToken,
        usage,
      }
      throw error
    } finally {
      // Release transport resources and the joined signal's parent listener,
      // including when a callback throws or an unexpected restart is rejected.
      streamController.abort('LLM stream closed')
      if (!streamCompleted) {
        // Do not wait: a stalled custom iterator may never settle its next().
        void stream.return(undefined).catch((err: unknown) => {
          // Cleanup is best-effort; preserve the original generation failure.
          void err
        })
      }
      // A caller abort ends the run without a retry, so there is no replacement
      // output to restart into: keep what was already previewed.
      if (!accepted && liveContent.size && !controller.signal.aborted) {
        await preview({
          restart: true,
          iterationId: iteration.id,
          attempt: attempt + 1,
          fromModel: model.id,
          toModel: model.id,
          reason: 'invalid or incomplete response envelope',
        })
      }
    }

    controller.signal.throwIfAborted()
  } else {
    const generate = async (request: typeof input) =>
      await cognitive.generateText(request, { signal: controller.signal }).catch((thrown: unknown) => {
        throw new CognitiveError(`LLM generation failed: ${getErrorMessage(thrown)}`)
      })
    let response = await generate(input)
    const earlier: CognitiveMetadata[] = []
    for (let retry = 0; retry < EMPTY_REPLY_RETRIES && !response.error && !response.output; retry++) {
      controller.signal.throwIfAborted()
      earlier.push(response.metadata)
      response = await generate({ ...input, messages: withEmptyReplyNudge(messages) })
    }

    controller.signal.throwIfAborted()

    if (response.error) {
      throw new CognitiveError(`LLM generation failed: ${response.error}`)
    }
    if (!response.output) {
      throw new CognitiveError('LLM did not return any text output')
    }

    responseMetadata = withEarlierAttempts(response.metadata, earlier)
    finalInputTokens = response.metadata.usage.inputTokens
    assertSuccessfulGeneration(responseMetadata)
    raw = response.output
    assistantResponse = ctx.version.parseAssistantResponse(raw, responseMetadata.stopReason)

    for (const [index, send] of assistantResponse.sends.entries()) {
      await onSend?.(send, messageMetadata(`send-${index}`))
    }
  }

  iteration.code = assistantResponse.code
  iteration.sends = assistantResponse.sends
  iteration.next = assistantResponse.next

  const usage = responseMetadata.usage

  iteration.llm = {
    cached: responseMetadata.cached || false,
    ended_at: Date.now(),
    started_at: startedAt,
    status: 'success',
    tokens: usage.inputTokens + usage.outputTokens,
    spend: responseMetadata.cost ?? usage.inputCost + usage.outputCost,
    output: assistantResponse.raw,
    diagnostics: assistantResponse.diagnostics,
    model: `${responseMetadata.provider}:${responseMetadata.model}`,
    time_to_first_token: timeToFirstToken,
    time_to_last_token: timeToLastToken,
    usage: {
      inputTokens: usage.inputTokens,
      inputCost: usage.inputCost,
      outputTokens: usage.outputTokens,
      outputCost: usage.outputCost,
    },
  }

  if (!usageEstimated) {
    iteration.providerTokenRatio = measureProviderTokenRatio(messages, finalInputTokens ?? usage.inputTokens)
  }

  if (iteration.tokens) {
    iteration.tokens.input = usage.inputTokens
    iteration.tokens.output = usage.outputTokens
    iteration.tokens.total = usage.inputTokens + usage.outputTokens
  }

  traces.push({
    type: 'llm_call_success',
    started_at: startedAt,
    ended_at: iteration.llm.ended_at,
    model: iteration.llm.model,
    code: iteration.code ?? '',
  })
}
