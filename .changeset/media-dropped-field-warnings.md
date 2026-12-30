---
"@dustinedwards/site-api": patch
---

A media write that sends a field the site's table has no column for now says so. Upload, import, alt, and credit answers take an optional `warnings`, which names the `decorative`, `copyright`, `licenseUrl`, or `acquireLicenseUrl` values that were not saved; the rest of the write is saved as before. A site needs no migration. The schema hash moves.
