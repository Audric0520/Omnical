import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '../types/calendar';
import {
  buildBackup,
  buildBackupFilename,
  formatExportSummary,
  isBackupExternalImageUrl,
  mapBackupEvent,
  parseBackup,
} from './backup';
import { loadSettingsForBackup } from './storage';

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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('backup export', () => {
  it('exports live events and tasks but excludes soft-deleted records', () => {
    const task = makeEvent({
      id: 'task-1',
      title: 'Homework',
      isTask: true,
      category: 'academic',
    });
    const backup = buildBackup(
      [
        makeEvent(),
        task,
        { ...makeEvent({ id: 'deleted-1' }), deleted_at: '2026-12-01T00:00:00Z' },
        { ...makeEvent({ id: 'deleted-2' }), deletedAt: '2026-12-01T00:00:00Z' },
      ],
      { now: NOW }
    );

    expect(backup.events.map((event) => event.id)).toEqual([
      'evt-1',
      'task-1',
    ]);
    expect(backup.counts).toEqual({ events: 1, tasks: 1, settings: 0 });
    expect(backup.skipped).toBe(0);
  });

  it('never exports auth, push, secret, user identity, or holdOwnerId values', () => {
    const event = {
      ...makeEvent(),
      holdOwnerId: 'owner-secret-id',
      user_id: 'user-secret-id',
      email: 'person@example.com',
      access_token: 'access-secret',
      refresh_token: 'refresh-secret',
      endpoint: 'https://push.example.com/endpoint-secret',
      p256dh: 'p256dh-secret',
      auth: 'auth-secret',
      serviceRoleKey: 'service-role-secret',
    };

    const backup = buildBackup([event], {
      now: NOW,
      settings: {
        themePrefs: {
          globalTheme: 'gengar',
          monthThemes: { '2026-12': 'gengar' },
          weekThemes: { '2026-11-29': 'wednesday' },
        },
      },
    });
    const json = JSON.stringify(backup);

    for (const forbidden of [
      'owner-secret-id',
      'user-secret-id',
      'person@example.com',
      'access-secret',
      'refresh-secret',
      'endpoint-secret',
      'p256dh-secret',
      'auth-secret',
      'service-role-secret',
      'holdOwnerId',
      'access_token',
      'refresh_token',
      'p256dh',
      'endpoint',
      'serviceRoleKey',
    ]) {
      expect(json).not.toContain(forbidden);
    }
  });

  it('includes syncHold items with their flag but not holdOwnerId', () => {
    const pending = makeEvent({
      id: 'pending-1',
      syncHold: 'pending',
      holdOwnerId: 'owner-1',
    });
    const deviceOnly = makeEvent({
      id: 'device-1',
      syncHold: 'device-only',
      holdOwnerId: 'owner-1',
    });

    const backup = buildBackup([pending, deviceOnly], { now: NOW });
    expect(backup.events).toHaveLength(2);
    expect(backup.events.map((event) => event.syncHold)).toEqual([
      'pending',
      'device-only',
    ]);
    expect(JSON.stringify(backup)).not.toContain('owner-1');
    expect(JSON.stringify(backup)).not.toContain('holdOwnerId');
  });

  it('writes the expected header, counts, and image note', () => {
    const backup = buildBackup(
      [makeEvent(), makeEvent({ id: 'task-1', isTask: true })],
      {
        now: NOW,
        settings: {
          themePrefs: {
            globalTheme: 'dark',
            monthThemes: {},
            weekThemes: {},
          },
          visibleScopes: ['event', 'task'],
        },
      }
    );

    expect(backup.app).toBe('OmniCal');
    expect(backup.format).toBe('omnical-backup');
    expect(backup.version).toBe(1);
    expect(backup.exportedAt).toBe('2026-12-03T08:30:00.000Z');
    expect(backup.counts).toEqual({ events: 1, tasks: 1, settings: 2 });
    expect(backup.imagesIncluded).toBe(false);
  });

  it('round-trips recurring daySchedule, exceptionDates and recurrenceUntil through parseBackup', () => {
    const backup = buildBackup([makeEvent()], {
      now: NOW,
      settings: {
        themePrefs: {
          globalTheme: 'gengar',
          monthThemes: { '2026-12': 'gengar' },
          weekThemes: { '2026-11-29': 'wednesday' },
        },
        customCategories: [
          { id: 'custom-1', label: 'Custom', color: '#123456', scope: 'event' },
        ],
        visibleCategories: ['class-sched', 'custom-1'],
        visibleScopes: ['event', 'task'],
        paletteScope: 'period',
        notificationSettings: {
          soundEnabled: true,
          desktopEnabled: false,
        },
      },
    });

    const parsed = parseBackup(JSON.stringify(backup));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.skipped).toBe(0);
    expect(parsed.data).toEqual(backup);
    expect(parsed.data.events[0].customRecurrence?.daySchedule).toEqual(
      backup.events[0].customRecurrence?.daySchedule
    );
    expect(parsed.data.events[0].exceptionDates).toEqual(['2026-11-09']);
    expect(parsed.data.events[0].recurrenceUntil).toBe('2026-12-31');
  });

  it('uses the local-date filename format', () => {
    expect(buildBackupFilename(new Date(2026, 11, 3, 23, 5))).toBe(
      'omnical-backup-2026-12-03.json'
    );
    expect(buildBackupFilename(new Date(2027, 0, 9))).toBe(
      'omnical-backup-2027-01-09.json'
    );
  });

  it('produces a valid zero-count file for empty data', () => {
    const backup = buildBackup([], { now: NOW });
    expect(backup.counts).toEqual({ events: 0, tasks: 0, settings: 0 });
    expect(backup.events).toEqual([]);
    expect(backup.settings).toEqual({});
    expect(backup.skipped).toBe(0);

    const parsed = parseBackup(JSON.stringify(backup, null, 2));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.data).toEqual(backup);
  });

  it('skips and counts malformed items without crashing', () => {
    const backup = buildBackup(
      [
        null,
        42,
        { id: 'missing-fields' },
        makeEvent({ id: 'valid' }),
        {
          ...makeEvent({ id: 'bad-recurrence' }),
          customRecurrence: { interval: 'nope' },
        },
      ],
      { now: NOW }
    );

    expect(backup.events.map((event) => event.id)).toEqual(['valid']);
    expect(backup.skipped).toBe(4);
    expect(() => JSON.stringify(backup)).not.toThrow();
  });

  it('rejects a wrong format, unknown version, or invalid JSON safely', () => {
    const backup = buildBackup([], { now: NOW });

    const wrongFormat = parseBackup(
      JSON.stringify({ ...backup, format: 'something-else' })
    );
    expect(wrongFormat.ok).toBe(false);

    const wrongVersion = parseBackup(
      JSON.stringify({ ...backup, version: 2 })
    );
    expect(wrongVersion.ok).toBe(false);

    expect(parseBackup('{not json').ok).toBe(false);
  });

  it('reports malformed items found while parsing', () => {
    const backup = buildBackup([makeEvent()], { now: NOW });
    const parsed = parseBackup(
      JSON.stringify({
        ...backup,
        events: [...backup.events, { id: 'broken' }],
      })
    );

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.skipped).toBe(1);
      expect(parsed.data.events).toHaveLength(1);
      expect(parsed.data.counts.events).toBe(1);
    }
  });
});

describe('backup image metadata and settings', () => {
  it('keeps only external image URLs, never data or signed URLs', () => {
    expect(isBackupExternalImageUrl('https://example.com/photo.jpg')).toBe(
      true
    );
    expect(isBackupExternalImageUrl('data:image/png;base64,abc')).toBe(false);
    expect(
      isBackupExternalImageUrl(
        'https://project.supabase.co/storage/v1/object/sign/event-media/a.png?token=abc'
      )
    ).toBe(false);

    const withImages = mapBackupEvent({
      ...makeEvent(),
      imageName: 'photo.jpg',
      imagePath: 'user/event.jpg',
      imageUrl:
        'https://project.supabase.co/storage/v1/object/sign/event-media/a.png?token=abc',
    });
    expect(withImages?.imageName).toBe('photo.jpg');
    expect(withImages?.imagePath).toBe('user/event.jpg');
    expect(withImages?.imageUrl).toBeUndefined();

    const external = mapBackupEvent({
      ...makeEvent(),
      imageUrl: 'https://example.com/photo.jpg',
    });
    expect(external?.imageUrl).toBe('https://example.com/photo.jpg');
  });

  it('loads only user-owned settings keys, ignoring auth/sync/push keys', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
      clear: () => store.clear(),
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size;
      },
    });

    store.set(
      'chronopalette_theme_prefs_v1',
      JSON.stringify({
        globalTheme: 'gengar',
        monthThemes: { '2026-12': 'gengar' },
        weekThemes: { '2026-11-29': 'wednesday' },
      })
    );
    store.set(
      'chronopalette_notification_settings_v1',
      JSON.stringify({
        soundEnabled: false,
        desktopEnabled: true,
        hasRequestedPermission: true,
      })
    );
    store.set('chronopalette_auth_fallback_v1', '{"access_token":"secret"}');
    store.set('chronopalette_sync_queue_v1_user', '[{"auth":"secret"}]');
    store.set('push-subscription', '{"endpoint":"secret","p256dh":"secret"}');

    const settings = loadSettingsForBackup();
    expect(settings.themePrefs?.globalTheme).toBe('gengar');
    expect(settings.notificationSettings).toEqual({
      soundEnabled: false,
      desktopEnabled: true,
    });
    expect(JSON.stringify(settings)).not.toContain('secret');
    expect(JSON.stringify(settings)).not.toContain('hasRequestedPermission');
  });
});

describe('formatExportSummary', () => {
  it('formats counts with correct pluralization', () => {
    expect(formatExportSummary({ events: 42, tasks: 5 })).toBe(
      'Exported 42 events and 5 tasks'
    );
    expect(formatExportSummary({ events: 1, tasks: 1 })).toBe(
      'Exported 1 event and 1 task'
    );
  });
});
