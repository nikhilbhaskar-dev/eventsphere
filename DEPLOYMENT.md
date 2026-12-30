# Deployment

This is the AWS setup. **For free hosting, use [RENDER.md](RENDER.md) instead.** Nothing here has been deployed yet. You run every step yourself, in this order. The first time takes a few hours, mostly making accounts.

**Never paste a password or key into a chat, a file in this project, or GitHub.** `infra/set-secret.sh` asks for each one without showing it.

```mermaid
flowchart LR
  B[Browser] --> V[Vercel: website]
  V -->|"/api + secret header, HTTPS"| C[Caddy on EC2] --> A[API]
  A --> N[(Neon Postgres)]
  A --> U[(Upstash Redis)]
  A --> Q[SQS] --> L[Lambda worker] --> S[(S3: PDFs)]
  T[Every 30 minutes] --> M[Lambda maintenance] --> N
  L --> N
  G[GitHub Actions] -->|no stored keys| C & L
```

## Cost

Public prices for Singapore, checked 31 December 2026, for a month of 730 hours. Tax is extra.

| Part | Price a month |
|---|---|
| EC2 `t4g.micro` ($0.0106 an hour) | $7.74 |
| Public IPv4 address ($0.005 an hour) | $3.65 |
| 10 GB disk ($0.096 per GB) | $0.96 |
| **AWS total** | **about $12.35** |
| Lambda, SQS, S3, image storage, alarms | Cents, or free, at demo traffic |
| Vercel Hobby, Neon Free, Upstash Free, Razorpay test mode | $0 |

- New AWS accounts get $100 in credits and can earn up to $100 more. The free plan ends after 6 months or when the credits run out.
- Neon Free has 100 compute-hours. Maintenance wakes it 48 times a day for about 5 minutes. By my estimate that uses about 30 of them.
- Upstash Free has 500,000 commands a month. A busy waiting room is what would use them.
- The budget **sends emails only**. It does not stop spending. [Turning everything off](#turn-everything-off) does.

## Not proven until you do it

I tested these files on a laptop against a fake AWS and a test certificate server. These need the real services:

1. **Vercel forwarding to an IP address over HTTPS.** Its docs do not mention IP addresses. Step 9 tests it, with a way out if it fails.
2. **A real Let's Encrypt certificate for the server's IP address.**
3. **Real Razorpay payments and webhooks**, real SQS and Lambda triggers, real email delivery.
4. **The budget alert** and GitHub's login to AWS. The fake AWS cannot imitate them.

## 1. Tools

```bash
brew install awscli gh
```
```bash
brew tap hashicorp/tap && brew install hashicorp/tap/terraform
```
```bash
aws --version && gh --version && terraform version
```
**Expect:** AWS CLI 2, any `gh`, Terraform 1.11 or newer. **Undo:** `brew uninstall awscli terraform gh`

## 2. GitHub

Commit the project first and check that `git status` lists no `.env`. A public repository lets anyone read it, and gives free build minutes.

```bash
gh auth login
```
```bash
gh repo create eventsphere --public --source . --push
```
```bash
gh run watch
```
**Expect:** the `Checks` workflow ends with three green jobs.
**Undo:** `gh repo delete eventsphere`. Anything that was public may already have been copied.

Create the environment that is allowed to deploy, then allow only `main` to use it:

```bash
gh api -X PUT 'repos/{owner}/{repo}/environments/production' -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true' --silent
```
```bash
gh api -X POST 'repos/{owner}/{repo}/environments/production/deployment-branch-policies' -f name=main --jq .name
```
**Expect:** `main`

## 3. AWS account

1. Create the account at https://aws.amazon.com and turn on MFA for the root user.
2. In IAM Identity Center or IAM, create an administrator for yourself, with MFA. Use it from now on, not root.
3. Sign in on your computer:

```bash
aws login --region ap-southeast-1
```
```bash
aws sts get-caller-identity
```
**Expect:** your account number, and a name that is not `root`. **Undo:** `aws logout`

## 4. Website address

1. In Vercel, choose **Add New > Project** and import the repository. Keep the root folder and change no settings: `vercel.json` has them.
2. Deploy, then write down the address, for example `https://eventsphere-abc.vercel.app`.

**Expect:** the site opens, and says EventSphere is not responding. The API does not exist yet.
**Undo:** Project Settings > General > Delete Project.

## 5. Database, Redis, payments, email

Each command waits for you to paste the value, shows nothing, and prints `Saved NAME`.

**Neon** (https://neon.com): new project, **Singapore**, **Postgres 18**. Set the compute size to 0.25 at most. Copy the **pooled** string (its host contains `-pooler`).
```bash
infra/set-secret.sh DATABASE_URL
```

**Upstash** (https://upstash.com): new Redis database, **Singapore**, eviction **off**. Copy the string that starts with `rediss://` (two s, which means encrypted).
```bash
infra/set-secret.sh REDIS_URL
```

**Razorpay** Dashboard in **Test Mode** > Account & Settings > API Keys. The ID starts with `rzp_test_`. The server refuses a live key.
```bash
infra/set-secret.sh RAZORPAY_KEY_ID
```
```bash
infra/set-secret.sh RAZORPAY_KEY_SECRET
```

**Email:** without a domain, a new Gmail account made only for this is simplest. Turn on 2-step verification and create an app password. Buyers will see this address, so do not use your own. Write `%40` instead of `@` in the name:
`smtps://NAME%40gmail.com:APP_PASSWORD@smtp.gmail.com:465`
```bash
infra/set-secret.sh SMTP_URL
```
Then the sender, in the form `EventSphere <NAME@gmail.com>`:
```bash
infra/set-secret.sh EMAIL_FROM
```

**Made-up secrets.** You never need to see the first one:
```bash
openssl rand -base64 48 | infra/set-secret.sh TICKET_SIGNING_SECRET
```
These two are also copied, because you must paste them somewhere else. The first goes into the password box of step 8, the second into step 11. Run each one again if you lose it before then:
```bash
openssl rand -hex 32 | tr -d '\n' | tee >(pbcopy) | infra/set-secret.sh PROXY_SECRET
```
```bash
openssl rand -hex 32 | tr -d '\n' | tee >(pbcopy) | infra/set-secret.sh RAZORPAY_WEBHOOK_SECRET
```

Check the names, without showing values:
```bash
aws ssm get-parameters-by-path --region ap-southeast-1 --path /eventsphere/prod --query 'Parameters[].Name' --output table
```
**Expect:** 9 names. **Undo:** see [Turn everything off](#turn-everything-off).

## 6. Database tables

Use Neon's **direct** string this time (no `-pooler`). Paste it when asked:
```bash
read -rs "DIRECT_DATABASE_URL?Direct string: " && export DIRECT_DATABASE_URL && node apps/api/scripts/migrate.js up; unset DIRECT_DATABASE_URL
```
**Expect:** `Done: 0001_users-and-sessions, ... 0006_waiting-room-and-demo`. A second run says `Nothing to do`.
**Undo:** `down` instead of `up` removes only the newest migration **and its data**. On an empty database it is easier to delete the Neon project.

**Demo accounts and events.** Do this before the website is public. Choose a password that you use nowhere else, because it will be printed in the README. Paste the direct string again:
```bash
read -rs "DATABASE_URL?Direct string: " && export DATABASE_URL && read -r "SEED_PASSWORD?Public demo password: " && export SEED_PASSWORD && node apps/api/scripts/seed.js --live; unset DATABASE_URL SEED_PASSWORD
```
**Expect:** `Ready: organizer@example.com and attendee@example.com. Events added: 3`
Anyone can use these logins, so the organizer owns only a practice event. The main events belong to an account nobody can sign in to.
**Run it again every few weeks**, with the same password. It adds back events that were cancelled or are over.

## 7. AWS resources

```bash
cp infra/terraform/terraform.tfvars.example infra/terraform/terraform.tfvars
```
Fill in the file. This prints the value for `github_repository`:
```bash
gh api 'repos/{owner}/{repo}' --jq '"\(.owner.login)@\(.owner.id)/\(.name)@\(.id)"'
```
Then, in `infra/terraform`:
```bash
cd infra/terraform && eval "$(aws configure export-credentials --format env)" && terraform init
```
```bash
terraform plan -out=first.tfplan
```
**Expect:** `Plan: 36 to add, 0 to change, 0 to destroy.` Nothing exists yet. If it wants to destroy anything, stop.

**This is where costs start:**
```bash
terraform apply first.tfplan
```
**Expect:** `Apply complete! Resources: 36 added`, then `api_origin`, `deploy_role` and `instance_id`.
AWS sends an email: press **Confirm subscription**, or you get no alerts. An alert `maintenance-failed` before step 9 is normal: the worker has no code yet.
Keep `terraform.tfstate`. It exists only on your computer, and Terraform cannot manage these resources without it.
**Undo:** see [Turn everything off](#turn-everything-off).

## 8. Connect Vercel and GitHub

In Vercel > Settings > Environment Variables, add these for **Production only**:

| Name | Value |
|---|---|
| `API_ORIGIN` | The `api_origin` output, without a slash at the end |
| `PROXY_SECRET` | The copied value from step 5. Mark it **Sensitive** |

Then Deployments > the newest > **Redeploy**.

Back in the project folder, with your own Vercel address in the last line:
```bash
gh variable set AWS_DEPLOY_ROLE --body "$(terraform -chdir=infra/terraform output -raw deploy_role)"
```
```bash
gh variable set INSTANCE_ID --body "$(terraform -chdir=infra/terraform output -raw instance_id)"
```
```bash
gh variable set SITE_URL --body "https://YOUR-PROJECT.vercel.app"
```
**Expect:** `gh variable list` shows three names. None is secret. **Undo:** `gh variable delete NAME`

## 9. Deploy

```bash
gh workflow run deploy.yml
```
```bash
gh run watch
```
**Expect:** the server step prints `Settings, database, migrations and Redis are fine` and `Running <commit>`. The last step prints `200`.

If something fails, the version that was running keeps running:

| Message | Meaning |
|---|---|
| `The checks have not passed` | Wait for `Checks`, or fix it |
| `Not authorized to perform sts:AssumeRoleWithWebIdentity` | `github_repository` is wrong. Repeat its command from step 7 |
| `Missing or invalid settings: X` | Repeat `infra/set-secret.sh X` |
| `Database: ...` or `Redis: ...` | That address or password is wrong |
| `Run the migrations first` | Step 6 |
| Only the last step fails | See below |

**If only the last step fails**, find out which half is broken:
```bash
curl -i "$(terraform -chdir=infra/terraform output -raw api_origin)/api/v1/health"
```
- **`{"status":"ok"}`**: the server and its certificate work, so the problem is between Vercel and the server. If the website says `NOT_FROM_WEBSITE`, `PROXY_SECRET` differs. Otherwise Vercel may not accept an IP address. Set `api_host = "1-2-3-4.sslip.io"` in `terraform.tfvars`, with your server's IP address and dashes. That free name points to the IP inside it. Run `terraform apply`, change `API_ORIGIN` in Vercel, redeploy there, and deploy again.
- **A certificate error**: read Caddy's log (see [Daily work](#daily-work)).

## 10. Check it works

1. **Only through the website.** This must say `403` and `NOT_FROM_WEBSITE`:
   ```bash
   curl -i "$(terraform -chdir=infra/terraform output -raw api_origin)/api/v1/events"
   ```
2. **Real visitor address.** Sign up on the site, then open Upstash's Data Browser. A key `rate:signup:ip:...` must end with *your* address (search "what is my IP"). If it shows another address, stop: every visitor would share one limit.
3. **Rush simulator.** Run `/rush`. It must say no seat was sold twice.

## 11. Razorpay webhook

In Test Mode > Account & Settings > Webhooks, add:
- **URL:** `https://YOUR-PROJECT.vercel.app/api/v1/webhooks/razorpay`
- **Secret:** the copied webhook secret from step 5
- **Events:** `payment.captured`, `order.paid`, `refund.processed`, `refund.failed`

Then create an event as an organizer, buy a seat with the UPI ID `success@razorpay`, and cancel the order.
**Expect:** the order is confirmed, a ticket arrives by email, and the refund finishes. The webhook page in Razorpay shows `200`.
**Undo:** delete the webhook there.

## 12. Put the live site in the README

Replace the **Status** line with the live link, and add the demo logins with the public password. Suggest that visitors create their own account to buy: all visitors share the attendee's seat limit.

## Daily work

**New version:** push to `main`, wait for `Checks`, run new migrations (step 6), then step 9. Vercel publishes the website on every push by itself, so when a page needs a new API, deploy the API first from the same commit.

**Go back to an older version:**
```bash
gh workflow run deploy.yml -f commit=FULL_COMMIT_ID
```
In Vercel, choose the older deployment and press **Instant Rollback**. The database does not go back, so migrations should only add things.

**Open a terminal on the server:** AWS Console > EC2 > the server > Connect > Session Manager. Then:
```bash
sudo docker ps
```
```bash
sudo docker logs --tail 100 $(sudo docker ps -q --filter label=eventsphere=api)
```
```bash
sudo docker logs --tail 100 caddy
```

**Worker logs:**
```bash
aws logs tail /aws/lambda/eventsphere-worker --since 1h --region ap-southeast-1
```

**Alert "dead messages":** read the worker's log and fix the cause. Then AWS Console > SQS > `eventsphere-dead` > **Start DLQ redrive**. Repeating a message is safe.

**Failed refunds**, on the server:
```bash
sudo docker exec $(sudo docker ps -q --filter label=eventsphere=api) node apps/api/scripts/refunds.js list
```

**Change a secret:** run `infra/set-secret.sh NAME`, then deploy again. Changing `TICKET_SIGNING_SECRET` makes every sold ticket invalid. After changing `PROXY_SECRET`, change it in Vercel too. The site is down until both match.

## Turn everything off

**To stop the server's hourly cost for a while:** stop the server. The disk and the address still cost about $4.60 a month.
```bash
aws ec2 stop-instances --region ap-southeast-1 --instance-ids "$(terraform -chdir=infra/terraform output -raw instance_id)"
```
`start-instances` brings it back, and the containers start by themselves.

**To delete everything on AWS, permanently, including the ticket PDFs:**
```bash
eval "$(aws configure export-credentials --format env)"
```
```bash
terraform -chdir=infra/terraform destroy
```
**Expect:** `Destroy complete! Resources: 36 destroyed.`

The secrets are not part of Terraform, so delete them separately:
```bash
aws ssm delete-parameters --region ap-southeast-1 --names /eventsphere/prod/{DATABASE_URL,REDIS_URL,RAZORPAY_KEY_ID,RAZORPAY_KEY_SECRET,RAZORPAY_WEBHOOK_SECRET,PROXY_SECRET,TICKET_SIGNING_SECRET,SMTP_URL,EMAIL_FROM}
```
Then delete the Vercel project, the Neon project, the Upstash database, the Razorpay webhook and test key, and Gmail's app password. The next day, check that AWS Billing shows no new cost.

## Known limits

- **One server.** If it stops, the site stops. Tickets, holds and payments are safe in Postgres.
- **Email goes out from Gmail**, which has a daily limit and may land in spam. Tickets are always on the website too.
- **No automatic database copies beyond what Neon Free keeps.**
- **Demo tickets for `@example.com` addresses bounce**, because nobody can own them. The sending account receives those bounces.
- **Vercel previews of other branches cannot use the API**, on purpose: they would change real data.
