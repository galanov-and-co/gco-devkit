#!/usr/bin/env node
/**
 * OSV's temporary GHSA-mrhx-c7xc-m3w5 ignore is advisory-ID-wide. Reject any
 * vulnerable Zod 4 despite the ignore, without relying on installed packages.
 * gco-portfolio#170 owns the Zod 3 exception's retirement.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const lockfilePath = resolve(dirname(fileURLToPath(import.meta.url)), 'pnpm-lock.yaml');

export function validateZod4(source) {
  const normalized = source.replace(/\r\n/g, '\n');
  const packages = [...normalized.matchAll(/^packages:[ \t]*$/gm)];
  const snapshots = [...normalized.matchAll(/^snapshots:[ \t]*$/gm)];
  if (packages.length !== 1 || snapshots.length !== 1 || packages[0].index >= snapshots[0].index) {
    throw new Error('expected one packages block followed by one snapshots block');
  }
  const block = normalized.slice(packages[0].index + packages[0][0].length, snapshots[0].index);
  const versions = [];
  for (const match of block.matchAll(/^  (.+?):(?:[ \t].*)?$/gm)) {
    const key = match[1].replace(/^['"]|['"]$/g, '');
    if (!key.startsWith('zod@')) continue;
    const version = /^zod@(\d+)\.(\d+)\.(\d+)$/.exec(key);
    if (!version) throw new Error(`unrecognized Zod package key: ${match[1]}`);
    if (Number(version[1]) !== 4) continue;
    versions.push(key.slice(4));
    if (Number(version[2]) < 6 || (Number(version[2]) === 6 && Number(version[3]) < 6)) {
      throw new RangeError(`${key} is below patched Zod 4.6.6`);
    }
  }
  if (versions.length === 0) throw new Error('found no resolved Zod 4 package to grade');
  return versions;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) {
    console.error('Zod 4 guard DID NOT RUN: no CLI arguments are accepted');
    process.exit(2);
  }
  try {
    const versions = validateZod4(readFileSync(lockfilePath, 'utf8'));
    console.log(`Zod 4 guard PASS: ${versions.join(', ')}`);
  } catch (error) {
    const status = error instanceof RangeError ? 1 : 2;
    console.error(`Zod 4 guard ${status === 2 ? 'DID NOT RUN' : 'FAILED'}: ${error.message}`);
    process.exit(status);
  }
}
