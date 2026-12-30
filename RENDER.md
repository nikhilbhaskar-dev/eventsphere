# Go live for free

The website runs on Vercel. The API and its background work run as one free service on Render. No card should be needed, and nothing here costs money. ([DEPLOYMENT.md](DEPLOYMENT.md) is the larger AWS setup, which has not been deployed.)

```mermaid
flowchart LR
  B[Browser] --> V[Vercel: website]
  V -->|"/api + secret header"| R["Render: API + background jobs"]
  R --> N[(Neon: Postgres)]
  R --> U[(Upstash: Redis)]
  R <--> Z[Razorpay test mode]
```

**Never paste a password, key or connection string into a chat, a file or GitHub.** They go only into the Render, Vercel and Razorpay websites. Keep each service's tab open: later steps copy from earlier ones.

## 1. Vercel: get the website's address

On https://vercel.com, sign in with GitHub, choose **Add New > Project**, import `eventsphere` and deploy without changing any settings.

**Expect:** the home page opens and says it is waking up the server. That is normal, there is no server yet. Note the address, such as `https://eventsphere-abc.vercel.app`. Use the short one under **Domains**, not the long one of a single deployment.

## 2. Neon: the database

On https://neon.com, create a project in **AWS Singapore** with **Postgres 18**. Set the compute size to 0.25 at most. Choose **Connect**, turn **Connection pooling off**, and keep the string for step 5.

**Check:** the address in it does not contain `-pooler`.

## 3. Upstash: Redis

On https://upstash.com, create a Redis database in **AWS Singapore**, free plan, eviction off. Keep the string that starts with `rediss://` (two s).

## 4. Razorpay: test keys

On https://razorpay.com, switch to **Test Mode** and create an API key. Keep the ID and the secret. The secret is shown only once.

**Check:** the ID starts with `rzp_test_`. The server refuses any other key.

## 5. Render: the API

On https://render.com, sign in with GitHub, choose **New > Blueprint** and select `eventsphere`. Render reads [render.yaml](render.yaml) and asks for five values:

| Name | Value |
|---|---|
| `WEB_ORIGIN` | The address from step 1 |
| `DATABASE_URL` | The string from step 2 |
| `REDIS_URL` | The string from step 3 |
| `RAZORPAY_KEY_ID` | From step 4 |
| `RAZORPAY_KEY_SECRET` | From step 4 |

The build creates the tables and the demo events, then starts the server.

**Expect:** the log ends with `API listening on ...`. Note the service's address, such as `https://eventsphere-api-xyz.onrender.com`. Opening it with `/api/v1/health` at the end shows `{"status":"ok"}`.

## 6. Connect Vercel to Render

In Vercel, open **Settings > Environment Variables** and add two, for **Production only**:

| Name | Value |
|---|---|
| `API_ORIGIN` | The address from step 5, without a `/` at the end |
| `PROXY_SECRET` | Copy it from Render: the service's **Environment** page |

Then open **Deployments**, and in the newest one's menu choose **Redeploy**.

**Expect:** the website lists *Monsoon Strings*.

## 7. Razorpay webhook

In Razorpay, still in Test Mode, open **Webhooks** and add one:

- **URL:** the address from step 1, followed by `/api/v1/webhooks/razorpay`
- **Secret:** copy `RAZORPAY_WEBHOOK_SECRET` from Render's **Environment** page
- **Events:** `payment.captured`, `order.paid`, `refund.processed`, `refund.failed`

## 8. Check it works

1. `/rush` on the website finishes with "No seat was sold twice."
2. Sign in as `attendee@example.com` with `local-demo-password`, buy a seat with a [Razorpay test card](https://razorpay.com/docs/payments/payments/test-card-details/), and see the QR ticket.
3. Cancel the order. It becomes a refund.

## Later

- **New version:** push to `main`, wait for the green check on GitHub, then in Render choose **Manual Deploy > Deploy latest commit**. The website updates by itself. Deploy the API first if both changed.
- **Demo events over or cancelled:** the same button adds them back.
- **Something failed:** read **Logs** in Render. A wrong setting is named there, without its value. A failed deploy leaves the old version running.
- **Go back a version:** **Rollback** in Render's deploy list.
- **Turn it off:** delete the service in Render, then the projects in Vercel, Neon and Upstash, and the key in Razorpay.

## Limits of the free setup

- **The server sleeps** after 15 minutes without visitors, and Render says waking takes about a minute. The website says so while you wait.
- **No email.** Render's free plan blocks the ports email uses. Tickets appear on the website and as a PDF.
- **A tenth of a CPU.** In a container with that limit on my laptop, starting took 24 seconds and signing in about 6, because password hashing is slow on purpose. The rush simulator uses 200 buyers there instead of 1,000.
- **Refunds and retries wait** while the server sleeps. They are saved in Postgres and continue when it wakes.
- Neon Free includes 100 compute-hours a month, which is 400 hours at 0.25. Upstash Free includes 500,000 commands a month.
