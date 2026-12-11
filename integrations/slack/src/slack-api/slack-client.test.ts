import { describe, it, expect, vi } from 'vitest'
import { SlackClient } from './slack-client'

const mockedLogger = { forBot: () => ({ debug: vi.fn(), warn: vi.fn(), error: vi.fn() }) } as any

const createSlackClient = ({ grantedScopes, join }: { grantedScopes: string[]; join: ReturnType<typeof vi.fn> }) =>
  new (SlackClient as any)({
    logger: mockedLogger,
    slackWebClient: { conversations: { join } },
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
