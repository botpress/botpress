import * as utils from '../../../utils'
import { ZodError } from '../../error'
import { is } from '../../guards'
import { builders } from '../../internal-builders'
import type {
  DefaultZodUnionOptions,
  IZodUnion,
  IZodType,
  ZodUnionDef,
  ZodUnionOptions,
  ZodIssue,
  ParseContext,
  ParseInput,
  ParseReturnType,
  SyncParseReturnType,
  InvalidParseReturnType,
  DirtyParseReturnType,
} from '../../typings'
import { ZodBaseTypeImpl, addIssueToContext, shouldStopParsing } from '../basetype'

export class ZodUnionImpl<T extends ZodUnionOptions = DefaultZodUnionOptions>
  extends ZodBaseTypeImpl<T[number]['_output'], ZodUnionDef<T>, T[number]['_input']>
  implements IZodUnion<T>
{
  dereference(defs: Record<string, IZodType>): IZodType {
    const options = this._def.options.map((option) => option.dereference(defs)) as [IZodType, IZodType, ...IZodType[]]
    return new ZodUnionImpl({
      ...this._def,
      options,
    })
  }

  _getReferences(visiting: Set<symbol>): string[] {
    return utils.fn.unique(
      this._def.options.reduce<string[]>((acc, option) => {
        return [...acc, ...option._getReferences(visiting)]
      }, [])
    )
  }

  clone(): IZodUnion<T> {
    const options = this._def.options.map((option) => option.clone()) as utils.types.Writeable<T>
    return new ZodUnionImpl({
      ...this._def,
      options: options as T,
    })
  }

  _parse(input: ParseInput): ParseReturnType<this['_output']> {
    const { ctx } = this._processInputParams(input)
    const options = this._def.options

    function handleResults(results: { ctx: ParseContext; result: SyncParseReturnType }[]): SyncParseReturnType {
      // return first issue-free validation if it exists
      for (const result of results) {
        if (result.result.status === 'valid') {
          return result.result
        }
      }

      for (const result of results) {
        if (result.result.status === 'dirty') {
          // add issues from dirty option
          _moveIssues({ from: result.ctx, to: ctx })
          return result.result
        }
      }

      if (shouldStopParsing(ctx)) {
        return { status: 'aborted' }
      }

      const unionErrors = results.map((result) => new ZodError(result.ctx.common.issues))

      addIssueToContext(ctx, {
        code: 'invalid_union',
        unionErrors,
      })
      return { status: 'aborted' }
    }

    if (ctx.common.async) {
      return Promise.all(
        options.map(async (option) => {
          const childCtx: ParseContext = {
            ...ctx,
            common: {
              ...ctx.common,
              issues: [],
            },
            parent: null,
          }
          return {
            result: await option._parseAsync({
              data: ctx.data,
              path: ctx.path,
              parent: childCtx,
            }),
            ctx: childCtx,
          }
        })
      ).then(handleResults)
    } else {
      let dirty: undefined | { result: DirtyParseReturnType; ctx: ParseContext } = undefined
      const issues: ZodIssue[][] = []
      for (const option of options) {
        const childCtx: ParseContext = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: [],
          },
          parent: null,
        }
        const result = option._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: childCtx,
        })

        if (result.status === 'valid') {
          return result
        } else if (result.status === 'dirty' && !dirty) {
          dirty = { result, ctx: childCtx }
        }

        if (childCtx.common.issues.length) {
          issues.push(childCtx.common.issues)
        }
      }

      if (dirty) {
        _moveIssues({ from: dirty.ctx, to: ctx })
        return dirty.result
      }

      if (shouldStopParsing(ctx)) {
        return { status: 'aborted' } satisfies InvalidParseReturnType
      }

      const unionErrors = issues.map((issues) => new ZodError(issues))
      addIssueToContext(ctx, {
        code: 'invalid_union',
        unionErrors,
      })

      return { status: 'aborted' } satisfies InvalidParseReturnType
    }
  }

  get options() {
    return this._def.options
  }

  isEqual(schema: IZodType): boolean {
    if (!(schema instanceof ZodUnionImpl)) return false

    const compare = (a: IZodType, b: IZodType) => a.isEqual(b)
    const thisOptions = new utils.ds.CustomSet<IZodType>([...this._def.options], { compare })
    const thatOptions = new utils.ds.CustomSet<IZodType>([...schema._def.options], { compare })

    return thisOptions.isEqual(thatOptions)
  }

  mandatory(): IZodType {
    const options = this._def.options.filter((o) => !is.zuiUndefined(o)).map((option) => option.mandatory())

    const [first, second, ...others] = options
    if (!first) {
      return builders.never({
        ...this._def,
      })
    }
    if (!second) {
      return first
    }
    return new ZodUnionImpl({
      ...this._def,
      options: [first, second, ...others],
    })
  }
}

const _moveIssues = ({ from, to }: { from: ParseContext; to: ParseContext }): void => {
  for (const issue of from.common.issues) {
    if (shouldStopParsing(to)) {
      return
    }

    to.common.issues.push(issue)
  }
}
