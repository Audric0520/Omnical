import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '../types/calendar';
import {
  expandEventsInRange,
  parseLocalDateTime,
} from '../utils/calendarMath';
import {
  buildReminderAlertFromOccurrence,
  buildReminderNotificationContent,
} from './useReminderEngine';

const event: CalendarEvent = {
  id: 'evt-1',
  title: 'Weekly Lab',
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
        location: '',
      },
    ],
    endType: 'never',
  },
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
};

describe('useReminderEngine occurrence details', () => {
  const occurrences = expandEventsInRange(
    [event],
    parseLocalDateTime('2026-11-02T00:00'),
    parseLocalDateTime('2026-11-08T23:59')
  );

  it('builds alerts and notification text from the occurrence location', () => {
    const monday = occurrences.find((o) => o.start.getDay() === 1)!;
    const saturday = occurrences.find((o) => o.start.getDay() === 6)!;

    const mondayAlert = buildReminderAlertFromOccurrence(
      monday,
      new Date('2026-11-02T07:20:00Z')
    );
    expect(mondayAlert.location).toBe('Room 204');
    expect(buildReminderNotificationContent(mondayAlert).body).toContain(
      'Location: Room 204'
    );

    // Empty per-day location falls back to the event's own location.
    const saturdayAlert = buildReminderAlertFromOccurrence(
      saturday,
      new Date('2026-11-07T07:50:00Z')
    );
    expect(saturdayAlert.location).toBe('Main Hall');
    expect(buildReminderNotificationContent(saturdayAlert).body).toContain(
      'Location: Main Hall'
    );
  });
});
