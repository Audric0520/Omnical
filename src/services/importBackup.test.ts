import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent, ThemePreferences } from '../types/calendar';
import {
  buildBackup,
  getBackupFileSizeError,
  MAX_BACKUP_FILE_BYTES,
  parseBackup,
} from './backup';
import {
  buildImportPlan,
  buildImportPreview,
  formatImportSummary,
  mergeImportedThemeSettings,
} from './importBackup';

const NOW = new Date('2026-12-03T08:30:00.000Z');

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'evt-1',
    title: 'Weekly lab',
    start: '2026-11-02T09:00',
    end: '2026-11-02T10:00',
    allDay: false,
    category: 'class-sched',
    location: 'Main Hall',
    description: 'Series notes',
    recurrence: 'custom',
    customRecurrence: {
      interval: 1,
      unit: 'week',
      daysOfWeek: [1, 6],
      daySchedule: [
        {
          weekday: 1,
          start: '07:30',
          end: '10:00',
          description: 'Lab',
          location: 'Room 204',
        },
        {
          weekday: 6,
          start: '08:00',
          end: '09:00',
          description: 'Review',
          location: 'Library',
        },
      ],
      endType: 'never',
      occurrences: 13,
    },
    exceptionDates: ['2026-11-09'],
    recurrenceUntil: '2026-12-31',
    isTask: false,
    completed: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function rawBackupJson(
  events: unknown[],
  options: { settings?: unknown; mutate?: (root: Record<string, unknown>) => void } = {}
): string {
  const base = buildBackup([], { now: NOW });
  const root: Record<string, unknown> = {
    ...base,
    events,
    settings: options.settings ?? base.settings,
  };
  options.mutate?.(root);
  return JSON.stringify(root);
}

function parseOk(json: string) {
  const result = parseBackup(json);
  if (!result.ok) throw new Error(`Expected parse success: ${result.error}`);
  return result;
}

const currentPrefs: ThemePreferences = {
  globalTheme: 'light',
  monthThemes: { '2026-12': 'dark' },
  weekThemes: { '2026-11-29': 'gengar' },
};

const backupPrefs: ThemePreferences = {
  globalTheme: 'wednesday',
  monthThemes: { '2026-12': 'ooo', '2027-01': 'gengar' },
  weekThemes: {
    '2026-11-29': 'dark',
    '2027-01-03': 'wednesday',
  },
};

function installStorageSpy() {
  const writes: Array<[string, string]> = [];
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push([key, String(value)]);
      values.set(key, String(value));
    },
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  });
  return writes;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('import round trip and planning', () => {
  it('round trips export into an empty store', () => {
    const original = makeEvent();
    const backup = buildBackup([original], {
      now: NOW,
      settings: { themePrefs: currentPrefs },
    });
    const parsed = parseOk(JSON.stringify(backup));

    expect(parsed.importData.events).toHaveLength(1);
    expect(parsed.importData.events[0]).toMatchObject({
      id: 'evt-1',
      title: 'Weekly lab',
      recurrenceUntil: '2026-12-31',
      exceptionDates: ['2026-11-09'],
    });
    expect(parsed.importData.events[0].customRecurrence?.daySchedule).toEqual(
      original.customRecurrence?.daySchedule
    );

    const plan = buildImportPlan({
      events: parsed.importData.events,
      mode: 'skip',
      currentItems: [],
      currentThemePrefs: currentPrefs,
      backupThemePrefs: parsed.importData.events.length
        ? parsed.data.settings.themePrefs
        : undefined,
      importSettings: false,
      invalidCount: parsed.importData.skipped,
    });

    expect(plan.writes.map((event) => event.id)).toEqual(['evt-1']);
    expect(plan.newCount).toBe(1);
    expect(plan.importedCount).toBe(1);
  });

  it('is idempotent when the same Skip import runs repeatedly', () => {
    const parsed = parseOk(
      JSON.stringify(buildBackup([makeEvent()], { now: NOW }))
    );
    const first = buildImportPlan({
      events: parsed.importData.events,
      mode: 'skip',
      currentItems: [],
      currentThemePrefs: currentPrefs,
      importSettings: false,
      invalidCount: 0,
    });
    const second = buildImportPlan({
      events: parsed.importData.events,
      mode: 'skip',
      currentItems: first.writes,
      currentThemePrefs: currentPrefs,
      importSettings: false,
      invalidCount: 0,
    });

    expect(first.writes).toHaveLength(1);
    expect(second.writes).toHaveLength(0);
    expect(second.existingCount).toBe(1);
    expect(second.skippedExistingCount).toBe(1);
  });

  it('applies new items in both modes, replaces only in Replace, and never deletes', () => {
    const current = [
      { ...makeEvent(), title: 'Current version' },
      { ...makeEvent({ id: 'untouched' }), title: 'Keep me' },
    ];
    const incoming = [
      makeEvent({ title: 'Backup version' }),
      makeEvent({ id: 'new-item', title: 'New item' }),
    ];

    const skip = buildImportPlan({
      events: incoming,
      mode: 'skip',
      currentItems: current,
      currentThemePrefs: currentPrefs,
      importSettings: false,
      invalidCount: 0,
    });
    const replace = buildImportPlan({
      events: incoming,
      mode: 'replace',
      currentItems: current,
      currentThemePrefs: currentPrefs,
      importSettings: false,
      invalidCount: 0,
    });

    expect(skip.writes.map((event) => event.id)).toEqual(['new-item']);
    expect(skip.writes.map((event) => event.id)).not.toContain('untouched');
    expect(replace.writes.map((event) => event.id)).toEqual([
      'evt-1',
      'new-item',
    ]);
    expect(replace.writes.find((event) => event.id === 'evt-1')?.title).toBe(
      'Backup version'
    );
  });

  it('restores local and cloud-tombstoned items in both modes', () => {
    const incoming = [makeEvent()];
    for (const mode of ['skip', 'replace'] as const) {
      const localRestore = buildImportPlan({
        events: incoming,
        mode,
        currentItems: [
          {
            ...makeEvent({ title: 'Deleted locally' }),
            deleted_at: '2026-12-01T00:00:00.000Z',
          },
        ],
        currentThemePrefs: currentPrefs,
        importSettings: false,
        invalidCount: 0,
      });
      expect(localRestore.writes).toHaveLength(1);
      expect(localRestore.restoredCount).toBe(1);
      expect(localRestore.writes[0]).not.toHaveProperty('deleted_at');

      const cloudRestore = buildImportPlan({
        events: incoming,
        mode,
        currentItems: [],
        cloudDeletedIds: new Set(['evt-1']),
        currentThemePrefs: currentPrefs,
        importSettings: false,
        invalidCount: 0,
      });
      expect(cloudRestore.writes).toHaveLength(1);
      expect(cloudRestore.restoredCount).toBe(1);
    }
  });
});

describe('import validation and field stripping', () => {
  it('strips image storage and runtime/hold fields but keeps HTTPS image URLs', () => {
    const base = makeEvent({ id: 'with-image' });
    const parsed = parseOk(
      rawBackupJson([
        {
          ...base,
          imagePath: 'private/path.jpg',
          imageName: 'path.jpg',
          imageUrl: 'https://cdn.example.com/image.jpg',
          syncHold: 'device-only',
          holdOwnerId: 'owner-id',
          runtimeState: { anything: true },
          user_id: 'user-id',
        },
        {
          ...makeEvent({ id: 'http-image' }),
          imageUrl: 'http://cdn.example.com/image.jpg',
        },
        {
          ...makeEvent({ id: 'data-image' }),
          imageUrl: 'data:image/png;base64,AAAA',
        },
      ])
    );

    const [withImage, httpImage, dataImage] = parsed.importData.events;
    expect(withImage.imageUrl).toBe('https://cdn.example.com/image.jpg');
    expect(withImage).not.toHaveProperty('imagePath');
    expect(withImage).not.toHaveProperty('imageName');
    expect(withImage).not.toHaveProperty('syncHold');
    expect(withImage).not.toHaveProperty('holdOwnerId');
    expect(withImage).not.toHaveProperty('runtimeState');
    expect(withImage).not.toHaveProperty('user_id');
    expect(httpImage).not.toHaveProperty('imageUrl');
    expect(dataImage).not.toHaveProperty('imageUrl');
    expect(parsed.importData.deviceOnlyCount).toBe(1);
    expect(parsed.importData.hasStorageImages).toBe(true);
  });

  it('skips malformed, invalid-date, overlong, and duplicate items with reasons', () => {
    const valid = makeEvent();
    const raw = rawBackupJson([
      valid,
      { ...valid, id: 'duplicate', title: 'First wins' },
      { ...valid, id: 'duplicate', title: 'Second loses' },
      { ...valid, id: 'bad-date', start: '2026-02-30T09:00' },
      { ...valid, id: 'x'.repeat(101) },
      { ...valid, id: 'long-description', description: 'x'.repeat(2001) },
      { ...valid, id: 'bad-exceptions', exceptionDates: ['2026-02-30'] },
      { ...valid, id: 'missing-title', title: '' },
    ]);

    const parsed = parseOk(raw);
    expect(parsed.importData.events.map((event) => event.id)).toEqual([
      'evt-1',
      'duplicate',
    ]);
    expect(
      parsed.importData.events.find((event) => event.id === 'duplicate')?.title
    ).toBe('First wins');
    expect(parsed.importData.duplicateCount).toBe(1);
    expect(parsed.importData.skipped).toBe(6);
    expect(parsed.skipped).toBe(6);
    expect(
      parsed.importData.issues.every((issue) => issue.reason.length > 0)
    ).toBe(true);
  });

  it('ignores unknown keys including __proto__ without polluting objects', () => {
    const json = rawBackupJson([
      makeEvent({ id: 'safe-id', title: 'Safe' }),
    ]).replace(
      '"title":"Safe"',
      '"title":"Safe","__proto__":{"polluted":"yes"},"unknownKey":123'
    );

    const parsed = parseOk(json);
    const imported = parsed.importData.events[0] as unknown as Record<
      string,
      unknown
    >;
    expect(imported).not.toHaveProperty('__proto__');
    expect(imported).not.toHaveProperty('unknownKey');
    expect(({} as { polluted?: string }).polluted).toBeUndefined();
  });

  it('rejects oversized files, bad JSON/format/version, and too many items before writes', () => {
    const writes = installStorageSpy();

    expect(getBackupFileSizeError(MAX_BACKUP_FILE_BYTES)).toBeNull();
    expect(getBackupFileSizeError(MAX_BACKUP_FILE_BYTES + 1)).toMatch(
      /too large/
    );

    const invalidJson = parseBackup('{not json');
    expect(invalidJson).toMatchObject({ ok: false, code: 'invalid-json' });

    const wrongFormat = parseBackup(
      rawBackupJson([], {
        mutate: (root) => {
          root.format = 'something-else';
        },
      })
    );
    expect(wrongFormat).toMatchObject({ ok: false, code: 'wrong-format' });

    const newer = parseBackup(
      rawBackupJson([], {
        mutate: (root) => {
          root.version = 2;
        },
      })
    );
    expect(newer).toEqual({
      ok: false,
      error: 'This backup was made by a newer version of OmniCal',
      code: 'newer-version',
    });

    const older = parseBackup(
      rawBackupJson([], {
        mutate: (root) => {
          root.version = 0;
        },
      })
    );
    expect(older).toMatchObject({ ok: false, code: 'unsupported-version' });

    const tooMany = parseBackup(
      rawBackupJson(Array.from({ length: 5001 }, () => ({})))
    );
    expect(tooMany).toMatchObject({ ok: false, code: 'too-many-items' });

    expect(writes).toHaveLength(0);
  });
});

describe('preview and theme settings', () => {
  it('does not import invalid global theme values as defaults', () => {
    const parsed = parseOk(
      rawBackupJson([], {
        settings: {
          themePrefs: {
            globalTheme: 'not-a-theme',
            monthThemes: { '2027-01': 'gengar', bad: 'dark' },
          },
        },
      })
    );

    expect(parsed.importData.themePrefs).toBeUndefined();
    expect(parsed.importData.unknownSettings).toBeGreaterThan(0);
  });

  it('builds an accurate read-only preview without writes', () => {
    const writes = installStorageSpy();
    const parsed = parseOk(
      rawBackupJson(
        [
          makeEvent({ id: 'new' }),
          makeEvent({ id: 'existing' }),
          makeEvent({ id: 'restore' }),
          { bad: true },
        ],
        {
          settings: {
            themePrefs: backupPrefs,
            unknownSetting: true,
            anotherUnknown: 1,
          },
        }
      )
    );
    const preview = buildImportPreview({
      fileName: 'omnical-backup-2026-12-03.json',
      exportedAt: parsed.data.exportedAt,
      importData: parsed.importData,
      settings: parsed.data.settings,
      hasAnySettings: true,
      currentItems: [
        makeEvent({ id: 'existing' }),
        { ...makeEvent({ id: 'restore' }), deletedAt: '2026-12-01' },
      ],
    });

    expect(preview.counts).toEqual({
      newItems: 1,
      existingItems: 1,
      restoredItems: 1,
      skippedItems: 1,
    });
    expect(preview.hasThemeSettings).toBe(true);
    expect(preview.unknownSettings).toBe(2);
    expect(preview.fileName).toBe('omnical-backup-2026-12-03.json');
    expect(writes).toHaveLength(0);
  });

  it('merges Studio settings by key under Skip and Replace', () => {
    const skipped = mergeImportedThemeSettings(
      currentPrefs,
      backupPrefs,
      'skip'
    );
    expect(skipped.globalTheme).toBe('light');
    expect(skipped.monthThemes).toEqual({
      '2026-12': 'dark',
      '2027-01': 'gengar',
    });
    expect(skipped.weekThemes).toEqual({
      '2026-11-29': 'gengar',
      '2027-01-03': 'wednesday',
    });

    const replaced = mergeImportedThemeSettings(
      currentPrefs,
      backupPrefs,
      'replace'
    );
    expect(replaced.globalTheme).toBe('wednesday');
    expect(replaced.monthThemes).toEqual({
      '2026-12': 'ooo',
      '2027-01': 'gengar',
    });
    expect(replaced.weekThemes).toEqual({
      '2026-11-29': 'dark',
      '2027-01-03': 'wednesday',
    });

    // Never remove local-only keys.
    expect(replaced.monthThemes['2026-12']).toBe('ooo');
  });

  it('applies default palette only in Replace mode', () => {
    const skip = buildImportPlan({
      events: [],
      mode: 'skip',
      currentItems: [],
      currentThemePrefs: currentPrefs,
      backupThemePrefs: backupPrefs,
      importSettings: true,
      invalidCount: 0,
    });
    const replace = buildImportPlan({
      events: [],
      mode: 'replace',
      currentItems: [],
      currentThemePrefs: currentPrefs,
      backupThemePrefs: backupPrefs,
      importSettings: true,
      invalidCount: 0,
    });

    expect(skip.themePrefs?.globalTheme).toBe('light');
    expect(replace.themePrefs?.globalTheme).toBe('wednesday');
  });

  it('formats the completion summary', () => {
    expect(
      formatImportSummary({ imported: 40, skipped: 3, restored: 2 })
    ).toBe('Imported 40 items · 3 skipped · 2 restored');
    expect(formatImportSummary({ imported: 1, skipped: 0, restored: 0 })).toBe(
      'Imported 1 item'
    );
  });
});
