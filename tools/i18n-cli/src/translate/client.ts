/**
 * The model client `translate` is given, passed in rather than built by it: one translate call and one
 * review call, each a prompt on one routing cell. Tests pass `fakeClient`; the CLI passes `agentClient`, which runs
 * each call on `@galanov-and-co/agent` and loads the package only when it is created (agent.ts), so `sync` and `check`
 * never load a vendor SDK.
 */
import { getLanguage, getPseudoLocale } from '@galanov-and-co/i18n/registry';
import { execFile } from 'node:child_process';

import type { ModelCell } from '../lock/format.js';
import { loadAgent, loadHarness } from './agent.js';
import type { AgentCall, AgentModule } from './agent.js';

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
    const ch = message[i]!;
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
  return mapLiterals(otherOnly(message), (ch) => letters[(ch.toLowerCase().charCodeAt(0) - 97) % letters.length]!, keep);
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
  // A throw in `answer`, a scripted failure among them, rejects the call rather than throwing, as a model call fails.
  const answered = (answer: () => Reply): Promise<Reply> =>
    new Promise((resolve) => {
      resolve(answer());
    });
  return {
    requests,
    loggedIn: () => Promise.resolve(script.providers ?? PROVIDERS),
    translate: (request) =>
      answered(() => {
        record(request);
        const items = request.items.flatMap((item) => {
          const answer = script.translate === undefined ? { message: fakeTranslation(item.english, request.language, keep) } : script.translate(item, request);
          return answer === undefined ? [] : [{ key: item.key, ...answer }];
        });
        return reply(JSON.stringify({ verdict: verdict(request), items } satisfies TranslateAnswer), request.prompt);
      }),
    review: (request) =>
      answered(() => {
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
      }),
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

/** The real client, with a count of the calls it started (each a call on a vendor subscription). */
export interface AgentClient extends ModelClient {
  readonly calls: () => number;
}

/**
 * How long one call may run before it fails: the drill's longest calls took minutes, and a vendor process that stops
 * answering otherwise holds the run for ever (a re-review once waited 35 minutes on one, PD-134).
 */
export const CALL_TIMEOUT_MS = 20 * 60_000;

/** The one access the client declares for a harness (decisions.md PD-178): the vendor CLI's subscription login, never a key. */
const SUBSCRIPTION = { auth: 'subscription' } as const;

/** Each of `providers` as its own harness package builds it on the subscription login: what the agent takes under the provider's name. */
async function built(providers: readonly Provider[]): Promise<Parameters<AgentModule['createAgent']>[0]['harnesses']> {
  return Object.fromEntries(await Promise.all(providers.map(async (p) => [p, (await loadHarness(p))(SUBSCRIPTION)] as const)));
}

/**
 * The client on `@galanov-and-co/agent`: one agent for the process, created at the first call with the harnesses of
 * the providers the run is on, each built by its own harness package (`claude()` of `@galanov-and-co/agent-claude`,
 * `codex()` of `@galanov-and-co/agent-codex`), and every call a run on the request's cell with no tools and none of
 * the user's settings. The run is on the providers `logins` found (the CLIs' own status commands unless a test
 * passes its own) that `providers` names, every one found when it names none (`--providers`, PD-129): `loggedIn`
 * answers those, and the harness package of no other provider is imported. A call that ends in an error rejects, and
 * so does one that runs past `callTimeoutMs`: it rejects at the deadline, and its run is then killed without the call
 * waiting for the kill; `run` stops there.
 */
export async function agentClient(
  options: { readonly callTimeoutMs?: number; readonly logins?: () => Promise<readonly Provider[]>; readonly providers?: readonly Provider[] } = {},
): Promise<AgentClient> {
  const agentModule = await loadAgent();
  const timeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
  const { providers } = options;
  let logins: Promise<readonly Provider[]> | undefined;
  const loggedIn = (): Promise<readonly Provider[]> =>
    (logins ??= (options.logins ?? cliLogins)().then((found) => (providers === undefined ? found : found.filter((p) => providers.includes(p)))));
  let agent: Promise<ReturnType<AgentModule['createAgent']>> | undefined;
  let calls = 0;
  const call = async (request: Request): Promise<Reply> => {
    calls += 1;
    const { provider, model, effort } = request.cell;
    const name = `${provider} ${model}`;
    agent ??= loggedIn().then(async (found) => agentModule.createAgent({ harnesses: await built(found) }));
    const run = (await agent).run({ input: request.prompt, model: { harness: provider, id: model, effort: effort as AgentCall['model']['effort'] }, tooling: 'none' });
    const stream = run[Symbol.asyncIterator]();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        // Rejected before the kill, so the call fails on the timeout and not on the `aborted` error a killed run ends with.
        reject(new Error(`${name}: no result after ${timeoutMs / 1000} s; the call timed out`));
        // Not awaited: a kill that never settles must not hold the call. A kill that rejects or throws is dropped: the
        // call has failed on the timeout, and a second error from here would reach no caller.
        void Promise.resolve()
          .then(() => run.kill())
          .catch(() => undefined);
      }, timeoutMs);
    });
    try {
      for (;;) {
        const step = await Promise.race([stream.next(), deadline]);
        if (step.done === true) break;
        const event = step.value;
        if (event.type === 'done') return { text: event.text, inputTokens: event.usage.input + event.usage.cached, outputTokens: event.usage.output };
        if (event.type === 'error') throw new Error(`${name}: ${event.kind} error: ${event.message}`);
      }
    } finally {
      clearTimeout(timer);
    }
    throw new Error(`${name}: the stream ended without a result`);
  };
  return { calls: () => calls, loggedIn, translate: call, review: call };
}
