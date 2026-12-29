import { Integration } from '@botpress/sdk'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { requireSignedRequests } from './require-signed-requests'

const SIGNING_KEY = Buffer.alloc(32, 'a')
const SIGNING_SECRET = SIGNING_KEY.toString('base64url')
const REQUEST_BODY = '{"type":"ping"}'

const _startIntegration = async (): Promise<string> => {
  const integration = requireSignedRequests(
    new Integration({
      register: async () => {},
      unregister: async () => {},
      handler: async () => {},
      actions: {},
      channels: {},
    })
  )
  const server: Server = await integration.start(0)

  onTestFinished(() => {
    server.close()
  })

  if (!server.listening) {
    await once(server, 'listening')
  }

  const { port } = server.address() as AddressInfo

  return `http://localhost:${port}`
}

const _buildSignatureHeader = (): string => {
  const timestamp = Date.now()
  const hash = createHmac('sha256', SIGNING_KEY).update(`${timestamp}.${REQUEST_BODY}`).digest('base64url')

  return `${timestamp},${hash}`
}

const _buildPingHeaders = () => ({
  'x-bot-id': 'bot_abc123',
  'x-bot-user-id': 'user_abc123',
  'x-integration-id': 'intver_abc123',
  'x-integration-alias': 'slack-main',
  'x-webhook-id': 'webhook_abc123',
  'x-bp-operation': 'ping',
  'x-bp-configuration': Buffer.from('{}').toString('base64'),
})

describe.sequential(requireSignedRequests, () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('answers 401 when the request is not signed', async () => {
    // Arrange
    vi.stubEnv('BP_SIGNING_SECRETS', SIGNING_SECRET)

    const url = await _startIntegration()
    const headers = _buildPingHeaders()

    // Act
    const response = await fetch(url, { method: 'POST', headers, body: REQUEST_BODY })

    // Assert
    expect(response.status).toBe(401)
  })

  it('answers 200 when the request is signed', async () => {
    // Arrange
    vi.stubEnv('BP_SIGNING_SECRETS', SIGNING_SECRET)

    const url = await _startIntegration()
    const headers = { ..._buildPingHeaders(), 'x-bp-signature': _buildSignatureHeader() }

    // Act
    const response = await fetch(url, { method: 'POST', headers, body: REQUEST_BODY })

    // Assert
    expect(response.status).toBe(200)
  })

  it('answers 200 to health checks that are not signed', async () => {
    // Arrange
    vi.stubEnv('BP_SIGNING_SECRETS', SIGNING_SECRET)

    const url = await _startIntegration()

    // Act
    const response = await fetch(`${url}/health`)

    // Assert
    expect(response.status).toBe(200)
  })
})
