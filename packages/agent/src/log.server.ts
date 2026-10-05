// The event log's file sink, the line stream replay reads, and a continue's repair of the file (RFC §12, §13, D7,
// D29): the log's Node I/O, kept out of the core so only the server entry reaches it (D21). Paths are joined as
// strings.
import {
  appendFileSync,
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { createInterface } from 'node:readline';

import {
  LOG_FILE,
  Recovery,
  recover,
  type EventSink,
  type LogReplay,
  type Replayed,
} from './log.js';

const runDir = (dir: string, runId: string): string => `${dir.replace(/\/+$/, '')}/${runId}`;

const CHUNK = 64 * 1024;
const NEWLINE = 0x0a;

/** Reads `[start, end)` of an open file. */
function readRange(fd: number, start: number, end: number): Buffer {
  const bytes = Buffer.alloc(end - start);
  let read = 0;
  while (read < bytes.length) {
    const n = readSync(fd, bytes, read, bytes.length - read, start + read);
    if (n === 0) break;
    read += n;
  }
  return bytes.subarray(0, read);
}

/**
 * Replays a log one line at a time, never as one string (D7), and finds the byte offset where its kept prefix ends.
 * Synchronous, so a continue's refusals throw from `run()` (RFC §13).
 */
export function replayFile(file: string): { replayed: Replayed; keptEnd: number; size: number } {
  const recovery = new Recovery();
  const fd = openSync(file, 'r');
  try {
    let keptEnd = 0;
    let offset = 0;
    let pending: Buffer[] = [];
    let pendingStart = 0;
    const chunk = Buffer.alloc(CHUNK);
    const feed = (bytes: Buffer, end: number): void => {
      const before = recovery.keptLines;
      recovery.feed(bytes.toString('utf8'));
      if (recovery.keptLines > before) keptEnd = end;
    };
    for (;;) {
      const n = readSync(fd, chunk, 0, CHUNK, offset);
      if (n === 0) break;
      let from = 0;
      for (let i = 0; i < n; i++) {
        if (chunk[i] !== NEWLINE) continue;
        pending.push(Buffer.from(chunk.subarray(from, i)));
        feed(Buffer.concat(pending), offset + i + 1);
        pending = [];
        from = i + 1;
        pendingStart = offset + i + 1;
      }
      if (from < n) pending.push(Buffer.from(chunk.subarray(from, n)));
      offset += n;
    }
    // A last line with no newline is a line all the same; a continue writes the newline before it appends.
    if (pending.length > 0 && offset > pendingStart) feed(Buffer.concat(pending), offset);
    return { replayed: recovery.finish(), keptEnd, size: offset };
  } finally {
    closeSync(fd);
  }
}

/**
 * Before a continue's first append: the dropped bytes moved to `events.dropped-<n>.jsonl` first, then the log cut
 * to its kept prefix, so a crash between the two loses nothing; then a newline when the kept prefix does not end in
 * one, so the continue's first line starts a line (D29).
 */
export function repairFile(file: string, read: { keptEnd: number; size: number }): void {
  const { keptEnd, size } = read;
  const fd = openSync(file, 'r');
  let dropped: Buffer;
  let last: number | undefined;
  try {
    dropped = readRange(fd, keptEnd, size);
    last = keptEnd > 0 ? readRange(fd, keptEnd - 1, keptEnd)[0] : undefined;
  } finally {
    closeSync(fd);
  }
  if (dropped.length > 0) {
    const folder = file.slice(0, file.lastIndexOf('/'));
    let n = 1;
    while (existsSync(`${folder}/events.dropped-${n}.jsonl`)) n += 1;
    writeFileSync(`${folder}/events.dropped-${n}.jsonl`, dropped, { flag: 'wx' });
    truncateSync(file, keptEnd);
  }
  if (last !== undefined && last !== NEWLINE) appendFileSync(file, '\n');
}

/** Writes each run's log to `<dir>/<runId>/events.jsonl`, which continuing a run replays. At most one per agent. */
export function eventLogDir(dir: string): Extract<EventSink, { kind: 'dir' }> {
  const logFile = (runId: string): string => `${runDir(dir, runId)}/${LOG_FILE}`;
  return {
    kind: 'dir',
    dir,
    hasLog: (runId) => existsSync(logFile(runId)),
    replay: (runId): LogReplay => {
      const file = logFile(runId);
      const read = replayFile(file);
      return { replayed: read.replayed, repair: () => repairFile(file, read) };
    },
    open: (runId) => {
      const folder = runDir(dir, runId);
      const file = logFile(runId);
      let made = false;
      return {
        file,
        append: (line) => {
          if (!made) {
            mkdirSync(folder, { recursive: true });
            made = true;
          }
          appendFileSync(file, line);
        },
      };
    },
  };
}

/** Replays a log file through a line stream, never as one string (D7); see `recover`. */
export function replay(file: string): Promise<Replayed> {
  return recover(
    createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity }),
  );
}
