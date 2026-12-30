# Load tests

Run them with `npm run db:up`, then `npm run test:load`. They take about 2 minutes and need Docker.
They use their own port (4200), database (`eventsphere_load`) and Redis database (2). The load database is deleted and rebuilt on every run.
`npm run test:load -- mine map,sale 1` runs two scenarios once and saves `results/mine.json`.

| Scenario | What it does |
|---|---|
| `map` | 50 connections ask for a 1,000-seat map as fast as they can |
| `line` | 50 connections ask for a place in the waiting room |
| `book` | 5,000 buyers each hold a different seat |
| `fight` | 5,000 buyers want the same 10 seats |
| `sale` | 600 seat maps and 100 bookings arrive every second, however slow the API is |

After each scenario the database is checked: no seat may be held twice, and holds must match the successful replies.

## What was slow

Measured on 31 December 2026. Middle value of three runs.

The seat map was the slowest: 712 requests per second, with the API's one thread 97% busy. Its main query took 0.3 ms, so the database was not the problem. A CPU profile showed about 63% of the API's working time went on decoding rows from Postgres and 27% on building the JSON reply. The same work was repeated for every viewer.

**The change:** build the map once, share the finished bytes for up to half a second, and compress them once. Holding a seat still checks Postgres every time.

| Scenario | Before, per second | After, per second | Before, 95% within | After, 95% within |
|---|---|---|---|---|
| `map` | 712 | 25,492 | 77.4 ms | 3.3 ms |
| `line` | 6,876 | 6,922 | 9.8 ms | 9.7 ms |
| `book` | 1,044 | 1,172 | 58.7 ms | 50.7 ms |
| `fight` | 4,594 | 4,820 | 15.8 ms | 15.6 ms |

Only `map` was changed. The small differences in the others are normal variation.

**Bookings during a sale got faster too**, because seat maps no longer keep the API busy. Old and new code were run in turn, twice each: 95% of bookings finished within 40 to 43 ms before and 9 to 10 ms after. An earlier three-run baseline of the old code gave 176 ms, so the old code also varied more.

A 1,000-seat map is 134 KB, or 7 KB compressed. k6 did not ask for compression, so the gain above does not include it.

## What these numbers do not say

- k6, the API, Postgres and Redis shared one laptop (Apple M2, 8 GB) that was also running other programs. Compare before with after, and do not read them as production capacity.
- There is no internet delay, and Neon will be slower to reach than a local database.
- Limits per person and per IP were raised, because one machine played every buyer.
- 25,492 is for one event whose map is already shared. Many events at once would share less.
