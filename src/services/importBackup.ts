import type {
  CalendarEvent,
  ThemeId,
  ThemePreferences,
} from '../types/calendar';
import {
  hasSoftDeleteMarker,
  type BackupParseIssue,
  type ParsedBackupImportData,
} from './backup';

export {
  getBackupFileSizeError,
  MAX_BACKUP_FILE_BYTES,
  MAX_BACKUP_ITEMS,
  MAX_IMPORT_ID_LENGTH,
} from './backup';

export type ImportConflictMode = 'skip' | 'replace';

export interface ImportPreviewCounts {
  newItems: number;
  existingItems: number;
  restoredItems: number;
  skippedItems: number;
}

export interface ImportPreview {
  fileName: string;
  exportedAt: string;
  /** Allowlisted, import-ready events from the file. */
  events: CalendarEvent[];
  counts: ImportPreviewCounts;
  issues: BackupParseIssue[];
  hasThemeSettings: boolean;
  themePrefs?: ThemePreferences;
  hasAnySettings: boolean;
  hasStorageImages: boolean;
  deviceOnlyCount: number;
  unknownSettings: number;
}

export interface ImportPlan {
  /** Only new, replaced, or restored items; Skip leaves existing items out. */
  writes: CalendarEvent[];
  /** New ids use the central creation/offline-hold path. */
  creatingIds: Set<string>;
  newCount: number;
  existingCount: number;
  restoredCount: number;
  replacedCount: number;
  skippedExistingCount: number;
  skippedInvalidCount: number;
  duplicateCount: number;
  importedCount: number;
  unknownSettings: number;
  themePrefs?: ThemePreferences;
  settingsChanged: boolean;
}

interface CurrentItemRecord {
  id: string;
  deleted: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * Read-only view of local records for preview/apply classification. Uses a Map
 * so ids such as "__proto__" cannot affect object prototypes.
 */
function indexCurrentItems(rawItems: unknown[]): Map<string, CurrentItemRecord> {
  const byId = new Map<string, CurrentItemRecord>();
  for (const raw of rawItems) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id) continue;
    if (byId.has(raw.id)) continue;
    byId.set(raw.id, {
      id: raw.id,
      deleted: hasSoftDeleteMarker(raw),
    });
  }
  return byId;
}

function isRestorable(
  id: string,
  current: CurrentItemRecord | undefined,
  cloudDeletedIds: ReadonlySet<string>
): boolean {
  return Boolean(current?.deleted) || cloudDeletedIds.has(id);
}

export function buildImportPreview(args: {
  fileName: string;
  exportedAt: string;
  importData: ParsedBackupImportData;
  settings?: { themePrefs?: ThemePreferences };
  hasAnySettings?: boolean;
  currentItems: unknown[];
  cloudDeletedIds?: ReadonlySet<string>;
}): ImportPreview {
  const cloudDeletedIds = args.cloudDeletedIds ?? new Set<string>();
  const current = indexCurrentItems(args.currentItems);

  let newItems = 0;
  let existingItems = 0;
  let restoredItems = 0;

  for (const event of args.importData.events) {
    const local = current.get(event.id);
    if (isRestorable(event.id, local, cloudDeletedIds)) {
      restoredItems += 1;
    } else if (local) {
      existingItems += 1;
    } else {
      newItems += 1;
    }
  }

  return {
    fileName: args.fileName,
    exportedAt: args.exportedAt,
    events: args.importData.events,
    counts: {
      newItems,
      existingItems,
      restoredItems,
      skippedItems: args.importData.skipped,
    },
    issues: args.importData.issues,
    hasThemeSettings: Boolean(args.settings?.themePrefs),
    themePrefs: args.settings?.themePrefs,
    hasAnySettings: Boolean(args.hasAnySettings),
    hasStorageImages: args.importData.hasStorageImages,
    deviceOnlyCount: args.importData.deviceOnlyCount,
    unknownSettings: args.importData.unknownSettings,
  };
}

function setOwnTheme(
  target: Record<string, ThemeId>,
  key: string,
  value: ThemeId
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * Merge imported theme assignments by key. New keys are added in both modes;
 * existing keys are kept in Skip mode and overwritten in Replace mode. The
 * default palette only changes in Replace mode. No key is ever removed.
 */
export function mergeImportedThemeSettings(
  current: ThemePreferences,
  backup: ThemePreferences,
  mode: ImportConflictMode
): ThemePreferences {
  const next: ThemePreferences = {
    globalTheme:
      mode === 'replace' ? backup.globalTheme : current.globalTheme,
    monthThemes: { ...current.monthThemes },
    weekThemes: { ...current.weekThemes },
  };

  for (const [key, value] of Object.entries(backup.monthThemes)) {
    if (mode === 'replace' || !hasOwn(current.monthThemes, key)) {
      setOwnTheme(next.monthThemes, key, value);
    }
  }
  for (const [key, value] of Object.entries(backup.weekThemes)) {
    if (mode === 'replace' || !hasOwn(current.weekThemes, key)) {
      setOwnTheme(next.weekThemes, key, value);
    }
  }

  return next;
}

function sameThemePrefs(
  a: ThemePreferences,
  b: ThemePreferences
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Decide exactly which records will be written. This function is pure and
 * performs no storage or network I/O.
 */
export function buildImportPlan(args: {
  events: CalendarEvent[];
  mode: ImportConflictMode;
  currentItems: unknown[];
  cloudDeletedIds?: ReadonlySet<string>;
  currentThemePrefs: ThemePreferences;
  backupThemePrefs?: ThemePreferences;
  importSettings: boolean;
  invalidCount: number;
  duplicateCount?: number;
  unknownSettings?: number;
}): ImportPlan {
  const cloudDeletedIds = args.cloudDeletedIds ?? new Set<string>();
  const current = indexCurrentItems(args.currentItems);

  const writes: CalendarEvent[] = [];
  const creatingIds = new Set<string>();
  let newCount = 0;
  let existingCount = 0;
  let restoredCount = 0;
  let replacedCount = 0;
  let skippedExistingCount = 0;

  for (const event of args.events) {
    const local = current.get(event.id);
    if (isRestorable(event.id, local, cloudDeletedIds)) {
      writes.push(event);
      restoredCount += 1;
      continue;
    }
    if (local) {
      existingCount += 1;
      if (args.mode === 'replace') {
        writes.push(event);
        replacedCount += 1;
      } else {
        skippedExistingCount += 1;
      }
      continue;
    }
    writes.push(event);
    creatingIds.add(event.id);
    newCount += 1;
  }

  let themePrefs: ThemePreferences | undefined;
  let settingsChanged = false;
  if (args.importSettings && args.backupThemePrefs) {
    themePrefs = mergeImportedThemeSettings(
      args.currentThemePrefs,
      args.backupThemePrefs,
      args.mode
    );
    settingsChanged = !sameThemePrefs(args.currentThemePrefs, themePrefs);
  }

  return {
    writes,
    creatingIds,
    newCount,
    existingCount,
    restoredCount,
    replacedCount,
    skippedExistingCount,
    skippedInvalidCount: args.invalidCount,
    duplicateCount: args.duplicateCount ?? 0,
    importedCount: writes.length,
    unknownSettings: args.unknownSettings ?? 0,
    themePrefs,
    settingsChanged,
  };
}

export function formatImportSummary(counts: {
  imported: number;
  skipped: number;
  restored: number;
}): string {
  const parts = [
    `Imported ${counts.imported} ${counts.imported === 1 ? 'item' : 'items'}`,
  ];
  if (counts.skipped > 0) parts.push(`${counts.skipped} skipped`);
  if (counts.restored > 0) parts.push(`${counts.restored} restored`);
  return parts.join(' · ');
}
