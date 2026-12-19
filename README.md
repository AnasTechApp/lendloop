# LendLoop

A small tool-lending board for a street or building: list the tools in your shed, borrow a neighbour's for a weekend. Built as the Fluence take-home.

Next.js 16 (App Router) · Clerk · Convex · n8n · TypeScript

## What's in it

- **Public page** with the tagline and a read-only list of tools (name and category only) and a "Sign in to lend or borrow" button.
- **Browse**: every tool with today's availability and a category filter. Request it for a date range, with an optional note.
- **My listings**: add, edit and delete your tools.
- **My requests**: what you've asked for. You can withdraw a request, or cancel an approved booking before it starts.
- **Incoming**: requests for your tools. Approve, decline, cancel a booking that hasn't started yet, or mark a loan returned.
- **Admin**: all loans, all listings (remove any of them), all users (mark someone a Trusted Lender).
- **Automation activity** on every loan card, e.g. "Approved notification sent · 2 hours ago", "Overdue reminder failed: no borrower email".
- **Two n8n workflows** plus an error workflow. One sends notifications on every loan change; the other sends a daily overdue reminder and writes the result back to Convex.

## Running it locally

You need Node 20+, Docker, and free [Clerk](https://clerk.com) and [Convex](https://convex.dev) accounts.

### 1. App, Clerk and Convex

```bash
npm install
cp .env.example .env.local     # only the three Next.js values matter here
```

In Clerk:

1. Create an application (email sign-in is enough).
2. Under **JWT templates**, add the **Convex** template and keep its name `convex`. It already includes `email`, `email_verified` and `name`, and the backend needs all three.
3. Copy the publishable and secret keys into `.env.local`, and note the template's **Issuer** URL.

Then:

```bash
npx convex dev                 # first run: log in, create a project; writes NEXT_PUBLIC_CONVEX_URL
npx convex env set CLERK_JWT_ISSUER_DOMAIN https://<your-app>.clerk.accounts.dev
npx convex env set ADMIN_EMAILS you@example.com
npm run dev                    # http://localhost:3000
```

Keep `npx convex dev` running in its own terminal. `ADMIN_EMAILS` is checked only when a user signs in for the first time, and only against a verified address. To promote someone later, run `npx convex run users:setRole '{"email":"them@example.com","role":"admin"}'`.

At this point the app works end to end. Notifications show as "skipped" on loan cards until n8n is connected.

### 2. n8n

```bash
cp .env.example .env           # fill the n8n section; generate secrets with: openssl rand -hex 32
docker compose up -d           # http://localhost:5678
```

On first start, `n8n/bootstrap.sh` imports the three workflows from `n8n/workflows/` and publishes them. Later starts don't re-import, so edits you make in the editor survive. To reset them to the versions in git, run `docker compose down -v`.

Give Convex the same secrets and tell it where the webhook is:

```bash
npx convex env set CONVEX_TO_N8N_SECRET <same as .env>
npx convex env set N8N_TO_CONVEX_SECRET <same as .env>
npx convex env set N8N_LOAN_EVENTS_WEBHOOK_URL https://<tunnel>/webhook/lendloop-loan-events
```

The tunnel is needed because the Convex dev deployment runs in the cloud and can't reach `localhost:5678`. `cloudflared tunnel --url http://localhost:5678` or `ngrok http 5678` both work. Set `N8N_WEBHOOK_URL` in `.env` to the tunnel's base URL, so the path n8n reports for the webhook is the path Convex signed. In the other direction it just works: n8n calls `https://<deployment>.convex.site`, which is `CONVEX_SITE_URL`.

To run the overdue job without waiting for 09:00:

```bash
docker compose exec -e N8N_RUNNERS_BROKER_PORT=5690 n8n n8n execute --id=LendLoopOverdueRem
```

The second broker port is needed because the running instance already holds the default one.

### Environment variables

| Where        | Name                                                    | What                                                       |
| ------------ | ------------------------------------------------------- | ---------------------------------------------------------- |
| `.env.local` | `NEXT_PUBLIC_CONVEX_URL`                                | Written by `npx convex dev`                                |
| `.env.local` | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk → API keys                                           |
| Convex       | `CLERK_JWT_ISSUER_DOMAIN`                               | Issuer of the `convex` JWT template                        |
| Convex       | `ADMIN_EMAILS`                                          | Comma-separated; these users become admin on first sign-in |
| Convex       | `N8N_LOAN_EVENTS_WEBHOOK_URL`                           | Production URL of the loan-events webhook                  |
| Convex + n8n | `CONVEX_TO_N8N_SECRET`                                  | Signs Convex → n8n requests                                |
| Convex + n8n | `N8N_TO_CONVEX_SECRET`                                  | Signs n8n → Convex requests                                |
| n8n          | `CONVEX_SITE_URL`                                       | `https://<deployment>.convex.site`                         |
| n8n          | `N8N_ENCRYPTION_KEY`                                    | n8n's own key for its credential store                     |
| n8n          | `N8N_WEBHOOK_URL`                                       | Public base URL n8n should report for webhooks             |

## How it fits together

```
 Browser ──Clerk session──▶ Next.js (UI only, no API routes)
    │
    └──Convex client (JWT from Clerk "convex" template)──▶ Convex
                                                          │  queries/mutations enforce auth + roles
                                                          │  automationEvents table = outbox
                                                          │
             signed POST /webhook/lendloop-loan-events ◀──┘  (scheduled action, retried)
 n8n ───────────────────────────────────────────────────────▶ signed GET  /n8n/overdue-loans
                                                              signed POST /n8n/reminders
```

**Convex is the only backend.** Every query and mutation looks the caller up from the Clerk JWT (`convex/lib/auth.ts`) and checks ownership or role itself. The UI hides buttons for convenience, but nothing depends on that. `src/proxy.ts` (Next 16's name for middleware) only redirects signed-out visitors away from the signed-in pages.

**Loan lifecycle** (`convex/loans.ts`): `requested → approved | declined | cancelled`, then `approved → returned`. Some rules:

- Dates are whole days, stored as `YYYY-MM-DD`. A request can't start in the past, can't run longer than 30 days, and can't start more than 90 days ahead.
- Approving re-checks for overlaps inside the mutation. Convex mutations are serialisable, so two approvals can't both win. Overlapping pending requests are declined automatically.
- An overdue loan (approved, end date passed, not returned) still has the tool. It blocks requests for today, and nothing else is approved until the owner marks it returned.
- The owner can't delete a listing while it's out on loan. Pending and future requests are declined when a listing is removed. Removal is a soft delete, so loan history stays intact.

**Outbox for notifications** (`convex/notifications.ts`). Each status change inserts an `automationEvents` row keyed `loanId:status` and schedules an action. The action:

- POSTs a signed event to n8n with a 10 s timeout;
- retries after 30 s, 2 min, 10 min and 1 h;
- then marks the row `failed`.

The status changes and the outbox row are written in the same transaction, so a notification is never lost and never sent for a change that rolled back. The loan cards show these rows as "activity".

**Overdue reminders** (`convex/automation.ts`, `convex/http.ts`). Every day n8n:

1. fetches the overdue loans, already filtered down to what the reminder needs;
2. sends one reminder per loan;
3. posts each result back.

The write-back is keyed `loanId:date`, which makes it idempotent: a re-run on the same day updates the same row, and a `failed` result never overwrites a `delivered` one. Loans that already got a reminder today aren't returned again, so running the job twice doesn't email anyone twice.

### n8n workflows (`n8n/workflows/`)

- **Loan event notifications**: Webhook → _Verify signature_ → _Already handled?_ → _Compose message_ → _Send notification (mock)_ → _Remember event_ → 200.
  - A bad signature gets a 401.
  - Any failure after verification returns a 500, so Convex retries, and then fails the run so the error workflow fires.
  - Event ids are only recorded once the message has gone out, so a run that broke half way isn't acked as a duplicate on retry.
- **Overdue reminders**: daily at 09:00 (or on demand) → signed GET → one item per loan → _Send reminder (mock)_ → loop: sign and POST each result back.
  - The HTTP calls retry 3× with a 5 s wait.
  - A write-back that still fails doesn't stop the others. The run fails at the end so it's reported.
- **Error handler**: set as the error workflow of the two above, and logs a structured alert line.

The delivery nodes are mocks that log to the n8n console. In production you'd swap them for Email/Slack nodes with a credential; their input already has `to`, `subject` and `text`.

## Security and data decisions

- **Request signing, both directions** (`convex/lib/signing.ts`, mirrored in the n8n Code nodes):
  - Headers: `X-LendLoop-Timestamp: <unix seconds>` and `X-LendLoop-Signature: v1=<hex HMAC-SHA256(secret, "<ts>.<METHOD>.<path>.<raw body>")>`.
  - Each direction has its own secret, so leaking one doesn't let an attacker forge the other side.
  - The receiver verifies the raw bytes, not re-serialised JSON. It rejects timestamps more than 5 minutes off and compares signatures in constant time.
  - The `v1=` prefix leaves room to rotate the scheme.
- **No secrets in workflow JSON.** Code nodes read `$env.*_SECRET`. A unit test fails the build if a literal secret, credential block or API key shows up in an export.
- **Data minimisation.**
  - The public list returns only name and category: no owners, descriptions or ids.
  - Signed-in views show other people's first names only. Emails are visible only to admins.
  - A notification payload carries the recipient's first name and email, the other party's first name, the tool name and the dates. Nothing else leaves Convex. The overdue feed is the same.
  - The Compose node passes on only `to`, `subject` and `text`.
- **Roles live in Convex**, never in the client. A user is admin through `ADMIN_EMAILS` (verified email only) or `users:setRole`. Admins can remove but not edit other people's listings.
- **Input limits** are checked server-side: name 80 characters, description 500, request note 300, dates validated as real calendar days.

## Testing

```bash
npm test             # 62 unit/integration tests (Convex functions via convex-test, n8n Code nodes in a vm sandbox)
npm run typecheck
npm run lint
npm run test:e2e     # needs n8n running (docker compose up -d), see below
```

The unit tests run the real Code from the exported workflow JSON. They check that what n8n signs, Convex accepts, and the reverse.

The e2e suite starts the Convex functions in-process, behind a small HTTP bridge on port 3211, and drives a real n8n instance:

- a loan request is delivered and acked;
- a forged event gets a 401;
- a redelivered event is deduplicated;
- an event that failed mid-run is processed on retry;
- the daily job reminds two overdue loans (one deliberately undeliverable), records both, and doesn't repeat itself on a second run.

For this, point `CONVEX_SITE_URL` at `http://host.docker.internal:3211` and use the local secrets the test defaults to, or pass your own as env vars.

I couldn't do a live run with real Clerk and Convex cloud accounts from my build environment. Everything below the UI was exercised as described above. The UI was checked against mocked Clerk/Convex data, on desktop and mobile widths.

## Production notes: what I'd change

- **Real delivery channel.** Replace the mock nodes with SMTP/Resend or Slack credentials in n8n, and store the HMAC secrets as n8n credentials instead of env vars. Then `N8N_BLOCK_ENV_ACCESS_IN_NODE` can go back to `true`.
- **Lock down n8n.** Compose publishes port 5678 for local use. In production, put n8n behind a reverse proxy with TLS, expose only `/webhook/*` publicly, and set up the owner account before the instance is reachable.
- **Replay protection.** Signatures expire after 5 minutes, and event ids are deduplicated in n8n's static data. A proper fix is a nonce store, plus a newline separator in the signed string and the query string included in it. Rotate secrets by accepting two at once for a window.
- **Time zones.** "Today" is UTC everywhere, in both client and server, so they always agree. That's fine for a demo, but a neighbourhood app should store a time zone per community. The reminder cron should run in it too.
- **Scale.** Lists are capped (200 tools, 500 loans for admin) rather than paginated, and availability is computed per tool per query. For a larger community: paginated queries, plus a denormalised "current loan" on the tool.
- **Abuse.** Rate-limit requests per user. Notify an owner when an admin removes their listing. Keep an audit log of admin actions.
- **Observability.** Ship the error workflow's alert line and Convex logs somewhere that pages a person, and alert on `automationEvents` stuck in `failed`.

## Repo map

```
convex/            schema, queries/mutations, HTTP endpoints, tests
  lib/             auth helpers, date utils, HMAC signing, validators
src/app/           pages: / tools listings requests incoming admin
src/components/    header, providers (Clerk + Convex), loan card, small UI bits
n8n/workflows/     exported workflow JSON (import these)
n8n/bootstrap.sh   container entrypoint that imports + publishes them
e2e/               end-to-end test against a real n8n
```

Built with AI assistance (Claude) for scaffolding, tests and review. I read, ran and checked everything here.
