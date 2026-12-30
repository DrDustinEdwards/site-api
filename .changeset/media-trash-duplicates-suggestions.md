---
"@dustinedwards/site-api": patch
---

Three media fixes. The admin kit's empty-trash deletes only the files it listed and the person confirmed (up to 200): before, it kept sending rounds and could delete up to 2,000, including files never shown. An upload of a file whose earlier copy was since replaced with another picture is stored as a new file: before, it was answered as a duplicate of the replaced file and nothing was stored. On a site with a store, `POST /media/suggestions` takes a picture up to the media limit: before, it stopped at 4 MB. No route or schema changed, so the schema hash is the same.
