import * as utils from '../../../utils'
import type { IZodMap, IZodType, ZodMapDef, ParseInput, ParseReturnType, SyncParseReturnType } from '../../typings'
import {
  ParseInputLazyPath,
  ZodBaseTypeImpl,
  addIssueToContext,
  shouldStopParsing,
  parseChildrenInTurn,
} from '../basetype'

export class ZodMapImpl<Key extends IZodType = IZodType, Value extends IZodType = IZodType>
  extends ZodBaseTypeImpl<
    Map<Key['_output'], Value['_output']>,
    ZodMapDef<Key, Value>,
    Map<Key['_input'], Value['_input']>
  >
  implements IZodMap<Key, Value>
{
  get keySchema() {
    return this._def.keyType
  }
  get valueSchema() {
    return this._def.valueType
  }

  dereference(defs: Record<string, IZodType>): ZodBaseTypeImpl {
    const keyType = this._def.keyType.dereference(defs)
    const valueType = this._def.valueType.dereference(defs)
    return new ZodMapImpl({
      ...this._def,
      keyType,
      valueType,
    })
  }

  _getReferences(visiting: Set<symbol>): string[] {
    return utils.fn.unique([
      ...this._def.keyType._getReferences(visiting),
      ...this._def.valueType._getReferences(visiting),
    ])
  }

  clone(): IZodMap<Key, Value> {
    return new ZodMapImpl({
      ...this._def,
      keyType: this._def.keyType.clone() as Key,
      valueType: this._def.valueType.clone() as Value,
    })
  }

  _parse(input: ParseInput): ParseReturnType<this['_output']> {
    const { status, ctx } = this._processInputParams(input)
    if (ctx.parsedType !== 'map') {
      addIssueToContext(ctx, {
        code: 'invalid_type',
        expected: 'map',
        received: ctx.parsedType,
      })
      return { status: 'aborted' }
    }

    const keyType = this._def.keyType
    const valueType = this._def.valueType

    const mergeMapEntries = (
      entries: { key: SyncParseReturnType; value: SyncParseReturnType }[]
    ): SyncParseReturnType => {
      const finalMap = new Map()
      for (const { key, value } of entries) {
        if (key.status === 'aborted' || value.status === 'aborted') {
          return { status: 'aborted' }
        }
        if (key.status === 'dirty' || value.status === 'dirty') {
          status.dirty()
        }

        finalMap.set(key.value, value.value)
      }
      return { status: status.value, value: finalMap }
    }

    if (ctx.common.async && ctx.common.stopAtFirstIssue) {
      return parseChildrenInTurn({
        ctx,
        items: ctx.data as Map<unknown, unknown>,
        parseItem: ({ item: [key, value], index }) =>
          Promise.all([
            keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, [index, 'key'])),
            valueType._parse(new ParseInputLazyPath(ctx, value, ctx.path, [index, 'value'])),
          ]).then(([keyResult, valueResult]) => ({ key: keyResult, value: valueResult })),
        mergeResults: mergeMapEntries,
      })
    }

    const pairs: { key: ParseReturnType; value: ParseReturnType }[] = []
    for (const [key, value] of ctx.data as Map<unknown, unknown>) {
      if (shouldStopParsing(ctx)) {
        return { status: 'aborted' }
      }

      const index = pairs.length
      pairs.push({
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, [index, 'key'])),
        value: valueType._parse(new ParseInputLazyPath(ctx, value, ctx.path, [index, 'value'])),
      })
    }

    if (ctx.common.async) {
      const finalMap = new Map()
      return Promise.resolve().then(async () => {
        for (const pair of pairs) {
          const key = await pair.key
          const value = await pair.value
          if (key.status === 'aborted' || value.status === 'aborted') {
            return { status: 'aborted' }
          }
          if (key.status === 'dirty' || value.status === 'dirty') {
            status.dirty()
          }

          finalMap.set(key.value, value.value)
        }
        return { status: status.value, value: finalMap }
      })
    } else {
      return mergeMapEntries(pairs as { key: SyncParseReturnType; value: SyncParseReturnType }[])
    }
  }
  isEqual(schema: IZodType): boolean {
    if (!(schema instanceof ZodMapImpl)) return false
    if (!this._def.keyType.isEqual(schema._def.keyType)) return false
    if (!this._def.valueType.isEqual(schema._def.valueType)) return false
    return true
  }
}
