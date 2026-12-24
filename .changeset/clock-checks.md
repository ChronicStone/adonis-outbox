---
'adonis-outbox': patch
---

`outboxWorker.with()` no longer checks again the clocks it shares, and each time zone keeps one date formatter. With 30 daily clocks, a call goes from 3 ms to 0.01 ms.

The memory adapter no longer copies every live task to write one, nor the whole table to read it. With a few thousand tasks in it, `record` goes from 0.69 ms to 0.04 ms, and claiming a task is a third faster.
