---
"@dustinedwards/site-api": patch
---

Media uploads refuse three more kinds of SVG: one whose event handler name is spelled with a character reference, one whose animation sets a handler or a link, and one that loads from outside the file (`use`, `image` or `feImage` pointing anywhere but `#id` or, for a picture, raster `data:`; a `url()` that is not `#id`; `@import`). An ordinary drawing, with its own gradients, clips, `use` by id, embedded raster pictures and animated shapes, uploads as before. No route or schema changed, so the schema hash is the same.
