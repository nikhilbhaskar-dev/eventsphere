# EventSphere design (milestone 1)

*Every seat sold once.* Approved 31 December 2026. All 9 milestones are built, but nothing is deployed yet. This describes the AWS setup, with steps and cost in [DEPLOYMENT.md](../DEPLOYMENT.md). Free hosting runs the API and worker as one process, with a `jobs` table in place of SQS: [RENDER.md](../RENDER.md). Measurements are in [load-tests](../load-tests/README.md).

## 1. The main idea

Every booking decision happens inside one PostgreSQL transaction that locks the seat rows. Redis, the queue, webhooks and browsers can be slow, duplicated or down, and the worst result is a delay or a refund. It is never a double booking.

There are three layers of protection:

1. **Row locks** make competing buyers take turns on a seat.
2. **State checks after the lock** decide who gets it.
3. **A unique index** rejects a second sale even if the code in layers 1 and 2 has a bug.

## 2. Early decisions

| Topic | Decision |
|---|---|
| Git | EventSphere gets its own repo at milestone 2 |
| Attendee cancellation | Whole order, full refund, until 24 hours before the event, and only if no ticket is checked in |
| Organizer cancellation | Everyone is refunded in full |
| Domain | None. The browser reaches the API through Vercel |

## 3. Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| V[Vercel: React app]
  V -->|/api forwarded over HTTPS| A[API on EC2]
  A --> P[(Neon Postgres: source of truth)]
  A --> R[(Redis: queue, limits, cache)]
  A <-->|create order, check payment| Z[Razorpay test mode]
  Z -->|signed webhook| A
  P -->|outbox rows| O[Outbox relay on EC2]
  O --> Q[SQS] --> L[Worker on Lambda]
  Q -->|after 5 failed tries| D[Dead-letter queue]
  L --> P
  L --> S[(S3: ticket PDFs)]
  L --> E[Email]
  L -->|refunds| Z
```

| Part | Job | Local version |
|---|---|---|
| `apps/web` | Pages. Never decides price or seat state | Vite |
| `apps/api` | Auth, booking, payments, waiting room | Node |
| `apps/worker` | Tickets, email, refunds, cleanup. Also relays the outbox after its own work | Same handlers in a Node loop |
| `packages/shared` | Zod schemas, constants, state transition table | Same |
| Postgres, Redis, SQS | Data, waiting room, queue | Compose: Postgres, Redis, ElasticMQ (speaks the SQS protocol) |
| Email, S3 | Delivery, files | Mailpit, a local folder |

It is one API with modules (`auth`, `events`, `booking`, `payments`, `tickets`, `queue`, `demo`), not microservices. Routes validate input and call a service. Services own transactions. SQL is written by hand with `pg`, because the locking must be visible.

## 4. Database schema

IDs are UUIDs, except `seats` and `outbox`, which use increasing numbers. Times are `timestamptz`. Money is integer paise.

### People and events

| Table | Main columns | Rules |
|---|---|---|
| `users` | email, password_hash, name, role, is_simulated | Unique lowercase email. Role is `attendee` or `organizer` |
| `sessions` | token_hash, user_id, expires_at | Only the hash of the cookie token is stored |
| `events` | organizer_id, title, venue, starts_at, sale_starts_at, status, max_seats_per_user, waiting_room_enabled, is_demo | `draft`, `published` or `cancelled`. Sale starts before the event |
| `event_staff` | event_id, user_id | One row per pair |
| `price_tiers` | event_id, name, price_paise | At least 100 paise |
| `seats` | event_id, tier_id, section, row_label, seat_number, x, y, **state, order_id, hold_expires_at** | Unique position per event. The tier must belong to the same event |

Gate staff is a permission **per event**, not a global role. Someone can check tickets at one event and be an ordinary attendee at another.

A check constraint on `seats` allows only these combinations:

| state | order_id | hold_expires_at |
|---|---|---|
| available | empty | empty |
| held | set | set |
| sold | set | empty |

### Orders and money

| Table | Main columns | Rules |
|---|---|---|
| `orders` | user_id, event_id, status, total_paise, hold_expires_at, payment_provider, provider_order_id, closed_reason | Unique provider_order_id |
| `order_seats` | order_id, seat_id, price_paise, sold_at, released_at | One row per order and seat. Price is copied at hold time |
| `payments` | order_id, provider_payment_id, amount_paise, currency, applied | Unique provider_payment_id. One applied payment per order |
| `refunds` | payment_id, amount_paise, status, try_number, provider_refund_id, reason | Unique payment_id, since all refunds are full |
| `webhook_events` | provider_event_id, type, payload, processed_at | Unique provider_event_id |
| `idempotency_keys` | user_id, key, request_hash, response | Unique (user_id, key) |

**The "sold once" constraint:** a partial unique index on `order_seats(seat_id)`, covering only rows where `sold_at` is set and `released_at` is empty. A seat can appear in many past orders but in only one active sale.

It is on a different table from the seat state on purpose. A bug could overwrite a `seats` row, but recording a second active sale would still fail and roll back.

### Delivery

| Table | Main columns | Rules |
|---|---|---|
| `tickets` | order_id, seat_id, event_id, status, checked_in_at, checked_in_by | Unique (order_id, seat_id). One `valid` ticket per seat, others are `void` |
| `outbox` | topic, payload, delay_seconds, created_at, published_at | Written in the same transaction as the change it announces |
| `jobs` | id (the outbox row), body, attempts, available_at | Free hosting only: the queue. Taking a job hides it, and it comes back if it was not finished |
| `email_log` | dedupe_key, claimed_at, sent_at | Unique dedupe_key |
| `demo_runs` | event_id, status, counters, result, updated_at | Only one row may be `running` |

## 5. Order state machine

An order is created the moment seats are held, so a hold and an order are one thing to track.

```mermaid
stateDiagram-v2
  [*] --> held: seats held
  held --> payment_pending: checkout
  held --> expired: 8 minutes pass
  held --> released: user or organizer cancels
  payment_pending --> confirmed: payment verified
  payment_pending --> expired: 8 minutes pass
  payment_pending --> released: user or organizer cancels
  payment_pending --> refund_pending: paid, but seats gone
  expired --> confirmed: late payment, seats free
  expired --> refund_pending: late payment, seats gone
  released --> refund_pending: late payment
  confirmed --> refund_pending: cancelled
  refund_pending --> refunded: provider confirms
  refund_pending --> refund_failed: provider rejects
  refund_failed --> refund_pending: manual retry
  refunded --> [*]
```

- Any transition not drawn is rejected with `409 INVALID_TRANSITION`.
- One table in `packages/shared` lists the allowed moves. The update also includes the expected old status, so a stale request changes nothing.
- A payment for a `released` order is always refunded, because the buyer or organizer already ended it.
- A second payment on a confirmed order is refunded by itself. The order stays confirmed.

## 6. How the critical operations work

### Lock order

Every transaction takes the locks it needs in this order, which prevents deadlocks:

**event (shared) → user-and-event lock → order → seats by ascending ID → payment, refund and tickets**

- The shared event lock lets many buyers proceed together, but makes an organizer's cancellation wait its turn.
- The user-and-event lock is a transaction-level advisory lock. It stops two parallel requests from both passing the seat limit.
- PostgreSQL warns that `ORDER BY` with `FOR UPDATE` can return rows out of order if the sorted column changes. We sort by seat ID, which never changes. We also retry if Postgres reports a deadlock, and milestone 3 tests this with overlapping seats in opposite orders.

### Hold seats (all or nothing)

1. Quickly reject seats that are clearly taken, without locking.
2. Begin a transaction and record the idempotency key. A simultaneous duplicate waits here, then gets the first response.
3. Take the event and user locks. Check that the event is published, the sale is open and the seat limit is respected.
4. Lock the seats by ascending ID, with a short lock timeout.
5. A seat is free if it is `available`, or `held` with an expiry in the past. If any seat is not free, roll back everything.
6. Create the order, copy prices from the database, mark the seats held for 8 minutes, commit.

**Expiry needs no cleanup job.** Step 5 compares the expiry with the database clock at that moment. The seat map uses the same rule. A cleanup job only tidies old rows.

**Failed holds save no idempotency key**, because the whole transaction is undone. The same key can be tried again.

**Deadlock backup:** if Postgres still reports a deadlock, the transaction runs again, up to 3 times. A lock wait longer than 3 seconds returns `503 BUSY`.

### Pay

1. Checkout moves the order to `payment_pending` and creates a Razorpay order for the server's amount. It needs at least 60 seconds left on the hold. The Razorpay call happens outside any transaction, so a slow network never holds locks.
2. The browser opens Razorpay Checkout.
3. News of the payment can arrive three ways: the browser callback, a webhook, or a reconciliation job that asks Razorpay about unresolved orders.
4. All three call the same `applyPayment` function. Browser callbacks are only a hint: the server checks the signature, then fetches the payment from Razorpay and checks its order, amount and `captured` status.

### `applyPayment` (one transaction)

1. Take the locks in the standard order. If this payment was already applied, stop.
2. If the order was confirmed by another payment, refund this one.
3. If the order is `released`, the event is cancelled or started, the amount is wrong or the seat limit would break, refund.
4. For each seat, check it is still held by this order, free, or held by someone else whose hold has expired.
5. All pass: mark the seats sold, the order `confirmed`, and write `order.confirmed` to the outbox. Otherwise create a refund and write `refund.requested`.

If the amount or currency is wrong, the payment is refunded and the order is left as it was.

**Capture:** Razorpay captures automatically if the payment is authorised within 12 minutes, the shortest window it allows. It returns later payments itself. Only the status `captured` counts as money.

### Refunds

1. A refund is a row saved in the same transaction as its cause. It cannot be forgotten, even if the process stops right after.
2. The worker sends it with the key `refund ID + try number`. If the reply is lost, the next try uses the same key, so the provider returns the same refund.
3. The provider's final answer arrives by webhook. If it does not, the maintenance job asks.
4. A rejected refund stops at `refund_failed`. Razorpay advises against automatic retries, so a person runs `npm run refunds -w @eventsphere/api -- retry <id>`, which uses a new key.

### Webhooks

1. Verify the signature on the **raw** body, before JSON parsing.
2. Save the event by its unique `x-razorpay-event-id` and commit.
3. Process it and mark it processed. Return 200 once it is saved, because Razorpay expects a response within 5 seconds.
4. If processing fails, the worker retries the saved event.

Duplicates hit the unique ID. Out-of-order events are safe because we look at the current state, not the arrival order. An older event never moves an order backwards.

### Outbox and worker

- The relay reads unpublished rows, sends them to SQS and marks them published. A crash in between sends a duplicate, never a loss. `SKIP LOCKED` lets several relays run at once.
- The API relays right after a change. The worker relays after each batch, because its own work can create messages.
- Topics: `order.confirmed` (tickets and email), `refund.requested`, `payment.check` (10 minutes after checkout, asks Razorpay), `webhook.retry`.
- If a message arrives while another worker is sending that email, it goes back to the queue. Accepting it would lose the email if the other worker crashed.
- A maintenance job on a timer catches anything the messages missed, marks ended holds `expired` and deletes old rows.
- Handlers tolerate duplicates. Tickets have a unique key. Refunds send the same idempotency key each time.
- Email can very rarely be sent twice, if the worker crashes after sending but before recording it. No email system can fully remove this.
- After 5 failed tries a message goes to the dead-letter queue.

### Tickets and check-in

- The QR contains a version, the ticket ID and a server signature (HMAC-SHA256). It contains no personal data.
- Check-in verifies the signature and staff permission, then runs one update that succeeds only if the ticket is valid and not checked in. Of two simultaneous scans, exactly one wins.
- Cancellation voids tickets in the same transaction that releases the seats, and is rejected if any ticket is checked in. An organizer cancelling the event refunds everyone, including people already checked in.
- Check-in needs a connection. If the reply is lost, the next scan says "already used" with the time in seconds, so staff can tell.
- The PDF font only has Latin letters. A Hindi event title is unreadable in the PDF, but fine on the website and in the email.

### Waiting room

- Organizers turn it on per event, before publishing. The line opens 30 minutes before sales.
- Each account gets one place per event, first come first served, in a Redis sorted set. Places come from a counter, so two people never share one.
- Every few seconds a small atomic Redis script admits a batch, based on how many admitted users are active. Status requests trigger it, so no timer is needed.
- At most 100 people choose at once, entering in groups of up to 20 every 5 seconds. A pass lasts 5 minutes. Holding seats gives the turn to the next person early.
- Someone whose page has not asked for 3 minutes is skipped when their turn comes.
- Admitted users get a signed pass that expires. The API can check it without Redis.
- **If Redis dies:** passes already issued keep working, new admissions pause, and rate limits fall back to memory. Seats stay correct because Redis never decides them. If Redis loses its data, open pages rejoin by themselves, but the old order is lost.

### Rush simulator

- A run creates a fresh 100-seat demo event and 1,000 simulated buyers, who use the real hold and payment functions. The buyers are reused between runs, and the newest 10 runs are kept.
- The final check is a database query that compares seats, sales and money. It also fails if anyone was refunded who did not give up first, because that means they lost a seat they were holding.
- Protection: one run at a time (a unique index), 5 per hour per IP, 50 per day in total, fixed sizes, and its own 5 database connections.
- Its payments use a separate provider name, `simulated`, which is refused for any event that is not a demo. Demo orders create no emails, tickets or messages, and demo events are hidden from everyone.
- It proves correctness, not HTTP speed. k6 measures speed, see [load-tests](../load-tests/README.md).

## 7. API

All paths start with `/api/v1`. Errors look like `{ "error": { "code", "message", "details" } }`. **Key** means an `Idempotency-Key` header is required.

| Method and path | Who | Purpose |
|---|---|---|
| POST `/auth/signup`, `/auth/login`, `/auth/logout` | Anyone | Session cookie |
| GET `/auth/me` | Signed in | Current user |
| GET `/events`, `/events/:id` | Anyone | Published events |
| GET `/events/:id/seats` | Anyone | Seat map with live states, up to half a second old |
| POST `/events`, PATCH `/events/:id` | Organizer (owner) | Create, edit draft |
| PUT `/events/:id/seat-map` | Organizer (owner) | Tiers and seats, draft only |
| POST `/events/:id/publish`, `/events/:id/cancel` | Organizer (owner) | Change status |
| POST `/events/:id/staff`, DELETE `/events/:id/staff/:userId` | Organizer (owner) | Manage gate staff by email |
| GET `/events/mine`, `/events/:id/staff` | Organizer (owner) | Own events, staff list |
| GET `/events/:id/dashboard` | Organizer (owner) | Sales, revenue, check-ins |
| POST `/events/:id/queue` | Signed in | Join, or ask for the place or the pass. Asking again changes nothing |
| POST `/events/:id/holds` **Key** | Signed in | Hold seats, returns the order. Needs a `Queue-Pass` header if the event has a waiting room |
| GET `/orders`, `/orders/:id` | Order owner | Order history and status |
| POST `/orders/:id/release` | Order owner | Give up a hold |
| POST `/orders/:id/checkout` **Key** | Order owner | Start payment |
| POST `/orders/:id/verify-payment` | Order owner | Browser callback. The payment ID already makes it safe to repeat |
| POST `/orders/:id/cancel` **Key** | Order owner | Cancel and refund |
| GET `/orders/:id/tickets`, `/orders/:id/tickets.pdf` | Order owner | QR tickets, and the PDF |
| GET `/gate/events` | Gate staff, organizer | Events they can check tickets for |
| POST `/events/:id/check-ins` | Gate staff, organizer (owner) | Scan a ticket |
| POST `/webhooks/razorpay` | Razorpay signature | Payment events |
| POST `/demo/runs`, GET `/demo/runs/:id` | Anyone, limited | Rush simulator |
| GET `/health` | Anyone | Process is up. Does not touch the database |

Important errors: `409 SEATS_UNAVAILABLE` (lists which seats), `409 INVALID_TRANSITION`, `409 HOLD_EXPIRED`, `422 IDEMPOTENCY_KEY_REUSED` (same key, different request), `409 SEAT_LIMIT`, `409 ALREADY_CHECKED_IN`, `409 TICKET_VOID`, `409 WRONG_EVENT`, `400 NOT_A_TICKET`, `503 BUSY`, `403 SALE_NOT_OPEN`, `403 QUEUE_PASS_REQUIRED`, `429 RATE_LIMITED`.

Someone else's order returns 404, not 403, so IDs cannot be probed.

## 8. Security

- Passwords are hashed with scrypt, which is built into Node, so no dependency is needed.
- The session cookie is HttpOnly, Secure and SameSite=Lax. Requests that change data must also come from our own origin, except signed webhooks.
- Role and ownership are checked on the server for every request.
- Login is limited by IP and email. Booking is limited by user and IP.
- Card details never reach our server. Razorpay Checkout handles them.

## 9. Main tradeoffs

| Choice | Instead of | Why | What it costs |
|---|---|---|---|
| Postgres row locks | Redis locks | The lock and the data commit or fail together | Popular seats queue in the database |
| Waiting briefly for a lock | Failing at once | No false "seat taken" if the first buyer rolls back | Connections stay busy a little longer |
| Seat state stored on the seat, plus sale rows | One table only | Fast seat map and an independent safety check | Two places to update, always in one transaction |
| Database sessions | JWT | Logout works immediately | One extra query per request |
| Seat map polling every 2 seconds | Server-sent events | Simple, works through Vercel, easy to cache | Up to about 3 seconds stale. The hold still checks the truth |
| Finished seat map shared inside the API process for 500 ms | Redis, or no sharing | Decoding rows and building JSON was the measured cost, and Redis would still send the whole map each time | Each API process builds its own copy |
| Outbox | Sending to SQS directly | A crash cannot lose a confirmed order's ticket | Small delay, and duplicates to handle |
| Hand-written SQL | ORM | Locks and constraints are visible and explainable | More typing |
| First come first served queue | Random draw | Position is easy to show and explain | Rewards fast connections |

## 10. What the official docs changed

Checked on 31 December 2026, through search results rather than a full reading of each page. Exact limits get rechecked in the milestone that uses them.

| Finding | Effect on the design |
|---|---|
| Razorpay can send duplicate and out-of-order webhooks, retries for 24 hours, then disables a failing webhook ([best practices](https://razorpay.com/docs/webhooks/best-practices), [validation](https://razorpay.com/docs/webhooks/validate-test)) | Save first, answer fast, retry ourselves, and run reconciliation |
| Payments can be authorised late, and a late one for a closed order should be refunded ([status recovery](https://razorpay.com/docs/payments/payment-gateway/payment-status-recovery)) | Late payment rules in sections 5 and 6 |
| Refunds accept an `X-Refund-Idempotency` key, and a retry must send the same body ([refunds](https://razorpay.com/docs/api/refunds/normal-refunds-idempotent)) | The refund ID is the key |
| Neon's pooled connection does not support session-level locks or `LISTEN` ([pooling](https://neon.com/docs/connect/connection-pooling)) | Transaction-level locks only. Migrations use the direct connection |
| Neon's region list shows Singapore, not Mumbai ([regions](https://neon.com/docs/introduction/regions)) | Put Neon, EC2 and Redis in Singapore, close together |
| Neon Free gives 100 compute-hours a month and sleeps after 5 idle minutes ([limits](https://neon.com/faqs/free-plan-limits-and-quotas)) | See the note below |
| Lambda's Node 22 support is forecast to end in April 2027, Node 24 in April 2028 ([runtimes](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html)) | Use Node 24 everywhere |
| Lambda can report individual failed messages, and AWS suggests at least 5 tries before the dead-letter queue ([SQS errors](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html)) | Both adopted |
| New AWS accounts get up to $200 in credits, and the free plan ends after 6 months or when credits run out ([free tier](https://aws.amazon.com/free/)) | Milestone 8 includes a cost table and shutdown steps |
| Let's Encrypt issues certificates for IP addresses, valid about 6 days ([announcement](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability)) | Vercel to EC2 stays encrypted without a domain, but renewal must be automatic |

**Neon note:** a job that polls every second would keep the database awake all month. At the smallest size (0.25 CU) that is about 180 compute-hours, over the free 100. So the API wakes the relay right after a commit, and background jobs slow down to every 30 minutes when idle. On AWS the maintenance schedule is 30 minutes, not the 5 used locally.

## Production choices

| Choice | Instead of | Why | Cost |
|---|---|---|---|
| Secrets in Parameter Store, read at startup | Terraform variables or GitHub secrets | They never reach a file, an image or Terraform's state | A changed secret needs a new deploy |
| GitHub proves its identity to AWS | A stored AWS key | Nothing to leak. It may replace code and nothing else | More setup |
| Session Manager | SSH | No open port and no key file | Terminal only through AWS |
| Start new, check health, stop old | Stop, then start | No break, and a broken version never replaces a good one | Two versions run for a moment, so migrations must suit both |
| Migrations run by hand | During deploy | A person decides when data changes. The server refuses a version whose migrations are missing | One more step |
| Terraform state on one computer | A shared bucket | One person, no secrets in it | Losing it means importing or deleting by hand |

## 11. Assumptions to confirm

1. Users must sign in before holding seats or joining the queue. Anyone can view the seat map.
2. People choose attendee or organizer at signup. There is no admin approval.
3. The default limit is 6 seats per user per event, and the organizer can change it.
4. Seat maps are rows and sections built from a form, not a drag-and-drop editor.
5. Prices and seats are locked once an event is published.
6. Sales close when the event starts.
7. Tickets are always visible in the app. Production email uses any SMTP account. DEPLOYMENT.md suggests a separate Gmail.

## 12. Known risks

- **No domain:** Caddy gets a Let's Encrypt certificate for the server's IP address. Vercel adds a secret header to each request it forwards, and the API refuses requests without it, so the visitor's address in `X-Forwarded-For` cannot be forged. Razorpay calls the Vercel address. Whether Vercel forwards to a bare IP address is proven only by the first deploy. DEPLOYMENT.md has a way out.
- **One EC2 server** is a single point of failure. That is acceptable for a portfolio project and will be listed as a limit.
- **Very popular events** create contention on the event's shared lock and on hot seats. Milestone 7 measured it on one laptop: about 4,800 answers per second when everyone wants the same 10 seats. The seat map was slower, so that was improved instead.
