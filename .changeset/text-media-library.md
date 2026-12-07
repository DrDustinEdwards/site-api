---
"@dustinedwards/site-api": minor
---

New `textMediaLibrary(env, { table, url, prefix, usage, suggest })`: `mediaLibrary` for a site whose pages are rows of one table with `published` and `draft` text (indgamers.com's `entries`, julieedwards.info's `sections`), over the standard `media` tables, with the network's picture limits, shrink and dated keys. A file is in use while a row's published text or draft names its address; `textMediaInUse(table)` is that check as the `inUse` SQL.
