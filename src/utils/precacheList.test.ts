import { describe, it, expect } from 'vitest';
import {
  applySwBuildMeta,
  buildPrecacheList,
  computeBuildId,
  SW_BUILD_ID_PLACEHOLDER,
  SW_PRECACHE_PLACEHOLDER,
} from './precacheList';

const DIST_FILES = [
  'index.html',
  'manifest.webmanifest',
  'sw.js',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'assets/index-Ab12Cd34.js',
  'assets/index-Ab12Cd34.js.map',
  'assets/index-Ef56Gh78.css',
  'assets/Gengar_Logo-9x8y7z.png',
  'assets/Calendar_Favicon-1a2b3c.png',
];

describe('buildPrecacheList', () => {
  const urls = buildPrecacheList(DIST_FILES);

  it('includes index.html, the manifest, icons and hashed assets', () => {
    expect(urls).toContain('/index.html');
    expect(urls).toContain('/manifest.webmanifest');
    expect(urls).toContain('/icons/icon-192.png');
    expect(urls).toContain('/icons/apple-touch-icon.png');
    expect(urls).toContain('/icons/icon-512.png');
    expect(urls).toContain('/assets/index-Ab12Cd34.js');
    expect(urls).toContain('/assets/index-Ef56Gh78.css');
    expect(urls).toContain('/assets/Gengar_Logo-9x8y7z.png');
  });

  it('excludes sw.js itself and source maps', () => {
    expect(urls).not.toContain('/sw.js');
    expect(urls).not.toContain('/assets/index-Ab12Cd34.js.map');
    for (const url of urls) {
      expect(url.endsWith('.map')).toBe(false);
    }
  });

  it('normalizes Windows separators and leading slashes, and dedupes', () => {
    const messy = buildPrecacheList([
      'assets\\index-Ab12Cd34.js',
      '/assets/index-Ab12Cd34.js',
      './index.html',
    ]);
    expect(messy).toEqual(['/assets/index-Ab12Cd34.js', '/index.html']);
  });

  it('is deterministic and sorted', () => {
    expect(urls).toEqual(buildPrecacheList([...DIST_FILES].reverse()));
    expect(urls).toEqual([...urls].sort());
  });
});

describe('computeBuildId', () => {
  it('is stable for identical file lists and changes when files change', () => {
    const a = computeBuildId(DIST_FILES);
    const b = computeBuildId([...DIST_FILES].reverse());
    expect(a).toBe(b);
    const c = computeBuildId([...DIST_FILES, 'assets/index-Zz99Yy88.js']);
    expect(c).not.toBe(a);
  });
});

describe('applySwBuildMeta', () => {
  it('substitutes the build id and precache list placeholders', () => {
    const source = `const BUILD_ID = '${SW_BUILD_ID_PLACEHOLDER}';\nconst PRECACHE_URLS = ${SW_PRECACHE_PLACEHOLDER};`;
    const out = applySwBuildMeta(source, 'abc-1', ['/index.html', '/assets/a.js']);
    expect(out).toBe(
      `const BUILD_ID = 'abc-1';\nconst PRECACHE_URLS = ["/index.html","/assets/a.js"];`
    );
  });

  it('leaves no placeholders behind and survives $ sequences in file names', () => {
    const source = `const BUILD_ID = '${SW_BUILD_ID_PLACEHOLDER}';\nconst PRECACHE_URLS = ${SW_PRECACHE_PLACEHOLDER};`;
    const out = applySwBuildMeta(source, 'id-2', ['/assets/$&-weird.js']);
    expect(out).not.toContain(SW_BUILD_ID_PLACEHOLDER);
    expect(out).not.toContain(SW_PRECACHE_PLACEHOLDER);
    expect(out).toContain('/assets/$&-weird.js');
  });
});
