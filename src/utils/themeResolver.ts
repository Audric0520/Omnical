import { format, startOfWeek } from 'date-fns';
import { CalendarView, ThemeId, ThemePreferences } from '../types/calendar';

export type ThemeSource = 'week' | 'month' | 'global';

export interface ResolvedTheme {
  theme: ThemeId;
  source: ThemeSource;
}

export function getMonthKey(date: Date): string {
  return format(date, 'yyyy-MM');
}

export function getWeekKey(date: Date): string {
  const sunday = startOfWeek(date, { weekStartsOn: 0 });
  return format(sunday, 'yyyy-MM-dd');
}

/**
 * The single theme decision used everywhere a theme is applied: the most
 * specific assignment wins — a week assignment beats a month assignment,
 * which beats the default (`globalTheme`).
 */
export function resolveEffectiveTheme(
  weekKey: string | null,
  monthKey: string | null,
  prefs: ThemePreferences
): ResolvedTheme {
  if (weekKey && prefs.weekThemes[weekKey]) {
    return { theme: prefs.weekThemes[weekKey], source: 'week' };
  }
  if (monthKey && prefs.monthThemes[monthKey]) {
    return { theme: prefs.monthThemes[monthKey], source: 'month' };
  }
  return { theme: prefs.globalTheme, source: 'global' };
}

/** Theme of one week row (keys derived from the row + the active month). */
export function resolveWeekTheme(
  weekStartDate: Date,
  activeMonthDate: Date,
  prefs: ThemePreferences
): ResolvedTheme {
  return resolveEffectiveTheme(
    getWeekKey(weekStartDate),
    getMonthKey(activeMonthDate),
    prefs
  );
}

/** Theme of the app shell for the viewed context (uses the viewed date, not today). */
export function resolveShellTheme(
  view: CalendarView,
  currentDate: Date,
  prefs: ThemePreferences
): ResolvedTheme {
  const weekKey = view === 'month' ? null : getWeekKey(currentDate);
  return resolveEffectiveTheme(weekKey, getMonthKey(currentDate), prefs);
}

// ---------------------------------------------------------------------------
// Theme Palettes scope ("This week"/"This month" vs "Default")
// ---------------------------------------------------------------------------

export type PaletteScope = 'period' | 'default';

export type ThemeAssignmentAction =
  | { kind: 'week'; key: string; theme: ThemeId }
  | { kind: 'month'; key: string; theme: ThemeId }
  | { kind: 'default'; theme: ThemeId };

/**
 * Where a palette click should write: the assignment of the week/month being
 * viewed (same context the shell resolver uses), or the default palette.
 * Week-based views assign to the visible week, month view to the visible
 * month, and day view to the week containing the shown date.
 */
export function planPaletteClick(
  view: CalendarView,
  currentDate: Date,
  scope: PaletteScope,
  theme: ThemeId
): ThemeAssignmentAction {
  if (scope === 'default') {
    return { kind: 'default', theme };
  }
  return view === 'month'
    ? { kind: 'month', key: getMonthKey(currentDate), theme }
    : { kind: 'week', key: getWeekKey(currentDate), theme };
}

export type PeriodThemeTarget =
  | { kind: 'week'; key: string }
  | { kind: 'month'; key: string };

/**
 * The viewed week/month's OWN assignment (not an inherited month/default), or
 * null when it has none. Also decides the "Remove this week's/month's theme"
 * button visibility.
 */
export function planRemovePeriodTheme(
  view: CalendarView,
  currentDate: Date,
  prefs: ThemePreferences
): PeriodThemeTarget | null {
  if (view === 'month') {
    const mKey = getMonthKey(currentDate);
    return prefs.monthThemes[mKey] ? { kind: 'month', key: mKey } : null;
  }
  const wKey = getWeekKey(currentDate);
  return prefs.weekThemes[wKey] ? { kind: 'week', key: wKey } : null;
}

export function hasPeriodAssignment(
  view: CalendarView,
  currentDate: Date,
  prefs: ThemePreferences
): boolean {
  return planRemovePeriodTheme(view, currentDate, prefs) !== null;
}

/**
 * Initial palette scope: the user's last choice when it validates, otherwise
 * "period" when any week/month assignment exists and "default" when none do.
 * Unknown stored values are ignored.
 */
export function resolveInitialPaletteScope(
  stored: unknown,
  hasAssignments: boolean
): PaletteScope {
  if (stored === 'period' || stored === 'default') {
    return stored;
  }
  return hasAssignments ? 'period' : 'default';
}

/** Pure state updates shared by the Studio handlers and the palette box. */
export function setWeekThemeInPrefs(
  prefs: ThemePreferences,
  weekKey: string,
  theme: ThemeId | null
): ThemePreferences {
  const nextWeeks = { ...prefs.weekThemes };
  if (theme === null) delete nextWeeks[weekKey];
  else nextWeeks[weekKey] = theme;
  return { ...prefs, weekThemes: nextWeeks };
}

export function setMonthThemeInPrefs(
  prefs: ThemePreferences,
  monthKey: string,
  theme: ThemeId | null
): ThemePreferences {
  const nextMonths = { ...prefs.monthThemes };
  if (theme === null) delete nextMonths[monthKey];
  else nextMonths[monthKey] = theme;
  return { ...prefs, monthThemes: nextMonths };
}

export function setGlobalThemeInPrefs(
  prefs: ThemePreferences,
  theme: ThemeId
): ThemePreferences {
  return { ...prefs, globalTheme: theme };
}
