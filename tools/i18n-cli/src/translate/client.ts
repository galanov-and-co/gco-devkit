/**
 * The model client `translate` is given (design §4.4: "the LLM client is passed in"): one translate call and one
 * review call, each a prompt on one routing cell. Tests pass `fakeClient`; the CLI passes `llmClient`, which runs
 * `@galanov-and-co/llm`'s `prompt` in bare mode and imports the package only when it is created, so `sync` and
 * `check` never load a vendor SDK.
 */
import { execFile } from 'node:child_process';

import { getLanguage, getPseudoLocale } from '@galanov-and-co/i18n/registry';

import type { ModelCell } from '../lock/format.js';

export type Provider = 'claude' | 'codex';
export const PROVIDERS: readonly Provider[] = ['claude', 'codex'];

/** A routing cell as a call runs on it: the row, the provider, the model and its effort. */
export interface Cell extends ModelCell {
  readonly provider: Provider;
  readonly effort: string;
}

/** One unit asked of the translator. */
export interface Item {
  readonly key: string;
  /** The English to translate. */
  readonly english: string;
  readonly context: string;
  readonly maxLength?: number;
  readonly placeholders?: Readonly<Record<string, string>>;
  readonly tone?: string;
  /** A person's earlier translation of the previous English (a `manual` entry whose English changed). */
  readonly reference?: string;
  /** Why this unit is asked again: a validator's or language-ID's finding. */
  readonly note?: string;
  /** The translation this one replaces and the run's remark on it (`--keys` with `--note`). */
  readonly earlier?: { readonly translation: string; readonly remark: string };
}

/** One unit given to the reviewer: the English it judges against and the translation. */
export interface ReviewItem extends Item {
  readonly translation: string;
}

export interface TranslateRequest {
  readonly kind: 'translate';
  readonly language: string;
  readonly cell: Cell;
  readonly prompt: string;
  readonly items: readonly Item[];
}

export interface ReviewRequest {
  readonly kind: 'review';
  readonly language: string;
  readonly cell: Cell;
  readonly prompt: string;
  readonly items: readonly ReviewItem[];
}

export type Request = TranslateRequest | ReviewRequest;

export interface Reply {
  readonly text: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ModelClient {
  /** The providers whose CLI is installed and logged in. */
  loggedIn(): Promise<readonly Provider[]>;
  translate(request: TranslateRequest): Promise<Reply>;
  review(request: ReviewRequest): Promise<Reply>;
}

export type VerdictValue = 'native' | 'usable' | 'cannot';
export interface Verdict {
  readonly value: VerdictValue;
  readonly reason?: string;
}

/** The JSON a translate call answers with. */
export interface TranslateAnswer {
  readonly verdict: Verdict;
  readonly items: readonly { readonly key: string; readonly message: string; readonly doubt?: string }[];
}

/** The JSON a review call answers with. */
export interface ReviewAnswer {
  readonly verdict: Verdict;
  readonly items: readonly {
    readonly key: string;
    readonly result: 'pass' | 'corrected';
    readonly message?: string;
    readonly reason?: string;
  }[];
}

/** Tokens a fake reply is charged: four characters a token. */
export const fakeTokens = (text: string): number => Math.ceil(text.length / 4);

const COMPOSITE: Readonly<Record<string, string>> = { Jpan: 'Hira', Kore: 'Hang', Hans: 'Hani', Hant: 'Hani' };
const LETTERS = new Map<string, string[]>();

/** The first 26 lower-case letters of `script`, found by scanning the code space once per script. */
function lettersOf(script: string): string[] {
  const key = COMPOSITE[script] ?? script;
  let letters = LETTERS.get(key);
  if (letters === undefined) {
    const pattern = new RegExp(`^(?=\\p{Script=${key}})\\p{L}$`, 'u');
    letters = [];
    for (let cp = 0x41; cp < 0x30000 && letters.length < 26; cp += 1) {
      const ch = String.fromCodePoint(cp);
      if (pattern.test(ch) && ch.toLowerCase() === ch) letters.push(ch);
    }
    LETTERS.set(key, letters);
  }
  return letters;
}

/** Rewrites the letters of an ICU message's literal text (even brace depth, outside tags), keeping `keep` terms. */
function mapLiterals(message: string, map: (ch: string) => string, keep: readonly string[]): string {
  let out = '';
  let depth = 0;
  for (let i = 0; i < message.length; i += 1) {
    const ch = message[i] as string;
    const term = depth % 2 === 0 ? keep.find((t) => message.startsWith(t, i)) : undefined;
    if (term !== undefined) {
      out += term;
      i += term.length - 1;
    } else if (ch === '{') {
      depth += 1;
      out += ch;
    } else if (ch === '}') {
      depth -= 1;
      out += ch;
    } else if (ch === '<' && depth % 2 === 0) {
      const end = message.indexOf('>', i);
      out += message.slice(i, end + 1);
      i = end;
    } else out += depth % 2 === 0 && /[A-Za-z]/.test(ch) ? map(ch) : ch;
  }
  return out;
}

/** Every plural and selectordinal reduced to its exact `=N` branches and `other`, which every language takes. */
const otherOnly = (message: string): string =>
  message.replace(
    /(\{\w+, (?:plural|selectordinal),)((?:\s*(?:=\d+|zero|one|two|few|many)\s*\{[^{}]*\})+)/g,
    (_, head: string, branches: string) => head + (branches.match(/\s*=\d+\s*\{[^{}]*\}/g) ?? []).join(''),
  );

/**
 * The fake's translation of `message` into `tag`: its literal letters in the language's script (rot13 for Latin),
 * placeholders, tags and `keep` terms unchanged. Deterministic, valid for every validator `check` runs.
 */
export function fakeTranslation(message: string, tag: string, keep: readonly string[] = []): string {
  const script = getPseudoLocale(tag)?.script ?? getLanguage(tag)?.script ?? 'Latn';
  if (script === 'Latn') {
    const rot = (ch: string): string => {
      const base = ch <= 'Z' ? 65 : 97;
      return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base);
    };
    return mapLiterals(otherOnly(message), rot, keep);
  }
  const letters = lettersOf(script);
  return mapLiterals(otherOnly(message), (ch) => letters[(ch.toLowerCase().charCodeAt(0) - 97) % letters.length] as string, keep);
}

/** What a fake answers for one item; `undefined` leaves the item out of the answer. */
export interface FakeScript {
  /** Logged-in providers; default both. */
  readonly providers?: readonly Provider[];
  /** The `keep` terms the default translation keeps. */
  readonly keep?: readonly string[];
  readonly translate?: (item: Item, request: TranslateRequest) => { message: string; doubt?: string } | undefined;
  readonly review?: (item: ReviewItem, request: ReviewRequest) => ReviewAnswer['items'][number] | undefined;
  readonly verdict?: (request: Request) => Verdict;
  /** Throws instead of answering: the fake's model of a failed or killed call. */
  readonly fail?: (request: Request, ordinal: number) => boolean;
}

/** A deterministic client with a record of every request it received, in order. */
export interface FakeClient extends ModelClient {
  readonly requests: Request[];
}

/**
 * The fake: translates by `fakeTranslation` and passes every review unless scripted otherwise, with an empty error
 * list where the review asks for one. Every answer is JSON text, so `run` parses a fake's answer as it parses a model's.
 */
export function fakeClient(script: FakeScript = {}): FakeClient {
  const requests: Request[] = [];
  const keep = script.keep ?? [];
  const reply = (text: string, prompt: string): Reply => ({ text, inputTokens: fakeTokens(prompt), outputTokens: fakeTokens(text) });
  const verdict = (request: Request): Verdict => script.verdict?.(request) ?? { value: 'native' };
  const record = (request: Request): void => {
    requests.push(request);
    if (script.fail?.(request, requests.length) === true) throw new Error(`fake: call ${requests.length} failed`);
  };
  return {
    requests,
    loggedIn: () => Promise.resolve(script.providers ?? PROVIDERS),
    async translate(request) {
      record(request);
      const items = request.items.flatMap((item) => {
        const answer = script.translate === undefined ? { message: fakeTranslation(item.english, request.language, keep) } : script.translate(item, request);
        return answer === undefined ? [] : [{ key: item.key, ...answer }];
      });
      return reply(JSON.stringify({ verdict: verdict(request), items } satisfies TranslateAnswer), request.prompt);
    },
    async review(request) {
      record(request);
      const items = request.items.flatMap((item) => {
        const answer =
          script.review === undefined
            ? {
                key: item.key,
                result: 'pass' as const,
              }
            : script.review(item, request);
        return answer === undefined ? [] : [answer];
      });
      return reply(JSON.stringify({ verdict: verdict(request), items } satisfies ReviewAnswer), request.prompt);
    },
  };
}

/** What a status command printed and its exit code. */
export interface StatusOutput {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a command; resolves with its exit code, stdout and stderr, never rejects. */
function run(command: string, args: readonly string[]): Promise<StatusOutput> {
  return new Promise((resolve) => {
    execFile(command, [...args], { timeout: 30_000 }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 127;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/**
 * The logged-in providers, from `claude auth status` and `codex login status`, each read on the stream it uses:
 * claude prints its JSON on stdout, logged in or not; codex prints "Logged in using …" (exit 0) or "Not logged in"
 * (exit 1) on stderr. Both of codex's streams are read.
 */
export function readLogins(claude: StatusOutput, codex: StatusOutput): Provider[] {
  const found: Provider[] = [];
  if (claude.code === 0) {
    try {
      if ((JSON.parse(claude.stdout) as { loggedIn?: unknown }).loggedIn === true) found.push('claude');
    } catch {
      // Not JSON: not logged in as far as this reader can tell.
    }
  }
  if (codex.code === 0 && /^Logged in using /m.test(`${codex.stdout}\n${codex.stderr}`)) found.push('codex');
  return found;
}

/** Whether each provider's CLI is installed and logged in, read from the CLIs' own status commands. */
export async function cliLogins(): Promise<Provider[]> {
  const [claude, codex] = await Promise.all([run('claude', ['auth', 'status']), run('codex', ['login', 'status'])]);
  return readLogins(claude, codex);
}

/**
 * A vendor error's cause as text: its own message when it has one (an Error's included), else compact JSON, which
 * keeps a nested `error.message` (a codex HTTP 400 names the refused model there).
 */
export function causeText(cause: unknown): string {
  if (typeof cause === 'string') return cause;
  if (typeof cause === 'object' && cause !== null && typeof (cause as { message?: unknown }).message === 'string') {
    return (cause as { message: string }).message;
  }
  try {
    return JSON.stringify(cause) ?? String(cause);
  } catch {
    return String(cause);
  }
}

/** The real client, with a count of the calls it started (each a paid call). */
export interface LlmClient extends ModelClient {
  readonly calls: () => number;
}

/**
 * How long one call may run before it fails: the drill's longest calls took minutes, and a vendor process that stops
 * answering otherwise holds the run for ever (step 9's re-review waited 35 minutes on one, PD-134).
 */
export const CALL_TIMEOUT_MS = 20 * 60_000;

/**
 * The client on `@galanov-and-co/llm`: every call a fresh bare-mode session (no tools, no project settings) on the
 * request's cell. A call that ends in an error, or runs past `callTimeoutMs`, rejects; `run` stops there.
 */
export async function llmClient(options: { readonly callTimeoutMs?: number } = {}): Promise<LlmClient> {
  const llm = await import('@galanov-and-co/llm');
  const timeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
  let calls = 0;
  const call = async (request: Request): Promise<Reply> => {
    calls += 1;
    const name = `${request.cell.provider} ${request.cell.model}`;
    const stream = llm
      .prompt({
        provider: request.cell.provider,
        model: request.cell.model,
        effort: request.cell.effort as Parameters<typeof llm.prompt>[0]['effort'],
        input: request.prompt,
        tooling: { builtin: false },
      })
      [Symbol.asyncIterator]();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${name}: no result after ${timeoutMs / 1000} s; the call timed out`)), timeoutMs);
    });
    let text = '';
    try {
      for (;;) {
        const step = await Promise.race([stream.next(), deadline]);
        if (step.done === true) break;
        const event = step.value;
        if (event.kind === 'text') text += event.text;
        else if (event.kind === 'done') return { text, inputTokens: event.usage.input + event.usage.cached, outputTokens: event.usage.output };
        else if (event.kind === 'error') throw new Error(`${name}: ${event.classified.kind} error: ${causeText(event.classified.cause)}`);
      }
    } catch (error) {
      // Not awaited: a generator's return waits behind the `next` that never settled. `prompt` takes no abort
      // (gco-devkit#747), so a timed-out call's vendor process runs on. The translate CLI sets an exit code, so that
      // process holds it open until it ends or is killed by its PID; drill/rereview.ts throws to the top level, and
      // Node exits without waiting for it.
      void stream.return?.(undefined).catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
    }
    throw new Error(`${name}: the stream ended without a result`);
  };
  return { calls: () => calls, loggedIn: cliLogins, translate: call, review: call };
}
