---
'adonis-outbox': minor
---

A standing task can run once a month: `clock: { monthlyOn: 1, at: '08:00', timeZone: 'Europe/Paris' }`. It keeps its local hour across daylight saving, and a month too short for the day runs on its last one.
