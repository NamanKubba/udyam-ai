# Udyam AI — digital onboarding for Indian MSMEs

**Airtel SYNC 2026 · Track A: Project Udyam Digital · Team Brahmastra, Thapar Institute of Engineering and Technology**

A small business owner goes from *"what do I need?"* to a verified, paid, trackable order in one sitting, on a phone, in Hindi or English.

[Try the live demo](https://udyam-ai-2.vercel.app)

1. Enter a demo number between `9999999900` and `9999999999`, then enter the code displayed on the page.
2. Ask for a plan, review the quote, and submit a demo order.
3. Give consent and choose sample applicant **K02** to try a successful KYC check. Complete the simulated payment and open the order tracker.

Use fictional details throughout the demo. The hosted app processes the supplied sample documents and simulates payments and notifications.

| Step | What the owner does | What the system does |
|---|---|---|
| **1. Advise** | Chats in Hindi or English: "Dental clinic in Pune, 8 staff, need calls" | Picks out the business type, staff, sites, city and GST status, then the **rules engine** picks an eligible bundle. The AI only explains *why*. |
| **2. Quote** | Switches add-ons on and off, changes quantities | Re-checks every change against the catalogue rules (tier, size, GSTIN, dependencies). Shows one monthly price + GST, setup fee, contract, install days. |
| **3. Verify** | Gives consent, uploads 4 photos | Reads each document (OCR, auto-straightens tilted scans, rejects blurry ones), checks the GSTIN checksum, looks it up in the GST and Udyam registries, matches names across documents, checks the bill is under 90 days old and the signatory is authorised. Payment opens only after KYC passes. |
| **4. Track** | Opens the order link | Shows the timeline with expected dates and simulated SMS and WhatsApp updates. |
| **Back office** | Sales / partners | Baseline KPIs vs targets, funnel, drop reasons, escalations to field or partner, a **"who to call"** propensity list, and an audit log. |

## Run locally

Use Node.js 22.12 or newer within the Node 22 release line, with npm.

```bash
npm --prefix server ci
npm --prefix client ci
npm run build
npm start
```

Open [the local app](http://localhost:8080). For hot reload, run `npm run dev:server` and `npm run dev:client` in separate terminals, then open [the Vite dev server](http://localhost:5173).

### Environment variables

Copy `.env.example` to `.env` to override the local defaults. Keep actual credentials in your local environment or your hosting provider's secret settings.

| Variable | Purpose |
| --- | --- |
| `AUTH_SECRET` | Random signing secret for login tokens |
| `ADMIN_USER`, `ADMIN_PASSWORD` | Credentials for the initial back-office account |
| `MONGODB_URI`, `MONGODB_DB` | Optional MongoDB connection for local development. The default local store is a JSON file. |
| `GROQ_API_KEY`, `ANTHROPIC_API_KEY` | Optional AI providers. The rules-based advisor works without a key. |
| `OTP_DEMO`, `TODAY`, `PORT` | Demo sign-in behavior, fixture date, and local server port |

**Optional LLM**. Set `ANTHROPIC_API_KEY` to interpret free-form messages, including Hinglish, and explain the selected bundle. `LLM_MODEL` defaults to `claude-haiku-5-5`. The built-in Hindi and English parser and explanation templates support local use without internet access.

**AI advisor agent**. `GROQ_API_KEY` enables the Groq agent, using `GROQ_MODEL` (default `openai/gpt-oss-120b`) and a backup model when rate-limited. `ANTHROPIC_API_KEY` also supports the agent through `AGENT_MODEL` (default `claude-opus-5-5`). The agent checks cities and business types against reference data, searches the catalogue, asks the rules engine to price plans, and can request a callback. The server checks that every quoted amount comes from a tool result. The agent requires a customer session, applies per-account rate limits, and stores conversation history server-side. Customers can switch to the rules-based advisor if the provider is unavailable.

How the LLM is kept from making things up (`server/src/llm.js`, `server/src/advisor.js`):
- **Structured output** via the official Anthropic SDK: replies must match a schema, so there is no free-form JSON to mis-read.
- **Evidence required:** for every detail it extracts, the model must quote the owner's exact words. A value is kept only if that quote is really in the message and agrees with it (the number quoted must be the number returned, cities must exist in our data, needs must be known categories, numbers must be in a sane range). Anything else is dropped and the advisor simply asks the question instead of guessing.
- **The LLM never sets prices or picks products.** The rules engine does. The "why" text is checked before it is shown: no prices, offers, "free" or guarantees, no numbers we didn't give it, no products outside the bundle, and the right language. If it fails, the template text is used.
- **Fallbacks:** refusals, timeouts, rate limits and malformed replies all fall back to the keyword parser and template.
- `/api/health` reports how often each guardrail fired (`llmGuardrails`).

## Tests and reports

```bash
npm test             # rules engine, pricing, GSTIN checksum, Hindi/English parsing, LLM guardrails
npm run eval:advisor # accuracy and grounding evaluation on 24 labelled messages
npm run kyc-report   # runs Smart KYC on all 12 specimen applicants (K01–K12)
```

## Hosted deployment

Vercel serves the React build and routes `/api/*` to the Express function in `api/index.mjs`. The hosted demo uses sample reference data bundled with the app and stores mutable demo state in MongoDB. Configure `MONGODB_URI`, `MONGODB_DB`, `AUTH_SECRET`, and `ADMIN_PASSWORD` in Vercel. Add an AI provider key to enable the live AI advisor.

Staff open the back office directly at `/#/admin`. The API requires an admin session, which expires after 30 minutes and can be revoked through logout.

## Repository layout

```
api/                 Vercel function entry point
server/
  src/rules.js       Eligibility + bundles + pricing (the only place prices are decided)
  src/advisor.js     Chat state machine, Hindi/English slot extraction, optional LLM
  src/kyc.js         OCR → field extraction → registry & cross-document checks → decision
  src/ocr.js         tesseract.js (offline), blur detection, auto-deskew
  src/ids.js         GSTIN checksum, OCR clean-up, Udyam format, masking, fuzzy matching
  src/propensity.js  Logistic regression on 5,000 leads (who should field sales call?)
  src/index.js       REST API + serves the built client
  src/store.js       MongoDB store (orders, users, escalations, audit); JSON-file fallback when MONGODB_URI is unset
  src/data.js        Reference data from MongoDB (catalogue, gstin_registry, udyam_registry, leads, kyc_samples);
                     empty collections are seeded once from server/data/*.csv + kyc_documents/
  data/              Synthetic dataset from the organisers (catalogue, leads, registries, KYC images)
  test/              Unit tests
client/src/pages/    Advisor, Quote, Kyc (+ payment), Tracker, Admin
docs/                Architecture, privacy note, KYC results, demo script
```

See the [architecture](docs/architecture.md), [demo script](docs/demo-script.md), [KYC fixture results](docs/kyc-results.md), and [privacy note](docs/privacy-note.md) for more detail.

## Notes on the data

- Prices use the catalogue's `price_min` as the launch price, before 18% GST.
- "Today" for date checks is **2026-07-15**, as the dataset README says (set with `TODAY`).
- GSTINs with `X` as the 4th character are accepted, as the README says.
- All data is synthetic. Registries are mock lookups. Payments are test mode.
