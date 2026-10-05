// The live tier's recording `fetch` for Pi: the recorder (pi-recorder.ts) on the logging `fetch` (setup.ts), and what
// a case reads from that log.
import { piRecorderOn, CHAT_PATH, type PiRecorder } from './pi-recorder.js';
import { fetched, liveFetch, type Fetched } from './setup.js';

export * from './pi-recorder.js';

/** Whether a logged request is a chat request, and to fal's endpoint rather than a local port. */
export const isChat = (entry: Pick<Fetched, 'url'>): boolean => entry.url.endsWith(CHAT_PATH);
export const toFal = (entry: Pick<Fetched, 'url'>): boolean =>
  new URL(entry.url).hostname === 'fal.run';

/** The chat requests the logging `fetch` saw from `from` (an index into `fetched`) on. */
export const chatsSince = (from: number): Fetched[] => fetched.slice(from).filter(isChat);

export const piRecorder = (): PiRecorder => piRecorderOn(liveFetch);
