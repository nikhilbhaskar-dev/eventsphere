# Go live for free

The website runs on Vercel. The API and its background work run as one free service on Render. No card should be needed, and nothing here costs money. ([DEPLOYMENT.md](DEPLOYMENT.md) is the larger AWS setup, which has not been deployed.)

```mermaid
flowchart LR
  B[Browser] --> V[Vercel: website]
  V -->|"/api + secret header"| R["Render: API + background jobs"]
  R --> N[(Neon: Postgres)]
  R --> U[(Upstash: Redis)]
```

**Never paste a password, key or connection string into a chat, a file or GitHub.** They go only into the Render and Vercel websites. Keep each service's tab open: later steps copy from earlier ones.

## 1. Vercel: get the website's address

On https://vercel.com, sign in with GitHub, choose **Add New > Project**, import `eventsphere`. **Set Root Directory to `./`**, the top folder. Vercel may suggest `apps/web`, and then the build ends with "No Output Directory". Leave the other settings and deploy.

Already failed? Open **Settings > Build and Deployment > Root Directory**, clear the box, save, and redeploy.

**Expect:** the home page opens and says it is waking up the server. That is normal, there is no server yet. Note the address, such as `https://eventsphere-abc.vercel.app`. Use the short one under **Domains**, not the long one of a single deployment.

## 2. Neon: the database

On https://neon.com, create a project in **AWS Singapore** with **Postgres 18**. Set the compute size to 0.25 at most. Choose **Connect**, turn **Connection pooling off**, and keep the string for step 4.

**Check:** the address in it does not contain `-pooler`.

## 3. Upstash: Redis

On https://upstash.com, create a Redis database in **AWS Singapore**, free plan, eviction off. Keep only the address that starts with `rediss://` (two s). If Upstash shows a command, such as `redis-cli --tls -u redis://...`, copy just the part from `redis://` on and change `redis` to `rediss`.

## 4. Render: the API

On https://render.com, sign in with GitHub, choose **New > Blueprint** and select `eventsphere`. Render reads [render.yaml](render.yaml) and asks for three values:

| Name | Value |
|---|---|
| `WEB_ORIGIN` | The address from step 1 |
| `DATABASE_URL` | The string from step 2 |
| `REDIS_URL` | The string from step 3 |

The build creates the tables and the demo events, then starts the server.

**Expect:** the log ends with `API listening on ...`. Note the service's address, such as `https://eventsphere-api-xyz.onrender.com`. Opening it with `/api/v1/health` at the end shows `{"status":"ok"}`.

## 5. Connect Vercel to Render

In Vercel, open **Settings > Environment Variables** and add two, for **Production only**:

| Name | Value |
|---|---|
| `API_ORIGIN` | The address from step 4, with `https://` and without a `/` at the end |
| `PROXY_SECRET` | Copy it from Render: the service's **Environment** page |

Then open **Deployments**, and in the newest one's menu choose **Redeploy**.

**Expect:** the website lists *Monsoon Strings*.

**Stuck on "Waking up the server"?** Open the website's address followed by `/api/v1/health`. It should show `{"status":"ok"}`. If the home page appears instead, Vercel has no usable `API_ORIGIN`: check its name, its `https://`, that it is set for Production, and that you redeployed afterwards.

## 6. Check it works

1. `/rush` on the website finishes with "No seat was sold twice."
2. Sign in as `attendee@example.com` with `local-demo-password`, buy a seat (the payment is pretend), and see the QR ticket.
3. Cancel the order. It becomes a refund.

## Later

- **New version:** push to `main`, wait for the green check on GitHub, then in Render choose **Manual Deploy > Deploy latest commit**. The website updates by itself. Deploy the API first if both changed.
- **Demo events over or cancelled:** the same button adds them back.
- **Something failed:** read **Logs** in Render. A wrong setting is named there, without its value. A failed deploy leaves the old version running.
- **Go back a version:** **Rollback** in Render's deploy list.
- **Turn it off:** delete the service in Render, then the projects in Vercel, Neon and Upstash.

## Add Razorpay's test mode later

Payments are pretend until you do this. No real money is used either way.

1. On https://razorpay.com, switch to **Test Mode** and create an API key. The ID must start with `rzp_test_`, or the server refuses it.
2. In Render's **Environment** page, add `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`. The last one is any long random text.
3. In Razorpay, still in Test Mode, open **Webhooks** and add one. **URL:** the website's address followed by `/api/v1/webhooks/razorpay`. **Secret:** the same random text. **Events:** `payment.captured`, `order.paid`, `refund.processed`, `refund.failed`.
4. In `render.yaml`, set `PAYMENT_PROVIDER` to `razorpay` and remove `ALLOW_PRETEND_PAYMENTS`. Push, then deploy on Render.
5. Buy a seat with a [test card](https://razorpay.com/docs/payments/payments/test-card-details/), then cancel it.

Cancel old pretend orders first. Razorpay does not know them, so it cannot refund them.

## Limits of the free setup

- **The server sleeps** after 15 minutes without visitors, and Render says waking takes about a minute. The website says so while you wait.
- **No email.** Render's free plan blocks the ports email uses. Tickets appear on the website and as a PDF.
- **A tenth of a CPU.** In a container with that limit on my laptop, starting took 24 seconds and signing in about 6, because password hashing is slow on purpose. The rush simulator uses 200 buyers there instead of 1,000.
- **Refunds and retries wait** while the server sleeps. They are saved in Postgres and continue when it wakes.
- Neon Free includes 100 compute-hours a month, which is 400 hours at 0.25. Upstash Free includes 500,000 commands a month.
