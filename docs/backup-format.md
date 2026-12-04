# OmniCal backup format (version 1)

OmniCal's **Download my data** action creates a client-only JSON backup named
`omnical-backup-YYYY-MM-DD.json`, where the date is the device's local date.
The file is pretty-printed with two-space indentation.

This is an **export-only** format. The app does not currently import or restore
backups. `parseBackup(json)` is a pure validator intended for a future import
path; it is not wired to the UI.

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

- `{ ok: true, data, skipped }` on success, where `skipped` is the number of
  malformed entries encountered while parsing.
- `{ ok: false, error }` for invalid JSON, a different app/format, an unknown
  version, or an invalid header.

Version `1` is the current and only accepted version. A future incompatible
shape should increment `version` and extend the parser rather than silently
reinterpreting old files.
