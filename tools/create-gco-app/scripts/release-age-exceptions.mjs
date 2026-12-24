#!/usr/bin/env node
/**
 * Names the repositories that hold an expired release-age exception, for gco-portfolio's `release-age-exceptions.yml`
 * to clean.
 * It reads every repository the token reaches through the API, with the same reader the pull-request check and the
 * cleanup use. What that reader refuses, or a repository it cannot read, fails the run without holding up the others.
 *
 *   ORG=<org> GH_TOKEN=<token> node tools/create-gco-app/scripts/release-age-exceptions.mjs
 */
import { appendFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  escape,
  findExpired,
  isWorkspaceFile,
  read,
  registryReader,
} from '../../../.github/actions/release-age-exceptions/release-age-exceptions.mjs';
import { githubReader, readAll } from './deferred-updates.mjs';

/** The expired entries of one repository's default branch. Throws on anything it cannot read. */
async function expiredIn(get, root, published) {
  const fetched = async (path) => {
    const { status, body } = await get(`${root}${path}`);
    if (status !== 200) throw new Error(`HTTP ${status} for ${path}`);
    return body;
  };
  if ((await get(`${root}/git/trees/HEAD`)).status === 409) return []; // an empty repository
  const { tree, truncated } = await fetched('/git/trees/HEAD?recursive=1');
  if (truncated) throw new Error('the file tree is truncated');
  const expired = [];
  for (const { path } of tree.filter(
    (item) => item.type === 'blob' && isWorkspaceFile(item.path),
  )) {
    const { content } = await fetched(`/contents/${path}`);
    const { entries, problems } = read(Buffer.from(content, 'base64').toString('utf8'));
    if (problems.length > 0) {
      throw new Error(
        problems.map(({ line, message }) => `${path}:${line + 1}: ${message}`).join('; '),
      );
    }
    expired.push(...(await findExpired(entries, published)));
  }
  return expired;
}

export async function main(env, get = githubReader(env.GH_TOKEN), published = registryReader()) {
  const installed = await readAll(
    get,
    '/installation/repositories',
    (body) => body?.repositories ?? [],
  );
  const repositories = installed.filter((repo) => !repo.archived).map((repo) => repo.name);
  // A token that reaches nothing must not read as nothing expired.
  if (!repositories.includes('gco-devkit')) throw new Error('the token does not reach gco-devkit');
  const toClean = [];
  let failed = false;
  for (const repo of repositories) {
    try {
      const expired = await expiredIn(get, `/repos/${env.ORG}/${repo}`, published);
      if (expired.length > 0) toClean.push(repo);
      console.log(`${repo}: ${expired.map(({ entry }) => entry).join(', ') || 'nothing'} expired`);
    } catch (error) {
      failed = true;
      console.log(`::error title=Release-age exception::${escape(`${repo}: ${error.message}`)}`);
    }
  }
  appendFileSync(env.GITHUB_OUTPUT, `repositories=${JSON.stringify(toClean)}\n`);
  return failed ? 1 : 0;
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  process.exitCode = await main(process.env);
}
