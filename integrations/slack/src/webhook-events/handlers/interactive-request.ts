import * as sdk from '@botpress/sdk'
import axios from 'axios'
import { isOwnActionId } from '../../misc/own-action-ids'
import { getBotpressConversationFromSlackThread, getBotpressUserFromSlackUser } from '../../misc/utils'
import * as bp from '.botpress'

export const isInteractiveRequest = (req: sdk.Request) =>
  req.body?.startsWith('payload=') || req.path === '/interactive'

export const handleInteractiveRequest = async ({ req, client, logger }: bp.HandlerProps) => {
  const body = _parseInteractiveBody(req)

  if (body.type !== 'block_actions') {
    logger.forBot().error(`Interaction type ${body.type} received from Slack is not supported yet`)
    return
  }

  const { value, text, actionId, actionTs } = await _respondInteractive(body)

  if (typeof value !== 'string' || !value.length) {
    logger.forBot().debug('No action value was returned, so the message was ignored')
    return
  }

  const { botpressUserId: userId } = await getBotpressUserFromSlackUser({ slackUserId: body.user.id }, client)
  const { botpressConversationId: conversationId } = await getBotpressConversationFromSlackThread(
    { slackChannelId: body.channel.id },
    client
  )

  await client.getOrCreateMessage({
    tags: {
      ts: body.message.ts,
      userId: body.user.id,
      channelId: body.channel.id,
      // The action's own timestamp makes each click a new message: with only the tags above, a second click by the same
      // user on the same message would match the first one and never reach the bot.
      ...(actionId && { actionId }),
      ...(actionTs && { actionTs }),
    },
    type: 'text',
    payload: { text, value },
    userId,
    conversationId,
  })
}

type InteractiveBody = {
  response_url: string
  actions: {
    action_id?: string
    action_ts?: string
    block_id?: string
    value?: string
    type: string
    text?: { text: string }
    selected_option?: { value: string; text?: { text: string } }
  }[]
  type: string
  channel: {
    id: string
  }
  user: {
    id: string
  }
  message: {
    ts: string
  }
}

const _parseInteractiveBody = (req: sdk.Request): InteractiveBody => {
  try {
    const payload = new URLSearchParams(req.body!).get('payload')
    if (payload === null) {
      throw new Error('Missing "payload" field in interactive request body')
    }
    return JSON.parse(payload)
  } catch (thrown: unknown) {
    const error = thrown instanceof Error ? thrown : new Error(String(thrown))
    throw new sdk.RuntimeError('Body is invalid for interactive request', error)
  }
}

type InteractiveResult = { value: string; text: string; actionId?: string; actionTs?: string }

const _respondInteractive = async (body: InteractiveBody): Promise<InteractiveResult> => {
  if (!body.actions.length) {
    throw new sdk.RuntimeError('No action in body')
  }

  const action = body.actions[0]
  const value = action?.value || action?.selected_option?.value || action?.action_id
  if (value === undefined) {
    throw new sdk.RuntimeError('Action value cannot be undefined')
  }

  const label = action?.text?.text ?? action?.selected_option?.text?.text ?? value
  const result: InteractiveResult = { value, text: label, actionId: action?.action_id, actionTs: action?.action_ts }

  if (!isOwnActionId(action?.action_id)) {
    return result
  }

  try {
    await axios.post(body.response_url, { replace_original: true, text: label })

    return result
  } catch (thrown: unknown) {
    const error = thrown instanceof Error ? thrown : new Error(String(thrown))
    throw new sdk.RuntimeError('Error while responding to interactive request', error)
  }
}
