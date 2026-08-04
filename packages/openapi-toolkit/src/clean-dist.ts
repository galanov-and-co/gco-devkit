import fs from 'node:fs/promises';
import path from 'node:path';

export async function cleanDist(packageDir: string): Promise<void> {
  const distDir = path.join(packageDir, 'dist');
  await fs.rm(distDir, { recursive: true, force: true });
}
