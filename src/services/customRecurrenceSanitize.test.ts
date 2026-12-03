import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '../types/calendar';
import {
  MAX_EVENT_DESCRIPTION_LENGTH,
  MAX_EVENT_LOCATION_LENGTH,
} from '../utils/calendarMath';
import { mapRowToCalendarEvent } from './cloudSync';
import { loadCustomCategories, loadStoredEvents } from './storage';

function installLocalStorage(): Map<string, string> {
  const map = new Map<string, string>();
  const shim = {
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => {
      map.clear();
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
  vi.stubGlobal('localStorage', shim);
  return map;
}

function makeStoredEvent(
  overrides: Partial<CalendarEvent> = {}
): CalendarEvent {
  return {
    id: 'evt-1',
    title: 'Weekly series',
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
      endType: 'never',
    },
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  installLocalStorage();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('customRecurrence per-day details validation on load', () => {
  it('sanitizes local-storage daySchedule entries field-by-field', async () => {
    const stored = makeStoredEvent({
      customRecurrence: {
        interval: 1,
        unit: 'week',
        daysOfWeek: [1, 2, 3, 4, 6],
        endType: 'never',
        daySchedule: [
          {
            weekday: 1,
            start: '07:30',
            end: '10:00',
            description: '  Lab  ',
            location: ' Room 204 ',
          },
          { weekday: 6, description: 123, location: 'Library' },
          {
            weekday: 2,
            start: 'bad',
            end: '10:00',
            description: 'Keep me',
            location: 42,
          },
          {
            weekday: 3,
            start: '08:00',
            end: '09:00',
            description: '',
            location: '',
          },
          {
            weekday: 4,
            start: '07:30',
            end: '07:30',
            description: 'No times',
          },
        ] as unknown as NonNullable<
          CalendarEvent['customRecurrence']
        >['daySchedule'],
      },
    });

    localStorage.setItem(
      'chronopalette_events_fallback_v2',
      JSON.stringify([stored])
    );

    const loaded = await loadStoredEvents(loadCustomCategories());
    expect(loaded).toHaveLength(1);
    expect(loaded[0].customRecurrence?.daySchedule).toEqual([
      {
        weekday: 1,
        start: '07:30',
        end: '10:00',
        description: 'Lab',
        location: 'Room 204',
      },
      { weekday: 6, location: 'Library' },
      { weekday: 2, description: 'Keep me' },
      { weekday: 3, start: '08:00', end: '09:00' },
      { weekday: 4, description: 'No times' },
    ]);
  });

  it('handles malformed customRecurrence/daySchedule without throwing', async () => {
    const malformedSchedule = makeStoredEvent({
      id: 'evt-bad-schedule',
      customRecurrence: {
        interval: 1,
        unit: 'week',
        endType: 'never',
        daySchedule: 'not-an-array',
      } as unknown as NonNullable<CalendarEvent['customRecurrence']>,
    });
    const nullRecurrence = makeStoredEvent({
      id: 'evt-null-recurrence',
      customRecurrence: null as unknown as CalendarEvent['customRecurrence'],
    });

    localStorage.setItem(
      'chronopalette_events_fallback_v2',
      JSON.stringify([malformedSchedule, nullRecurrence])
    );

    const loaded = await loadStoredEvents(loadCustomCategories());
    expect(loaded).toHaveLength(2);
    expect(loaded[0].customRecurrence?.daySchedule).toBeUndefined();
    expect(loaded[1].customRecurrence).toBeUndefined();
  });

  it('sanitizes Supabase custom_recurrence rows without throwing', () => {
    const row: Parameters<typeof mapRowToCalendarEvent>[0] = {
      id: 'evt-1',
      title: 'Weekly series',
      start_local: '2026-11-02T09:00',
      end_local: '2026-11-02T10:00',
      all_day: false,
      category: 'class-sched',
      location: 'Main Hall',
      description: 'Series notes',
      recurrence: 'custom',
      recurrence_until: null,
      custom_recurrence: {
        interval: 1,
        unit: 'week',
        daysOfWeek: [1, 6],
        endType: 'never',
        daySchedule: [
          {
            weekday: 1,
            start: '07:30',
            end: '10:00',
            description: 123,
            location: ' Room 204 ',
          },
          {
            weekday: 6,
            description: 'D'.repeat(MAX_EVENT_DESCRIPTION_LENGTH + 50),
            location: 'L'.repeat(MAX_EVENT_LOCATION_LENGTH + 50),
          },
        ],
      } as unknown as NonNullable<CalendarEvent['customRecurrence']>,
      exception_dates: null,
      image_url: null,
      image_path: null,
      image_name: null,
      is_task: false,
      completed: false,
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-01T00:00:00Z',
      deleted_at: null,
    };

    expect(() => mapRowToCalendarEvent(row)).not.toThrow();
    const mapped = mapRowToCalendarEvent(row);
    expect(mapped.customRecurrence?.daySchedule).toEqual([
      {
        weekday: 1,
        start: '07:30',
        end: '10:00',
        location: 'Room 204',
      },
      {
        weekday: 6,
        description: 'D'.repeat(MAX_EVENT_DESCRIPTION_LENGTH),
        location: 'L'.repeat(MAX_EVENT_LOCATION_LENGTH),
      },
    ]);
  });
});
