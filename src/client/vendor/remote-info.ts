/*
 * Lazy assembly of generated Remote definitions using caller-supplied Zod; no runtime imports.
 *
 * Adapted from @deepseek-ai/dsh-typert-protocol@0.4.0-rc.1 (src/remote-info.ts).
 * Copyright (c) 2026 DeepSeek. MIT License; see LICENSE-typert-protocol.txt beside
 * this file. Local changes: the dependency on the protocol package's type-only
 * module was removed so the file type-checks inside this standalone bundle, and
 * the spec/Zod inputs are intentionally untyped.
 */

/** The shape the Client Remote service consumes from a generated contribution. */
export interface TypertRemoteInfo {
  readonly package: string
  readonly descriptors: readonly unknown[]
  readonly methods: Readonly<Record<string, unknown>>
}

interface Index {
  descriptors: unknown[]
  methods: Record<string, unknown>
}

/**
 * Retain one generated definition per endpoint without constructing parsers or projections.
 * The class instance builds its shared descriptor/method index on first access;
 * input schemas and JSON Schema projections are cached only when requested.
 * @param spec - compiler-produced method facts and Zod factories.
 * @param zod - the generated artifact's Zod runtime for named-input parsers.
 * @returns a lazy, mountable info instance with no registration or transport effects.
 */
export function createTypertRemoteInfo(spec: any, zod: any): TypertRemoteInfo {
  return new RemoteInfo(spec, zod)
}

class RemoteInfo implements TypertRemoteInfo {
  private index: Index | undefined = undefined

  constructor(private readonly spec: any, private readonly zod: any) {}

  get package(): string { return this.spec.package }
  get descriptors(): readonly unknown[] { return this.resolve().descriptors }
  get methods(): Readonly<Record<string, unknown>> { return this.resolve().methods }

  private resolve(): Index {
    if (this.index !== undefined) return this.index
    const zod = this.zod
    const descriptors: unknown[] = []
    const methods: Record<string, unknown> = Object.create(null) as Record<string, unknown>
    for (const [endpoint, definition] of Object.entries(this.spec.methods as Record<string, any>)) {
      const separator = endpoint.indexOf('/')
      const namespace = endpoint.slice(0, separator)
      const method = endpoint.slice(separator + 1)
      const parameters = definition.parameters.map((parameter: any) => ({ ...parameter, wire: parameter.wire ?? parameter.name }))
      const descriptor: Record<string, any> = {
        ...definition,
        id: `${this.spec.package}#${endpoint}`,
        namespace,
        method,
        parameters,
        result: definition.result.description === undefined ? definition.result : new ResultValue(definition.result),
      }
      if (definition.invocation.kind === 'direct') {
        const inputs: unknown[] = []
        Object.assign(descriptor, {
          input(options?: { strict?: boolean }): unknown {
            const strict = options?.strict === true
            return inputs[strict ? 1 : 0] ??= new NamedInput(parameters, strict, zod)
          },
          invoke(remote: any, input: Record<string, unknown>, signal?: AbortSignal): unknown {
            const values = parameters.map((parameter: any) => input[parameter.wire])
            if (definition.cancellation !== undefined) values.push(signal)
            // Namespace access retains the Gateway's mount checks and scoped receiver policy.
            const receiver = Reflect.get(remote, namespace)
            const call = Reflect.get(receiver, method)
            return (call as (...args: unknown[]) => unknown).apply(receiver, values)
          },
        })
        methods[endpoint] = descriptor
      }
      descriptors.push(descriptor)
    }
    this.index = { descriptors, methods }
    return this.index
  }
}

function optional(parameter: any): boolean {
  return parameter.source === 'json' && parameter.acceptsUndefined === true
}

class NamedInput {
  private schema: unknown = undefined
  private projection: { jsonSchema?: unknown; jsonSchemaError?: string } | undefined = undefined

  constructor(private readonly parameters: any[], private readonly strict: boolean, private readonly zod: any) {}

  private codec(parameter: any): any {
    return this.strict ? parameter.strictCodec : parameter.codec
  }

  create(): unknown {
    const schema = this.zod.strictObject(Object.fromEntries(this.parameters.map((parameter: any) => {
      const value = this.codec(parameter).create()
      return [parameter.wire, optional(parameter) ? value.optional() : value.nonoptional()]
    })))
    this.schema = schema
    return schema
  }

  get jsonSchema(): unknown { return this.project().jsonSchema }
  get jsonSchemaError(): string | undefined { return this.project().jsonSchemaError }

  private project(): { jsonSchema?: unknown; jsonSchemaError?: string } {
    if (this.projection !== undefined) return this.projection
    const unavailable = this.parameters.find((parameter: any) => this.codec(parameter).jsonSchema === undefined)
    if (unavailable !== undefined) {
      this.projection = { jsonSchemaError: this.codec(unavailable).jsonSchemaError ?? `No JSON Schema for parameter ${unavailable.wire}` }
      return this.projection
    }
    this.projection = {
      jsonSchema: {
        type: 'object',
        properties: Object.fromEntries(this.parameters.map((parameter: any) => [parameter.wire, {
          ...this.codec(parameter).jsonSchema,
          ...(parameter.description === undefined ? {} : { description: parameter.description }),
        }])),
        required: this.parameters.filter((parameter: any) => !optional(parameter)).map((parameter: any) => parameter.wire),
        additionalProperties: false,
      },
    }
    return this.projection
  }
}

class ResultValue {
  private projection: { value: unknown } | undefined = undefined

  constructor(private readonly spec: any) {}

  get mode(): string { return this.spec.mode }
  get typeSymbol(): string { return this.spec.typeSymbol }
  get create(): () => unknown { return this.spec.create }
  get decode(): unknown { return this.spec.decode }
  get encode(): unknown { return this.spec.encode }
  get description(): string | undefined { return this.spec.description }
  get jsonSchemaError(): string | undefined { return this.spec.jsonSchemaError }
  get jsonSchema(): unknown {
    if (this.projection === undefined) {
      const schema = this.spec.jsonSchema
      this.projection = { value: schema === undefined ? undefined : { ...schema, description: this.spec.description } }
    }
    return this.projection.value
  }
}
