// Minimal zod stub for fixture type-checking
declare namespace z {
  type infer<T> = T extends ZodType<infer U> ? U : never;
  interface ZodType<Output> {
    _output: Output;
    optional(): ZodOptional<this>;
  }
  interface ZodOptional<T extends ZodType<unknown>> extends ZodType<
    T["_output"] | undefined
  > {}
  interface ZodObject<
    Shape extends Record<string, ZodType<unknown>>,
  > extends ZodType<{ [K in keyof Shape]: Shape[K]["_output"] }> {}
  interface ZodString extends ZodType<string> {}
  interface ZodBoolean extends ZodType<boolean> {}
  function object<Shape extends Record<string, ZodType<unknown>>>(
    shape: Shape,
  ): ZodObject<Shape>;
  function string(): ZodString;
  function boolean(): ZodBoolean;
}
export { z };
