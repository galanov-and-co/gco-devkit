import { describe, expect, it } from 'vitest';

import { type PageMetaSource, getOGPageMetadata } from './og-image-options';

const projectConfig = { PROJECT_NAME: 'Acme' };

describe('getOGPageMetadata', () => {
  it('resolves title and description from a .meta.ts module', () => {
    const source: PageMetaSource = { meta: { title: 'About Us', description: 'Who we are' } };
    expect(getOGPageMetadata('about', source, projectConfig)).toEqual({
      title: 'About Us',
      description: 'Who we are',
    });
  });

  it('resolves title and description from native md/mdx frontmatter', () => {
    const source: PageMetaSource = { frontmatter: { title: 'Guide', description: 'A guide' } };
    expect(getOGPageMetadata('guide', source, projectConfig)).toEqual({
      title: 'Guide',
      description: 'A guide',
    });
  });

  it('prefers the .meta.ts module over frontmatter when both are present', () => {
    const source: PageMetaSource = {
      meta: { title: 'From meta', description: 'meta desc' },
      frontmatter: { title: 'From frontmatter', description: 'fm desc' },
    };
    expect(getOGPageMetadata('x', source, projectConfig)).toEqual({
      title: 'From meta',
      description: 'meta desc',
    });
  });

  it('falls back to PROJECT_NAME for the index page when metadata is missing', () => {
    expect(getOGPageMetadata('index', {}, projectConfig)).toEqual({
      title: 'Acme',
      description: '',
    });
  });

  it('falls back to an empty title for a non-index page when metadata is missing', () => {
    expect(getOGPageMetadata('about', {}, projectConfig)).toEqual({
      title: '',
      description: '',
    });
  });

  it('uses the PROJECT_NAME fallback when the index page meta title is empty', () => {
    const source: PageMetaSource = { meta: { title: '', description: 'desc' } };
    expect(getOGPageMetadata('index', source, projectConfig)).toEqual({
      title: 'Acme',
      description: 'desc',
    });
  });
});
