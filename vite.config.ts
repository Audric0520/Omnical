import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import {
  applySwBuildMeta,
  buildPrecacheList,
  computeBuildId,
} from './src/utils/precacheList';

/**
 * Recursively list all files under `dir` as POSIX-style paths relative to it.
 */
function listFilesRecursively(dir: string, base: string = dir): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    const stats = statSync(abs);
    if (stats.isDirectory()) {
      out.push(...listFilesRecursively(abs, base));
    } else {
      out.push(relative(base, abs));
    }
  }
  return out;
}

/**
 * Small inline plugin (no extra dependencies): after the build finishes, replace
 * the `__OMNICAL_BUILD_ID__` / `__OMNICAL_PRECACHE_URLS__` placeholders in the
 * copied `dist/sw.js` with the deterministic build id and the full list of
 * built files (everything except sw.js itself and source maps).
 */
function omnicalSwPrecache(): Plugin {
  return {
    name: 'omnical-sw-precache',
    apply: 'build',
    closeBundle() {
      const distDir = resolve(process.cwd(), 'dist');
      const swPath = join(distDir, 'sw.js');
      const source = readFileSync(swPath, 'utf8');
      const files = listFilesRecursively(distDir);
      const precacheUrls = buildPrecacheList(files);
      const buildId = computeBuildId(files);
      writeFileSync(swPath, applySwBuildMeta(source, buildId, precacheUrls));
    },
  };
}

export default defineConfig({
  plugins: [react(), omnicalSwPrecache()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true,
  },
});
