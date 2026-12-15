import { z } from '@bpinternal/zui'
import { describe, expect, it, vi } from 'vitest'

import { Tool } from './tool.js'

describe('tools typings', () => {
  it('simple tool with no description', async () => {
    const tool = new Tool({
      name: 'add',
      input: z.object({
        a: z.number(),
        b: z.number(),
      }),
      output: z.number(),
      handler: async ({ a, b }) => {
        return a + b
      },
    })

    const typings = await tool.getTypings()

    expect(typings).toMatchInlineSnapshot(`"declare function add(args: { a: number; b: number }): Promise<number>"`)
  })

  it('shows the fields an object accepts under any other key', async () => {
    const tool = new Tool({
      name: 'update_block',
      input: z
        .object({ id: z.string() })
        .catchall(z.object({ color: z.string().optional() }).describe('Content under the key named by the type'))
        .describe('Put the content under the block type key'),
      handler: async () => null,
    })

    const typings = await tool.getTypings()

    expect(typings).toContain('Put the content under the block type key')
    expect(typings).toContain('Content under the key named by the type')
    expect(typings).toMatch(/\[key: string\]: \{\s*color\?: string/)
  })

  it('keeps named fields valid when their type differs from the catchall', async () => {
    const tool = new Tool({
      name: 'update_page',
      input: z.object({ page_id: z.string(), archived: z.boolean() }).catchall(z.object({ title: z.string() })),
      handler: async () => null,
    })

    const typings = await tool.getTypings()

    expect(typings).toMatch(/\[key: string\]: \{\s*title: string\s*\} \| string \| boolean/)
    expect(typings).toContain('Keys other than page_id, archived take:')
  })

  it('allows undefined in the index signature when a named field is optional', async () => {
    const tool = new Tool({
      name: 'tag',
      input: z.object({ id: z.string().optional() }).catchall(z.number()),
      handler: async () => null,
    })

    expect(await tool.getTypings()).toMatch(/\[key: string\]: number \| string \| undefined/)
  })

  it('does not add an index signature to strict objects', async () => {
    const tool = new Tool({
      name: 'read',
      input: z.object({ id: z.string() }).strict(),
      handler: async () => null,
    })

    expect(await tool.getTypings()).not.toContain('[key: string]')
  })

  it('input as array of number', async () => {
    const tool = new Tool({
      name: 'add',
      input: z.array(z.number()),
      output: z.array(z.number()),
      handler: async (input) => {
        return input
      },
    })

    const typings = await tool.getTypings()

    expect(typings).toMatchInlineSnapshot(`"declare function add(args: number[]): Promise<number[]>"`)
  })

  it('no args, no output', async () => {
    const tool = new Tool({
      name: 'noArgsNoOutput',
      handler: async () => {
        return
      },
    })

    const typings = await tool.getTypings()

    expect(typings).toMatchInlineSnapshot(`"declare function noArgsNoOutput(): Promise<void>"`)
  })

  it('tool returning void is typed as void, not any', async () => {
    const tool = new Tool({
      name: 'performAction',
      description: 'Performs an action with no return value',
      input: z.object({
        actionId: z.string(),
      }),
      output: z.void(),
      handler: async () => {
        // Perform action without returning anything
      },
    })

    const typings = await tool.getTypings()

    // Verify the return type is Promise<void>, not Promise<any>
    expect(typings).toContain('Promise<void>')
    expect(typings).not.toContain('Promise<any>')
    expect(typings).toMatchInlineSnapshot(`
      "/** Performs an action with no return value */
      declare function performAction(args: { actionId: string }): Promise<void>"
    `)
  })

  it('tool description gets added', async () => {
    const tool = new Tool({
      name: 'noArgsNoOutput',
      description: 'This is a test description\nThis is a second line',
      handler: async () => {
        return
      },
    })

    const typings = await tool.getTypings()

    expect(typings).toMatchInlineSnapshot(`
      "/**
       * This is a test description
       * This is a second line
       */
      declare function noArgsNoOutput(): Promise<void>"
    `)
  })

  it('tool with union as params', async () => {
    const tool = new Tool({
      name: 'noArgsNoOutput',
      description: 'This is a test description\nThis is a second line',
      input: z.union([z.object({ a: z.number() }), z.object({ b: z.string() })]),
      handler: async () => {
        return
      },
    })

    const typings = await tool.getTypings()

    expect(typings).toMatchInlineSnapshot(`
      "/**
       * This is a test description
       * This is a second line
       */
      declare function noArgsNoOutput(
        args: { a: number } | { b: string },
      ): Promise<void>"
    `)
  })
})

describe('tools with unique names', () => {
  it('no duplicate names', () => {
    const tools = Tool.withUniqueNames([
      new Tool({ name: 'add', handler: async () => {} }),
      new Tool({ name: 'add', handler: async () => {} }),
      new Tool({ name: 'sub', handler: async () => {} }),
      new Tool({ name: 'add', handler: async () => {} }),
      new Tool({ name: 'sub', handler: async () => {} }),
      new Tool({ name: 'unique', handler: async () => {} }),
    ])

    expect(tools.map((t) => t.name)).toMatchInlineSnapshot(`
      [
        "add1",
        "add2",
        "sub1",
        "add",
        "sub",
        "unique",
      ]
    `)
  })
})

describe('tool default values', () => {
  it('no default value override', async () => {
    let result = -1
    const tool = new Tool({
      name: 'add',
      input: z.object({
        a: z.number(),
        b: z.number(),
      }),
      handler: async ({ a, b }) => {
        result = a + b
      },
    })

    await tool.execute({ a: 1, b: 2 }, { callId: '' })

    expect(result).toBe(3)
  })

  it('tool execution fails if input schema fails validation', async () => {
    let result = -1
    const tool = new Tool({
      name: 'add',
      input: z.object({
        a: z.number().min(2), // a must be greater than 2
        b: z.number(),
      }),
      handler: async ({ a, b }) => {
        result = a + b
      },
    })

    await expect(tool.execute({ a: 1, b: 2 }, { callId: '' })).rejects.toThrowErrorMatchingInlineSnapshot(`
      [Error: Tool "add" received invalid input: [
        {
          "code": "too_small",
          "minimum": 2,
          "type": "number",
          "inclusive": true,
          "exact": false,
          "message": "Number must be greater than or equal to 2",
          "path": [
            "a"
          ]
        }
      ]]
    `)

    expect(result).toBe(-1)
  })

  it('tool execution does not fail if output schema fails validation', async () => {
    let result = -1
    const tool = new Tool({
      name: 'add',
      input: z.object({
        a: z.number(),
        b: z.number(),
      }),
      output: z.number().min(5), // output must be greater than 5
      handler: async ({ a, b }) => {
        result = a + b
        return result
      },
    })

    const output = await tool.execute({ a: 1, b: 2 }, { callId: '' })

    expect(result).toBe(3)
    expect(output).toBe(3)
  })

  it('tool execution swaps input with default values', async () => {
    let result = -1

    const tool = new Tool({
      name: 'add',
      input: z.object({
        a: z.number(),
        b: z.number(),
      }),
      output: z.number(),
      staticInputValues: {
        a: 10,
      },
      handler: async ({ a, b }) => {
        result = a + b
        return result
      },
    })

    const ret = await tool.execute(
      {
        a: 1, // a will be hot swapped with 10
        b: 2, // b remains 2
      },
      { callId: '' }
    )

    expect(result).toBe(12)
    expect(ret).toBe(12)
  })

  it('tool execution swaps input with default values (deeply nested)', async () => {
    let callInputs: any = null
    const tool = new Tool({
      name: 'compute',
      input: z
        .object({
          operation: z.literal('add').or(z.literal('subtract')),
          strings: z.array(z.string()).default([]),
          options: z.object({
            strings: z.array(z.string()).default([]),
            name: z.enum(['foo', 'bar']).optional(),
            enabled: z.boolean().optional().default(false),
            numbers: z.array(z.number()).default([]),
          }),
        })
        .describe('Compute the sum or difference of numbers'),
      output: z.number(),
      staticInputValues: {
        operation: 'add',
        strings: ['charles', 'sells', 'chickens'],
        options: {
          strings: ['another', 'tupple'],
          name: 'foo',
          enabled: true,
          numbers: [10, 20, 30],
        },
      }, // TODO: this has to be implemented elsewhere
      handler: async (input) => {
        callInputs = input
        const { operation, options } = input
        if (operation === 'add') {
          return options.numbers?.reduce((acc, n) => acc + n, 0)
        } else {
          return options.numbers?.reduce((acc, n) => acc - n, 0)
        }
      },
    })

    expect(
      await tool.execute(
        {
          operation: 'subtract', // operation will be hot swapped with 'add'
          strings: [],
          options: {
            numbers: [1, 2, 3],
            enabled: false,
            strings: [],
          },
        },
        { callId: '' }
      )
    ).toBe(60)

    expect(callInputs).toMatchInlineSnapshot(`
      {
        "operation": "add",
        "options": {
          "enabled": true,
          "name": "foo",
          "numbers": [
            10,
            20,
            30,
          ],
          "strings": [
            "another",
            "tupple",
          ],
        },
        "strings": [
          "charles",
          "sells",
          "chickens",
        ],
      }
    `)
  })

  it('tool typings with static input values', async () => {
    const obj = new Tool({
      name: 'add',
      input: z.object({
        a: z.number(),
        b: z.number(),
      }),
      output: z.number(),
      staticInputValues: {
        a: 10,
      },
      handler: async ({ a, b }) => {
        return a + b
      },
    })

    const str = new Tool({
      name: 'str',
      input: z.string(),
      staticInputValues: 'hello',
      handler: async () => {},
    })

    const num = new Tool({
      name: 'num',
      input: z.number(),
      staticInputValues: 42,
      handler: async () => {},
    })

    const arr = new Tool({
      name: 'arr',
      input: z.array(z.string()),
      staticInputValues: ['a', 'b', 'c'],
      handler: async () => {},
    })

    const tuple = new Tool({
      name: 'tuple',
      input: z.tuple([z.string(), z.number()]),
      staticInputValues: ['hello', 42],
      handler: async () => {},
    })

    const bool = new Tool({
      name: 'bool',
      input: z.boolean(),
      staticInputValues: true,
      handler: async () => {},
    })

    const nullable = new Tool({
      name: 'nullable',
      input: z.string().nullable(),
      staticInputValues: null,
      handler: async () => {},
    })

    expect(await obj.getTypings()).toMatchInlineSnapshot(
      `"declare function add(args: { a: 10; b: number }): Promise<number>"`
    )
    expect(await str.getTypings()).toMatchInlineSnapshot(`"declare function str(args: 'hello'): Promise<void>"`)
    expect(await num.getTypings()).toMatchInlineSnapshot(`"declare function num(args: 42): Promise<void>"`)
    expect(await arr.getTypings()).toMatchInlineSnapshot(`"declare function arr(args: ['a', 'b', 'c']): Promise<void>"`)
    expect(await tuple.getTypings()).toMatchInlineSnapshot(
      `"declare function tuple(args: ['hello', 42]): Promise<void>"`
    )
    expect(await bool.getTypings()).toMatchInlineSnapshot(`"declare function bool(args: true): Promise<void>"`)
    expect(await nullable.getTypings()).toMatchInlineSnapshot(
      `"declare function nullable(string | null): Promise<void>"`
    )
  })

  it('tools input schemas', async () => {
    const anySchema = new Tool({
      name: 'anySchema',
      input: z.any(),
      handler: async () => {},
    })

    const unknownSchema = new Tool({
      name: 'unknownSchema',
      input: z.unknown(),
      handler: async () => {},
    })

    const enumSchema = new Tool({
      name: 'enumSchema',
      input: z.enum(['a', 'b', 'c']),
      handler: async () => {},
    })

    const neverSchema = new Tool({
      name: 'neverSchema',
      input: z.never(),
      handler: async () => {},
    })

    const defaultValueSchema = new Tool({
      name: 'defaultValueSchema',
      input: z
        .object({
          a: z.number().default(1),
          b: z.string().default('hello'),
        })
        .nullable()
        .default({ a: 1, b: 'hello' }),
      handler: async () => {},
    })

    expect(await anySchema.clone().getTypings()).toMatchInlineSnapshot(
      `"declare function anySchema(any): Promise<void>"`
    )
    expect(await unknownSchema.clone().getTypings()).toMatchInlineSnapshot(
      `"declare function unknownSchema(unknown): Promise<void>"`
    )
    expect(await enumSchema.clone().getTypings()).toMatchInlineSnapshot(
      `"declare function enumSchema('a' | 'b' | 'c'): Promise<void>"`
    )
    expect(await neverSchema.clone().getTypings()).toMatchInlineSnapshot(
      `"declare function neverSchema(never): Promise<void>"`
    )
    expect(await defaultValueSchema.clone().getTypings()).toMatchInlineSnapshot(`
      "declare function defaultValueSchema(
        { a?: number; b?: string } | null,
      ): Promise<void>"
    `)
  })

  it('tool clone and changing types', async () => {
    let handlers: string[] = []

    const tool = new Tool({
      name: 'add',
      input: z.object({
        a: z.number(),
        b: z.number(),
      }),
      output: z.number(),
      handler: async ({ a, b }) => {
        handlers.push(`tool original`)
        return a + b
      },
    })

    const newTool1 = tool.clone({
      input: (original) => original!.extend({ c: z.number().default(0) }),
      handler: async ({ a, b, c }) => {
        handlers.push(`tool clone 1`)
        return a + b + c
      },
    })

    const newTool2 = tool.clone({
      input: z.null(),
      handler: async () => {
        handlers.push(`tool clone 2`)
        return 0
      },
    })

    const newTool3 = tool.clone({
      output: z.string(),
      handler: async () => {
        handlers.push(`tool clone 3`)
        return '0'
      },
    })

    const newTool4 = tool.clone({
      name: 'add2',
      staticInputValues: {
        a: 1,
      },
    })

    const newTool5 = newTool1.clone({
      name: 'add3',
      staticInputValues: {
        c: 2,
      },
    })

    const newTool6 = tool.clone({
      name: 'addNothing',
      staticInputValues: {},
    })

    expect(await newTool1.getTypings()).toMatchInlineSnapshot(`
      "declare function add(args: {
        a: number
        b: number
        c?: number
      }): Promise<number>"
    `)
    expect(await newTool2.getTypings()).toMatchInlineSnapshot(`"declare function add(null): Promise<number>"`)
    expect(await newTool3.getTypings()).toMatchInlineSnapshot(
      `"declare function add(args: { a: number; b: number }): Promise<string>"`
    )
    expect(await newTool4.getTypings()).toMatchInlineSnapshot(
      `"declare function add2(args: { a: 1; b: number }): Promise<number>"`
    )
    expect(await newTool5.getTypings()).toMatchInlineSnapshot(
      `"declare function add3(args: { a: number; b: number; c: 2 }): Promise<number>"`
    )

    expect(await newTool6.getTypings()).toMatchInlineSnapshot(
      `"declare function addNothing(args: {}): Promise<number>"`
    )

    await tool.execute({ a: 1, b: 2 }, { callId: '' })
    await newTool1.execute({ a: 1, b: 2, c: 3 }, { callId: '' })
    await newTool2.execute(null, { callId: '' })
    await newTool3.execute({ a: 1, b: 2 }, { callId: '' })
    await newTool4.execute({ b: 2, a: 1 }, { callId: '' })
    await newTool5.execute({ a: 1, b: 2, c: 5 }, { callId: '' })
    await newTool6.execute({ a: 1, b: 2 }, { callId: '' })

    expect(handlers).toMatchInlineSnapshot(`
      [
        "tool original",
        "tool clone 1",
        "tool clone 2",
        "tool clone 3",
        "tool original",
        "tool clone 1",
        "tool original",
      ]
    `)
  })

  it('tool retry logic', async () => {
    let attempts: string[] = []

    const tool = new Tool({
      name: 'retryTool',
      input: z.object({
        a: z.number(),
      }),
      output: z.number(),
      handler: async ({ a }) => {
        attempts.push(`attempt with a=${a}`)
        if (attempts.length <= 3) {
          throw new Error(`Simulated error on attempt ${attempts.length}`)
        }
        attempts.push(`SUCCESS attempt with a=${a}`)
        return a * 2
      },
      retry: async ({ input, attempt }) => {
        attempts.push(`retry called for attempt ${attempt} with input=${JSON.stringify(input)}`)
        return true
      },
    })

    const result = await tool.execute({ a: 3 }, { callId: '' })
    expect(result).toBe(6)
    expect(attempts).toMatchInlineSnapshot(`
      [
        "attempt with a=3",
        "retry called for attempt 1 with input={"a":3}",
        "attempt with a=3",
        "retry called for attempt 2 with input={"a":3}",
        "attempt with a=3",
        "SUCCESS attempt with a=3",
      ]
    `)
  })

  it('tool retry logic (2)', async () => {
    let attempts: string[] = []

    const tool = new Tool({
      name: 'retryTool',
      input: z.object({
        a: z.number(),
      }),
      output: z.number(),
      handler: async ({ a }) => {
        attempts.push(`attempt with a=${a}`)
        if (attempts.length <= 3) {
          throw new Error(`Simulated error on attempt ${attempts.length}`)
        }
        attempts.push(`SUCCESS attempt with a=${a}`)
        return a * 2
      },
      retry: async ({ input, attempt }) => {
        attempts.push(`retry called for attempt ${attempt} with input=${JSON.stringify(input)}`)
        return attempt < 2
      },
    })

    await expect(() => tool.execute({ a: 3 }, { callId: '' })).rejects.toThrow()
    expect(attempts).toMatchInlineSnapshot(`
      [
        "attempt with a=3",
        "retry called for attempt 1 with input={"a":3}",
        "attempt with a=3",
        "retry called for attempt 2 with input={"a":3}",
      ]
    `)
  })
})

describe('tool schema fidelity', () => {
  it('runs input refinements before invoking a business handler', async () => {
    const handler = vi.fn(async (input: string) => input)
    const tool = new Tool({
      name: 'save',
      input: z.string().refine((value): boolean => value === 'valid', 'Use a valid name'),
      handler,
    })
    const outcome = await tool.execute('invalid', { callId: 'invalid' }).catch((error: unknown) => error)
    expect.soft(handler).not.toHaveBeenCalled()
    expect(outcome).toBeInstanceOf(Error)
  })

  it('passes normalized input to the handler', async () => {
    const tool = new Tool({ name: 'save', input: z.string().trim(), handler: async (input) => input })
    expect(await tool.execute(' valid ', { callId: 'normalize' })).toBe('valid')
  })

  it('keeps handler output intact even when the documented output schema omits fields', async () => {
    const output = { id: 'order-42', receipt: { charged: true } }
    const tool = new Tool({ name: 'createOrder', output: z.object({ id: z.string() }), handler: async () => output })
    expect(await tool.execute(undefined, { callId: 'order' })).toStrictEqual(output)
  })
})

describe('schema effects through tool configuration', () => {
  it('retains async refinements when cloning a tool and applying static inputs', async () => {
    const input = z
      .object({ name: z.string().trim(), tenant: z.string() })
      .refine(async ({ name, tenant }) => name === 'valid' && tenant === 'trusted', 'Invalid account')
    const handler = vi.fn(async (value: z.infer<typeof input>) => value)
    const tool = new Tool({ name: 'save', input, handler })
      .clone({ name: 'saveTrusted' })
      .setStaticInputValues({ tenant: 'trusted' })

    await expect(tool.execute({ name: 'invalid', tenant: 'trusted' }, { callId: 'invalid' })).rejects.toThrow(
      'Invalid account'
    )
    expect(handler).not.toHaveBeenCalled()
    await expect(tool.execute({ name: ' valid ', tenant: 'untrusted' }, { callId: 'valid' })).resolves.toEqual({
      name: 'valid',
      tenant: 'trusted',
    })
    expect(handler).toHaveBeenCalledOnce()
  })

  it('does not run output transforms or normalize handler results', async () => {
    const transform = vi.fn((value: string) => value.trim())
    const tool = new Tool({ name: 'read', output: z.string().transform(transform), handler: async () => ' raw ' })
    expect(await tool.execute(undefined, { callId: 'read' })).toBe(' raw ')
    expect(transform).not.toHaveBeenCalled()
  })
})
