/**
 * Minimal ambient declaration for the `zod` module, which is external to the
 * client bundle and supplied by the DSH shell's shared module table at runtime.
 * Only the generated speech Remote artifact imports it; no code in this package
 * validates or constructs schemas itself.
 */
declare module 'zod' {
  export const z: any
  export namespace z {
    type ZodType<T = unknown> = any
    type ZodTypeAny = any
  }
}
