---
'adonis-outbox': patch
---

`outboxWorker.with()` no longer checks again the clocks it shares, and each time zone keeps one date formatter. With 30 daily clocks, a call goes from 3 ms to 0.01 ms.
