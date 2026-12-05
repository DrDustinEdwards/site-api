---
"@dustinedwards/site-api": minor
---

Carrel holds scheduled posts (Dustin, 2026-12-05), so a site need hold none. `api.runMaintenance()` is the site cron's upkeep without schedules (prune the store, empty the trash, retry failed hooks); `content.schedule` is optional, and a schedule sent to a site without it is refused; `utc` is exported from the package root, and a summary's `publishAt` is optional (a site that holds no schedules leaves it out). The posts kit takes the host's schedules as `ContentSource.schedules` (`ScheduleStore`, `HeldSchedule`): reschedule, cancel, unpublish, trash and delete act on what the host holds. A host that passes no `schedules` gets the site's own, through its schedule routes, as before. The site-side schedule path (`runSchedules`, `./schedules`, the schedule routes, the `scheduled` status) is removed in the next release, once no site uses it.
