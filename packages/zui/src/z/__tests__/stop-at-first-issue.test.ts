import { describe, it } from 'vitest'
import { transforms } from '../../index'
import * as z from '../index'

const INVALID_VALUE_COUNT = 1000

const CATEGORY_SCHEMA: z.ZodType = z.lazy(() =>
  z.object({ name: z.string(), children: z.array(z.union([CATEGORY_SCHEMA, z.number()])) })
)

const repeatValue = (value: unknown): unknown[] => Array.from({ length: INVALID_VALUE_COUNT }, () => value)

const repeatEntries = (value: unknown): Record<string, unknown> =>
  Object.fromEntries(Array.from({ length: INVALID_VALUE_COUNT }, (_, i) => [`key${i}`, value]))

const describeIssues = (result: z.SafeParseReturnType<unknown, unknown>) =>
  result.success
    ? []
    : result.error.issues.map((issue) =>
        issue.code === 'invalid_union'
          ? {
              code: issue.code,
              path: issue.path,
              optionIssueCounts: issue.unionErrors.map((optionError) => optionError.issues.length),
            }
          : { code: issue.code, path: issue.path }
      )

describe.concurrent('stopAtFirstIssue', () => {
  const INVALID_INPUTS = [
    {
      case: 'an array of values of the wrong type',
      schema: z.array(z.string()),
      input: repeatValue(0),
      firstIssue: { code: 'invalid_type', path: [0] },
    },
    {
      case: 'an array of strings that fail several checks',
      schema: z.array(
        z
          .string()
          .min(5)
          .regex(/^order-/)
      ),
      input: repeatValue('a'),
      firstIssue: { code: 'too_small', path: [0] },
    },
    {
      case: 'an array of strings that fail a refinement',
      schema: z.array(z.string().refine((sku) => sku.startsWith('sku-'))),
      input: repeatValue('a'),
      firstIssue: { code: 'custom', path: [0] },
    },
    {
      case: 'a record of values of the wrong type',
      schema: z.record(z.number()),
      input: repeatEntries('a'),
      firstIssue: { code: 'invalid_type', path: ['key0'] },
    },
    {
      case: 'a record of numbers above the maximum',
      schema: z.record(z.number().max(10)),
      input: repeatEntries(99),
      firstIssue: { code: 'too_big', path: ['key0'] },
    },
    {
      case: 'an array of objects with several invalid fields',
      schema: z.array(z.object({ name: z.string(), quantity: z.number() })),
      input: repeatValue({ name: 0, quantity: 'many' }),
      firstIssue: { code: 'invalid_type', path: [0, 'name'] },
    },
    {
      case: 'nested arrays',
      schema: z.array(z.array(z.string())),
      input: repeatValue([0, 0]),
      firstIssue: { code: 'invalid_type', path: [0, 0] },
    },
    {
      case: 'an object with a catchall for unknown keys',
      schema: z.object({ name: z.string() }).catchall(z.number()),
      input: { name: 'order', ...repeatEntries('a') },
      firstIssue: { code: 'invalid_type', path: ['key0'] },
    },
    {
      case: 'a set',
      schema: z.set(z.string()),
      input: new Set(Array.from({ length: INVALID_VALUE_COUNT }, (_, i) => i)),
      firstIssue: { code: 'invalid_type', path: [0] },
    },
    {
      case: 'a map',
      schema: z.map(z.string(), z.string()),
      input: new Map(Array.from({ length: INVALID_VALUE_COUNT }, (_, i) => [`key${i}`, i])),
      firstIssue: { code: 'invalid_type', path: [0, 'value'] },
    },
    {
      case: 'a tuple with a rest element',
      schema: z.tuple([z.string()]).rest(z.string()),
      input: repeatValue(0),
      firstIssue: { code: 'invalid_type', path: [0] },
    },
    {
      case: 'a tuple of a fixed size',
      schema: z.tuple([z.string(), z.string()]),
      input: [0, 0],
      firstIssue: { code: 'invalid_type', path: [0] },
    },
    {
      case: 'a record of keys that fail a check',
      schema: z.record(z.string().min(5), z.number()),
      input: repeatEntries(1),
      firstIssue: { code: 'too_small', path: ['key0'] },
    },
    {
      case: 'a map of keys of the wrong type',
      schema: z.map(z.number(), z.string()),
      input: new Map(Array.from({ length: INVALID_VALUE_COUNT }, (_, i) => [`key${i}`, 'sku'])),
      firstIssue: { code: 'invalid_type', path: [0, 'key'] },
    },
    {
      case: 'an array of unions where every option fails',
      schema: z.array(z.union([z.string(), z.number()])),
      input: repeatValue(true),
      firstIssue: { code: 'invalid_union', path: [0], optionIssueCounts: [1, 1] },
    },
    {
      case: 'an array of unions whose first option fails a check',
      schema: z.array(z.union([z.string().min(5), z.number()])),
      input: repeatValue('a'),
      firstIssue: { code: 'too_small', path: [0] },
    },
    {
      case: 'a union of arrays',
      schema: z.union([z.array(z.string()), z.array(z.number())]),
      input: repeatValue(true),
      firstIssue: { code: 'invalid_union', path: [], optionIssueCounts: [1, 1] },
    },
    {
      case: 'an array of intersections',
      schema: z.array(z.intersection(z.object({ name: z.string() }), z.object({ sku: z.string() }))),
      input: repeatValue({ name: 0, sku: 0 }),
      firstIssue: { code: 'invalid_type', path: [0, 'name'] },
    },
    {
      case: 'an array of discriminated unions',
      schema: z.array(
        z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('book'), title: z.string() }),
          z.object({ kind: z.literal('song'), artist: z.string() }),
        ])
      ),
      input: repeatValue({ kind: 'book', title: 0 }),
      firstIssue: { code: 'invalid_type', path: [0, 'title'] },
    },
    {
      case: 'a schema converted from JSON Schema',
      schema: transforms.fromJSONSchema({
        type: 'object',
        properties: {
          tags: { type: 'array', items: { type: 'string' } },
          scores: { type: 'object', additionalProperties: { type: 'number' } },
        },
      }),
      input: { tags: repeatValue(0), scores: repeatEntries('a') },
      firstIssue: { code: 'invalid_type', path: ['tags', 0] },
    },
  ]

  it.for(INVALID_INPUTS)('reports only the first issue of $case', ({ schema, input, firstIssue }, { expect }) => {
    // Arrange
    const params = { stopAtFirstIssue: true }

    // Act
    const result = schema.safeParse(input, params)

    // Assert
    expect(describeIssues(result)).toStrictEqual([firstIssue])
  })

  it.for(INVALID_INPUTS)(
    'reports only the first issue of $case when parsing asynchronously',
    async ({ schema, input, firstIssue }, { expect }) => {
      // Arrange
      const params = { stopAtFirstIssue: true }

      // Act
      const result = await schema.safeParseAsync(input, params)

      // Assert
      expect(describeIssues(result)).toStrictEqual([firstIssue])
    }
  )

  it.for([
    { case: 'an array of values of the wrong type', schema: z.array(z.string()), input: repeatValue(0) },
    { case: 'a record of values of the wrong type', schema: z.record(z.number()), input: repeatEntries('a') },
  ])('reports one issue per invalid value of $case when the option is not given', ({ schema, input }, { expect }) => {
    // Arrange
    const params = {}

    // Act
    const result = schema.safeParse(input, params)

    // Assert
    expect(describeIssues(result)).toHaveLength(1000)
  })

  it.for([
    {
      case: 'a union whose first option fails',
      schema: z.union([z.array(z.string()), z.array(z.number())]),
      input: [1, 2, 3],
      expected: [1, 2, 3],
    },
    {
      case: 'a union of objects whose first option fails a check',
      schema: z.union([
        z.object({ id: z.string().min(5) }),
        z.object({ id: z.string() }).transform(({ id }) => ({ id, short: true })),
      ]),
      input: { id: 'ab' },
      expected: { id: 'ab', short: true },
    },
    {
      case: 'an array of values replaced by catch',
      schema: z.array(z.string().catch('unknown')),
      input: ['red', 0, 'blue'],
      expected: ['red', 'unknown', 'blue'],
    },
    {
      case: 'an array replaced by catch',
      schema: z.array(z.string()).catch(['fallback']),
      input: [0, 0],
      expected: ['fallback'],
    },
    {
      case: 'an intersection',
      schema: z.intersection(z.object({ name: z.string() }).passthrough(), z.object({ sku: z.string() }).passthrough()),
      input: { name: 'lamp', sku: 'sku-1' },
      expected: { name: 'lamp', sku: 'sku-1' },
    },
    {
      case: 'an object with defaults',
      schema: z.object({ name: z.string(), quantity: z.number().default(1) }),
      input: { name: 'lamp' },
      expected: { name: 'lamp', quantity: 1 },
    },
    {
      case: 'a refinement on the whole object',
      schema: z
        .object({ min: z.number(), max: z.number() })
        .refine(({ min, max }) => min <= max, 'min must not exceed max'),
      input: { min: 1, max: 3 },
      expected: { min: 1, max: 3 },
    },
    {
      case: 'a preprocess step and a pipeline',
      schema: z.preprocess((text) => String(text).split(','), z.array(z.string()).pipe(z.array(z.string().min(1)))),
      input: 'red,blue',
      expected: ['red', 'blue'],
    },
    {
      case: 'a recursive schema',
      schema: CATEGORY_SCHEMA,
      input: { name: 'root', children: [{ name: 'leaf', children: [] }, 7] },
      expected: { name: 'root', children: [{ name: 'leaf', children: [] }, 7] },
    },
  ])('accepts $case the same way as without the option', ({ schema, input, expected }, { expect }) => {
    // Arrange
    const params = { stopAtFirstIssue: true }

    // Act
    const [stoppedResult, fullResult] = [schema.safeParse(input, params), schema.safeParse(input)]

    // Assert
    expect(stoppedResult).toStrictEqual({ success: true, data: expected })
    expect(fullResult).toStrictEqual({ success: true, data: expected })
  })

  it('reports one issue for invalid arguments passed to a parsed function', ({ expect }) => {
    // Arrange
    const sumSchema = z.function().args(z.array(z.number())).returns(z.number())
    const sum = sumSchema.parse((amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0), {
      stopAtFirstIssue: true,
    })

    // Act
    const act = () => sum(repeatValue('a') as number[])

    // Assert
    expect(act).toThrow(
      expect.objectContaining({
        issues: [expect.objectContaining({ argumentsError: expect.objectContaining({ issues: [expect.anything()] }) })],
      })
    )
  })
})

describe.concurrent('a union whose matching option fails a check for many values', () => {
  it('reports every issue without exceeding the call stack', ({ expect }) => {
    // Arrange
    const schema = z.union([z.array(z.string().min(5)), z.number()])
    const input = Array.from({ length: 200_000 }, () => 'a')

    // Act
    const result = schema.safeParse(input)

    // Assert
    expect(describeIssues(result)).toHaveLength(200_000)
  })
})

describe.concurrent('stopAtFirstIssue in a union', () => {
  it.for([{ parseMethod: 'safeParse' }, { parseMethod: 'safeParseAsync' }] as const)(
    'accepts a value that only the last option matches with $parseMethod',
    async ({ parseMethod }, { expect }) => {
      // Arrange
      const schema = z.union([z.number(), z.string().min(5), z.string()])

      // Act
      const result = await schema[parseMethod]('ab', { stopAtFirstIssue: true })

      // Assert
      expect(result).toStrictEqual({ success: true, data: 'ab' })
    }
  )

  it.for([{ parseMethod: 'safeParse' }, { parseMethod: 'safeParseAsync' }] as const)(
    'reports the issues of every option when no option matches with $parseMethod',
    async ({ parseMethod }, { expect }) => {
      // Arrange
      const schema = z.union([z.number(), z.string().min(5), z.string()])

      // Act
      const result = await schema[parseMethod](true, { stopAtFirstIssue: true })

      // Assert
      expect(describeIssues(result)).toStrictEqual([{ code: 'invalid_union', path: [], optionIssueCounts: [1, 1, 1] }])
    }
  )
})

describe.concurrent('stopAtFirstIssue in each collection type', () => {
  const toEntries = (values: unknown[]): Record<string, unknown> =>
    Object.fromEntries(values.map((value, i) => [`key${i}`, value]))

  const COLLECTIONS = [
    {
      case: 'an array',
      buildSchema: ({ element }: { element: z.ZodType; valueCount: number }) => z.array(element),
      buildInput: (values: unknown[]): unknown => values,
      firstPath: [0],
    },
    {
      case: 'an object',
      buildSchema: ({ element, valueCount }: { element: z.ZodType; valueCount: number }) =>
        z.object(toEntries(Array.from({ length: valueCount }, () => element)) as Record<string, z.ZodType>),
      buildInput: toEntries,
      firstPath: ['key0'],
    },
    {
      case: 'an object with a catchall for unknown keys',
      buildSchema: ({ element }: { element: z.ZodType; valueCount: number }) => z.object({}).catchall(element),
      buildInput: toEntries,
      firstPath: ['key0'],
    },
    {
      case: 'a record',
      buildSchema: ({ element }: { element: z.ZodType; valueCount: number }) => z.record(element),
      buildInput: toEntries,
      firstPath: ['key0'],
    },
    {
      case: 'a map',
      buildSchema: ({ element }: { element: z.ZodType; valueCount: number }) => z.map(z.string(), element),
      buildInput: (values: unknown[]): unknown => new Map(Object.entries(toEntries(values))),
      firstPath: [0, 'value'],
    },
    {
      case: 'a set',
      buildSchema: ({ element }: { element: z.ZodType; valueCount: number }) => z.set(element),
      buildInput: (values: unknown[]): unknown => new Set(values),
      firstPath: [0],
    },
    {
      case: 'a tuple with a rest element',
      buildSchema: ({ element }: { element: z.ZodType; valueCount: number }) => z.tuple([]).rest(element),
      buildInput: (values: unknown[]): unknown => values,
      firstPath: [0],
    },
  ]

  it.for(
    COLLECTIONS.flatMap((collection) => [
      { ...collection, parseMethod: 'safeParse' as const },
      { ...collection, parseMethod: 'safeParseAsync' as const },
    ])
  )(
    'checks no value after the first issue of $case with $parseMethod',
    async ({ buildSchema, buildInput, firstPath, parseMethod }, { expect }) => {
      // Arrange
      const checkedSkus: unknown[] = []
      const element = z.string().refine((sku) => {
        checkedSkus.push(sku)
        return parseMethod === 'safeParse' ? false : Promise.resolve(false)
      })
      const skus = Array.from({ length: INVALID_VALUE_COUNT }, (_, i) => `sku-${i}`)
      const schema = buildSchema({ element, valueCount: skus.length })

      // Act
      const result = await schema[parseMethod](buildInput(skus), { stopAtFirstIssue: true })

      // Assert
      expect(checkedSkus).toStrictEqual(['sku-0'])
      expect(describeIssues(result)).toStrictEqual([{ code: 'custom', path: firstPath }])
    }
  )

  it.for(COLLECTIONS)(
    'rejects with the error of a check that throws in $case',
    async ({ buildSchema, buildInput }, { expect }) => {
      // Arrange
      const element = z.string().refine(async (sku) => {
        await Promise.resolve()
        if (sku === 'sku-unknown') {
          throw new Error('the stock service is unreachable')
        }
        return true
      })
      const values = ['sku-unknown', 0, 'sku-2']
      const schema = buildSchema({ element, valueCount: values.length })

      // Act
      const act = () => schema.safeParseAsync(buildInput(values), { stopAtFirstIssue: true })

      // Assert
      await expect(act).rejects.toThrow('the stock service is unreachable')
    }
  )

  it.for(COLLECTIONS)(
    'accepts $case the same way as without the option',
    async ({ buildSchema, buildInput }, { expect }) => {
      // Arrange
      const element = z.string().refine(async (sku) => sku.startsWith('sku-'))
      const skus = ['sku-0', 'sku-1', 'sku-2']
      const schema = buildSchema({ element, valueCount: skus.length })

      // Act
      const [stoppedResult, fullResult] = await Promise.all([
        schema.safeParseAsync(buildInput(skus), { stopAtFirstIssue: true }),
        schema.safeParseAsync(buildInput(skus)),
      ])

      // Assert
      expect(stoppedResult).toStrictEqual({ success: true, data: buildInput(skus) })
      expect(fullResult).toStrictEqual({ success: true, data: buildInput(skus) })
    }
  )

  it.for([
    {
      case: 'keeps the unknown keys of an object that passes them through',
      schema: z.object({ name: z.string().refine(async (name) => name.length > 0) }).passthrough(),
      input: { name: 'lamp', color: 'red' },
      expected: { success: true, data: { name: 'lamp', color: 'red' } },
    },
    {
      case: 'drops the unknown keys of an object that strips them',
      schema: z.object({ name: z.string().refine(async (name) => name.length > 0) }),
      input: { name: 'lamp', color: 'red' },
      expected: { success: true, data: { name: 'lamp' } },
    },
  ])('$case', async ({ schema, input, expected }, { expect }) => {
    // Arrange
    const params = { stopAtFirstIssue: true }

    // Act
    const result = await schema.safeParseAsync(input, params)

    // Assert
    expect(result).toStrictEqual(expected)
  })

  it('parses an unknown key named like a built-in object property with the catchall', async ({ expect }) => {
    // Arrange
    const schema = z.object({ name: z.string() }).catchall(z.string().refine(async (value) => value.length > 0))
    const input = { name: 'lamp', toString: 'red' }

    // Act
    const result = await schema.safeParseAsync(input, { stopAtFirstIssue: true })

    // Assert
    expect(result).toStrictEqual({ success: true, data: { name: 'lamp', toString: 'red' } })
  })

  it.for([
    {
      case: 'a valid name',
      name: 'lamp',
      firstIssue: { code: 'unrecognized_keys', path: [] },
    },
    {
      case: 'an invalid name',
      name: '',
      firstIssue: { code: 'custom', path: ['name'] },
    },
  ])('reports one issue for a strict object with unknown keys and $case', async ({ name, firstIssue }, { expect }) => {
    // Arrange
    const schema = z.object({ name: z.string().refine(async (value) => value.length > 0) }).strict()
    const input = { name, color: 'red', size: 'large' }

    // Act
    const result = await schema.safeParseAsync(input, { stopAtFirstIssue: true })

    // Assert
    expect(describeIssues(result)).toStrictEqual([firstIssue])
  })
})
