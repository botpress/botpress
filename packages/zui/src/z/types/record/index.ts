import * as utils from '../../../utils'
import type {
  IZodRecord,
  IZodType,
  KeySchema,
  RecordType,
  ZodRecordDef,
  ParseInput,
  ParseReturnType,
} from '../../typings'
import {
  ParseInputLazyPath,
  ZodBaseTypeImpl,
  addIssueToContext,
  shouldStopParsing,
  parseChildrenInTurn,
  ParseStatus,
  type MergeObjectPair,
} from '../basetype'

export class ZodRecordImpl<Key extends KeySchema = KeySchema, Value extends IZodType = IZodType>
  extends ZodBaseTypeImpl<
    RecordType<Key['_output'], Value['_output']>,
    ZodRecordDef<Key, Value>,
    RecordType<Key['_input'], Value['_input']>
  >
  implements IZodRecord<Key, Value>
{
  get keySchema() {
    return this._def.keyType
  }
  get valueSchema() {
    return this._def.valueType
  }

  dereference(defs: Record<string, IZodType>): IZodType {
    const keyType = this._def.keyType.dereference(defs)
    const valueType = this._def.valueType.dereference(defs)
    return new ZodRecordImpl({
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

  clone(): IZodRecord<Key, Value> {
    return new ZodRecordImpl({
      ...this._def,
      keyType: this._def.keyType.clone() as Key,
      valueType: this._def.valueType.clone() as Value,
    })
  }

  _parse(input: ParseInput): ParseReturnType<this['_output']> {
    const { status, ctx } = this._processInputParams(input)
    if (ctx.parsedType !== 'object') {
      addIssueToContext(ctx, {
        code: 'invalid_type',
        expected: 'object',
        received: ctx.parsedType,
      })
      return { status: 'aborted' }
    }

    const keyType = this._def.keyType
    const valueType = this._def.valueType

    if (ctx.common.async && ctx.common.stopAtFirstIssue) {
      const keys: string[] = []
      for (const key in ctx.data) {
        keys.push(key)
      }

      return parseChildrenInTurn({
        ctx,
        items: keys,
        parseItem: ({ item: key }) =>
          Promise.all([
            keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, key)),
            valueType._parse(new ParseInputLazyPath(ctx, ctx.data[key], ctx.path, key)),
          ]).then(([keyResult, valueResult]) => ({ key: keyResult, value: valueResult })),
        mergeResults: (entries) => ParseStatus.mergeObjectSync(status, entries),
      })
    }

    const pairs: {
      key: ParseReturnType
      value: ParseReturnType
    }[] = []

    for (const key in ctx.data) {
      if (shouldStopParsing(ctx)) {
        return { status: 'aborted' }
      }

      pairs.push({
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, key)),
        value: valueType._parse(new ParseInputLazyPath(ctx, ctx.data[key], ctx.path, key)),
      })
    }

    if (ctx.common.async) {
      return ParseStatus.mergeObjectAsync(status, pairs)
    } else {
      return ParseStatus.mergeObjectSync(status, pairs as MergeObjectPair[])
    }
  }

  get element() {
    return this._def.valueType
  }

  isEqual(schema: IZodType): boolean {
    if (!(schema instanceof ZodRecordImpl)) return false
    if (!this._def.keyType.isEqual(schema._def.keyType)) return false
    if (!this._def.valueType.isEqual(schema._def.valueType)) return false
    return true
  }
}
