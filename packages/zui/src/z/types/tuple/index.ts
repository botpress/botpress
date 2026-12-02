import * as utils from '../../../utils'
import type {
  IZodTuple,
  IZodType,
  ZodTupleDef,
  OutputTypeOfTupleWithRest,
  InputTypeOfTupleWithRest,
  ParseInput,
  ParseReturnType,
  SyncParseReturnType,
} from '../../typings'
import {
  ParseInputLazyPath,
  addIssueToContext,
  shouldStopParsing,
  parseChildrenInTurn,
  ParseStatus,
  ZodBaseTypeImpl,
} from '../basetype'

export class ZodTupleImpl<
  T extends [IZodType, ...IZodType[]] | [] = [IZodType, ...IZodType[]],
  Rest extends IZodType | null = null,
>
  extends ZodBaseTypeImpl<OutputTypeOfTupleWithRest<T, Rest>, ZodTupleDef<T, Rest>, InputTypeOfTupleWithRest<T, Rest>>
  implements IZodTuple<T, Rest>
{
  dereference(defs: Record<string, IZodType>): IZodType {
    const items = this._def.items.map((item) => item.dereference(defs)) as [IZodType, ...IZodType[]]
    const rest = this._def.rest ? this._def.rest.dereference(defs) : null
    return new ZodTupleImpl({
      ...this._def,
      items,
      rest,
    })
  }

  _getReferences(visiting: Set<symbol>): string[] {
    return utils.fn.unique([
      ...this._def.items.flatMap((item) => item._getReferences(visiting)),
      ...(this._def.rest ? this._def.rest._getReferences(visiting) : []),
    ])
  }

  clone(): IZodTuple<T, Rest> {
    const items = this._def.items.map((item) => item.clone()) as [IZodType, ...IZodType[]]
    const rest = this._def.rest ? this._def.rest.clone() : null
    return new ZodTupleImpl({
      ...this._def,
      items: items as T,
      rest: rest as Rest,
    })
  }

  _parse(input: ParseInput): ParseReturnType<this['_output']> {
    const { status, ctx } = this._processInputParams(input)
    if (ctx.parsedType !== 'array') {
      addIssueToContext(ctx, {
        code: 'invalid_type',
        expected: 'array',
        received: ctx.parsedType,
      })
      return { status: 'aborted' }
    }

    if (ctx.data.length < this._def.items.length) {
      addIssueToContext(ctx, {
        code: 'too_small',
        minimum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: 'array',
      })

      return { status: 'aborted' }
    }

    const rest = this._def.rest

    if (!rest && ctx.data.length > this._def.items.length) {
      addIssueToContext(ctx, {
        code: 'too_big',
        maximum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: 'array',
      })
      status.dirty()
    }

    if (ctx.common.async && ctx.common.stopAtFirstIssue) {
      return parseChildrenInTurn({
        ctx,
        items: rest ? ctx.data : ctx.data.slice(0, this._def.items.length),
        parseItem: ({ item, index }) =>
          (this._def.items[index] ?? rest)!._parse(new ParseInputLazyPath(ctx, item, ctx.path, index)),
        mergeResults: (results) => ParseStatus.mergeArray(status, results),
      })
    }

    const items: ParseReturnType[] = []
    for (let itemIndex = 0; itemIndex < ctx.data.length; itemIndex++) {
      const schema = this._def.items[itemIndex] || this._def.rest
      if (!schema) {
        break
      }

      if (shouldStopParsing(ctx)) {
        return { status: 'aborted' }
      }

      items.push(schema._parse(new ParseInputLazyPath(ctx, ctx.data[itemIndex], ctx.path, itemIndex)))
    }

    if (ctx.common.async) {
      return Promise.all(items).then((results) => {
        return ParseStatus.mergeArray(status, results)
      })
    } else {
      return ParseStatus.mergeArray(status, items as SyncParseReturnType[])
    }
  }

  get items() {
    return this._def.items
  }

  rest<Rest extends IZodType>(rest: Rest): IZodTuple<T, Rest> {
    return new ZodTupleImpl({
      ...this._def,
      rest,
    })
  }

  isEqual(schema: IZodType): boolean {
    if (!(schema instanceof ZodTupleImpl)) return false
    if (!this._restEquals(schema)) return false

    const compare = (a: IZodType, b: IZodType) => a.isEqual(b)
    const thisItems = new utils.ds.CustomSet<IZodType>(this._def.items, { compare })
    const schemaItems = new utils.ds.CustomSet<IZodType>(schema._def.items, { compare })
    return thisItems.isEqual(schemaItems)
  }

  private _restEquals(schema: ZodTupleImpl) {
    if (this._def.rest === null) {
      return schema._def.rest === null
    }
    return schema._def.rest !== null && this._def.rest.isEqual(schema._def.rest)
  }
}
