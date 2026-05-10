export type Severity = 'error' | 'warn';

export interface ValidationIssue {
  path: string;
  line?: number;
  severity: Severity;
  code: string;
  message: string;
}

export interface ValidateOptions {
  allowPlanning?: boolean;
}

export interface FileInfo {
  absPath: string;
  relPath: string;
  category: 'rules' | 'how-to' | 'overview' | 'planning';
  scope: string | null;
  isScope: boolean;
  raw: string;
  body: string;
  frontmatter: Record<string, unknown> | null;
  inlineFlag: boolean;
  bodyLineOffset: number;
}
