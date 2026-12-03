export type CalendarView = 'month' | 'week' | 'day';

export type ThemeId =
  | 'light'
  | 'dark'
  | 'ooo'
  | 'wednesday'
  | 'gengar';

export type ThemeGroup = 'Standard Modes' | 'Kamen Rider OOO' | 'Wednesday' | 'Gengar';

/**
 * Local-only sync hold for items created offline by a signed-in user.
 * Never sent to Supabase (see `buildEventUpsertPayload`).
 * - 'pending': waiting for the user's "Save to your account?" decision.
 * - 'device-only': the user chose to keep the item on this device.
 */
export type SyncHold = 'pending' | 'device-only';

export type RecurrenceRule =
  | 'none'
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'yearly'
  | 'custom';

export type CustomRepeatUnit = 'day' | 'week' | 'month' | 'year';

export type CustomRepeatEndType = 'never' | 'on' | 'after';

/**
 * Per-weekday override for a custom weekly series.
 * Times are local wall-clock "HH:mm" strings; `end` must be after `start`
 * on the same day (no overnight events).
 */
export interface DayScheduleEntry {
  /** 0 = Sunday .. 6 = Saturday */
  weekday: number;
  /** Local "HH:mm" start time for this weekday (optional). */
  start?: string;
  /** Local "HH:mm" end time for this weekday (optional, after `start`). */
  end?: string;
  /** Optional per-day description override (empty/missing = event's value). */
  description?: string;
  /** Optional per-day location override (empty/missing = event's value). */
  location?: string;
}

export interface CustomRecurrenceConfig {
  /** Repeat every N units (>= 1) */
  interval: number;
  /** Unit of repetition */
  unit: CustomRepeatUnit;
  /** Selected weekdays when unit === 'week' (0 = Sunday .. 6 = Saturday) */
  daysOfWeek?: number[];
  /** Optional per-weekday start/end overrides when unit === 'week' */
  daySchedule?: DayScheduleEntry[];
  /** Termination mode */
  endType: CustomRepeatEndType;
  /** Inclusive end date "YYYY-MM-DD" when endType === 'on' */
  endDate?: string;
  /** Total occurrences (>= 1) when endType === 'after' */
  occurrences?: number;
}

export type DefaultCategoryId =
  | 'class-sched'
  | 'class-events'
  | 'class-exams'
  | 'academic'
  | 'personal';

export type EventCategory = DefaultCategoryId | (string & {});

/**
 * Which item type a tag belongs to. Event tags and Task tags are two separate
 * sets: events use the class-oriented tags, tasks only use Academic / Personal
 * plus any tags the user creates for tasks.
 */
export type CategoryScope = 'event' | 'task';

/** Quick filter presets for which item types the calendar draws. */
export type CalendarScopeFilter = 'both' | 'events' | 'tasks';

/** Scope of a recurring-series deletion. */
export type DeleteScope = 'this' | 'thisAndFollowing' | 'all';

export interface CategoryTag {
  id: EventCategory;
  label: string;
  color: string;
  isCustom?: boolean;
  /** Item type this tag belongs to. Missing on legacy tags -> resolved by id. */
  scope?: CategoryScope;
}

export interface CalendarEvent {
  id: string;
  title: string;
  /** Local ISO string: "YYYY-MM-DDTHH:mm" or "YYYY-MM-DDTHH:mm:ss" */
  start: string;
  /** Local ISO string: "YYYY-MM-DDTHH:mm" or "YYYY-MM-DDTHH:mm:ss" */
  end: string;
  allDay: boolean;
  category: EventCategory;
  location: string;
  description: string;
  recurrence: RecurrenceRule;
  /** Optional YYYY-MM-DD end date for preset recurring series */
  recurrenceUntil?: string;
  /** Optional granular configuration when recurrence === 'custom' */
  customRecurrence?: CustomRecurrenceConfig;
  /** Base64 Data URL (local/pending upload), resolved signed URL, or external https image URL */
  imageUrl?: string;
  /** Private Supabase Storage object path (`<user_id>/<event_id>.<ext>`) when stored in cloud */
  imagePath?: string;
  imageName?: string;
  isTask?: boolean;
  completed?: boolean;
  /** Exception dates ("YYYY-MM-DD") excluded from a recurring series. */
  exceptionDates?: string[];
  /**
   * Local-only: set when the item was created offline by a signed-in user.
   * Validated on load (unknown values are ignored). Never sent to Supabase.
   */
  syncHold?: SyncHold;
  /**
   * Local-only: the user id at creation time, used to scope held items to
   * their owner. Never sent to Supabase.
   */
  holdOwnerId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EventOccurrence {
  occurrenceId: string;
  masterId: string;
  event: CalendarEvent;
  start: Date;
  end: Date;
  isRecurringInstance: boolean;
  /** Per-day override when present, otherwise the event's own value. */
  description: string;
  /** Per-day override when present, otherwise the event's own value. */
  location: string;
}

export interface ThemePreferences {
  globalTheme: ThemeId;
  /** Keyed by "YYYY-MM", e.g. "2026-11" */
  monthThemes: Record<string, ThemeId>;
  /** Keyed by Sunday week-start "YYYY-MM-DD", e.g. "2026-11-01" */
  weekThemes: Record<string, ThemeId>;
}

export interface NotificationSettings {
  soundEnabled: boolean;
  desktopEnabled: boolean;
  hasRequestedPermission: boolean;
}

export interface ReminderAlert {
  id: string;
  eventId: string;
  title: string;
  start: Date;
  end: Date;
  location: string;
  category: EventCategory;
  /** Task alerts use the task tag palette. */
  isTask?: boolean;
  imageUrl?: string;
  triggeredAt: Date;
}

export interface EventDraft {
  id?: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  category: EventCategory;
  location: string;
  description: string;
  recurrence: RecurrenceRule;
  recurrenceUntil?: string;
  customRecurrence?: CustomRecurrenceConfig;
  imageUrl?: string;
  imagePath?: string;
  imageName?: string;
  isTask?: boolean;
  completed?: boolean;
}
