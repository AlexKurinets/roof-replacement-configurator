# roof-replacement-configurator

An online store for residential roof replacements. A homeowner enters an address, the roof is measured from aerial data while they answer a few questions, and every choice of system, manufacturer, product line, color, underlayment, add-on and warranty is priced live from a bill of materials. They can save and compare roofs, preview a color on a home, prequalify for financing, sign the agreement and pay the deposit online. After the deposit a full measurement report is ordered; if it moves the price by more than 5%, the homeowner signs a change order before materials are ordered, and only then does the job go to production. The roofer's team edits products, prices, labor rates and markets in admin screens and publishes numbered price-book versions without a developer.

This is a reference implementation of the architecture behind a platform I built for a mid-sized residential roofing contractor in Texas. The production build is under NDA, so a few integrations are abstracted behind adapters. It runs on synthetic data, and every company, manufacturer, product, place, person, phone number and figure in it is made up.

[![ci](https://github.com/AlexKurinets/roof-replacement-configurator/actions/workflows/ci.yml/badge.svg)](https://github.com/AlexKurinets/roof-replacement-configurator/actions/workflows/ci.yml)

## Architecture

```mermaid
flowchart LR
  subgraph browser["Homeowner's browser (React, mobile-first)"]
    A[Address and contact] --> Q[Questionnaire] --> C[Configure and price] --> K[Sign and deposit]
  end
  subgraph api["Fastify API and Postgres"]
    E[Pricing engine]
    B[(Price book versions)]
    I[(Webhook inbox)]
    O[(Outbox)]
  end
  W[Outbox worker]
  subgraph vendors["Vendor adapters (stand-ins in this repo)"]
    EV[EagleView: Property Data and Premium report]
    DS[DocuSign]
    ST[Stripe]
    CRM[GoHighLevel]
    PRD[AccuLynx]
    FIN[Lender prequalification]
    SEG[Roof segmentation model]
  end
  browser -- selections --> api
  api -- quote, contract, deposit --> browser
  api -- instant order, envelopes, payments, previews --> vendors
  vendors -- signed webhooks --> I
  O --> W -- CRM stages, report orders, change orders, production jobs --> vendors
  ADM[Admin screens] -- draft edits, publish --> B
```

The browser never computes a price. It sends selections; the API prices them against the published price book and returns lines, group totals, the deposit and a hash of the quote. Everything after that (the contract, the signature request, the deposit amount, the verified-measurement check) works from the stored quote.

## Design decisions

**Prices come from a bill of materials, not packages.** `src/pricing/engine.ts` turns squares, pitch, linear measurements and the questionnaire into material lines (shingles in whole bundles at 3 a square with a waste factor set by hips and valleys per square, 10/14/18% for shingle and 8/11/15% for metal), labor (installation per square by system and market, adders for 7/12 to 9/12 and 10/12-plus facets and for two- and three-story homes), tear-off and disposal per layer, a decking allowance from the soft-spot answer, materials tax and the permit. Money is integer cents, each line is rounded once, and the total is the sum of the rounded lines, so the screen, the PDF and the payment agree to the cent. Golden quotes for three roofs in `test/pricing.test.ts` fail the build when any change moves a price.

**Components describe how they are counted.** Each component in the price book declares its basis (squares, eaves and rakes, ridges and hips, valleys, pipe vents) and how much one unit covers (`src/pricing/types.ts`, `src/pricing/seedBook.ts`). A new component or a different roll size is a price-book edit, not a code change.

**Warranty tiers enforce their own rules and say so.** The manufacturers' system warranties require their own underlayment, starter and ridge cap (and the premier tier their valley membrane). `src/pricing/rules.ts` swaps those lines in and returns a plain sentence for each change, which the screen shows next to the price. It also refuses products outside the market, colors a product doesn't come in, and another maker's warranty. A facet flatter than the system allows (2/12 for shingles) is priced but flagged, and checkout waits for an estimator.

**The price book is versioned.** `src/services/priceBooks.ts` keeps one draft and numbered published versions that never change. Every edit is validated against the whole document with zod (negative prices, a ZIP claimed by two markets, a required component with no default for some manufacturer's products) and logged with the old and new value. Each quote stores the version and the measurement it was priced on, so a saved roof keeps its price for 30 days and is repriced on the current version after that, with the difference shown. Seed version 2 adds a third metro the way the admin does it.

**Instant measurement first, verified measurement after the deposit.** The instant source returns area, squares and predominant pitch in seconds but no linear measurements, so `src/measurement/instant.ts` estimates eaves, rakes, ridges, hips and valleys from the property record's footprint and the roof shape the homeowner picks, and splits off steep sections they report. The questionnaire is shown while the instant order runs. After the deposit the worker orders the full report; `verifyContract` in `src/services/checkout.ts` reprices it with the signed selections on the signed price-book version, keeps the signed price when it moves 5% or less either way, and otherwise raises a change order for signature. Addresses with no imagery are priced from the footprint and the homeowner's pitch answer and labeled as an estimate.

**Checkout trusts only stored state.** `startCheckout` recomputes the stored quote's hash before generating the contract PDF (`src/documents/contract.ts`) and refuses a quote that doesn't match. The deposit exists only once the agreement is signed, and its amount is read from the contract row. A payment whose amount or contract doesn't match is held as `amount_mismatch` and nothing moves.

**Each webhook is applied once.** `src/services/webhooks.ts` checks every webhook against its vendor-style signature (`src/webhooks/signatures.ts`, including Stripe's timestamp tolerance), then inserts it into `webhook_inbox` keyed on the provider's event ID in the same transaction that applies it. A retried, duplicated or late event, such as a decline after a signature or a failure after a payment, changes nothing.

**Vendor calls nobody waits on go through an outbox.** CRM stage changes, report orders, change-order envelopes and production jobs are written to `outbox` in the transaction that causes them and drained by `src/worker`, one message per transaction with `FOR UPDATE SKIP LOCKED`, backoff on failure and a dead state after 8 attempts. Handlers check whether their work is already recorded and pass a reference the vendor can use to drop a repeat.

**Roof previews are composited, not generated.** `src/visualize/composite.ts` takes roof outlines from the segmentation model, builds the product's texture from the manufacturer's swatch, multiplies it by the photo's own blurred light and shade, and copies every pixel outside the outlines unchanged. The same photo and color always give the same bytes. A tap selects one roof section. Homeowners without a photo pick a sample home.

**Vendors sit behind adapters.** `src/adapters/vendors.ts` is the only code that knows a vendor's address. In this repo every adapter points at `src/sandbox/app.ts`, which implements a small, similar subset of each API with in-memory state, hosted signing, payment and prequalification pages, signed webhooks and an outage switch for tests. Behind it, `src/sandbox/roofWorld.ts` gives every address one synthetic roof; its instant estimate lands within 5% of the full report on 340 of the 400 seeded past jobs (85%), with most misses on cut-up and tree-covered roofs.

## Running it

```bash
docker compose up -d --build --wait
```

That starts Postgres, the API (which migrates, seeds and serves the web app), the outbox worker and the vendor stand-ins.

- Configurator: http://localhost:8380. Served ZIPs are 00010 to 00069 (three metros); try `41 Larkspur Bend`, `Calloway Springs`, `TX`, `00012`. Any other ZIP shows the out-of-area page.
- Admin: http://localhost:8380/#/admin with the token `local-admin-token` (override with `ROOF_ADMIN_TOKEN`).
- The signing, payment and prequalification pages are the stand-ins' own, on http://localhost:8381.
- Host ports can be changed with `ROOF_API_PORT`, `ROOF_VENDOR_PORT` and `ROOF_DB_PORT`.

Operator commands:

```bash
docker compose exec api node dist/cli.js report accuracy    # instant measurement against the full reports
docker compose exec worker node dist/cli.js worker          # drain the outbox once
docker compose exec api node dist/cli.js report pipeline    # contracts by status, outbox state, dead letters
```

`scripts/smoke.sh` runs every command above and then walks the whole homeowner and admin flow against the running stack (`scripts/smoke.mjs`), including signing and paying on the stand-ins' pages. CI runs it on every push.

## Tests

```bash
npm ci
TEST_DATABASE_URL=postgres://roof:roof@localhost:5663/roof_test npm test
```

The suite (67 tests) runs against a real Postgres and starts the API and the vendor stand-ins in process. It covers the bill of materials, labor, margin and rounding, the golden quotes, warranty and availability rules, price-book validation, versioning and stale-draft refusal, the measurement estimates and the tolerance boundary, both endings of the verified-measurement check, duplicate, late and forged webhooks, a mismatched deposit, a tampered quote, an expired price hold, the outbox's retries, rollback and concurrent workers, the contract PDFs, and the preview compositing.

## Layout

```
src/pricing        engine, selection rules, types, the synthetic seed price book
src/measurement    instant, estimated and verified measurements; tolerance
src/services       homeowner flow, checkout, webhooks, outbox, price books, previews, reports
src/documents      contract and change-order PDFs
src/visualize      roof compositing and the sample homes
src/adapters       one adapter per vendor
src/sandbox        vendor stand-ins and the synthetic roof world
src/worker         outbox handlers and loop
src/seed           price-book versions and the 400 past jobs
web                React configurator, contract pages and admin
db/schema.sql      the schema
scripts            smoke test
```

## What is deliberately left out

- Real vendor APIs and credentials. Each adapter would point at EagleView, DocuSign, Stripe, GoHighLevel, AccuLynx, a lender and a hosted segmentation model in production; here they point at the stand-ins.
- The segmentation stand-in only recognizes the sample homes, so an uploaded photo gets the "couldn't find the roof" path. Previews have no perspective correction.
- Object storage: contract PDFs live in Postgres instead of S3.
- Admin sign-in is a single bearer token rather than staff accounts.
- Refunds after a declined change order are left to staff.
- Tile roofing, notices of commencement and online notarization, which the production platform didn't need in Texas.
- Email and SMS follow-ups, which the CRM's own workflows send from the stages this system sets.
- Infrastructure as code for AWS.

## License

MIT, Alex Kurinets.
