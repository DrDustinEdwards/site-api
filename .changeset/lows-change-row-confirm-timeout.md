---
"@dustinedwards/site-api": patch
---

Four small fixes. The cron drops a kept change row whose event cannot be read, as it does a hook's: before, it threw and no row behind it was retried. The posts kit asks again when the confirm count for a trash is not the one it asked for: before, any count sent the trash through. When the site fails or does not answer in time, the kit says the item may or may not have changed and to reload: before, it said the item was left as it was, though the write may have landed. A changeset with more than one paragraph keeps its blank lines in CHANGELOG.md. No route or schema changed, so the schema hash is the same.
