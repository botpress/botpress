import axios from 'axios'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleInteractiveRequest } from './interactive-request'

const RESPONSE_URL = 'https://hooks.slack.com/actions/T1/1/abc'

const mockedLogger = { forBot: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) } as any

const createClient = () => ({
  getOrCreateUser: vi.fn().mockResolvedValue({ user: { id: 'user_1' } }),
  getOrCreateConversation: vi.fn().mockResolvedValue({ conversation: { id: 'conv_1' } }),
  getOrCreateMessage: vi.fn().mockResolvedValue({ message: { id: 'msg_1' } }),
})

const click = (action: Record<string, unknown>) => ({
  body: `payload=${encodeURIComponent(
    JSON.stringify({
      type: 'block_actions',
      response_url: RESPONSE_URL,
      actions: [action],
      channel: { id: 'C123' },
      user: { id: 'U123' },
      message: { ts: '1700000000.000100' },
    })
  )}`,
  path: '/',
})

const post = vi.spyOn(axios, 'post')

describe('handleInteractiveRequest', () => {
  beforeEach(() => {
    post.mockReset().mockResolvedValue({ data: {} })
  })

  afterAll(() => {
    post.mockRestore()
  })

  it.each([
    ['a choice button', { type: 'button', action_id: 'quick_reply_1', value: 'medium', text: { text: 'Medium' } }],
    [
      'a dropdown option',
      {
        type: 'static_select',
        action_id: 'option_selected',
        selected_option: { value: 'medium', text: { text: 'Medium' } },
      },
    ],
    ['a card postback button', { type: 'button', action_id: 'postback', value: 'medium', text: { text: 'Medium' } }],
    ['a card say button', { type: 'button', action_id: 'say', value: 'medium', text: { text: 'Medium' } }],
  ])('replaces the message with the choice after a click on %s the integration rendered', async (_name, action) => {
    const client = createClient()

    await handleInteractiveRequest({ req: click(action), client, logger: mockedLogger } as any)

    expect(post).toHaveBeenCalledWith(RESPONSE_URL, { replace_original: true, text: 'Medium' })
    expect(client.getOrCreateMessage).toHaveBeenCalledWith(
      expect.objectContaining({ payload: { text: 'Medium', value: 'medium' } })
    )
  })

  it('leaves the message as it is after a click on a button another sender rendered, and still tells the bot', async () => {
    const client = createClient()
    const action = {
      type: 'button',
      action_id: 'bot_request_approve',
      value: 'steering:approve:req_1',
      text: { text: 'Approve' },
    }

    await handleInteractiveRequest({ req: click(action), client, logger: mockedLogger } as any)

    expect(post).not.toHaveBeenCalled()
    expect(client.getOrCreateMessage).toHaveBeenCalledWith({
      tags: { ts: '1700000000.000100', userId: 'U123', channelId: 'C123' },
      type: 'text',
      payload: { text: 'Approve', value: 'steering:approve:req_1' },
      userId: 'user_1',
      conversationId: 'conv_1',
    })
  })
})
