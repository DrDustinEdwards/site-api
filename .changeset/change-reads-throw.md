---
"@dustinedwards/site-api": patch
---

A content write's page read now throws when the store cannot be read, instead of answering "no page". Before, a read error before a delete skipped its 410 tombstone, and a read error while the cron recovered a delete made a still-published page look gone and dropped its retry. Now a failed read before a write refuses the write; one after it leaves the change row for the cron's backoff.
