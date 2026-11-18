/** The kept language, over an in-memory `expo-file-system`. */
import { readStored, writeStored } from '@/utils/i18n/storage';

const mockFiles = new Map<string, string>();

jest.mock('expo-file-system', () => ({
  Paths: { document: 'file:///document' },
  File: class {
    private readonly uri: string;
    constructor(...parts: string[]) {
      this.uri = parts.join('/');
    }
    get exists(): boolean {
      return mockFiles.has(this.uri);
    }
    create(): void {
      mockFiles.set(this.uri, '');
    }
    textSync(): string {
      return mockFiles.get(this.uri) ?? '';
    }
    writeSync(text: string): void {
      if (!mockFiles.has(this.uri)) throw new Error('no such file');
      mockFiles.set(this.uri, text);
    }
  },
}));

const URI = 'file:///document/language.json';

beforeEach(() => mockFiles.clear());

describe('language storage', () => {
  it('reads nothing before a choice', () => {
    expect(readStored()).toEqual({});
  });

  it('keeps a choice and merges later changes into it', () => {
    writeStored({ language: 'fr' });
    expect(readStored()).toEqual({ language: 'fr' });
    writeStored({ restartedFor: 'rtl' });
    expect(readStored()).toEqual({ language: 'fr', restartedFor: 'rtl' });
    writeStored({ restartedFor: undefined });
    expect(readStored()).toEqual({ language: 'fr' });
  });

  it.each([['not json'], ['null'], ['42'], ['{"language":7,"restartedFor":"up"}']])(
    'reads nothing usable from %s',
    (text) => {
      mockFiles.set(URI, text);
      expect(readStored()).toEqual({});
    },
  );
});
