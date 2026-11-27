import semver from 'semver';
import packageJson from '../../package.json' with { type: 'json' };

/** The upgrade how-to for a scaffolded project: the one place its address is written. */
export const UPGRADE_HOWTO_URL =
  'https://github.com/galanov-and-co/gco-wiki/blob/main/wiki/portfolio/how-to/upgrade-scaffolded-project.md';

/**
 * The how-to's section for create-gco-app's major `version` (the running package's by default): `## To create-gco-app
 * <major>`, whose anchor never changes once written.
 */
export function upgradeSectionUrl(version: string = packageJson.version): string {
  return `${UPGRADE_HOWTO_URL}#to-create-gco-app-${semver.major(version)}`;
}
