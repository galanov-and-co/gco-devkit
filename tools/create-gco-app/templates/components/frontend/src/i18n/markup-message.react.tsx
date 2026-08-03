/**
 * Framework-neutral catalogs may carry semantic inline markup.  React renders
 * it through Paraglide's adapter rather than parsing HTML or concatenating
 * translated fragments.  The companion unit test is deliberately the consumer:
 * this is a reference shape for a future React island, not a second island
 * permanently shipped by the static-first starter.
 */

import { ParaglideMessage } from '@inlang/paraglide-js-react';
import type { ReactNode } from 'react';

import { m } from '@/paraglide/messages.js';

export function MarkupMessageExample(): ReactNode {
  return (
    <ParaglideMessage
      message={m['home.markupExample']}
      markup={{ strong: ({ children }) => <strong>{children}</strong> }}
    />
  );
}
