import type {
  CalendarEvent,
  CategoryScope,
  CategoryTag,
  CustomRecurrenceConfig,
  DayScheduleEntry,
  EventCategory,
  RecurrenceRule,
  ThemeId,
  ThemePreferences,
} from '../types/calendar';
import type { PaletteScope } from '../utils/themeResolver';
import {
  MAX_EVENT_DESCRIPTION_LENGTH,
  MAX_EVENT_LOCATION_LENGTH,
  sanitizeDayScheduleEntries,
  sanitizeExceptionDates,
} from '../utils/calendarMath';
import { isValidWallDate } from '../../supabase/functions/_shared/recurrence.ts';

export const BACKUP_APP = 'OmniCal' as const;
export const BACKUP_FORMAT = 'omnical-backup' as const;
export const BACKUP_VERSION = 1 as const;

/** Import safety limits. The format itself remains version 1. */
export const MAX_BACKUP_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_BACKUP_ITEMS = 5000;
export const MAX_IMPORT_ID_LENGTH = 100;

const MAX_IMPORT_TITLE_LENGTH = 1000;
const MAX_IMPORT_CATEGORY_LENGTH = 100;
const MAX_IMPORT_LOCATION_LENGTH = MAX_EVENT_LOCATION_LENGTH;
const MAX_IMPORT_DESCRIPTION_LENGTH = MAX_EVENT_DESCRIPTION_LENGTH;
const MAX_IMPORT_URL_LENGTH = 4096;
const MAX_IMPORT_DATE_STRING_LENGTH = 64;

const VALID_RECURRENCES = new Set<RecurrenceRule>([
  'none',
  'daily',
  'weekly',
  'monthly',
  'yearly',
  'custom',
]);

const VALID_THEMES = new Set<ThemeId>([
  'light',
  'dark',
  'ooo',
  'wednesday',
  'gengar',
]);

const VALID_UNITS = new Set(['day', 'week', 'month', 'year']);
const VALID_END_TYPES = new Set(['never', 'on', 'after']);

/** An event exactly as the app stores it, minus local-only owner identity. */
export type BackupEvent = Omit<CalendarEvent, 'holdOwnerId'>;

export interface BackupNotificationSettings {
  soundEnabled: boolean;
  desktopEnabled: boolean;
}

/** User-owned settings only; device/secret-specific state is excluded. */
export interface BackupSettings {
  themePrefs?: ThemePreferences;
  customCategories?: CategoryTag[];
  visibleCategories?: EventCategory[];
  visibleScopes?: CategoryScope[];
  paletteScope?: PaletteScope;
  notificationSettings?: BackupNotificationSettings;
}

export interface OmniCalBackup {
  app: typeof BACKUP_APP;
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  counts: {
    events: number;
    tasks: number;
    settings: number;
  };
  skipped: number;
  imagesIncluded: false;
  events: BackupEvent[];
  settings: BackupSettings;
}

export interface BuildBackupOptions {
  settings?: BackupSettings;
  now?: Date;
}

export type BackupParseErrorCode =
  | 'file-too-large'
  | 'invalid-json'
  | 'wrong-app'
  | 'wrong-format'
  | 'newer-version'
  | 'unsupported-version'
  | 'too-many-items'
  | 'invalid-header';

export interface BackupParseIssue {
  /** Zero-based index in the file's events array. */
  index: number;
  id?: string;
  reason: string;
}

/**
 * Import-ready view of a parsed backup. The original `data` field keeps the
 * export-compatible shape; `importData` strips local/sync/image-storage fields
 * and contains only allowlisted values safe to write.
 */
export interface ParsedBackupImportData {
  events: CalendarEvent[];
  issues: BackupParseIssue[];
  /** Malformed entries plus duplicate ids (which are not importable). */
  skipped: number;
  duplicateCount: number;
  deviceOnlyCount: number;
  hasStorageImages: boolean;
  unknownSettings: number;
  /** Strict theme settings safe for import (no default-filled values). */
  themePrefs?: ThemePreferences;
}

export type ParseBackupResult =
  | {
      ok: true;
      data: OmniCalBackup;
      skipped: number;
      importData: ParsedBackupImportData;
    }
  | { ok: false; error: string; code: BackupParseErrorCode };

export type BackupDeliveryResult = 'shared' | 'downloaded' | 'cancelled';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function charLength(value: string): number {
  return Array.from(value).length;
}

function isValidDateString(value: string): boolean {
  if (value.length > MAX_IMPORT_DATE_STRING_LENGTH) return false;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  return isValidWallDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

function isValidLocalDateTime(value: string): boolean {
  if (value.length > MAX_IMPORT_DATE_STRING_LENGTH) return false;
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidWallDate(year, month, day)) return false;
  if (match[4] === undefined) return true;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  return (
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 59
  );
}

function isValidTimestamp(value: string): boolean {
  if (value.length > MAX_IMPORT_DATE_STRING_LENGTH) return false;
  // Accept the ISO shapes produced by Date#toISOString (and equivalent offsets).
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/
  );
  if (!match) return false;
  if (!isValidWallDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    return false;
  }
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  return (
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 59 &&
    Number.isFinite(Date.parse(value))
  );
}

function isValidMonthKey(value: string): boolean {
  const match = value.match(/^(\d{4})-(\d{2})$/);
  if (!match) return false;
  const month = Number(match[2]);
  return month >= 1 && month <= 12;
}

/** True when any local tombstone marker is set on an untrusted record. */
export function hasSoftDeleteMarker(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  return Boolean(
    raw.deletedAt || raw.deleted_at || raw.isDeleted || raw.deleted
  );
}

/** Export-compatible marker check (preserve the original precedence). */
function isSoftDeleted(raw: Record<string, unknown>): boolean {
  return Boolean(
    raw.deletedAt ?? raw.deleted_at ?? raw.isDeleted ?? raw.deleted
  );
}

/**
 * Signed Supabase URLs are temporary credentials. Only keep external image
 * URLs that are not storage signatures, and never embed data: URLs.
 */
export function isBackupExternalImageUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const url = value.trim();
  if (!/^https:\/\//i.test(url)) return false;
  if (/\/storage\/v1\/object\/sign\//i.test(url)) return false;
  if (/([?&])(token|x-amz-signature|signature)=/i.test(url)) return false;
  return true;
}

function mapDayScheduleEntry(raw: unknown): DayScheduleEntry | null {
  if (!isRecord(raw)) return null;
  const weekday = raw.weekday;
  if (
    typeof weekday !== 'number' ||
    !Number.isInteger(weekday) ||
    weekday < 0 ||
    weekday > 6
  ) {
    return null;
  }

  const entry: DayScheduleEntry = { weekday };
  if (isString(raw.start)) entry.start = raw.start;
  if (isString(raw.end)) entry.end = raw.end;
  if (isString(raw.description)) entry.description = raw.description;
  if (isString(raw.location)) entry.location = raw.location;
  return entry;
}

/**
 * Copy the app's customRecurrence shape without normalizing values, so a
 * backup round-trips exactly. Returns null when the structure is unusable.
 */
function mapCustomRecurrence(raw: unknown): CustomRecurrenceConfig | null {
  if (!isRecord(raw)) return null;
  if (!isFiniteNumber(raw.interval) || raw.interval < 1) return null;
  if (typeof raw.unit !== 'string' || !VALID_UNITS.has(raw.unit)) return null;
  if (
    typeof raw.endType !== 'string' ||
    !VALID_END_TYPES.has(raw.endType)
  ) {
    return null;
  }

  const config: CustomRecurrenceConfig = {
    interval: raw.interval,
    unit: raw.unit as CustomRecurrenceConfig['unit'],
    endType: raw.endType as CustomRecurrenceConfig['endType'],
  };

  if (raw.daysOfWeek !== undefined) {
    if (!Array.isArray(raw.daysOfWeek)) return null;
    const days: number[] = [];
    for (const day of raw.daysOfWeek) {
      if (
        typeof day !== 'number' ||
        !Number.isInteger(day) ||
        day < 0 ||
        day > 6
      ) {
        return null;
      }
      days.push(day);
    }
    config.daysOfWeek = days;
  }

  if (raw.daySchedule !== undefined) {
    if (!Array.isArray(raw.daySchedule)) return null;
    const schedule: DayScheduleEntry[] = [];
    for (const entry of raw.daySchedule) {
      const mapped = mapDayScheduleEntry(entry);
      if (!mapped) return null;
      schedule.push(mapped);
    }
    config.daySchedule = schedule;
  }

  if (raw.endDate !== undefined) {
    if (!isString(raw.endDate)) return null;
    config.endDate = raw.endDate;
  }

  if (raw.occurrences !== undefined) {
    if (!isFiniteNumber(raw.occurrences) || raw.occurrences < 1) return null;
    config.occurrences = raw.occurrences;
  }

  return config;
}

function mapExceptionDates(raw: unknown): string[] | undefined | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return null;
  const dates = sanitizeExceptionDates(raw);
  if (dates.length !== raw.length) return null;
  return dates;
}

/**
 * Explicit allowlist mapper. Returns null for malformed records; the caller
 * counts those as skipped rather than letting them break the whole export.
 */
export function mapBackupEvent(raw: unknown): BackupEvent | null {
  if (!isRecord(raw)) return null;
  if (isSoftDeleted(raw)) return null;

  if (!isNonEmptyString(raw.id)) return null;
  if (!isString(raw.title)) return null;
  if (!isString(raw.start) || !isString(raw.end)) return null;
  if (!isBoolean(raw.allDay)) return null;
  if (!isString(raw.category)) return null;
  if (
    typeof raw.recurrence !== 'string' ||
    !VALID_RECURRENCES.has(raw.recurrence as RecurrenceRule)
  ) {
    return null;
  }
  if (!isString(raw.createdAt) || !isString(raw.updatedAt)) return null;

  const event: BackupEvent = {
    id: raw.id,
    title: raw.title,
    start: raw.start,
    end: raw.end,
    allDay: raw.allDay,
    category: raw.category,
    location: isString(raw.location) ? raw.location : '',
    description: isString(raw.description) ? raw.description : '',
    recurrence: raw.recurrence as RecurrenceRule,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };

  if (isString(raw.recurrenceUntil)) {
    event.recurrenceUntil = raw.recurrenceUntil;
  }

  if (raw.customRecurrence !== undefined) {
    const custom = mapCustomRecurrence(raw.customRecurrence);
    if (!custom) return null;
    event.customRecurrence = custom;
  }

  if (raw.exceptionDates !== undefined) {
    const exceptionDates = mapExceptionDates(raw.exceptionDates);
    if (exceptionDates === null) return null;
    event.exceptionDates = exceptionDates;
  }

  if (isBoolean(raw.isTask)) event.isTask = raw.isTask;
  if (isBoolean(raw.completed)) event.completed = raw.completed;
  if (raw.syncHold === 'pending' || raw.syncHold === 'device-only') {
    event.syncHold = raw.syncHold;
  }

  // Image metadata only. Files and signed URLs never enter the backup.
  if (isString(raw.imageName)) event.imageName = raw.imageName;
  if (isString(raw.imagePath)) event.imagePath = raw.imagePath;
  if (!event.imagePath && isBackupExternalImageUrl(raw.imageUrl)) {
    event.imageUrl = raw.imageUrl;
  }

  return event;
}

function localDateTimeSortKey(value: string): number {
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (!match) return Number.NaN;
  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    match[4] === undefined ? 0 : Number(match[4]),
    match[5] === undefined ? 0 : Number(match[5]),
    match[6] === undefined ? 0 : Number(match[6])
  );
}

function isImportHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const url = value.trim();
  if (!url || charLength(url) > MAX_IMPORT_URL_LENGTH) return false;
  if (!isBackupExternalImageUrl(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

interface ImportEventMapSuccess {
  ok: true;
  event: CalendarEvent;
  hasStorageImage: boolean;
  deviceOnly: boolean;
}

interface ImportEventMapFailure {
  ok: false;
  id?: string;
  reason: string;
}

type ImportEventMapResult = ImportEventMapSuccess | ImportEventMapFailure;

function importFailure(reason: string, id?: string): ImportEventMapFailure {
  return { ok: false, reason, id };
}

/**
 * Build an import-safe event from untrusted JSON. Unknown keys are never
 * copied; `syncHold`, `holdOwnerId`, storage image metadata and runtime fields
 * are deliberately absent from the result.
 */
function mapImportedEvent(raw: unknown): ImportEventMapResult {
  if (!isRecord(raw)) return importFailure('Item must be an object.');
  const possibleId = typeof raw.id === 'string' ? raw.id : undefined;
  if (hasSoftDeleteMarker(raw)) {
    return importFailure('Soft-deleted records are not part of a backup.', possibleId);
  }

  if (!isNonEmptyString(raw.id)) {
    return importFailure('Item id must be a non-empty string.', possibleId);
  }
  if (charLength(raw.id) > MAX_IMPORT_ID_LENGTH) {
    return importFailure(
      `Item id is longer than ${MAX_IMPORT_ID_LENGTH} characters.`,
      raw.id
    );
  }

  if (!isNonEmptyString(raw.title)) {
    return importFailure('Item title must be a non-empty string.', raw.id);
  }
  if (charLength(raw.title) > MAX_IMPORT_TITLE_LENGTH) {
    return importFailure('Item title is too long.', raw.id);
  }

  if (!isString(raw.start) || !isValidLocalDateTime(raw.start)) {
    return importFailure('Item has an invalid start date.', raw.id);
  }
  if (!isString(raw.end) || !isValidLocalDateTime(raw.end)) {
    return importFailure('Item has an invalid end date.', raw.id);
  }
  if (localDateTimeSortKey(raw.end) < localDateTimeSortKey(raw.start)) {
    return importFailure('Item end date is before its start date.', raw.id);
  }

  if (!isBoolean(raw.allDay)) {
    return importFailure('Item allDay must be true or false.', raw.id);
  }
  if (
    !isNonEmptyString(raw.category) ||
    charLength(raw.category) > MAX_IMPORT_CATEGORY_LENGTH
  ) {
    return importFailure('Item category is invalid or too long.', raw.id);
  }
  if (
    typeof raw.recurrence !== 'string' ||
    !VALID_RECURRENCES.has(raw.recurrence as RecurrenceRule)
  ) {
    return importFailure('Item recurrence is invalid.', raw.id);
  }
  if (!isString(raw.createdAt) || !isValidTimestamp(raw.createdAt)) {
    return importFailure('Item createdAt is not a valid timestamp.', raw.id);
  }
  if (!isString(raw.updatedAt) || !isValidTimestamp(raw.updatedAt)) {
    return importFailure('Item updatedAt is not a valid timestamp.', raw.id);
  }

  const location = raw.location === undefined ? '' : raw.location;
  if (!isString(location)) {
    return importFailure('Item location must be a string.', raw.id);
  }
  if (charLength(location) > MAX_IMPORT_LOCATION_LENGTH) {
    return importFailure('Item location is too long.', raw.id);
  }

  const description = raw.description === undefined ? '' : raw.description;
  if (!isString(description)) {
    return importFailure('Item description must be a string.', raw.id);
  }
  if (charLength(description) > MAX_IMPORT_DESCRIPTION_LENGTH) {
    return importFailure('Item description is too long.', raw.id);
  }

  if (raw.isTask !== undefined && !isBoolean(raw.isTask)) {
    return importFailure('Item isTask must be true or false.', raw.id);
  }
  if (raw.completed !== undefined && !isBoolean(raw.completed)) {
    return importFailure('Item completed must be true or false.', raw.id);
  }

  let recurrenceUntil: string | undefined;
  if (raw.recurrenceUntil !== undefined) {
    if (!isString(raw.recurrenceUntil) || !isValidDateString(raw.recurrenceUntil)) {
      return importFailure('Item recurrenceUntil is invalid.', raw.id);
    }
    recurrenceUntil = raw.recurrenceUntil;
  }

  let customRecurrence: CustomRecurrenceConfig | undefined;
  if (raw.customRecurrence !== undefined) {
    const mapped = mapCustomRecurrence(raw.customRecurrence);
    if (!mapped) {
      return importFailure('Item customRecurrence is malformed.', raw.id);
    }
    if (
      !Number.isInteger(mapped.interval) ||
      mapped.interval < 1 ||
      mapped.interval > 999 ||
      (mapped.daysOfWeek !== undefined && mapped.daysOfWeek.length > 7) ||
      (mapped.occurrences !== undefined &&
        (!Number.isInteger(mapped.occurrences) ||
          mapped.occurrences < 1 ||
          mapped.occurrences > 999))
    ) {
      return importFailure(
        'Item customRecurrence interval is invalid.',
        raw.id
      );
    }
    if (mapped.endDate !== undefined && !isValidDateString(mapped.endDate)) {
      return importFailure('Item customRecurrence endDate is invalid.', raw.id);
    }

    const clean: CustomRecurrenceConfig = {
      interval: mapped.interval,
      unit: mapped.unit,
      endType: mapped.endType,
    };
    if (mapped.daysOfWeek !== undefined) {
      clean.daysOfWeek = [...mapped.daysOfWeek];
    }
    if (mapped.endDate !== undefined) clean.endDate = mapped.endDate;
    if (mapped.occurrences !== undefined) {
      clean.occurrences = mapped.occurrences;
    }

    if (mapped.daySchedule !== undefined) {
      for (const entry of mapped.daySchedule) {
        if (
          (entry.description !== undefined &&
            charLength(entry.description) > MAX_EVENT_DESCRIPTION_LENGTH) ||
          (entry.location !== undefined &&
            charLength(entry.location) > MAX_EVENT_LOCATION_LENGTH)
        ) {
          return importFailure('A daySchedule entry is too long.', raw.id);
        }
      }
      const entries = sanitizeDayScheduleEntries(mapped.daySchedule).map(
        (entry): DayScheduleEntry => {
          const cleanEntry: DayScheduleEntry = { weekday: entry.weekday };
          if (entry.startMins !== null && entry.endMins !== null) {
            cleanEntry.start = `${String(Math.floor(entry.startMins / 60)).padStart(2, '0')}:${String(entry.startMins % 60).padStart(2, '0')}`;
            cleanEntry.end = `${String(Math.floor(entry.endMins / 60)).padStart(2, '0')}:${String(entry.endMins % 60).padStart(2, '0')}`;
          }
          if (entry.description !== undefined) {
            cleanEntry.description = entry.description;
          }
          if (entry.location !== undefined) {
            cleanEntry.location = entry.location;
          }
          return cleanEntry;
        }
      );
      if (entries.length > 0) clean.daySchedule = entries;
    }
    customRecurrence = clean;
  }

  let exceptionDates: string[] | undefined;
  if (raw.exceptionDates !== undefined) {
    const mapped = mapExceptionDates(raw.exceptionDates);
    if (mapped === null) {
      return importFailure('Item exceptionDates are invalid.', raw.id);
    }
    if (mapped !== undefined) exceptionDates = [...mapped];
  }

  const event: CalendarEvent = {
    id: raw.id,
    title: raw.title,
    start: raw.start,
    end: raw.end,
    allDay: raw.allDay,
    category: raw.category,
    location,
    description,
    recurrence: raw.recurrence as RecurrenceRule,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };

  if (recurrenceUntil !== undefined) event.recurrenceUntil = recurrenceUntil;
  if (customRecurrence !== undefined) {
    event.customRecurrence = customRecurrence;
  }
  if (exceptionDates !== undefined) event.exceptionDates = exceptionDates;
  if (isBoolean(raw.isTask)) event.isTask = raw.isTask;
  if (isBoolean(raw.completed)) event.completed = raw.completed;

  // Only external https image URLs survive; data: and Storage paths do not.
  if (isImportHttpsUrl(raw.imageUrl)) {
    event.imageUrl = raw.imageUrl.trim();
  }

  const hasUnrestoredImageUrl =
    isString(raw.imageUrl) &&
    raw.imageUrl.trim().length > 0 &&
    !isImportHttpsUrl(raw.imageUrl);
  const hasStorageImage =
    (isString(raw.imagePath) && raw.imagePath.trim().length > 0) ||
    (isString(raw.imageName) && raw.imageName.trim().length > 0) ||
    hasUnrestoredImageUrl;

  return {
    ok: true,
    event,
    hasStorageImage,
    deviceOnly: raw.syncHold === 'device-only',
  };
}

const KNOWN_SETTINGS_KEYS = new Set([
  'themePrefs',
  'customCategories',
  'visibleCategories',
  'visibleScopes',
  'paletteScope',
  'notificationSettings',
]);

const KNOWN_THEME_PREF_KEYS = new Set([
  'globalTheme',
  'monthThemes',
  'weekThemes',
]);

function isValidThemeValue(value: unknown): value is ThemeId {
  return typeof value === 'string' && VALID_THEMES.has(value as ThemeId);
}

/**
 * Count settings keys/values that are not part of the v1 allowlist. This is a
 * count only; callers must never copy unknown keys into app state.
 */
function countUnknownSettings(raw: unknown): number {
  if (raw === undefined) return 0;
  if (!isRecord(raw)) return 1;

  let count = 0;
  for (const key of Object.keys(raw)) {
    if (!KNOWN_SETTINGS_KEYS.has(key)) count += 1;
  }

  if (raw.themePrefs === undefined) return count;
  if (!isRecord(raw.themePrefs)) return count + 1;

  for (const key of Object.keys(raw.themePrefs)) {
    if (!KNOWN_THEME_PREF_KEYS.has(key)) count += 1;
  }

  if (!isValidThemeValue(raw.themePrefs.globalTheme)) {
    count += 1;
  }

  for (const mapKey of ['monthThemes', 'weekThemes'] as const) {
    const map = raw.themePrefs[mapKey];
    if (map === undefined) continue;
    if (!isRecord(map)) {
      count += 1;
      continue;
    }
    for (const [key, value] of Object.entries(map)) {
      const validKey =
        mapKey === 'monthThemes' ? isValidMonthKey(key) : isValidDateString(key);
      if (!validKey || !isValidThemeValue(value)) count += 1;
    }
  }

  return count;
}

function mapThemePrefs(raw: unknown): ThemePreferences | undefined {
  if (!isRecord(raw)) return undefined;
  const globalTheme =
    typeof raw.globalTheme === 'string' &&
    VALID_THEMES.has(raw.globalTheme as ThemeId)
      ? (raw.globalTheme as ThemeId)
      : 'light';

  const monthThemes: Record<string, ThemeId> = {};
  if (isRecord(raw.monthThemes)) {
    for (const [key, value] of Object.entries(raw.monthThemes)) {
      if (typeof value === 'string' && VALID_THEMES.has(value as ThemeId)) {
        monthThemes[key] = value as ThemeId;
      }
    }
  }

  const weekThemes: Record<string, ThemeId> = {};
  if (isRecord(raw.weekThemes)) {
    for (const [key, value] of Object.entries(raw.weekThemes)) {
      if (typeof value === 'string' && VALID_THEMES.has(value as ThemeId)) {
        weekThemes[key] = value as ThemeId;
      }
    }
  }

  return { globalTheme, monthThemes, weekThemes };
}

/**
 * Import-only theme mapper. Unlike the export mapper it never invents a
 * default: an invalid/missing globalTheme makes the settings group
 * unimportable, and invalid keys/values are omitted rather than normalized.
 */
function mapImportedThemePrefs(raw: unknown): ThemePreferences | undefined {
  if (!isRecord(raw) || !isValidThemeValue(raw.globalTheme)) return undefined;

  const monthThemes: Record<string, ThemeId> = {};
  if (isRecord(raw.monthThemes)) {
    for (const [key, value] of Object.entries(raw.monthThemes)) {
      if (isValidMonthKey(key) && isValidThemeValue(value)) {
        Object.defineProperty(monthThemes, key, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
  }

  const weekThemes: Record<string, ThemeId> = {};
  if (isRecord(raw.weekThemes)) {
    for (const [key, value] of Object.entries(raw.weekThemes)) {
      if (isValidDateString(key) && isValidThemeValue(value)) {
        Object.defineProperty(weekThemes, key, {
          value,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
  }

  return { globalTheme: raw.globalTheme, monthThemes, weekThemes };
}

function mapCustomCategories(raw: unknown): CategoryTag[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const tags: CategoryTag[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (
      !isNonEmptyString(entry.id) ||
      !isString(entry.label) ||
      !isString(entry.color)
    ) {
      continue;
    }
    const tag: CategoryTag = {
      id: entry.id,
      label: entry.label,
      color: entry.color,
      isCustom: true,
    };
    if (entry.scope === 'event' || entry.scope === 'task') {
      tag.scope = entry.scope;
    }
    tags.push(tag);
  }
  return tags.length > 0 ? tags : undefined;
}

function mapVisibleCategories(raw: unknown): EventCategory[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((id): id is EventCategory => typeof id === 'string');
}

function mapVisibleScopes(raw: unknown): CategoryScope[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter(
    (scope): scope is CategoryScope => scope === 'event' || scope === 'task'
  );
}

function mapNotificationSettings(
  raw: unknown
): BackupNotificationSettings | undefined {
  if (!isRecord(raw)) return undefined;
  if (!isBoolean(raw.soundEnabled) || !isBoolean(raw.desktopEnabled)) {
    return undefined;
  }
  return {
    soundEnabled: raw.soundEnabled,
    desktopEnabled: raw.desktopEnabled,
  };
}

/** Explicit allowlist for user settings. Unknown/device/secret keys vanish. */
export function mapBackupSettings(raw: unknown): BackupSettings {
  if (!isRecord(raw)) return {};
  const settings: BackupSettings = {};

  const themePrefs = mapThemePrefs(raw.themePrefs);
  if (themePrefs) settings.themePrefs = themePrefs;

  const customCategories = mapCustomCategories(raw.customCategories);
  if (customCategories) settings.customCategories = customCategories;

  const visibleCategories = mapVisibleCategories(raw.visibleCategories);
  if (visibleCategories) settings.visibleCategories = visibleCategories;

  const visibleScopes = mapVisibleScopes(raw.visibleScopes);
  if (visibleScopes) settings.visibleScopes = visibleScopes;

  if (raw.paletteScope === 'period' || raw.paletteScope === 'default') {
    settings.paletteScope = raw.paletteScope;
  }

  const notificationSettings = mapNotificationSettings(
    raw.notificationSettings
  );
  if (notificationSettings) {
    settings.notificationSettings = notificationSettings;
  }

  return settings;
}

/**
 * Build a complete backup from raw local records. Malformed items are skipped
 * and counted; soft-deleted records are excluded without being counted.
 */
export function buildBackup(
  rawItems: unknown,
  options: BuildBackupOptions = {}
): OmniCalBackup {
  const items = Array.isArray(rawItems) ? rawItems : [];
  const events: BackupEvent[] = [];
  const seenIds = new Set<string>();
  let skipped = 0;

  for (const raw of items) {
    try {
      if (isRecord(raw) && isSoftDeleted(raw)) continue;
      const mapped = mapBackupEvent(raw);
      if (!mapped) {
        skipped += 1;
        continue;
      }
      if (seenIds.has(mapped.id)) continue;
      seenIds.add(mapped.id);
      events.push(mapped);
    } catch {
      // A single unexpected record must never abort the whole backup.
      skipped += 1;
    }
  }

  let settings: BackupSettings;
  try {
    settings = mapBackupSettings(options.settings);
  } catch {
    settings = {};
  }
  const tasks = events.filter((event) => event.isTask === true).length;
  const now = options.now ?? new Date();
  const exportedAt = Number.isNaN(now.getTime())
    ? new Date().toISOString()
    : now.toISOString();

  return {
    app: BACKUP_APP,
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt,
    counts: {
      events: events.length - tasks,
      tasks,
      settings: Object.keys(settings).length,
    },
    skipped,
    imagesIncluded: false,
    events,
    settings,
  };
}

function parseHeader(
  raw: Record<string, unknown>
): { error: string; code: BackupParseErrorCode } | null {
  if (raw.app !== BACKUP_APP) {
    return { error: 'Not an OmniCal backup.', code: 'wrong-app' };
  }
  if (raw.format !== BACKUP_FORMAT) {
    return { error: 'Unrecognized backup format.', code: 'wrong-format' };
  }
  if (typeof raw.version === 'number' && raw.version > BACKUP_VERSION) {
    return {
      error: 'This backup was made by a newer version of OmniCal',
      code: 'newer-version',
    };
  }
  if (raw.version !== BACKUP_VERSION) {
    return { error: 'Unsupported backup version.', code: 'unsupported-version' };
  }
  if (!isString(raw.exportedAt)) {
    return { error: 'Missing export timestamp.', code: 'invalid-header' };
  }
  if (!isValidTimestamp(raw.exportedAt)) {
    return { error: 'Invalid export timestamp.', code: 'invalid-header' };
  }
  if (!isRecord(raw.counts)) {
    return { error: 'Missing backup counts.', code: 'invalid-header' };
  }
  if (
    !isFiniteNumber(raw.counts.events) ||
    !isFiniteNumber(raw.counts.tasks) ||
    !isFiniteNumber(raw.counts.settings)
  ) {
    return { error: 'Invalid backup counts.', code: 'invalid-header' };
  }
  if (!isFiniteNumber(raw.skipped) || raw.skipped < 0) {
    return { error: 'Invalid skipped count.', code: 'invalid-header' };
  }
  if (raw.imagesIncluded !== false) {
    return { error: 'Unsupported image payload.', code: 'invalid-header' };
  }
  return null;
}

/** Returns a user-facing error when a file exceeds the import size limit. */
export function getBackupFileSizeError(size: number): string | null {
  if (Number.isFinite(size) && size > MAX_BACKUP_FILE_BYTES) {
    return 'This file is too large. Choose a backup of 20 MB or less.';
  }
  return null;
}

/**
 * Parse and validate a v1 backup without touching app state or storage.
 *
 * `data` keeps the export-compatible shape. `importData` is the strict,
 * allowlisted, import-ready view: unknown keys are ignored, local/sync/image
 * storage fields are stripped, and every skipped item has a reason.
 */
export function parseBackup(json: string): ParseBackupResult {
  // Callers that already have the File should check its byte size first; this
  // guard keeps direct parser use within the same 20 MB safety limit.
  const byteLength =
    typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(json).length
      : json.length;
  if (byteLength > MAX_BACKUP_FILE_BYTES) {
    return {
      ok: false,
      error: getBackupFileSizeError(byteLength) ?? 'This file is too large.',
      code: 'file-too-large',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return {
      ok: false,
      error: 'The file is not valid JSON.',
      code: 'invalid-json',
    };
  }

  if (!isRecord(parsed)) {
    return {
      ok: false,
      error: 'The backup root must be an object.',
      code: 'invalid-header',
    };
  }

  const headerError = parseHeader(parsed);
  if (headerError) return { ok: false, ...headerError };
  if (!Array.isArray(parsed.events)) {
    return {
      ok: false,
      error: 'The backup has no events array.',
      code: 'invalid-header',
    };
  }
  if (parsed.events.length > MAX_BACKUP_ITEMS) {
    return {
      ok: false,
      error: 'This backup has too many items. The limit is 5,000.',
      code: 'too-many-items',
    };
  }

  const rebuilt = buildBackup(parsed.events, {
    settings: isRecord(parsed.settings) ? parsed.settings : {},
    now: new Date(0),
  });

  const data: OmniCalBackup = {
    ...rebuilt,
    exportedAt: parsed.exportedAt as string,
    skipped: parsed.skipped as number,
  };

  const importEvents: CalendarEvent[] = [];
  const issues: BackupParseIssue[] = [];
  const seenIds = new Set<string>();
  let duplicateCount = 0;
  let deviceOnlyCount = 0;
  let hasStorageImages = false;

  for (let index = 0; index < parsed.events.length; index += 1) {
    const raw = parsed.events[index];
    let mapped: ImportEventMapResult;
    try {
      mapped = mapImportedEvent(raw);
    } catch {
      issues.push({
        index,
        id:
          isRecord(raw) && typeof raw.id === 'string' ? raw.id : undefined,
        reason: 'Item could not be read safely.',
      });
      continue;
    }
    if (!mapped.ok) {
      issues.push({ index, id: mapped.id, reason: mapped.reason });
      continue;
    }
    if (seenIds.has(mapped.event.id)) {
      duplicateCount += 1;
      issues.push({
        index,
        id: mapped.event.id,
        reason: 'Duplicate id; kept the first item.',
      });
      continue;
    }
    seenIds.add(mapped.event.id);
    importEvents.push(mapped.event);
    if (mapped.deviceOnly) deviceOnlyCount += 1;
    if (mapped.hasStorageImage) hasStorageImages = true;
  }

  return {
    ok: true,
    data,
    // Import-facing skip count: malformed/invalid entries plus duplicate ids.
    // `data.skipped` remains the export-compatible count from the file header.
    skipped: issues.length,
    importData: {
      events: importEvents,
      issues,
      skipped: issues.length,
      duplicateCount,
      deviceOnlyCount,
      hasStorageImages,
      unknownSettings: countUnknownSettings(parsed.settings),
      themePrefs: isRecord(parsed.settings)
        ? mapImportedThemePrefs(parsed.settings.themePrefs)
        : undefined,
    },
  };
}

/** Local-date filename, e.g. omnical-backup-2026-12-03.json. */
export function buildBackupFilename(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `omnical-backup-${year}-${month}-${day}.json`;
}

export function formatExportSummary(counts: {
  events: number;
  tasks: number;
}): string {
  const eventLabel = counts.events === 1 ? 'event' : 'events';
  const taskLabel = counts.tasks === 1 ? 'task' : 'tasks';
  return `Exported ${counts.events} ${eventLabel} and ${counts.tasks} ${taskLabel}`;
}

export type BackupExportStage = 'E1' | 'E2' | 'E3';

export class BackupExportError extends Error {
  readonly stage: BackupExportStage;
  readonly cause: unknown;

  constructor(stage: BackupExportStage, cause: unknown) {
    super(`Backup export failed at ${stage}`);
    this.name = 'BackupExportError';
    this.stage = stage;
    this.cause = cause;
  }
}

export function backupStageMessage(stage: BackupExportStage): string {
  return `Could not export your data (${stage}). Please try again.`;
}

export interface BackupNavigator {
  share?: (data: { files: File[]; title?: string }) => Promise<void>;
  canShare?: (data: { files: File[] }) => boolean;
  standalone?: boolean;
}

export interface BackupAnchor {
  href: string;
  download: string;
  rel: string;
  click: () => void;
  remove: () => void;
}

export interface BackupDocument {
  createElement: (tag: 'a') => BackupAnchor;
  body: { appendChild: (node: BackupAnchor) => void };
}

export interface BackupUrlApi {
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
}

export interface BackupDeliveryDeps {
  navigator?: BackupNavigator | null;
  document?: BackupDocument | null;
  matchMedia?: ((query: string) => { matches: boolean }) | null;
  url?: BackupUrlApi | null;
  FileCtor?: typeof File;
  scheduleRevoke?: (callback: () => void, delayMs: number) => void;
}

export interface ExportLocalBackupDeps extends BackupDeliveryDeps {
  loadItems?: () => Promise<unknown[]>;
  loadSettings?: () => BackupSettings | Promise<BackupSettings>;
  now?: () => Date;
}

export interface ExportLocalBackupResult {
  delivery: BackupDeliveryResult;
  counts: OmniCalBackup['counts'];
}

function defaultNavigator(): BackupNavigator | null {
  return typeof navigator === 'undefined'
    ? null
    : (navigator as unknown as BackupNavigator);
}

function defaultDocument(): BackupDocument | null {
  return typeof document === 'undefined'
    ? null
    : (document as unknown as BackupDocument);
}

function defaultMatchMedia():
  | ((query: string) => { matches: boolean })
  | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return null;
  }
  return (query) => window.matchMedia(query);
}

function defaultUrlApi(): BackupUrlApi | null {
  if (
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof URL.revokeObjectURL !== 'function'
  ) {
    return null;
  }
  return URL;
}

function mediaMatches(
  matchMedia: ((query: string) => { matches: boolean }) | null,
  query: string
): boolean {
  if (!matchMedia) return false;
  try {
    return Boolean(matchMedia(query)?.matches);
  } catch {
    return false;
  }
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

function errorNameAndMessage(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return { name: error.name, message: error.message };
  }
  return { name: 'Error', message: String(error) };
}

function triggerBlobDownload(
  blob: Blob,
  filename: string,
  deps: BackupDeliveryDeps
): BackupDeliveryResult {
  const doc = deps.document !== undefined ? deps.document : defaultDocument();
  const urlApi = deps.url !== undefined ? deps.url : defaultUrlApi();
  if (!doc || !urlApi) {
    throw new Error('Browser download APIs are unavailable.');
  }

  const url = urlApi.createObjectURL(blob);
  const schedule =
    deps.scheduleRevoke ??
    ((callback: () => void, delayMs: number) => {
      setTimeout(callback, delayMs);
    });

  let anchor: BackupAnchor | null = null;
  try {
    anchor = doc.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    doc.body.appendChild(anchor);
    anchor.click();
  } finally {
    if (anchor && typeof anchor.remove === 'function') anchor.remove();
    // Revoking immediately can cancel the download in some browsers.
    schedule(() => urlApi.revokeObjectURL(url), 10_000);
  }

  return 'downloaded';
}

/**
 * Deliver the JSON through the native share sheet only on touch-first devices
 * or installed Home Screen apps; desktop browsers always use Blob download.
 * Share failures other than user cancellation fall back to the download.
 */
export async function deliverBackupFile(
  filename: string,
  json: string,
  deps: BackupDeliveryDeps = {}
): Promise<BackupDeliveryResult> {
  const blob = new Blob([json], { type: 'application/json' });
  const nav = deps.navigator !== undefined ? deps.navigator : defaultNavigator();
  const matchMedia =
    deps.matchMedia !== undefined ? deps.matchMedia : defaultMatchMedia();
  const touchFirst = mediaMatches(matchMedia, '(pointer: coarse)');
  const standalone =
    nav?.standalone === true ||
    mediaMatches(matchMedia, '(display-mode: standalone)');

  if (touchFirst || standalone) {
    const FileImpl =
      deps.FileCtor ?? (typeof File !== 'undefined' ? File : undefined);
    if (
      nav &&
      FileImpl &&
      typeof nav.share === 'function' &&
      typeof nav.canShare === 'function'
    ) {
      let file: File | null = null;
      try {
        file = new FileImpl([blob], filename, { type: 'application/json' });
      } catch {
        file = null;
      }

      if (file) {
        let canShare = false;
        try {
          canShare = Boolean(nav.canShare({ files: [file] }));
        } catch {
          canShare = false;
        }

        if (canShare) {
          try {
            // Keep this call as close to the click's user activation as
            // possible; no awaits belong between file creation and share.
            await nav.share({ files: [file], title: 'OmniCal backup' });
            return 'shared';
          } catch (error) {
            if (isAbortError(error)) return 'cancelled';
            const { name, message } = errorNameAndMessage(error);
            console.error(
              `[OmniCal backup] E3 ${name}: ${message} (share fallback)`,
              error
            );
          }
        }
      }
    }
  }

  return triggerBlobDownload(blob, filename, deps);
}

/**
 * Run the export in explicit stages so the UI can report E1 (build), E2
 * (stringify), or E3 (delivery) without losing the original error.
 */
export async function exportLocalBackup(
  deps: ExportLocalBackupDeps = {}
): Promise<ExportLocalBackupResult> {
  let backup: OmniCalBackup;
  let filename: string;

  try {
    const now = deps.now?.() ?? new Date();
    const loadItems = deps.loadItems ?? (async () => []);
    const loadSettings = deps.loadSettings ?? (() => ({}));
    const [items, settings] = await Promise.all([
      loadItems(),
      Promise.resolve(loadSettings()),
    ]);
    backup = buildBackup(items, { settings, now });
    filename = buildBackupFilename(
      Number.isNaN(now.getTime()) ? new Date() : now
    );
  } catch (error) {
    throw new BackupExportError('E1', error);
  }

  let json: string;
  try {
    json = JSON.stringify(backup, null, 2);
  } catch (error) {
    throw new BackupExportError('E2', error);
  }

  try {
    const delivery = await deliverBackupFile(filename, json, deps);
    return { delivery, counts: backup.counts };
  } catch (error) {
    throw new BackupExportError('E3', error);
  }
}
