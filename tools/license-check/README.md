# @galanov-and-co/license-check

License compliance checker for commercial-use safety. Scans project dependencies and warns about licenses that may restrict commercial use.

## Purpose

This shared package provides license scanning functionality for all workspaces in the monorepo. It identifies packages with potentially restrictive licenses (GPL, AGPL, LGPL, Commercial, Proprietary, CC BY-NC) that could conflict with commercial use.

## Usage

### CLI Usage (Recommended)

After installing, the `license-check` command is available:

```bash
pnpm run compliance:licenses
```

This command:
1. Scans all dependencies in the current workspace
2. Identifies packages with restrictive licenses
3. Generates a report in `.compliance-reports/license-scan-results.json`
4. Exits with appropriate status code

### Programmatic Usage

For advanced use cases, you can import and use the function directly:

```typescript
import { runLicenseCheck, DEFAULT_CONFIG } from '@galanov-and-co/license-check';

// Use with defaults
await runLicenseCheck();

// Or customize configuration
await runLicenseCheck({
  warnLicenses: ['GPL', 'AGPL', 'Proprietary'],
  allowPackages: ['ffmpeg-static'],
  outputDir: '.custom-reports',
  cwd: '/path/to/project'
});
```

## Default Configuration

### Warn Licenses
The following licenses trigger warnings:
- **GPL** (GNU General Public License) - Copyleft license requiring source distribution
- **AGPL** (Affero GPL) - Network copyleft variant
- **LGPL** (Lesser GPL) - Library-focused copyleft
- **Commercial** - Proprietary commercial licenses
- **Proprietary** - Closed-source licenses
- **CC BY-NC** (Creative Commons Non-Commercial) - Restricts commercial use

### Report Location
Reports are saved to `.compliance-reports/license-scan-results.json` in the workspace directory.

### Allow Packages
Use `allowPackages` (programmatic API) or `LICENSE_CHECK_ALLOW_PACKAGES` (CLI env var) to exempt known packages by
name from warnings.

```bash
LICENSE_CHECK_ALLOW_PACKAGES=ffmpeg-static pnpm run compliance:licenses
```

## Exit Codes

- **0**: Success - no restrictive licenses found
- **1**: Warnings - restrictive licenses detected (exits with failure for CI)
- **2**: Error - configuration or execution failure (tool not installed, no package.json, etc.)

## Setup in Workspaces

### 1. Add to package.json

```json
{
  "scripts": {
    "compliance:licenses": "license-check"
  },
  "devDependencies": {
    "@galanov-and-co/license-check": "workspace:*",
    "license-checker-rseidelsohn": "^4.4.2"
  }
}
```

### 2. Install Dependencies

```bash
pnpm install
```

### 3. Run License Check

```bash
pnpm run compliance:licenses
```

## CI Integration

Add a license scan job to your CI workflow:

```yaml
license_scan:
  name: License Compliance Check
  runs-on: ubuntu-latest
  timeout-minutes: 5
  defaults:
    run:
      working-directory: <workspace-name>
  steps:
    - name: Checkout
      uses: actions/checkout@v6

    - name: Setup Node & pnpm
      uses: ./.github/actions/setup-node-pnpm
      with:
        node-version: '25'

    - name: Install dependencies
      run: pnpm install --frozen-lockfile

    - name: Run license check
      run: pnpm run compliance:licenses

    - name: Upload compliance reports
      uses: actions/upload-artifact@v6
      if: always()
      with:
        name: <workspace>-compliance-reports
        path: <workspace>/.compliance-reports/
        if-no-files-found: ignore
```

## Dependencies

### Peer Dependencies
- `license-checker-rseidelsohn@^4.0.0` - License scanning tool

Each consuming workspace must install `license-checker-rseidelsohn` as a devDependency.

## Report Format

The generated JSON report includes:

```json
{
  "timestamp": "2026-02-05T12:00:00.000Z",
  "totalPackages": 150,
  "hasWarnings": true,
  "warnings": [
    {
      "package": "some-package@1.0.0",
      "license": "GPL-3.0",
      "repository": "https://github.com/example/package"
    }
  ]
}
```

## Maintenance

### Building

After modifying source files in `src/`, rebuild the package:

```bash
cd tools/license-check
pnpm run build
```

### Updating Warn List

To modify the default warn list, edit `src/config.ts`:

```typescript
export const DEFAULT_CONFIG = {
  warnLicenses: ['GPL', 'AGPL', 'LGPL', 'Commercial', 'Proprietary', 'CC BY-NC'],
  allowPackages: [],
  outputDir: '.compliance-reports',
};
```

Then rebuild the package.

## Future Enhancements

Planned features:
- Support for `license-check.config.js` configuration file
- Custom warn lists per workspace
- Additional output formats (HTML, CSV)
- Automatic PR comments with findings
