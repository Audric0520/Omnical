/**
 * Pure helpers for building the service-worker precache list at build time.
 *
 * `vite.config.ts` scans the `dist/` output and feeds the relative file paths
 * here; the result is injected into the built `dist/sw.js` in place of the
 * `__OMNICAL_PRECACHE_URLS__` / `__OMNICAL_BUILD_ID__` placeholders. Keeping
 * the logic pure (no node/fs) makes it unit-testable in Vitest.
 */

/** Placeholder token for the build id inside `public/sw.js`. */
export const SW_BUILD_ID_PLACEHOLDER = '__OMNICAL_BUILD_ID__';

/** Placeholder token for the precache URL array inside `public/sw.js`. */
export const SW_PRECACHE_PLACEHOLDER = '__OMNICAL_PRECACHE_URLS__';

/** The service worker script itself is never precached. */
const SW_FILE_NAME = 'sw.js';

/**
 * Normalize raw relative paths (POSIX or Windows separators) into
 * root-relative URLs and filter out files that must not be precached:
 * `sw.js` itself and any source map.
 */
export function buildPrecacheList(files: string[]): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];

  for (const raw of files) {
    const normalized = raw
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '')
      .trim();
    if (!normalized || normalized.endsWith('/')) continue;

    const lower = normalized.toLowerCase();
    if (lower === SW_FILE_NAME) continue;
    if (lower.endsWith('.map')) continue;

    const url = `/${normalized}`;
    if (!seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  }

  urls.sort();
  return urls;
}

/**
 * Deterministic short build id derived from the precache list, so rebuilding
 * identical output keeps the same cache name while any file change busts it.
 */
export function computeBuildId(files: string[]): string {
  const list = buildPrecacheList(files);
  const input = list.join('\n');
  // FNV-1a 32-bit
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(36)}-${list.length.toString(36)}`;
}

/**
 * Replace the placeholder tokens in the service-worker source with the real
 * build id and precache URL list. Uses function replacements so `$` sequences
 * in filenames can never corrupt the output.
 */
export function applySwBuildMeta(
  swSource: string,
  buildId: string,
  precacheUrls: string[]
): string {
  return swSource
    .split(SW_BUILD_ID_PLACEHOLDER)
    .join(buildId)
    .split(SW_PRECACHE_PLACEHOLDER)
    .join(JSON.stringify(precacheUrls));
}
