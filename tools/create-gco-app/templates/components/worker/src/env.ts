import { z } from 'zod';

/**
 * Zod schema for Cloudflare Worker environment bindings.
 * Add KV, D1, R2, and secret bindings here as the project grows.
 */
export const envSchema = z.object({
  DB: z.custom<D1Database>((val) => val !== undefined && val !== null, {
    message: 'DB binding is required',
  }),
  // Example bindings (uncomment as needed):
  // API_KEY: z.string().min(1, 'API_KEY is required'),
  // MY_KV: z.custom<KVNamespace>(),
  // MY_BUCKET: z.custom<R2Bucket>(),
});

/** Validated environment type inferred from the Zod schema */
export type Env = z.infer<typeof envSchema>;

/**
 * Validates the Worker environment bindings against the schema.
 * Throws a descriptive error if required bindings are missing.
 */
export function validateEnv(env: unknown): Env {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Environment validation failed:\n${issues}`);
  }
  return result.data;
}

/** Hono app bindings combining Cloudflare env with request-scoped context variables. */
export interface AppBindings {
  Bindings: Omit<Env, 'DB'>;
  Variables: {
    /** D1 database session created by d1SessionMiddleware (read replication). */
    d1: D1Database;
  };
}
