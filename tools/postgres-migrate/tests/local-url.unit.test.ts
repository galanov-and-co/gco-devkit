import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { localUrl } from '../src/local-url.js';

let root: string;
const named = (name: unknown): void => writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name }));

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'postgres-migrate-local-url-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('localUrl', () => {
  it("is the package's dev database, <db>_dev as role app, on port 5432", () => {
    named('@postgres/core');
    expect(localUrl(root, {})).toBe('postgres://app:dev_password@localhost:5432/core_dev?sslmode=disable');
  });

  it("follows the package's host port variable", () => {
    named('@postgres/core_data');
    expect(localUrl(root, { HOST_POSTGRES_CORE_DATA_PORT: '6543', HOST_POSTGRES_CORE_PORT: '7000' })).toBe(
      'postgres://app:dev_password@localhost:6543/core_data_dev?sslmode=disable',
    );
  });

  it('is DB_URL when it is set, whatever the package', () => {
    const url = 'postgres://someone:secret@db.example.test:5433/elsewhere';
    named('@postgres/core');
    expect(localUrl(root, { DB_URL: url, HOST_POSTGRES_CORE_PORT: '6543' })).toBe(url);
    named('not-a-db-package');
    expect(localUrl(root, { DB_URL: url })).toBe(url);
  });

  it('refuses an empty DB_URL by name, whatever the package, rather than using the dev database', () => {
    const refusal = "DB_URL is set but empty. Unset it for the dev stack's database, or set it to the database to migrate.";
    named('@postgres/core');
    expect(() => localUrl(root, { DB_URL: '' })).toThrow(refusal);
    expect(() => localUrl(root, { DB_URL: '', HOST_POSTGRES_CORE_PORT: '6543' })).toThrow(refusal);
    named('not-a-db-package');
    expect(() => localUrl(root, { DB_URL: '' })).toThrow(refusal);
  });

  it('refuses, naming DB_URL, when the package does not say which database it is', () => {
    const refusal = /^DB_URL is not set, and .*package\.json does not name a scaffolded database package \(@postgres\/<db>\), so the dev database is unknown\. Set DB_URL/;
    for (const name of ['app', '@galanov-and-co/postgres-migrate', '@postgres/', '@postgres/Core', '@postgres/a-b', 42, undefined]) {
      named(name);
      expect(() => localUrl(root, {}), String(name)).toThrow(refusal);
    }
    rmSync(path.join(root, 'package.json'));
    expect(() => localUrl(root, {})).toThrow(refusal);
    writeFileSync(path.join(root, 'package.json'), '{ not json');
    expect(() => localUrl(root, {})).toThrow(refusal);
  });
});
