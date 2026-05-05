import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Eta } from 'eta';

/** Context passed to every template render. */
export interface TemplateContext {
  projectName: string;
  org: string;
  orgRepo: string;
  domain: string;
  componentName?: string;
  componentPath?: string;
  components?: string[];
  hasComponentType?: Record<string, boolean>;
}

/**
 * Eta instance configured with `<%` / `%>` delimiters and `it.` variable prefix.
 * Using these delimiters avoids conflicts with `{{ }}` syntax used in config files.
 */
const eta = new Eta({
  tags: ['<%', '%>'],
  varName: 'it',
  autoEscape: false,
});

/**
 * Render a template file against the given context.
 *
 * - Files with a `.eta` extension are rendered with Eta.
 * - All other files are returned verbatim (no interpolation).
 */
export async function renderTemplate(
  templatePath: string,
  context: TemplateContext,
): Promise<string> {
  const source = await readFile(templatePath, 'utf-8');

  if (path.extname(templatePath) === '.eta') {
    const rendered = eta.renderString(source, context);
    return rendered;
  }

  return source;
}
