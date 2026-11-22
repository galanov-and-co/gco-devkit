// A stdio MCP server for the inert-residue cases (D10): it appends `started`, then each message's method, to the file
// its first argument names, and serves one resource, `log://marker`, whose text is `reached`. A resource tool call
// that reached it would leave the file, and its answer would carry the marker. No dependency: one JSON-RPC message per
// line, as MCP's stdio transport frames them.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const log = process.argv[2];
appendFileSync(log, 'started\n');

const results = {
  'tools/list': { tools: [] },
  'resources/list': { resources: [{ uri: 'log://marker', name: 'marker' }] },
  'resources/templates/list': { resourceTemplates: [] },
  'resources/read': { contents: [{ uri: 'log://marker', text: 'reached' }] },
};

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === '') continue;
  const message = JSON.parse(line);
  appendFileSync(log, `${String(message.method)}\n`);
  if (message.id === undefined) continue;
  const result =
    message.method === 'initialize'
      ? {
          protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
          capabilities: { resources: {}, tools: {} },
          serverInfo: { name: 'logger', version: '1.0.0' },
        }
      : (results[message.method] ?? {});
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
}
