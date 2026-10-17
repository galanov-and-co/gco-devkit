/**
 * Gives the EAS cloud builder's workspace install a GitHub Packages credential.
 *
 * The `eas-build-pre-install` hook runs this before `pnpm install`. pnpm 11 reads
 * registry auth from the workspace-root `.npmrc`, its own `auth.ini` and the user's
 * `~/.npmrc` — never from an `.npmrc` beside a workspace package — and this repo
 * keeps no auth line at the root, because a root line shadows the developer's home
 * `~/.npmrc` and CI's own userconfig. On the builder nothing else supplies one, so
 * this writes the scope mapping and the credential to the builder's userconfig:
 * `NPM_CONFIG_USERCONFIG` when it is set and non-empty, which pnpm then reads in
 * place of `~/.npmrc`, otherwise `~/.npmrc`.
 *
 * It writes the REFERENCE `${PACKAGES_READ_TOKEN}`, never the value: pnpm expands
 * environment variables in user-level auth files, and the EAS environment secret
 * is set for the whole build. The file is mode 0600 all the same.
 *
 * Only on an EAS cloud build (`EAS_BUILD=true`, `EAS_BUILD_RUNNER=eas-build`): a
 * local `eas build --local` runs as the developer, whose `~/.npmrc` is theirs. With
 * the secret empty it exits 1 and names it, rather than letting the install fail
 * later on an anonymous 401.
 *
 * `eas.json` sets `pnpm_config_verify_deps_before_run=false` for every profile:
 * EAS runs the hook with `pnpm run`, and pnpm 11 otherwise installs before running
 * any script — before this one has written anything.
 */
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const SCOPE_KEY = '@galanov-and-co:registry';
const AUTH_KEY = '//npm.pkg.github.com/:_authToken';
const SECRET = 'PACKAGES_READ_TOKEN';

if (process.env.EAS_BUILD !== 'true' || process.env.EAS_BUILD_RUNNER !== 'eas-build') {
  console.log('eas-registry-auth: not an EAS cloud build, npm userconfig left untouched');
  process.exit(0);
}

if ((process.env[SECRET] ?? '').trim() === '') {
  console.error(
    `eas-registry-auth: the EAS environment secret ${SECRET} is empty or unset for this build. ` +
      'Create it (visibility Secret) in the environment this build profile uses; without it the ' +
      'install cannot read @galanov-and-co/* from GitHub Packages.',
  );
  process.exit(1);
}

const file = process.env.NPM_CONFIG_USERCONFIG || path.join(homedir(), '.npmrc');
let existing = '';
try {
  existing = readFileSync(file, 'utf8');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const kept = existing
  .split('\n')
  .filter(
    (line) =>
      line.trim() !== '' && !line.startsWith(`${SCOPE_KEY}=`) && !line.startsWith(`${AUTH_KEY}=`),
  );
writeFileSync(
  file,
  [...kept, `${SCOPE_KEY}=https://npm.pkg.github.com`, `${AUTH_KEY}=\${${SECRET}}`, ''].join('\n'),
  { mode: 0o600 },
);
chmodSync(file, 0o600);
console.log(
  `eas-registry-auth: wrote the npm.pkg.github.com scope and credential reference to ${file}`,
);
