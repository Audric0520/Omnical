import React, { useEffect } from 'react';
import { format } from 'date-fns';
import { CloudUpload, Loader2 } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  modalBackdropVariants,
  modalPanelVariants,
} from '../../motion/presets';
import { CalendarEvent } from '../../types/calendar';
import { parseLocalDateTime } from '../../utils/calendarMath';

interface OfflineSavePromptModalProps {
  isOpen: boolean;
  items: CalendarEvent[];
  isSaving: boolean;
  onSave: () => void;
  onKeepDevice: () => void;
  onDecideLater: () => void;
}

const MAX_LISTED_ITEMS = 5;

function formatItemDate(event: CalendarEvent): string {
  try {
    return format(
      parseLocalDateTime(event.start),
      event.allDay ? 'MMM d, yyyy' : 'MMM d, yyyy · h:mm a'
    );
  } catch {
    return event.start;
  }
}

export const OfflineSavePromptModal: React.FC<OfflineSavePromptModalProps> = ({
  isOpen,
  items,
  isSaving,
  onSave,
  onKeepDevice,
  onDecideLater,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) {
        onDecideLater();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isSaving, onDecideLater]);

  const count = items.length;
  const listed = items.slice(0, MAX_LISTED_ITEMS);
  const remaining = count - listed.length;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="offline-save-backdrop"
          variants={modalBackdropVariants}
          initial="enter"
          animate="center"
          exit="exit"
          onClick={() => {
            if (!isSaving) onDecideLater();
          }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
        >
          <motion.div
            key="offline-save-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="offline-save-title"
            variants={modalPanelVariants}
            initial="enter"
            animate="center"
            exit="exit"
            onClick={(e) => e.stopPropagation()}
            className="gothic-frame w-full max-w-md rounded-2xl border border-theme-border bg-theme-surface text-theme-text shadow-theme-lg overflow-hidden gpu-layer"
          >
            <div className="p-5 sm:p-6">
              <div className="flex items-start gap-3.5">
                <div
                  style={{
                    backgroundColor: 'var(--t-accent)',
                    color: 'var(--t-accent-contrast)',
                  }}
                  className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-sm"
                >
                  <CloudUpload className="w-5 h-5" />
                </div>

                <div className="min-w-0 flex-1">
                  <h2
                    id="offline-save-title"
                    className="text-sm sm:text-base font-extrabold text-theme-text leading-snug"
                  >
                    Save offline changes to your account?
                  </h2>

                  <p className="mt-1.5 text-xs font-medium text-theme-text-secondary">
                    You added {count} {count === 1 ? 'item' : 'items'} while
                    offline:
                  </p>

                  <ul className="mt-1.5 space-y-1">
                    {listed.map((item) => (
                      <li
                        key={item.id}
                        className="text-xs text-theme-text leading-relaxed truncate"
                      >
                        <span className="font-semibold">{item.title}</span>
                        <span className="text-theme-text-muted">
                          {' '}
                          · {formatItemDate(item)}
                        </span>
                      </li>
                    ))}
                    {remaining > 0 && (
                      <li className="text-xs text-theme-text-muted">
                        and {remaining} more
                      </li>
                    )}
                  </ul>

                  <p className="mt-2 text-xs text-theme-text-muted leading-relaxed">
                    Saved items sync to your other devices and get reminders
                    when the app is closed.
                  </p>
                </div>
              </div>

              <div className="mt-5 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={onKeepDevice}
                  disabled={isSaving}
                  className="rounded-xl border border-theme-border bg-theme-elevated hover:bg-theme-cell-hover disabled:opacity-60 px-4 py-2 text-xs font-bold text-theme-text transition-colors"
                >
                  Keep on this device only
                </button>
                <button
                  type="button"
                  onClick={onSave}
                  disabled={isSaving}
                  autoFocus
                  style={{
                    backgroundColor: 'var(--t-accent)',
                    color: 'var(--t-accent-contrast)',
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-extrabold transition-colors disabled:opacity-60 shadow-sm"
                >
                  {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Save to account
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
