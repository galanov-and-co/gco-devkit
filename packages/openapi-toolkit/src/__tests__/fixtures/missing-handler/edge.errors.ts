export interface RequestValidationError {
  error: string;
  detail: string;
  fields: Record<string, string>;
}
