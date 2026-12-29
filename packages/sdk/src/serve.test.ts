import { once } from 'node:events'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it } from 'vitest'
import { serve, type Request } from './serve'

describe.concurrent(serve, () => {
  it('hands over the whole body when it is received in the middle of a character', async ({
    expect,
    onTestFinished,
  }) => {
    // Arrange
    const handledRequests: Request[] = []
    const server = await serve(async (request) => {
      handledRequests.push(request)
    }, 0)

    onTestFinished(() => {
      server.close()
    })

    if (!server.listening) {
      await once(server, 'listening')
    }

    const { port } = server.address() as AddressInfo
    const body = '{"text":"Où est ma commande?"}'
    const bodyBytes = Buffer.from(body)
    const middleOfAccentedCharacter = bodyBytes.indexOf('ù') + 1
    const beginning = bodyBytes.subarray(0, middleOfAccentedCharacter)
    const end = bodyBytes.subarray(middleOfAccentedCharacter)
    const request = http.request({ port, method: 'POST' })
    const responsePromise = once(request, 'response')

    // Act
    request.write(beginning)
    request.end(end)

    const [response] = await responsePromise

    // Assert
    expect(response.statusCode).toBe(200)
    expect(handledRequests).toMatchObject([{ body }])
  })
})
