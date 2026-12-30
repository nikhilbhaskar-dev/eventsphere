# EventSphere

**Every seat sold once.** An event ticket booking platform that stays correct when many people want the same seats.

![1,000 simulated buyers competing for 100 seats, halfway through](docs/images/rush-live.png)

*The built-in rush simulator: 1,000 simulated buyers, 100 seats, the real booking code. At the end it checks the database for double sales.*

> **Status:** complete and tested locally. Going live on free hosting next ([RENDER.md](RENDER.md)), so there is no live link yet. Payments are pretend or use Razorpay's test mode, never real money.

## What it does

- **Buyers** pick exact seats on a live map, hold them for 8 minutes, pay, get QR tickets by email, and can cancel for a refund until 24 hours before.
- **Organizers** build a seat map with price tiers, turn on a waiting room for big sales, and follow sales on a dashboard.
- **Gate staff** scan tickets with a phone. Each ticket works once.

## The hard problems

| Problem | Solution |
|---|---|
| Two people buy the same seat | One PostgreSQL transaction locks the seats in a fixed order. A partial unique index refuses a second sale even if the code has a bug |
| A hold runs out | Every check compares its end with the database clock, so no cleanup job has to run on time |
| A payment is reported twice, late, or out of order | Each report is safe to repeat. If the seats are gone, the money is refunded automatically |
| A buyer clicks twice, or the connection drops | An idempotency key is saved in the same transaction as the booking, so a retry gets the first answer |
| The server crashes after a sale | The "send the ticket" message is saved in the same transaction as the sale (outbox pattern). A worker retries, and failures end in a dead-letter queue |
| Everyone arrives at once | A fair waiting room, kept by one atomic Redis script. If Redis stops, people already let in can still book |

PostgreSQL decides who gets a seat. Redis never does.

## Architecture

```mermaid
flowchart LR
  B[Browser] --> W["React app (Vercel)"]
  W -->|/api| A["API: Node, Express (EC2)"]
  A --> P[("PostgreSQL (Neon): the source of truth")]
  A --> R[("Redis (Upstash): waiting room, rate limits")]
  A <-->|orders, signed webhooks| Z[Razorpay test mode]
  A -->|outbox| Q[SQS] --> L["Worker (Lambda)"]
  Q -->|after 5 failed tries| D[Dead-letter queue]
  L --> P
  L --> S[("S3: ticket PDFs")]
  L --> E[Email]
  L -->|refunds| Z
```

This is the AWS design, written in Terraform and rehearsed on a laptop, but not deployed. **The free setup is smaller:** the API and worker run as one process on Render, and jobs wait in a PostgreSQL table instead of SQS. The booking and payment code is the same, and the browser tests run both ways.

Locally, Docker runs PostgreSQL, Redis, an SQS stand-in and a mail catcher, with the same application code.

### One booking, step by step

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant P as PostgreSQL
  participant R as Razorpay (test mode)
  participant W as Worker
  B->>A: Hold seats
  A->>P: Lock seats, check, create order
  A-->>B: Held for 8 minutes
  B->>A: Pay
  A->>R: Create order
  B->>R: Pay in Razorpay's window
  R-->>A: Signed webhook, or the browser's callback
  A->>P: Mark seats sold and save the ticket message, or record a refund
  A->>W: Message through SQS
  W->>B: Email with QR tickets
```

The schema, order states, API and tradeoffs are in [docs/DESIGN.md](docs/DESIGN.md).

## Run it

You need Docker and Node 24. No accounts and no keys.

```bash
cp .env.example .env
npm install
npm run db:up
npm run db:migrate
npm run db:seed
```

Then, in three terminals:

```bash
npm run dev:api
npm run dev:web
npm run dev:worker   # tickets, email and refunds
```

Open http://localhost:5173. Emails arrive at http://localhost:8025. Payments are pretend until you add Razorpay test keys.

### Demo logins

| Email | Password | Can do |
|---|---|---|
| `attendee@example.com` | `local-demo-password` | Buy, cancel, download tickets |
| `organizer@example.com` | `local-demo-password` | Create events, see the dashboard, check tickets |

They work on your own copy only. No login is needed for the simulator at http://localhost:5173/rush.

**A two-minute tour:** run the simulator, sign in as the attendee, buy a seat at *Monsoon Strings* and open the ticket email. Then sign in as the organizer in a private window and open the event under **Your events** to see the sale. Cancel the order as the attendee, and the dashboard shows the refund.

## Measured results

Measured on 31 December 2026.

**Correctness.** In the simulator run pictured here, 1,000 buyers made 7,676 tries for 100 seats. All 100 were sold once, in 83 orders. The 7 people who paid after giving up were refunded, and the money kept matched the orders exactly.

![The finished run: no seat was sold twice](docs/images/rush-done.png)

The tests race too, on a real PostgreSQL: 50 buyers for one seat give one winner, 10 reports of one payment confirm one order, and 20 scans of one ticket let one person in. To prove the tests can fail, I removed protections one at a time and checked that a test noticed.

**Speed.** The live seat map was the slowest part. The database query took 0.3 ms, but a CPU profile showed the API decoding the same rows and building the same JSON again for every viewer. Now it builds the map once and shares it for up to half a second.

| | Before | After |
|---|---|---|
| Seat maps per second (1,000 seats) | 712 | 25,492 |
| 95% of seat maps within | 77.4 ms | 3.3 ms |
| 95% of bookings within, during a busy sale | 40 to 43 ms | 9 to 10 ms |

These numbers compare before with after **on one laptop** (Apple M2, 8 GB), with the load tester on the same machine. They are not production capacity. [Method and raw results](load-tests/README.md).

## Test it

```bash
npm run lint
npm test
npx playwright install --only-shell chromium   # first time only
npm run test:e2e
npm run test:load   # about 2 minutes
```

## Known limits

- **Not proven on real services yet.** Razorpay, Render, AWS and Vercel are tested only with local stand-ins. [RENDER.md](RENDER.md) is the free setup and its limits. [DEPLOYMENT.md](DEPLOYMENT.md) is the AWS one, with cost and undo steps.
- **One API server.** If it stops, the site stops. Holds, sales and tickets are safe in PostgreSQL.
- **One very popular event is the bottleneck.** Every booking for it takes turns on the same rows. That keeps it correct, and limits its speed.
- **The seat map can be about 3 seconds old.** Holding a seat always checks the truth.
- **The waiting room is per account.** One person with several accounts gets several places, and email addresses are not verified. If Redis loses its data, people rejoin but the original order is lost.
- **Whole orders only.** You cannot cancel one seat out of three.
- **The gate needs a working camera.** It also accepts a typed code, but tickets show only the QR picture, so nobody can read the code to type it.
- **PDF tickets support Latin letters only.** A Hindi title is readable on the website, not in the PDF.
- **Left out on purpose:** real payments, resale, a mobile app, several currencies.

## Stack

React, Vite, Tailwind, Node, Express, PostgreSQL, Redis, SQS, Razorpay (test mode), Docker, Render, Terraform (AWS), GitHub Actions, Vitest, Playwright, k6.

| Folder | What is inside |
|---|---|
| `apps/web` | The website |
| `apps/api` | The API, with one module each for booking, payments, tickets and so on |
| `apps/worker` | Tickets, email and refunds. Runs on its own, on Lambda, or inside the API's process |
| `packages/shared` | Validation rules and order states used by both sides |
| `infra`, `load-tests`, `e2e` | Terraform, k6 tests, browser tests |
