# AJ Aquatics — React + FastAPI + Supabase + Stripe, hosted on AWS

An online shop for aquatic plants, shrimp and aquascaping tools (Canada, CAD).

| Piece | What it does |
|---|---|
| **React (Vite)** `frontend/` | Storefront, bag, account, checkout, order history, seller workspace |
| **FastAPI** `backend/` | Catalog, saved bags, Stripe Checkout + webhook, seller API, image processing |
| **Supabase** (project *AJ Aquatics*, `ca-central-1`) | Postgres (products, bags, orders), Auth (sign-up, email confirmation, password reset), Storage (product photos) |
| **Stripe Checkout** | Card payments, Canadian shipping address, receipts, optional automatic tax |
| **Vercel** (current host) | Static React build + FastAPI as a Python serverless function (`api/index.py`, `vercel.json`) |
| **AWS** `infra/` (optional) | S3 + CloudFront for the site; Lambda (arm64, Python 3.13) + API Gateway for `/api/*`. Deployed by GitHub Actions |

```
Browser ──► CloudFront ──┬─► S3 (React build)
                         └─► /api/* ─► API Gateway ─► Lambda (FastAPI) ─┬─► Supabase (DB, Auth, Storage)
Stripe ──► /api/stripe/webhook ─────────────────────────────────────────┘   └─► Stripe API
```

## How it works

- **Accounts**: the browser signs in with `supabase-js`; FastAPI verifies the access token with Supabase on each request. Guests can shop and check out; signed-in bags sync across devices and merge with the guest bag on sign-in.
- **Checkout**: `POST /api/checkout` prices every line from the database (never the browser), checks availability/stock, records a `pending` order and redirects to Stripe Checkout. Stripe's signed webhook marks the order `paid` exactly once (`complete_order` SQL function), decrements tracked stock (auto sold-out at 0) and clears the buyer's saved bag. Shipping: flat `SHIPPING_CENTS`, free over `FREE_SHIPPING_OVER_CENTS`, Canada only by default.
- **Home page**: Apple-style scroll scenes: the hero photo zooms out into a framed window, then a photo-real aquarium (a frame sequence pre-rendered in Blender and drawn to a canvas, loaded progressively only when the visitor nears it) plays like a video, a plant growing from a fresh cutting through rooting to a full bush, with play/pause and a timeline to scrub through it while four stories swap in; once grown, visitors can drag (or swipe, or use the arrow keys) to turn the tank. The brand statement then fills in word by word, and the product row glides sideways. Motion switches off for visitors with *reduce motion* enabled (the tank starts fully grown and does not autoplay), and all content stays readable without it.
  - The frames live in `frontend/public/tank` (`desktop/` 1600×900 and `mobile/` 960×540: `g000`–`g095` growth, `t000`–`t046` turntable from −90° to +90° with `t023` facing front, plus `poster.webp`). They are served with a one-year immutable cache, so when re-rendering put the new frames in a new folder (e.g. `tank-v2`) and update `BASE` in `frontend/src/TankFrames.jsx`.
- **Admin** (`/#admin`): dedicated sign-in page. Opens on a **sales dashboard**: revenue, orders, average order, units, customers and checkout completion versus the previous period, a revenue trend, top products, sales by collection, orders to ship and low-stock alerts (7/30/90 days or 12 months, every chart also available as a table). Set `STORE_TIMEZONE` (default `America/Toronto`).
- **Abuse protection**: the catalog is served from the CDN cache (30 s), so traffic floods mostly never reach the server; per-user/per-IP rate limits on checkout, bag, orders and admin endpoints (HTTP 429); request-size caps; junk login tokens rejected without a database call; strict Content-Security-Policy, HSTS and anti-framing headers. Network-level DDoS is absorbed by Vercel's edge (or CloudFront + AWS Shield Standard).
- **Admin workspace** (`/#admin`, also `/#seller`): available to signed-in accounts whose **confirmed** email is listed in `SELLER_EMAILS`. Add/edit products, upload photos (resized to WebP and stored in the `product-images` Supabase bucket), track stock, and view/fulfil orders (with shipping addresses).
- **Security**: RLS is enabled on every table; anonymous users can only read visible products; customers can only read their own bag/orders; all writes go through the backend's server-only secret key. Supabase's security advisor reports 0 findings. Migrations are in `supabase/migrations/` (already applied to the project).

## Local development

```sh
cp .env.example .env            # fill in SUPABASE_SECRET_KEY, Stripe test keys, SELLER_EMAILS
python3 -m venv .venv && .venv/bin/pip install -r backend/requirements.txt
npm install --prefix frontend && npm run build --prefix frontend
.venv/bin/python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Open http://127.0.0.1:8000 (API docs at `/docs`). For hot reload run `npm run dev --prefix frontend` alongside (Vite proxies `/api`).
Without `SUPABASE_URL`/`SUPABASE_SECRET_KEY` the API runs in **demo mode**: in-memory sample catalog, no accounts.

Test payments locally with the Stripe CLI: `stripe listen --forward-to localhost:8000/api/stripe/webhook` (put the printed `whsec_…` in `.env`) and pay with card `4242 4242 4242 4242`.

## Tests

```sh
.venv/bin/python -m unittest discover -s backend/tests -t . -v
npm run build --prefix frontend
```

Covers catalog, auth-guarded bags and isolation, seller authorization, product editing and conflicts, image validation, server-side checkout pricing, shipping rules, stock limits, webhook signature checking, idempotent payment completion, stock decrement, bag clearing, order history and fulfilment.

## Deploying to Vercel (current host)

1. Go to [vercel.com/new](https://vercel.com/new), import the `j6antony/AJ-aquatics` GitHub repo and keep the defaults (`vercel.json` sets the build, output and `/api` routing). Leave *Root Directory* as the repo root.
2. Under *Environment Variables* add:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | `https://tdwkzzvlranhjnnuadkx.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_A1Tp4gDFQ6T9s1dfIJpYmA_fqdI1duS` |
   | `SUPABASE_SECRET_KEY` | Supabase → Project Settings → API Keys → **Secret** key (mark *Sensitive*) |
   | `STRIPE_SECRET_KEY` | Stripe → Developers → API keys (`sk_test_…` until launch) |
   | `STRIPE_WEBHOOK_SECRET` | From step 4 (add after the first deploy) |
   | `SELLER_EMAILS` | Your email(s), comma-separated |
   | `SITE_URL` | Your Vercel URL, e.g. `https://aj-aquatics.vercel.app` (optional; defaults to the browser's origin) |

3. Deploy. Each push to `main` redeploys production; every other branch/PR gets a preview URL.
4. **Stripe webhook** → `https://<your-domain>/api/stripe/webhook` with events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`. Put its signing secret in `STRIPE_WEBHOOK_SECRET` and redeploy.
5. **Supabase Auth** → Authentication → URL Configuration: set *Site URL* to your Vercel/custom domain and add it to *Redirect URLs*.
6. Custom domain: Vercel → Project → Settings → Domains.

**Recommended Vercel protections** (dashboard → Project → Firewall): add a rate-limit rule for `/api/*` (e.g. 300 requests per minute per IP), keep *Attack Challenge Mode* ready to switch on during an attack, and set a spend limit under Settings → Billing so a flood can't run up costs. In Supabase → Authentication → Rate limits / Attack protection, keep the default limits and consider enabling CAPTCHA (Cloudflare Turnstile) on sign-up.

Uploads are limited to 4 MB per photo (Vercel's request limit is 4.5 MB). Vercel's Hobby plan is for non-commercial use — use Pro for a shop taking payments.

## Deploying to AWS (optional alternative)

The AWS job in `.github/workflows/deploy.yml` is off until you set the repository variable `DEPLOY_TO_AWS=true`. Tests still run on every push and PR.

1. **Deploy role** — in the AWS console (region `ca-central-1`) → CloudFormation → *Create stack* → upload `infra/github-deploy-role.yaml`. (Set `CreateOidcProvider=false` if your account already has the GitHub OIDC provider.) Copy the `DeployRoleArn` output.
2. **GitHub → Settings → Environments → `production`** — add:
   - Secrets: `AWS_DEPLOY_ROLE_ARN`, `ORIGIN_SECRET` (any random 32+ character string), `SUPABASE_SECRET_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (can be blank on the first deploy)
   - Variables: `SUPABASE_URL` = `https://tdwkzzvlranhjnnuadkx.supabase.co`, `SUPABASE_PUBLISHABLE_KEY` = `sb_publishable_A1Tp4gDFQ6T9s1dfIJpYmA_fqdI1duS`, `SELLER_EMAILS`; optional `SITE_URL`, `SHIPPING_CENTS`, `FREE_SHIPPING_OVER_CENTS`, `STRIPE_AUTOMATIC_TAX`, `DOMAIN_NAME` + `ACM_CERTIFICATE_ARN` (certificate must be in `us-east-1`)
3. **Push/merge to `main`** — `.github/workflows/deploy.yml` runs the tests, builds, `sam deploy`s the stack, uploads the site and prints the site URL and Stripe webhook URL in the run summary.
4. **Stripe** — Dashboard → Developers → Webhooks → add the printed `…/api/stripe/webhook` URL with events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`. Save its signing secret as `STRIPE_WEBHOOK_SECRET` and re-run the workflow.
5. **Supabase Auth** — Dashboard → Authentication → URL Configuration: set *Site URL* to your shop URL and add it to *Redirect URLs* (needed for confirmation and password-reset emails). Recommended: enable leaked-password protection, and set up custom SMTP before launch (the built-in mailer is heavily rate-limited).
6. **Custom domain** (optional) — request a certificate in ACM `us-east-1`, set `DOMAIN_NAME`/`ACM_CERTIFICATE_ARN`, redeploy, then point DNS at the `CloudFrontDomain` output.

Expected cost at small-shop traffic: a few dollars a month or less on AWS (Lambda/API Gateway/CloudFront free tiers), plus Stripe's per-transaction fees.

## Before taking real orders

- Replace the product photos: they still point at another retailer's CDN (Aquascape Room). Upload your own photos in the seller workspace.
- Review prices, descriptions, stock, and the FAQ/privacy copy in `frontend/src/articles.json` (live-arrival and returns wording in particular).
- Switch Stripe from test to live keys only after a full test-mode purchase on the deployed site.
- The empty legacy tables `aj_products`, `aj_bag_items`, `aj_bag_mutations` from the earlier Supabase version are unused and locked down; drop them whenever you like.
