import { describe, it } from 'vitest'
import * as z from '../index'

describe.sequential('an asynchronous parse whose later check throws while an earlier check is pending', () => {
  it.for([
    {
      case: 'an object',
      buildSchema: (element: z.ZodType) => z.object({ lamp: element, chair: element }),
      input: { lamp: 'sku-pending', chair: 'sku-unknown' },
    },
    {
      case: 'a record',
      buildSchema: (element: z.ZodType) => z.record(element),
      input: { lamp: 'sku-pending', chair: 'sku-unknown' },
    },
    {
      case: 'a map',
      buildSchema: (element: z.ZodType) => z.map(z.string(), element),
      input: new Map([
        ['lamp', 'sku-pending'],
        ['chair', 'sku-unknown'],
      ]),
    },
  ])(
    'rejects with the error of the check that throws, leaving no rejection unhandled, in $case',
    async ({ buildSchema, input }, { expect, onTestFinished }) => {
      // Arrange
      let releasePendingCheck = () => {}
      const pendingCheckReleased = new Promise<void>((resolve) => {
        releasePendingCheck = resolve
      })
      const element = z.string().refine(async (sku) => {
        if (sku === 'sku-unknown') {
          throw new Error('the stock service is unreachable')
        }

        await pendingCheckReleased
        return true
      })
      const schema = buildSchema(element)
      const unhandledRejectionReasons: unknown[] = []
      const recordUnhandledRejection = (reason: unknown) => {
        unhandledRejectionReasons.push(reason)
      }

      process.on('unhandledRejection', recordUnhandledRejection)
      onTestFinished(() => {
        process.off('unhandledRejection', recordUnhandledRejection)
      })

      // Act
      const parseOutcome = Promise.allSettled([schema.safeParseAsync(input)])

      await new Promise((resolve) => setImmediate(resolve))

      releasePendingCheck()

      const [parseResult] = await parseOutcome

      // Assert
      expect(parseResult).toMatchObject({
        status: 'rejected',
        reason: expect.objectContaining({ message: 'the stock service is unreachable' }),
      })
      expect(unhandledRejectionReasons).toStrictEqual([])
    }
  )
})
