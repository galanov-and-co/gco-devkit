import { z } from 'zod';

export const KNOWN_FRONTMATTER_FIELDS = ['description', 'project-guide-inline', 'related'] as const;

export const FrontmatterSchema = z
  .object({
    description: z.string().min(1),
    'project-guide-inline': z.boolean().optional(),
    related: z.array(z.string()).optional(),
  })
  .passthrough();

export type Frontmatter = z.infer<typeof FrontmatterSchema>;
