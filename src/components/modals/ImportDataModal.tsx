import React, { useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { AlertTriangle, Loader2, Upload, X } from 'lucide-react';
import type { ImportPreview } from '../../services/importBackup';
import type { ImportConflictMode } from '../../services/importBackup';
import { formatImportSummary } from '../../services/importBackup';

interface ImportDataModalProps {
  preview: ImportPreview;
  mode: ImportConflictMode;
  importSettings: boolean;
  isImporting: boolean;
  error: string | null;
  onChangeMode: (mode: ImportConflictMode) => void;
  onChangeImportSettings: (value: boolean) => void;
  onCancel: () => void;
  onImport: () => void;
  onDownloadFirst: () => void;
}

function formatBackupTimestamp(exportedAt: string): string {
  const date = new Date(exportedAt);
  if (Number.isNaN(date.getTime())) return exportedAt;
  try {
    return date.toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return date.toLocaleString();
  }
}

export const ImportDataModal: React.FC<ImportDataModalProps> = ({
  preview,
  mode,
  importSettings,
  isImporting,
  error,
  onChangeMode,
  onChangeImportSettings,
  onCancel,
  onImport,
  onDownloadFirst,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    const previousActive = document.activeElement as HTMLElement | null;
    cancelButtonRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!isImporting) onCancelRef.current();
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previousActive?.focus?.();
    };
    // onCancel is read through a ref so a parent re-render does not reset
    // focus to the previously focused element.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isImporting]);

  const counts = preview.counts;
  const importCount =
    counts.newItems +
    counts.restoredItems +
    (mode === 'replace' ? counts.existingItems : 0);
  const willImportSettings = importSettings && preview.hasThemeSettings;

  return (
    <motion.div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 backdrop-blur-sm p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !isImporting) onCancel();
      }}
    >
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-data-title"
        aria-describedby="import-data-description"
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-theme-border bg-theme-surface shadow-2xl p-5 sm:p-6"
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.97, y: 4 }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-theme-accent-soft text-theme-accent shrink-0">
              <Upload size={18} />
            </div>
            <div className="min-w-0">
              <h2
                id="import-data-title"
                className="text-base font-bold text-theme-text-primary"
              >
                Import data
              </h2>
              <p className="text-[11px] text-theme-text-secondary truncate">
                {preview.fileName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isImporting}
            aria-label="Close import dialog"
            className="p-1.5 rounded-lg text-theme-text-muted hover:text-theme-text-primary hover:bg-theme-accent-soft transition-colors disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        <p
          id="import-data-description"
          className="mt-3 text-xs text-theme-text-secondary"
        >
          Backup from{' '}
          <time dateTime={preview.exportedAt}>
            {formatBackupTimestamp(preview.exportedAt)}
          </time>
        </p>

        <div className="mt-4 grid grid-cols-2 gap-2 text-center">
          {[
            ['New', counts.newItems],
            ['Already in OmniCal', counts.existingItems],
            ['Deleted items to restore', counts.restoredItems],
            ['Not importable', counts.skippedItems],
          ].map(([label, value]) => (
            <div
              key={String(label)}
              className="rounded-xl border border-theme-border bg-theme-bg/50 px-2 py-2.5"
            >
              <div className="text-lg font-bold text-theme-text-primary">
                {value}
              </div>
              <div className="text-[10px] text-theme-text-secondary leading-tight">
                {label}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-3 space-y-1.5 text-[11px] text-theme-text-secondary">
          {preview.hasStorageImages && (
            <p>Images are not restored.</p>
          )}
          {preview.deviceOnlyCount > 0 && (
            <p>
              {preview.deviceOnlyCount} device-only{' '}
              {preview.deviceOnlyCount === 1 ? 'item' : 'items'} from this
              backup will follow this device&apos;s normal sync behavior.
            </p>
          )}
          {preview.unknownSettings > 0 && (
            <p>
              {preview.unknownSettings} unknown{' '}
              {preview.unknownSettings === 1 ? 'setting' : 'settings'} will be
              ignored.
            </p>
          )}
        </div>

        <fieldset className="mt-4">
          <legend className="text-xs font-semibold text-theme-text-primary mb-2">
            Items that already exist
          </legend>
          <label className="flex items-start gap-2 rounded-xl border border-theme-border p-3 cursor-pointer hover:bg-theme-accent-soft/40 transition-colors">
            <input
              type="radio"
              name="import-conflict-mode"
              value="skip"
              checked={mode === 'skip'}
              disabled={isImporting}
              onChange={() => onChangeMode('skip')}
              className="mt-0.5 accent-theme-accent"
            />
            <span>
              <span className="block text-xs font-medium text-theme-text-primary">
                Keep my current version of items that already exist
                (recommended)
              </span>
              <span className="block text-[11px] text-theme-text-secondary mt-0.5">
                Only add new items. Deleted matching items are still restored.
              </span>
            </span>
          </label>
          <label className="mt-2 flex items-start gap-2 rounded-xl border border-theme-border p-3 cursor-pointer hover:bg-theme-accent-soft/40 transition-colors">
            <input
              type="radio"
              name="import-conflict-mode"
              value="replace"
              checked={mode === 'replace'}
              disabled={isImporting}
              onChange={() => onChangeMode('replace')}
              className="mt-0.5 accent-theme-accent"
            />
            <span>
              <span className="block text-xs font-medium text-theme-text-primary">
                Replace existing items with the backup versions
              </span>
              <span className="block text-[11px] text-theme-text-secondary mt-0.5">
                Matching items are overwritten by id. Nothing else is deleted.
              </span>
            </span>
          </label>
        </fieldset>

        {preview.hasThemeSettings && (
          <label className="mt-4 flex items-center gap-2 text-xs text-theme-text-primary cursor-pointer">
            <input
              type="checkbox"
              checked={importSettings}
              disabled={isImporting}
              onChange={(event) => onChangeImportSettings(event.target.checked)}
              className="accent-theme-accent"
            />
            Also import theme settings
          </label>
        )}

        {preview.issues.length > 0 && (
          <details className="mt-4 text-[11px] text-theme-text-secondary">
            <summary className="cursor-pointer font-medium text-theme-text-primary">
              Why {counts.skippedItems} items were not importable
            </summary>
            <ul className="mt-2 max-h-28 overflow-y-auto space-y-1 pr-1">
              {preview.issues.slice(0, 25).map((issue) => (
                <li key={`${issue.index}-${issue.id ?? 'unknown'}`}>
                  Item {issue.index + 1}
                  {issue.id ? ` (${issue.id})` : ''}: {issue.reason}
                </li>
              ))}
              {preview.issues.length > 25 && (
                <li>and {preview.issues.length - 25} more…</li>
              )}
            </ul>
          </details>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2.5 text-xs text-rose-800"
          >
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-5 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
          <button
            type="button"
            onClick={onDownloadFirst}
            disabled={isImporting}
            className="text-[11px] font-medium text-theme-accent hover:underline disabled:opacity-40 text-left"
          >
            Download my current data first
          </button>
          <div className="flex items-center justify-end gap-2">
            <button
              ref={cancelButtonRef}
              type="button"
              onClick={onCancel}
              disabled={isImporting}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold text-theme-text-secondary hover:bg-theme-accent-soft transition-colors disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onImport}
              disabled={isImporting || (importCount === 0 && !willImportSettings)}
              aria-busy={isImporting}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-theme-accent text-white text-xs font-semibold shadow-sm hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {isImporting ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  Importing…
                </>
              ) : importCount > 0 ? (
                `Import ${importCount} ${importCount === 1 ? 'item' : 'items'}`
              ) : (
                'Import settings'
              )}
            </button>
          </div>
        </div>
        <span className="sr-only" aria-live="polite">
          {isImporting ? formatImportSummary({
            imported: importCount,
            skipped: counts.skippedItems + (mode === 'skip' ? counts.existingItems : 0),
            restored: counts.restoredItems,
          }) : ''}
        </span>
      </motion.div>
    </motion.div>
  );
};
