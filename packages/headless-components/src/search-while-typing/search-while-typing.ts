/**
 * Asks a server while people type, without asking too often or showing an old answer. It knows nothing of the page: hand it
 * what people typed, and show what it finds.
 *
 * ```ts
 * const search = searchWhileTyping({ find, onfound, onerror });
 * input.addEventListener('input', () => search.type(input.value));
 * ```
 */
export interface Answer<T> {
  found: readonly T[];
  /** These are all matches there are, not only the first ones. */
  all?: boolean;
}

export interface SearchWhileTypingOptions<T> {
  /** Asks the server. Hand `signal` to `fetch`: a request that nobody waits for any more is cancelled. */
  find: (text: string, signal: AbortSignal) => Promise<Answer<T>>;
  /** Gets what was found, or `undefined` when there are too few letters to search. */
  onfound: (found: readonly T[] | undefined, text: string) => void;
  /** A request failed. The same text can be asked again. */
  onerror: (error: unknown, text: string) => void;
  /** Whether `find` would find this one too. With it, an answer with all matches also serves the longer texts. */
  matches?: (one: T, text: string) => boolean;
  /** From how many letters on it asks; 3 if not given. */
  fewest?: number;
}

export interface SearchWhileTyping {
  /** People typed: asks once they pause. */
  type: (text: string) => void;
  /** People pressed Enter: asks at once. */
  enter: (text: string) => void;
  /** Nobody waits for an answer any more. */
  stop: () => void;
  /** What the server finds has changed, for example because somebody was removed: asks anew from now on. */
  forget: () => void;
}

const PAUSE = 300;
const REMEMBERED = 60_000;

export function searchWhileTyping<T>({
  find,
  onfound,
  onerror,
  matches,
  fewest = 3,
}: SearchWhileTypingOptions<T>): SearchWhileTyping {
  let known = new Map<string, Answer<T>>();
  let pause: ReturnType<typeof setTimeout> | undefined;
  let running: { text: string; request: AbortController } | undefined;

  const stop = () => {
    clearTimeout(pause);
    running?.request.abort();
    running = undefined;
  };

  const remembered = (text: string): readonly T[] | undefined => {
    const same = known.get(text);
    if (same || !matches) return same?.found;
    for (const [start, { found, all }] of known) {
      if (all && text.startsWith(start)) return found.filter((one) => matches(one, text));
    }
    return undefined;
  };

  const ask = async (text: string) => {
    const request = new AbortController();
    // An answer that was asked for before `forget` is not remembered.
    const answers = known;
    running = { text, request };
    let answer: Answer<T>;
    try {
      answer = await find(text, request.signal);
    } catch (error) {
      if (request.signal.aborted) return;
      running = undefined;
      onerror(error, text);
      return;
    }
    if (request.signal.aborted) return;
    running = undefined;
    answers.set(text, answer);
    setTimeout(() => answers.delete(text), REMEMBERED);
    onfound(answer.found, text);
  };

  const search = (typed: string, atOnce: boolean) => {
    clearTimeout(pause);
    const text = typed.trim();
    if (running?.text === text) return;
    const found = text.length < fewest ? undefined : remembered(text);
    if (found || text.length < fewest) {
      stop();
      onfound(found, text);
    } else if (atOnce) {
      stop();
      void ask(text);
    } else {
      // Looks again after the pause: the request before may have brought the answer.
      pause = setTimeout(() => {
        search(text, true);
      }, PAUSE);
    }
  };

  return {
    type: (text) => {
      search(text, false);
    },
    enter: (text) => {
      search(text, true);
    },
    stop,
    forget: () => {
      known = new Map();
    },
  };
}
