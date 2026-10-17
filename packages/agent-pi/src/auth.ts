/** What Pi takes: a provider's API key, given in code. It reads none from the environment (D15). */
export interface PiAuth {
  /** The provider the key is for, by its name in the core's declarations. */
  readonly provider: string;
  readonly apiKey: string;
}

export interface PiOptions {
  readonly auth: PiAuth;
}
