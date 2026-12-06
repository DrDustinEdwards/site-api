---
"@dustinedwards/site-api": minor
---

`d1MediaStore` now keeps the decorative flag and the rights fields (`copyright`, `licenseUrl`, `acquireLicenseUrl`). Before, the store dropped them on every write, so a site on the standard tables lost a "decorative" choice. `MEDIA_LIBRARY_SQL` creates the four columns for a new site, and `MEDIA_LIBRARY_RIGHTS_SQL` adds them to an older table. A site opts in with `d1MediaStore(db, { keeps: { decorative: true, rights: true } })` after running it; without `keeps` nothing changes. The Drizzle `media` mirror gains the same four columns.
