// The live cases' nonce: what a case checks the model was given, absent from every prompt that does not deliver it.
// Two random dictionary words a model copies whole, where a hex string lost its last digit (codex L15, 2026-10-05).
import { randomInt } from 'node:crypto';

/** Upper case, as models copy it unchanged; none a prefix of another, so a cut-short word is no other word. */
export const NONCE_WORDS: readonly string[] = [
  'AMBER',
  'ANVIL',
  'BADGER',
  'BAMBOO',
  'BEACON',
  'BISCUIT',
  'CACTUS',
  'CANYON',
  'CARDINAL',
  'CEDAR',
  'CINDER',
  'COBALT',
  'COMET',
  'CORAL',
  'CRICKET',
  'DAHLIA',
  'DOLPHIN',
  'EMBER',
  'FALCON',
  'FERN',
  'FJORD',
  'GALLEON',
  'GARNET',
  'GLACIER',
  'GOBLET',
  'GRANITE',
  'HARBOR',
  'HAZEL',
  'HERON',
  'IGLOO',
  'INDIGO',
  'JASPER',
  'JUNIPER',
  'KESTREL',
  'LANTERN',
  'LILAC',
  'LOBSTER',
  'MAGNET',
  'MANGO',
  'MAPLE',
  'MEADOW',
  'MOSAIC',
  'NUTMEG',
  'OCELOT',
  'ORCHID',
  'OTTER',
  'PAPRIKA',
  'PEBBLE',
  'PELICAN',
  'QUARTZ',
  'QUILL',
  'RAVEN',
  'SAFFRON',
  'SEQUOIA',
  'SPARROW',
  'TEMPEST',
  'THISTLE',
  'TOPAZ',
  'TUNDRA',
  'UMBER',
  'VELVET',
  'WALRUS',
  'YARROW',
  'ZEPHYR',
];

const issued = new Set<string>();

/** Two different words joined by a hyphen, never one this run already gave. */
export function nonce(): string {
  for (;;) {
    const first = randomInt(NONCE_WORDS.length);
    const second = (first + 1 + randomInt(NONCE_WORDS.length - 1)) % NONCE_WORDS.length;
    const word = `${NONCE_WORDS[first]!}-${NONCE_WORDS[second]!}`;
    if (!issued.has(word)) {
      issued.add(word);
      return word;
    }
  }
}
