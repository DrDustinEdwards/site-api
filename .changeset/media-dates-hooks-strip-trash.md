---
"@dustinedwards/site-api": patch
---

Five media and hook fixes. A date embedded in a picture is kept only when the contract accepts it: before, an impossible one (month 13, February 30) was stored, and the upload and every media list holding the file answered 500. A hook retry row put again keeps its newer event: before, a change whose tombstone failed lost its mark that the hooks were queued, so the cron ran them a second time. A cut-off JPEG or PNG that cannot be cleaned is named in the log as `media_strip_unreadable`: before, it was stored with its private fields and nothing said so. A delete whose R2 call fails tries once more and then logs `media-bytes-left` as an error: before, the row was gone and the file stayed served with nothing left to delete it. Emptying the trash leaves a file that was restored while it ran. No route or schema changed, so the schema hash is the same.
