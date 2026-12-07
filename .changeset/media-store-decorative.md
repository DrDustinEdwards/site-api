---
"@dustinedwards/site-api": minor
---

`d1MediaStore` now keeps the decorative flag and the rights fields (`copyright`, `licenseUrl`, `acquireLicenseUrl`). Before, the store dropped them on every write, so a site on the standard tables lost a "decorative" choice. `MEDIA_LIBRARY_RIGHTS_SQL` adds the four columns to `media`. A site opts in with `d1MediaStore(db, { keeps: { decorative: true, rights: true } })` after running it; without `keeps` nothing changes, and `MEDIA_LIBRARY_SQL` and the Drizzle `media` mirror stay as they were. `mediaWithRights` is the Drizzle mirror of the table after that SQL.
