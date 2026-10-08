import { readdirSync, readFileSync } from 'node:fs';
import type * as Os from 'node:os';
import { hostname, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  ENCRYPTED,
  findCaptureResidue,
  findMachineWords,
  findResidue,
  machineNames,
  machineWordRefusal,
  machineWords,
  sessionPatterns,
  minimiseConfigRead,
  scrub,
  scrubCapture,
  ServerNames,
  tmpDirPatterns,
  VERSION,
} from './scrub.js';

/** The agent package's root, as a checkout names it. */
const PACKAGE_ROOT = resolve(import.meta.dirname, '../..');

/**
 * One planted value of each secret class, in the places vendor frames hold them. `openaiKey` and
 * `oauth` are joined at runtime: as literals they trip the pre-commit gitleaks rules
 * `generic-api-key` and `jwt`.
 */
const planted = {
  falKey: 'Key 1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d:0123456789abcdef0123456789abcdef',
  openaiKey: ['sk', 'proj', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('-'),
  anthropicKey: 'sk-ant-api03-AbCdEf0123456789_AbCdEf0123456789-xyz',
  bearer: 'Bearer abcdefghijklmnop.qrstuvwxyz0123456789',
  oauth: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ0ZXN0In0', 'c2lnbmF0dXJlX3Rlc3Q'].join('.'),
  headers: { Authorization: 'Basic dXNlcjpwYXNzd29yZA==', 'content-type': 'application/json' },
  email: 'Signed in as someone.real@example.org today',
  account: {
    account_uuid: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0',
    org_id: 'org-7Hk2mQ9xLp',
    userId: 'user_8812ab',
    // Codex's `account/read` answer, under `workspaceRouting`.
    chatgptAccountId: '5c4b3a29-1807-4f6e-9d5c-4b3a29180706',
  },
  home: 'cwd /Users/someone/Code/project and /home/runner/work',
  // Claude's projects folder names a cwd with each non-alphanumeric as '-'.
  homeSlug: 'memory in projects/-Users-someone-Code-project/ and projects/-home-runner-work/',
  // macOS's per-user TMPDIR, as `realpath` and as `os.tmpdir()` name it. This machine's own TMPDIR, wherever it points,
  // is the case 'scrubs the TMPDIR the process runs with'.
  tmp: 'home /private/var/folders/7w/ab12cd34ef0000gn/T/agent-live-x and /var/folders/7w/ab12cd34ef0000gn/T/y',
  // Any path under `/tmp` or `/private/tmp`, whole: a per-user scratch folder names the user and the session.
  privateTmp:
    'memory /private/tmp/claude-501/-Users-someone-Code-x/abcdef12-0000-4000-8000-000000000000/scratchpad/y/ here',
  tmpPath: 'socket /tmp/claude-999/z.sock, "/tmp" alone, and /var/tmp/k',
  // Quoted in backticks, as a file URL, and after a shell redirect.
  tmpForms: 'in `/tmp/claude-998/q` and file:///tmp/claude-997/s and out>/tmp/claude-996/u',
  // After an underscore, inside markup (ending at `<`), and before a redirect (ending at `>`).
  tmpEdges: 'X_/tmp/claude-995/w and <p>/tmp/claude-994/a</p> and /tmp/claude-993/b>out',
  // A JSON string inside a string, its slashes escaped; `/var/tmp` stays, escaped as plain.
  tmpEscaped: '{"p":"\\/tmp\\/claude-992\\/s","q":"\\/var\\/tmp\\/k"}',
  // The same folder as Claude names a projects folder.
  tmpSlug: 'projects/-private-tmp-claude-501-Users-someone-x/memory',
  // Codex's `remoteControl/status/changed` names the installation.
  remote: {
    status: 'disabled',
    serverName: 'Some-Host.local',
    installationId: 'bc000000-1111-4222-8333-444444444444',
  },
  // An MCP elicitation's `serverName` is the server's, beside no installation: kept.
  elicitation: { serverName: 'echo', mode: 'form' },
  hostname: 'build-box-7',
  // The echo server's command and script, as a checkout's node and path name them (D3).
  echo: `${process.execPath} ${join(PACKAGE_ROOT, 'tests/fixtures/mcp-echo.mjs')}`,
  // Codex's `initialize` answer names the OS version; Claude's init names a socket by its pid.
  userAgent: 'agent/0.157.1 (Mac OS 26.6.2; arm64) unknown',
  socket: '/tmp/cc-socks/18795.sock',
  nested: [{ text: 'token sk-ant-oat01-ZYXWVUT9876543210 in a list' }],
  // Too short for the generic `sk-` pattern: only the `sk-ant-` one catches it.
  shortAnthropic: 'token sk-ant-oat01-ab12 here',
};

const CLASSES = [
  'key',
  'bearer',
  'oauth',
  'authorization',
  'email',
  'account',
  'tmp',
  'home',
  'machine',
] as const;

describe('scrub', () => {
  it('replaces every planted value and leaves no residue', () => {
    const text = JSON.stringify(scrub(planted));
    // The secret part of each planted value, read from `planted` so the list cannot drift from it.
    const secrets = [
      planted.falKey.slice('Key '.length),
      planted.openaiKey,
      planted.anthropicKey,
      planted.bearer.slice('Bearer '.length),
      planted.oauth,
      planted.headers.Authorization,
      'someone.real@example.org',
      ...Object.values(planted.account),
      '/Users/someone',
      '/home/runner',
      '-Users-someone',
      '-home-runner',
      '/var/folders',
      'claude-501',
      'claude-999',
      'claude-998',
      'claude-997',
      'claude-996',
      'claude-995',
      'claude-994',
      'claude-993',
      'claude-992',
      'Some-Host',
      'build-box-7',
      'abcdef12',
      planted.remote.installationId,
      process.execPath,
      PACKAGE_ROOT,
      '26.6.2',
      '18795',
      'sk-ant-oat01-ZYXWVUT9876543210',
      'sk-ant-oat01-ab12',
    ];
    for (const secret of secrets) expect(text).not.toContain(secret);
    expect(findResidue(scrub(planted))).toEqual([]);
  });

  it('keeps what is not secret, and the shape', () => {
    const scrubbed = scrub(planted);
    expect(scrubbed.headers['content-type']).toBe('application/json');
    expect(scrubbed.email).toBe('Signed in as <email> today');
    expect(scrubbed.shortAnthropic).toBe('token <key> here');
    expect(scrubbed.home).toBe('cwd <home>/Code/project and <home>/work');
    expect(scrubbed.privateTmp).toBe('memory <tmp> here');
    expect(scrubbed.tmpPath).toBe('socket <tmp>, "/tmp" alone, and /var/tmp/k');
    expect(scrubbed.tmpForms).toBe('in `<tmp>` and file://<tmp> and out><tmp>');
    expect(scrubbed.tmpEdges).toBe('X_<tmp> and <p><tmp></p> and <tmp>>out');
    expect(scrubbed.tmpEscaped).toBe('{"p":"<tmp>","q":"\\/var\\/tmp\\/k"}');
    expect(scrubbed.tmpSlug).toBe('projects/-<tmp>/memory');
    expect(scrubbed.remote).toEqual({
      status: 'disabled',
      serverName: '<host>',
      installationId: '<id>',
    });
    expect(scrubbed.elicitation).toEqual({ serverName: 'echo', mode: 'form' });
    expect(scrubbed.hostname).toBe('<host>');
    expect(scrubbed.echo).toBe('<node> <package>/tests/fixtures/mcp-echo.mjs');
    expect(scrubbed.homeSlug).toBe(
      'memory in projects/-<home>-Code-project/ and projects/-<home>-work/',
    );
    expect(scrubbed.tmp).toBe('home <tmp>/agent-live-x and <tmp>/y');
    expect(scrubbed.userAgent).toBe('agent/0.157.1 (Mac OS <version>; arm64) unknown');
    expect(scrubbed.socket).toBe('<tmp>');
    expect(scrub('/run/user/1000/18795.sock')).toBe('/run/user/1000/<pid>.sock');
    expect(Object.keys(scrubbed.account)).toEqual([
      'account_uuid',
      'org_id',
      'userId',
      'chatgptAccountId',
    ]);
    expect(scrub({ n: 1, ok: true, none: null, text: 'plain words' })).toEqual({
      n: 1,
      ok: true,
      none: null,
      text: 'plain words',
    });
  });

  it('is idempotent', () => {
    expect(scrub(scrub(planted))).toEqual(scrub(planted));
  });
});

// Codex's `initialize` request names the client: the package's name and its version, which moves at every release.
describe('the package’s own version', () => {
  const initialize = (version: string) => ({
    method: 'initialize',
    params: { clientInfo: { name: '@galanov-and-co/agent', title: null, version } },
  });

  it('replaces clientInfo.version, whatever it holds, and keeps the fields beside it', () => {
    expect(scrub(initialize('0.2.1'))).toEqual(initialize(VERSION));
    expect(scrub(initialize('12.0.0-beta.1'))).toEqual(initialize(VERSION));
    expect(scrub(scrub(initialize('0.2.1')))).toEqual(initialize(VERSION));
  });

  it('keeps a version that is not clientInfo’s own', () => {
    const kept = {
      version: '0.2.1',
      serverInfo: { name: 'echo', version: '1.0.0' },
      clientInfo: { build: { version: '7' }, versions: ['0.2.1'], Version: '0.2.1' },
      list: [{ clientInfo: 'x', version: '0.2.1' }],
      // A list is no client: its items are the value of no field.
      nested: { clientInfo: [{ name: '@galanov-and-co/agent', version: '0.2.1' }] },
    };
    expect(scrub(kept)).toEqual(kept);
    expect(findResidue(kept)).toEqual([]);
  });

  it('keeps another client’s version, which is not residue: the rule is this package’s own', () => {
    // A vendor's MCP `initialize`, for one, names itself the same way.
    const others = [
      { clientInfo: { name: 'codex-mcp-client', title: 'Codex', version: '0.130.0' } },
      { clientInfo: { name: '@galanov-and-co/agent-next', version: '0.2.1' } },
      { clientInfo: { name: ['@galanov-and-co/agent'], version: '0.2.1' } },
      { clientInfo: { version: '0.2.1' } },
    ];
    for (const other of others) {
      expect(scrub(other)).toEqual(other);
      expect(findResidue(other)).toEqual([]);
      expect(findCaptureResidue(other, {})).toEqual([]);
    }
  });

  it('is residue until it is the placeholder', () => {
    expect(findResidue(initialize('0.2.1'))).toEqual([
      { path: '$.params.clientInfo.version', class: 'version' },
    ]);
    expect(findResidue(initialize(VERSION))).toEqual([]);
    expect(findCaptureResidue(initialize('0.2.1'), {})).toEqual([
      { path: '$.params.clientInfo.version', class: 'version' },
    ]);
  });

  it('is the placeholder in every initialize request of every committed Codex recording', () => {
    const root = join(import.meta.dirname, 'recordings/codex');
    const sent = (value: unknown): unknown[] => {
      if (Array.isArray(value)) return value.flatMap(sent);
      if (typeof value !== 'object' || value === null) return [];
      return Object.entries(value).flatMap(([name, inner]) =>
        name === 'clientInfo' ? [(inner as { version?: unknown }).version] : sent(inner),
      );
    };
    const files = readdirSync(root).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const versions = sent(JSON.parse(readFileSync(join(root, file), 'utf8')));
      expect(versions.length, file).toBeGreaterThan(0);
      expect(new Set(versions), file).toEqual(new Set([VERSION]));
    }
  });
});

describe('tmpDirPatterns', () => {
  it('matches each deeper directory literally, to a segment end, and not a root-level one', () => {
    const patterns = tmpDirPatterns(['/srv/a.b/me/', '/srv/a.b/me', '/tmp']);
    expect(patterns).toHaveLength(1);
    const text = '/srv/a.b/me/x and /srv/a.b/meow and /srv/aXb/me/y and "/srv/a.b/me" and /tmp/z';
    expect(text.replace(patterns[0]!, '<tmp>')).toBe(
      '<tmp>/x and /srv/a.b/meow and /srv/aXb/me/y and "<tmp>" and /tmp/z',
    );
  });

  it('scrubs the TMPDIR the process runs with, wherever it points', async () => {
    const saved = process.env['TMPDIR'];
    // An existing directory outside `/var/folders`, `/tmp`, a home and the package, so only the `os.tmpdir()` pattern
    // can match it.
    const dir = '/usr/bin';
    process.env['TMPDIR'] = dir;
    try {
      vi.resetModules();
      const fresh = await import('./scrub.js');
      expect(fresh.scrub(`${dir}/run-1`)).toBe('<tmp>/run-1');
      expect(fresh.findResidue({ at: `${dir}/run-1` })).toEqual([{ path: '$.at', class: 'tmp' }]);
    } finally {
      // An unset TMPDIR stays unset: assigning undefined would set the string "undefined".
      if (saved === undefined) Reflect.deleteProperty(process.env, 'TMPDIR');
      else process.env['TMPDIR'] = saved;
      vi.resetModules();
    }
  });
});

describe('machineWords and sessionPatterns', () => {
  const names = {
    host: 'Some-Host.local',
    user: 'someone',
    session: 'abcdef12-3456-4789-8abc-def012345678',
  };

  it('finds the host with and without .local and the user as words, by class, each once, host first', () => {
    expect(findMachineWords('on Some-Host.local and some-host; someone, someone', names)).toEqual([
      'host',
      'user',
    ]);
    expect(findMachineWords({ by: 'someone' }, names)).toEqual(['user']);
    expect(findMachineWords({ someone: 1, nested: [{ text: 'some-host.local' }] }, names)).toEqual([
      'host',
      'user',
    ]);
    expect(findMachineWords('not Some-Hostess, not someones', names)).toEqual([]);
    expect(machineWords(names).map((w) => w.class)).toEqual(['host', 'user']);
  });

  it('rewrites the session id as its first eight hex digits or whole, and nothing else', () => {
    const text = 'abcdef12 and abcdef12-3456-4789-8abc-def012345678 on Some-Host by someone';
    expect(
      sessionPatterns(names).reduce(
        (out, { pattern, replace }) => out.replace(pattern, replace),
        text,
      ),
    ).toBe('<session> and <session> on Some-Host by someone');
    expect(sessionPatterns({ session: 'not-a-uuid' })).toEqual([]);
  });

  it('skips a name too common or short to find as a word', () => {
    const text = 'localhost runner ci root ubuntu Admin qz';
    for (const skipped of [
      { host: 'localhost', user: 'runner' },
      { host: 'ci', user: 'root' },
      { user: 'ubuntu' },
      { user: 'Admin' },
      // Under three characters: one name each, so the floor is checked for the host and the user alike.
      { host: 'qz' },
      { user: 'qz' },
      {},
    ]) {
      expect(machineWords(skipped)).toEqual([]);
      expect(findMachineWords(text, skipped)).toEqual([]);
    }
  });

  it('finds no part of an identifier, a file name or a dotted name', () => {
    const forced = { host: 'echo', user: 'galanov' };
    expect(
      findMachineWords(
        'mcp__echo__ping, echo.js, server.echo, echo-x, x-echo, x_echo, galanov_x, galanov.y',
        forced,
      ),
    ).toEqual([]);
    expect(findMachineWords('and echo, galanov.', forced)).toEqual(['host', 'user']);
  });

  it('refuses by class, never naming the value', () => {
    const refusal = machineWordRefusal(
      { source: 'vscode', text: 'the echo server' },
      {
        host: 'echo',
        user: 'vscode',
      },
    );
    expect(refusal).toBe(
      'this machine’s host and user names are words in the capture: re-record on a machine whose names match nothing recorded',
    );
    expect(machineWordRefusal({ source: 'vscode' }, { user: 'vscode' })).toBe(
      'this machine’s user name is a word in the capture: re-record on a machine whose names match nothing recorded',
    );
    expect(machineWordRefusal({ source: 'vscode' }, {})).toBeUndefined();
  });

  it('reads the host, the user and the session from this machine', () => {
    const own = machineNames();
    expect(own.host).toBe(hostname());
    expect(own.user).toBe(userInfo().username);
    expect(own.session).toBe(process.env['CLAUDE_CODE_SESSION_ID']);
  });

  it('is built from this machine: each name it can find is found in a capture by default', () => {
    const own = machineNames();
    for (const word of machineWords(own)) {
      const name = word.class === 'host' ? own.host!.replace(/\.local$/i, '') : own.user!;
      // A host and user of one name are both found by it.
      expect(findMachineWords(`seen ${name} here`)).toContain(word.class);
    }
  });
});

describe('scrubCapture', () => {
  const names = { host: 'Mac', session: 'abcdef12-3456-4789-8abc-def012345678' };

  it('scrubs as scrub does, then the session; the host and user it leaves for the refusal', () => {
    expect(scrubCapture(planted, { host: 'Quiet-Box', session: names.session })).toEqual(
      scrub(planted),
    );
    expect(scrubCapture({ text: 'the Mac.local in abcdef12', os: 'Macintosh' }, names)).toEqual({
      text: 'the Mac.local in <session>',
      os: 'Macintosh',
    });
    expect(findCaptureResidue({ text: 'on Mac.local in abcdef12' }, names)).toEqual([
      { path: '$.text', class: 'machine' },
    ]);
    expect(findCaptureResidue(scrubCapture({ text: 'on Mac.local' }, names), names)).toEqual([]);
    expect(findMachineWords(scrubCapture({ text: 'on Mac.local' }, names), names)).toEqual([
      'host',
    ]);
  });

  it('scrubs the OS version', () => {
    expect(scrubCapture('agent/0.157.1 (Mac OS 26.6.2; arm64)', names)).not.toContain('26.6.2');
  });
});

describe('a machine’s names', () => {
  // Names a machine may well have, each a word the recordings hold.
  const forced = [
    { host: 'mcp', user: 'agent' },
    { host: 'echo', user: 'galanov' },
    { host: 'Mac', user: 'vscode' },
    { host: 'Some-Host', user: 'claude' },
  ];

  it.each(forced)(
    'leave scrub and findResidue alone on host $host, user $user',
    async ({ host, user }) => {
      vi.resetModules();
      vi.doMock('node:os', async (original) => ({
        ...(await original<typeof Os>()),
        hostname: () => host,
        userInfo: () => ({ username: user, uid: 1, gid: 1, shell: null, homedir: '/' }),
      }));
      try {
        const fresh = await import('./scrub.js');
        expect(fresh.scrub(planted)).toEqual(scrub(planted));
        expect(fresh.findResidue(planted)).toEqual(findResidue(planted));
        const text = 'the mcp echo server, Mac OS, agent galanov vscode claude';
        expect(fresh.scrub(text)).toBe(text);
        expect(fresh.findResidue(text)).toEqual([]);
        expect(fresh.machineNames().host).toBe(host);
      } finally {
        vi.doUnmock('node:os');
        vi.resetModules();
      }
    },
  );
});

describe('findResidue', () => {
  it('reports each planted class in an unscrubbed copy, with its path', () => {
    const residue = findResidue(planted);
    expect(new Set(residue.map((r) => r.class))).toEqual(new Set(CLASSES));
    // The node path may sit under a home folder too, on one machine and not another.
    expect(residue).toContainEqual({ path: '$.echo', class: 'machine' });
    expect(residue.filter((r) => r.path !== '$.echo')).toEqual([
      { path: '$.falKey', class: 'key' },
      { path: '$.openaiKey', class: 'key' },
      { path: '$.anthropicKey', class: 'key' },
      { path: '$.bearer', class: 'bearer' },
      { path: '$.oauth', class: 'oauth' },
      { path: '$.headers.Authorization', class: 'authorization' },
      { path: '$.email', class: 'email' },
      { path: '$.account.account_uuid', class: 'account' },
      { path: '$.account.org_id', class: 'account' },
      { path: '$.account.userId', class: 'account' },
      { path: '$.account.chatgptAccountId', class: 'account' },
      { path: '$.home', class: 'home' },
      { path: '$.homeSlug', class: 'home' },
      { path: '$.tmp', class: 'tmp' },
      { path: '$.privateTmp', class: 'tmp' },
      { path: '$.privateTmp', class: 'home' },
      { path: '$.tmpPath', class: 'tmp' },
      { path: '$.tmpForms', class: 'tmp' },
      { path: '$.tmpEdges', class: 'tmp' },
      { path: '$.tmpEscaped', class: 'tmp' },
      { path: '$.tmpSlug', class: 'tmp' },
      { path: '$.remote.serverName', class: 'machine' },
      { path: '$.remote.installationId', class: 'machine' },
      { path: '$.hostname', class: 'machine' },
      { path: '$.userAgent', class: 'machine' },
      { path: '$.socket', class: 'tmp' },
      { path: '$.socket', class: 'machine' },
      { path: '$.nested[0].text', class: 'key' },
      { path: '$.shortAnthropic', class: 'key' },
    ]);
  });

  it.each(['contract/recordings', 'fixtures'])(
    'finds none in any committed JSON under tests/%s',
    (dir) => {
      const root = join(import.meta.dirname, '..', dir);
      const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) =>
        f.endsWith('.json'),
      );
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        expect(findResidue(JSON.parse(readFileSync(join(root, file), 'utf8'))), file).toEqual([]);
      }
    },
  );

  // The shapes a Pi capture holds the vendor's encrypted reasoning in (`reasoning.encrypted`): an item of a request's
  // `reasoning_details`, the same item inside a response's SSE text, and inside a stored message's
  // `thinkingSignature`, itself JSON in a string. The value is a ciphertext only the vendor reads, and long enough
  // for a secret scanner to read a key in it by chance.
  describe('a vendor’s encrypted reasoning', () => {
    const cipher = `gAAAAAB${'q-Z_9x'.repeat(40)}==.eyJzbHVnIjoieCJ9`;
    const item = { type: 'reasoning.encrypted', data: cipher, format: 'openai-responses-v1' };
    const captured = {
      frames: [
        {
          request: { body: { messages: [{ role: 'assistant', reasoning_details: [item] }] } },
          response: {
            body: `data: ${JSON.stringify({ choices: [{ delta: { reasoning_details: [item] } }] })}\n\n`,
          },
        },
      ],
      watched: [{ message: { content: [{ thinkingSignature: JSON.stringify([item]) }] } }],
    };

    it('is replaced by one placeholder wherever a capture holds it, and the rest of the frame is kept', () => {
      const scrubbed = scrub(captured);
      expect(JSON.stringify(scrubbed)).not.toContain('gAAAAAB');
      const kept = { ...item, data: ENCRYPTED };
      const [frame] = scrubbed.frames;
      expect(frame!.request.body.messages[0]!.reasoning_details).toEqual([kept]);
      expect(frame!.response.body).toBe(
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_details: [kept] } }] })}\n\n`,
      );
      expect(scrubbed.watched[0]!.message.content[0]!.thinkingSignature).toBe(
        JSON.stringify([kept]),
      );
      expect(findResidue(scrubbed)).toEqual([]);
    });

    it('is residue where it was left', () => {
      expect(findResidue(captured).map((residue) => residue.class)).toEqual([
        'ciphertext',
        'ciphertext',
        'ciphertext',
      ]);
    });

    it('holds only the placeholder in every committed Pi recording and events fixture', () => {
      const held = /reasoning\.encrypted\\*",\s*\\*"data\\*":\s*\\*"([^"\\]*)/g;
      let items = 0;
      for (const dir of ['contract/recordings/pi', 'fixtures/pi-events']) {
        const root = join(import.meta.dirname, '..', dir);
        for (const file of readdirSync(root).filter((f) => f.endsWith('.json'))) {
          const text = readFileSync(join(root, file), 'utf8');
          const values = [...text.matchAll(held)].map((match) => match[1]);
          // Every item was read: none holds its value in another place or order.
          expect(values.length, file).toBe(text.split('reasoning.encrypted').length - 1);
          expect(
            [...new Set(values)].filter((value) => value !== ENCRYPTED),
            file,
          ).toEqual([]);
          items += values.length;
        }
      }
      expect(items).toBeGreaterThan(20);
    });
  });

  it('reports a key named in an object key, not only in a value', () => {
    expect(findResidue({ 'sk-ant-api03-AbCdEf0123456789': 1 })).toEqual([
      { path: '$', class: 'key' },
    ]);
  });
});

describe('minimiseConfigRead', () => {
  it('keeps only the MCP server names of a Codex `config/read` answer, the one field the adapter reads (D11)', () => {
    const answer = {
      config: {
        model: 'gpt-5.6-luna',
        projects: { '/Users/someone/Private/thesis': { trust_level: 'trusted' } },
        notify: ['/Applications/Some.app/notify'],
        mcp_servers: {
          tool: { command: 'node', args: ['server.js'], env: { TOKEN_PATH: '/Users/someone/.t' } },
          remote: { url: 'http://127.0.0.1:9/stream', enabled: true },
        },
      },
      origins: { model: { name: { type: 'user', file: '/Users/someone/.codex/config.toml' } } },
    };
    expect(minimiseConfigRead(answer)).toEqual({
      config: { mcp_servers: { tool: {}, remote: {} } },
    });
  });

  it('gives an answer with no servers, or no config, an empty server map', () => {
    expect(minimiseConfigRead({ config: { model: 'x' } })).toEqual({ config: { mcp_servers: {} } });
    expect(minimiseConfigRead(undefined)).toEqual({ config: { mcp_servers: {} } });
  });
});

describe('ServerNames', () => {
  it('replaces each learnt MCP server name, as a key or a whole string, with server-<n> in sorted order, the same throughout', () => {
    const names = new ServerNames();
    names.learn(['zeta', 'alpha']);
    names.learn(['beta', 'alpha']);
    expect(
      names.apply({
        config: { mcp_servers: { zeta: { enabled: false }, alpha: {}, beta: {}, echo: {} } },
        data: [{ name: 'alpha' }, { name: 'echo' }, { name: 'zeta-documentation' }],
        text: 'the alpha server',
      }),
    ).toEqual({
      config: {
        mcp_servers: { 'server-2': { enabled: false }, 'server-1': {}, 'server-3': {}, echo: {} },
      },
      data: [{ name: 'server-1' }, { name: 'echo' }, { name: 'zeta-documentation' }],
      text: 'the alpha server',
    });
    names.reset();
    names.learn(['zeta']);
    expect(names.apply(['zeta', 1, null, true])).toEqual(['server-1', 1, null, true]);
  });
});
