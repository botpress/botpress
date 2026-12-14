import * as slackWebApi from '@slack/web-api'
import { describe, it, expect, vi } from 'vitest'
import { SlackClient } from './slack-client'

const mockedLogger = { forBot: () => ({ debug: vi.fn(), warn: vi.fn(), error: vi.fn() }) } as any

const createSlackClient = ({
  grantedScopes,
  join = vi.fn(),
  apiCall = vi.fn(),
}: {
  grantedScopes: string[]
  join?: ReturnType<typeof vi.fn>
  apiCall?: ReturnType<typeof vi.fn>
}) =>
  new (SlackClient as any)({
    logger: mockedLogger,
    slackWebClient: { conversations: { join }, apiCall },
    grantedScopes,
    botUserId: 'U_BOT',
    teamId: 'T_TEAM',
  }) as SlackClient

describe('SlackClient.joinChannel', () => {
  it('joins the channel and reports the bot was not already a member', async () => {
    const join = vi.fn().mockResolvedValue({ ok: true, channel: { id: 'C123' } })
    const slackClient = createSlackClient({ grantedScopes: ['channels:join'], join })

    await expect(slackClient.joinChannel({ channelId: 'C123' })).resolves.toEqual({ alreadyInChannel: false })
    expect(join).toHaveBeenCalledWith({ channel: 'C123' })
  })

  it('reports when the bot was already a member of the channel', async () => {
    const join = vi.fn().mockResolvedValue({ ok: true, channel: { id: 'C123' }, warning: 'already_in_channel' })
    const slackClient = createSlackClient({ grantedScopes: ['channels:join'], join })

    await expect(slackClient.joinChannel({ channelId: 'C123' })).resolves.toEqual({ alreadyInChannel: true })
  })

  it('asks to re-authorize when the channels:join scope was not granted', async () => {
    const join = vi.fn()
    const slackClient = createSlackClient({ grantedScopes: ['channels:read', 'chat:write'], join })

    // The scope check throws synchronously, so call it the way the action does: from within an async function.
    const joinChannel = async () => slackClient.joinChannel({ channelId: 'C123' })

    await expect(joinChannel()).rejects.toThrow(/Please re-authorize the app/)
    await expect(joinChannel()).rejects.toThrow(/Missing scopes: channels:join/)
    expect(join).not.toHaveBeenCalled()
  })
})

describe('SlackClient.callApi', () => {
  it('calls the method with its params and returns the response without response_metadata, whatever the scopes', async () => {
    const apiCall = vi.fn().mockResolvedValue({
      ok: true,
      channel: 'C123',
      ts: '1700000000.000100',
      response_metadata: { warnings: [] },
    })
    const slackClient = createSlackClient({ grantedScopes: [], apiCall })
    const params = { channel: 'C123', ts: '1700000000.000100', text: 'Approved' }

    await expect(slackClient.callApi({ method: 'chat.update', params })).resolves.toEqual({
      ok: true,
      channel: 'C123',
      ts: '1700000000.000100',
    })
    expect(apiCall).toHaveBeenCalledWith('chat.update', params)
  })

  it("fails with Slack's reason when Slack refuses the call", async () => {
    const refusal = Object.assign(new Error('An API error occurred: not_in_channel'), {
      code: slackWebApi.ErrorCode.PlatformError,
      data: { ok: false, error: 'not_in_channel' },
    })
    const slackClient = createSlackClient({ grantedScopes: [], apiCall: vi.fn().mockRejectedValue(refusal) })

    await expect(slackClient.callApi({ method: 'chat.postMessage', params: { channel: 'C123' } })).rejects.toThrow(
      /Failed to call the Slack API.*not_in_channel/s
    )
  })
})
