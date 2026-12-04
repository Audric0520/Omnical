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
import { sanitizeExceptionDates } from '../utils/calendarMath';

export const BACKUP_APP = 'OmniCal' as const;
export const BACKUP_FORMAT = 'omnical-backup' as const;
export const BACKUP_VERSION = 1 as const;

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

export type ParseBackupResult =
  | { ok: true; data: OmniCalBackup; skipped: number }
  | { ok: false; error: string };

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

function parseHeader(raw: Record<string, unknown>): string | null {
  if (raw.app !== BACKUP_APP) return 'Not an OmniCal backup.';
  if (raw.format !== BACKUP_FORMAT) return 'Unrecognized backup format.';
  if (raw.version !== BACKUP_VERSION) {
    return 'Unsupported backup version.';
  }
  if (!isString(raw.exportedAt)) return 'Missing export timestamp.';
  if (Number.isNaN(Date.parse(raw.exportedAt))) {
    return 'Invalid export timestamp.';
  }
  if (!isRecord(raw.counts)) return 'Missing backup counts.';
  if (
    !isFiniteNumber(raw.counts.events) ||
    !isFiniteNumber(raw.counts.tasks) ||
    !isFiniteNumber(raw.counts.settings)
  ) {
    return 'Invalid backup counts.';
  }
  if (!isFiniteNumber(raw.skipped) || raw.skipped < 0) {
    return 'Invalid skipped count.';
  }
  if (raw.imagesIncluded !== false) {
    return 'Unsupported image payload.';
  }
  return null;
}

/**
 * Parse and validate a v1 backup without touching app state or storage.
 * Malformed item entries are skipped and reported in `skipped`.
 */
export function parseBackup(json: string): ParseBackupResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: 'The file is not valid JSON.' };
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: 'The backup root must be an object.' };
  }

  const headerError = parseHeader(parsed);
  if (headerError) return { ok: false, error: headerError };
  if (!Array.isArray(parsed.events)) {
    return { ok: false, error: 'The backup has no events array.' };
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

  return { ok: true, data, skipped: rebuilt.skipped };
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
