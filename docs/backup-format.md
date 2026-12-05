# OmniCal backup format (version 1)

OmniCal's **Download my data** action creates a client-only JSON backup named
`omnical-backup-YYYY-MM-DD.json`, where the date is the device's local date.
The file is pretty-printed with two-space indentation.

The same version 1 file can be restored with **Import data** beside
**Download my data**. Import runs entirely in the browser and does not change
the export format.

## Top-level shape

```jsonc
{
  "app": "OmniCal",
  "format": "omnical-backup",
  "version": 1,
  "exportedAt": "2026-12-03T08:30:00.000Z", // ISO timestamp
  "counts": { "events": 42, "tasks": 5, "settings": 3 },
  "skipped": 0,
  "imagesIncluded": false,
  "events": [ /* CalendarEvent objects */ ],
  "settings": { /* user settings only */ }
}
```

- `counts.events` counts non-task items; `counts.tasks` counts items with
  `isTask: true`. Both live in the single `events` array because OmniCal stores
  events and tasks in the same local object store.
- `counts.settings` is the number of top-level settings groups present.
- `skipped` is the number of malformed local records that could not be mapped.
  Soft-deleted records are excluded and are **not** counted as skipped.
- `imagesIncluded` is always `false` in version 1.

## Events and tasks

Each entry is the app's own `CalendarEvent` shape, copied through an explicit
allowlist. Recurring series appear **once**; occurrences are never expanded.
Preserved fields include:

- Identity/time: `id`, `title`, `start`, `end`, `allDay`, `category`,
  `location`, `description`, `createdAt`, `updatedAt`.
- Recurrence: `recurrence`, `recurrenceUntil`, `customRecurrence`
  (`interval`, `unit`, `daysOfWeek`, `daySchedule`, `endType`, `endDate`,
  `occurrences`) and `exceptionDates`.
- Per-day overrides inside `daySchedule`: `weekday`, optional `start`, `end`,
  `description`, and `location`.
- Task state: `isTask`, `completed`.
- Local-only sync state: `syncHold` (`"pending"` or `"device-only"`). These
  items may exist only on this device, so they are intentionally included.
- Image metadata only: `imageName`, `imagePath`, and an external `imageUrl`
  when it is a plain `https://` URL. Image files, base64 data, and signed
  Supabase Storage URLs are never included.

The following are deliberately **excluded**: `holdOwnerId`, user id/email,
auth sessions and tokens, push subscription fields (`endpoint`, `p256dh`,
`auth`), sync retry queues, service-worker data, signed URLs, and any key or
secret.

## Settings

Only user-owned settings groups that exist locally are included:

- `themePrefs`: selected global palette plus Studio `weekThemes` and
  `monthThemes` assignments.
- `customCategories`: custom tag id, label, color, and scope.
- `visibleCategories` / `visibleScopes`: calendar filter choices.
- `paletteScope`: the last Theme Palettes scope choice.
- `notificationSettings`: `soundEnabled` and `desktopEnabled`. Browser
  permission state is device-specific and is not exported.

## Validation and versioning

`parseBackup(json)` checks the `app`, `format`, `version`, timestamp, counts,
`skipped`, `imagesIncluded`, and item shapes. It returns:

- `{ ok: true, data, skipped, importData }` on success. `importData` is the
  strict, import-ready view described below.
- `{ ok: false, error, code }` for an oversized file, invalid JSON, a different
  app/format, an unknown/newer version, too many items, or an invalid header.

Version `1` is the current and only accepted version. A future incompatible
shape should increment `version` and extend the parser rather than silently
reinterpreting old files.

## Import rules

**Import data** uses a hidden `.json`/`application/json` file picker and works
while signed out or offline. It is intentionally a merge, never a wipe:

- Files larger than **20 MB**, invalid JSON, a different app or `format`, an
  unsupported `version`, and files with more than **5,000 items** are rejected
  before any write. A version greater than 1 reports
  `This backup was made by a newer version of OmniCal`.
- The file is parsed with `JSON.parse` only (never `eval`). Every imported
  event is rebuilt from an explicit field allowlist. Unknown keys, including
  `__proto__`, are ignored and unknown settings are counted.
- Ids must be non-empty strings of at most 100 characters. Dates, recurrence
  fields, exception dates, and text lengths are validated with the app's
  validators. Malformed items and invalid dates are skipped with a reason.
  If an id occurs more than once, the first valid occurrence wins.
- `syncHold`, `holdOwnerId`, retry/runtime state, `imagePath`, and `imageName`
  are never imported. An external image URL is kept only when it is a valid
  `https://` URL. Image files are not restored.
- The preview is read-only. It shows the file name, `Backup from <exportedAt>`,
  and counts for new items, existing items, restorable soft-deleted items, and
  items that cannot be imported. It also reports device-only items, unknown
  settings, and when images are not restored. Nothing is written until
  **Import** is pressed.

### Conflicts and restore behavior

The default **Keep my current version of items that already exist
(recommended)** mode only adds new items. The alternative **Replace existing
items with the backup versions** mode overwrites matching ids. In both modes:

- An item that is soft-deleted locally, or is a server tombstone for the
  signed-in account, is restored with `deleted_at` cleared.
- Items absent from the backup are never deleted or overwritten.
- Repeating the same import in Skip mode is idempotent.

Imported items go through the same creation/save and sync pipeline as normal
app items. New items created while offline by a signed-in user receive the
normal local-only hold; signed-out imports remain local-only; online signed-in
imports upsert in batches of 100 through the existing retry queue and
`user_id,id` conflict key. Restores explicitly upsert `deleted_at: null`.
If the transport fails, the existing “not synced”/retry behavior applies.
Pulls continue to accept an active server row (`deleted_at = null`) whether it
was newly created or is a restore of a former tombstone.

### Theme settings

When the backup contains theme settings, **Also import theme settings** is
on by default. Import merges Studio `monthThemes` and `weekThemes` by key:

- **Skip** adds keys missing locally and keeps local values on conflicts.
- **Replace** overwrites matching keys and applies the backup's default
  (`globalTheme`) palette.

Neither mode deletes local theme assignments or replaces the whole theme
object. Other settings groups in the file (custom categories, filters,
notification preferences, and so on) are left unchanged on this device.
Settings keys not recognized by version 1 are ignored and counted.

### Parse result used by the UI

`parseBackup(json)` returns `{ ok: true, data, skipped, importData }` on success.
`skipped` is the import-facing count (malformed/invalid entries plus duplicate
ids); `data.skipped` preserves the count stored in the file header. `data`
remains the export-compatible view; `importData` is the strict
import-ready view containing allowlisted events, per-item `issues` (index, id
and reason), duplicate count, device-only count, storage-image presence, and
the unknown-settings count. Failures return
`{ ok: false, error, code }`, where `code` distinguishes an oversized file,
invalid JSON, wrong app/format, newer or unsupported versions, oversized item
lists, and invalid headers.
