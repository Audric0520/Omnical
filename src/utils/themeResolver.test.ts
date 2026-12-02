import { describe, expect, it } from 'vitest';
import { ThemeId, ThemePreferences } from '../types/calendar';
import {
  getMonthKey,
  getWeekKey,
  hasPeriodAssignment,
  planPaletteClick,
  planRemovePeriodTheme,
  resolveEffectiveTheme,
  resolveInitialPaletteScope,
  resolveShellTheme,
  resolveWeekTheme,
  setGlobalThemeInPrefs,
  setMonthThemeInPrefs,
  setWeekThemeInPrefs,
  type ThemeAssignmentAction,
} from './themeResolver';

function targetKey(action: ThemeAssignmentAction): string {
  if (action.kind === 'default') throw new Error('expected a scoped action');
  return action.key;
}

// Sun 2026-11-08 .. Sat 2026-11-14 (week key 2026-11-08); month key 2026-11.
const WEEK_DATE = new Date(2026, 10, 11); // Wed Nov 11, 2026
const OTHER_WEEK_DATE = new Date(2026, 10, 18); // Wed Nov 18, 2026
const WEEK_KEY = getWeekKey(WEEK_DATE);
const OTHER_WEEK_KEY = getWeekKey(OTHER_WEEK_DATE);
const MONTH_KEY = getMonthKey(WEEK_DATE);

function makePrefs(overrides: Partial<ThemePreferences> = {}): ThemePreferences {
  return {
    globalTheme: 'light',
    monthThemes: {},
    weekThemes: {},
    ...overrides,
  };
}

describe('precedence: week beats month beats default (tests 1 + 6)', () => {
  it('most specific assignment wins in resolveEffectiveTheme', () => {
    const prefs = makePrefs({
      globalTheme: 'dark',
      monthThemes: { [MONTH_KEY]: 'ooo' },
      weekThemes: { [WEEK_KEY]: 'wednesday' },
    });
    expect(resolveEffectiveTheme(WEEK_KEY, MONTH_KEY, prefs)).toEqual({
      theme: 'wednesday',
      source: 'week',
    });

    const noWeek = makePrefs({
      globalTheme: 'dark',
      monthThemes: { [MONTH_KEY]: 'ooo' },
    });
    expect(resolveEffectiveTheme(WEEK_KEY, MONTH_KEY, noWeek)).toEqual({
      theme: 'ooo',
      source: 'month',
    });

    expect(
      resolveEffectiveTheme(WEEK_KEY, MONTH_KEY, makePrefs({ globalTheme: 'dark' }))
    ).toEqual({ theme: 'dark', source: 'global' });
  });

  it('the shell resolver (what the page shows) follows the same precedence', () => {
    const prefs = makePrefs({
      globalTheme: 'dark',
      monthThemes: { [MONTH_KEY]: 'ooo' },
      weekThemes: { [WEEK_KEY]: 'wednesday' },
    });
    expect(resolveShellTheme('week', WEEK_DATE, prefs).theme).toBe('wednesday');
    expect(resolveShellTheme('day', WEEK_DATE, prefs).theme).toBe('wednesday');
    // Month view resolves the month's theme (week rows scope their own).
    expect(resolveShellTheme('month', WEEK_DATE, prefs).theme).toBe('ooo');
    expect(resolveWeekTheme(WEEK_DATE, WEEK_DATE, prefs).theme).toBe('wednesday');

    const noWeek = setWeekThemeInPrefs(prefs, WEEK_KEY, null);
    expect(resolveShellTheme('week', WEEK_DATE, noWeek).theme).toBe('ooo');
    expect(resolveShellTheme('day', WEEK_DATE, noWeek).theme).toBe('ooo');

    const none = setMonthThemeInPrefs(noWeek, MONTH_KEY, null);
    expect(resolveShellTheme('week', WEEK_DATE, none).theme).toBe('dark');
    expect(resolveShellTheme('month', WEEK_DATE, none).theme).toBe('dark');
    expect(resolveWeekTheme(WEEK_DATE, WEEK_DATE, none).theme).toBe('dark');
  });
});

describe('"This week" click (test 2)', () => {
  it('changes only the viewed week assignment and no other week', () => {
    const base = makePrefs({
      globalTheme: 'dark',
      weekThemes: { [OTHER_WEEK_KEY]: 'gengar' },
      monthThemes: { [MONTH_KEY]: 'ooo' },
    });
    const action = planPaletteClick('week', WEEK_DATE, 'period', 'wednesday');
    expect(action).toEqual({
      kind: 'week',
      key: WEEK_KEY,
      theme: 'wednesday',
    });

    const next = setWeekThemeInPrefs(base, targetKey(action), 'wednesday');
    expect(next.weekThemes).toEqual({
      [WEEK_KEY]: 'wednesday',
      [OTHER_WEEK_KEY]: 'gengar',
    });
    // Month assignment and default untouched.
    expect(next.monthThemes).toEqual({ [MONTH_KEY]: 'ooo' });
    expect(next.globalTheme).toBe('dark');
  });

  it('day view assigns the week containing the shown date', () => {
    const action = planPaletteClick('day', WEEK_DATE, 'period', 'ooo');
    expect(action).toEqual({ kind: 'week', key: WEEK_KEY, theme: 'ooo' });
    expect(targetKey(action)).toBe(getWeekKey(WEEK_DATE));
  });
});

describe('"This month" click in month view (test 3)', () => {
  it('changes only the viewed month assignment and no other month', () => {
    const base = makePrefs({
      globalTheme: 'dark',
      monthThemes: { '2026-10': 'gengar' },
      weekThemes: { [WEEK_KEY]: 'ooo' },
    });
    const action = planPaletteClick('month', WEEK_DATE, 'period', 'wednesday');
    expect(action).toEqual({
      kind: 'month',
      key: MONTH_KEY,
      theme: 'wednesday',
    });

    const next = setMonthThemeInPrefs(base, targetKey(action), 'wednesday');
    expect(next.monthThemes).toEqual({
      '2026-10': 'gengar',
      [MONTH_KEY]: 'wednesday',
    });
    // Week assignment and default untouched.
    expect(next.weekThemes).toEqual({ [WEEK_KEY]: 'ooo' });
    expect(next.globalTheme).toBe('dark');
  });
});

describe('"Default" click (test 4)', () => {
  it('changes only the default palette', () => {
    const base = makePrefs({
      globalTheme: 'light',
      monthThemes: { [MONTH_KEY]: 'ooo' },
      weekThemes: { [WEEK_KEY]: 'wednesday' },
    });
    const action = planPaletteClick('week', WEEK_DATE, 'default', 'gengar');
    expect(action).toEqual({ kind: 'default', theme: 'gengar' });

    const next = setGlobalThemeInPrefs(base, 'gengar');
    expect(next.globalTheme).toBe('gengar');
    expect(next.weekThemes).toEqual(base.weekThemes);
    expect(next.monthThemes).toEqual(base.monthThemes);
  });
});

describe('"Remove this week\'s theme" (test 5)', () => {
  it('deletes only the viewed week assignment and falls back correctly', () => {
    const prefs = makePrefs({
      globalTheme: 'dark',
      monthThemes: { [MONTH_KEY]: 'ooo' },
      weekThemes: { [WEEK_KEY]: 'wednesday', [OTHER_WEEK_KEY]: 'gengar' },
    });
    const target = planRemovePeriodTheme('week', WEEK_DATE, prefs);
    expect(target).toEqual({ kind: 'week', key: WEEK_KEY });

    const next = setWeekThemeInPrefs(prefs, target!.key, null);
    expect(next.weekThemes).toEqual({ [OTHER_WEEK_KEY]: 'gengar' });
    expect(next.monthThemes).toEqual({ [MONTH_KEY]: 'ooo' });
    expect(next.globalTheme).toBe('dark');

    // Falls back to the month assignment (then to the default).
    expect(resolveShellTheme('week', WEEK_DATE, next).theme).toBe('ooo');
    const noMonth = setMonthThemeInPrefs(next, MONTH_KEY, null);
    expect(resolveShellTheme('week', WEEK_DATE, noMonth).theme).toBe('dark');
  });

  it('removes only the viewed month assignment in month view', () => {
    const prefs = makePrefs({
      globalTheme: 'dark',
      monthThemes: { [MONTH_KEY]: 'ooo', '2026-10': 'gengar' },
    });
    const target = planRemovePeriodTheme('month', WEEK_DATE, prefs);
    expect(target).toEqual({ kind: 'month', key: MONTH_KEY });

    const next = setMonthThemeInPrefs(prefs, target!.key, null);
    expect(next.monthThemes).toEqual({ '2026-10': 'gengar' });
    expect(resolveShellTheme('month', WEEK_DATE, next).theme).toBe('dark');
  });

  it('the remove button is offered only for an own assignment', () => {
    const inheritedOnly = makePrefs({
      globalTheme: 'dark',
      monthThemes: { [MONTH_KEY]: 'ooo' },
    });
    // The viewed week has NO own assignment (it inherits the month's).
    expect(planRemovePeriodTheme('week', WEEK_DATE, inheritedOnly)).toBeNull();
    expect(hasPeriodAssignment('week', WEEK_DATE, inheritedOnly)).toBe(false);

    const own = setWeekThemeInPrefs(inheritedOnly, WEEK_KEY, 'wednesday');
    expect(hasPeriodAssignment('week', WEEK_DATE, own)).toBe(true);

    // Month view: own month assignment vs none.
    expect(hasPeriodAssignment('month', WEEK_DATE, inheritedOnly)).toBe(true);
    expect(hasPeriodAssignment('month', WEEK_DATE, makePrefs())).toBe(false);
  });
});

describe('highlighted palette equals the effective theme (test 6)', () => {
  it('tracks the displayed theme after every palette-box action', () => {
    // The palette box highlights `activeTheme`, which is exactly what the
    // shell resolver returns for the viewed context.
    let prefs = makePrefs({
      globalTheme: 'light',
      monthThemes: { [MONTH_KEY]: 'ooo' },
    });

    // "This week" click → the clicked palette becomes the displayed one.
    const weekAction = planPaletteClick('week', WEEK_DATE, 'period', 'wednesday');
    prefs = setWeekThemeInPrefs(prefs, targetKey(weekAction), 'wednesday');
    expect(resolveShellTheme('week', WEEK_DATE, prefs).theme).toBe('wednesday');

    // "Default" click while the week schedule applies → the display (and
    // therefore the highlight) still equals the week's assignment.
    const defAction = planPaletteClick('week', WEEK_DATE, 'default', 'gengar');
    prefs = setGlobalThemeInPrefs(prefs, defAction.theme);
    expect(resolveShellTheme('week', WEEK_DATE, prefs).theme).toBe('wednesday');
    expect(prefs.globalTheme).toBe('gengar');

    // Remove the week's theme → display falls back to the month assignment.
    const target = planRemovePeriodTheme('week', WEEK_DATE, prefs)!;
    prefs = setWeekThemeInPrefs(prefs, target.key, null);
    expect(resolveShellTheme('week', WEEK_DATE, prefs).theme).toBe('ooo');
  });
});

describe('initial palette scope (test 7)', () => {
  it('uses the stored choice when it validates', () => {
    expect(resolveInitialPaletteScope('period', false)).toBe('period');
    expect(resolveInitialPaletteScope('default', true)).toBe('default');
    expect(resolveInitialPaletteScope('period', true)).toBe('period');
    expect(resolveInitialPaletteScope('default', false)).toBe('default');
  });

  it('falls back to assignments-exist when nothing is stored', () => {
    expect(resolveInitialPaletteScope(null, true)).toBe('period');
    expect(resolveInitialPaletteScope(undefined, true)).toBe('period');
    expect(resolveInitialPaletteScope(null, false)).toBe('default');
    expect(resolveInitialPaletteScope(undefined, false)).toBe('default');
  });

  it('ignores unknown stored values', () => {
    expect(resolveInitialPaletteScope('garbage', true)).toBe('period');
    expect(resolveInitialPaletteScope('garbage', false)).toBe('default');
    expect(resolveInitialPaletteScope(42, true)).toBe('period');
    expect(resolveInitialPaletteScope(42, false)).toBe('default');
    expect(resolveInitialPaletteScope({ scope: 'period' }, false)).toBe('default');
    expect(resolveInitialPaletteScope('', false)).toBe('default');
  });
});
