# Udyam AI

**Digital onboarding for Indian micro, small, and medium enterprises**

Team Winner · Thapar Institute of Engineering and Technology · Airtel SYNC 2026, Track A (Project Udyam Digital)

Udyam AI brings plan discovery, quotes, document verification, and order tracking into one Hindi- and English-language web app. A business owner describes what they need, gets an eligible service bundle with a price breakdown, and follows the order from verification through activation.

[Hosted demo](https://udyam-ai-2.vercel.app) · [Demo walkthrough](docs/demo-script.md) · [Architecture](docs/architecture.md) · [KYC results](docs/kyc-results.md)

## Try the demo

1. Sign in with a demo phone number from `9999999900` to `9999999999` and enter the code displayed on the page.
2. Ask for a plan in Hindi or English. For example, enter “Dental clinic in Pune, 8 staff, one location, GST registered. Need internet and call handling.”
3. Review the quote, adjust the quantities or add-ons, and accept it with fictional contact details.
4. Give demo consent and select sample applicant **K02** to see a successful document check, including automatic correction of a tilted scan.
5. Complete the test payment and open the tracker to see the order timeline.

The demo uses synthetic data, mock GSTIN and Udyam registries, test payments, and simulated SMS and WhatsApp updates. Use the supplied KYC samples and fictional details.

## Features

| Feature | What it does |
|---|---|
| Bilingual advisor | Collects business type, staff count, locations, city, GST status, and service needs. The optional AI agent looks up catalogue and service information, explains recommendations, and can request a human callback. |
| Quote builder | Checks eligibility and dependencies whenever quantities or add-ons change. Shows the recurring cost, GST, setup fees, contract terms, and estimated installation time. |
| Smart KYC | Uses OCR, blur detection, and automatic deskew. Checks GSTIN format and checksum, looks up mock registry records, and compares names, addresses, dates, and signatory details across documents. |
| Payment and tracker | Unlocks test payment after KYC passes. Tracks order milestones and expected dates from the catalogue. |
| Sales dashboard | Shows funnel metrics, drop-off reasons, escalations, and an audit log. A logistic-regression model ranks 5,000 synthetic leads for sales follow-up. |

## How it works

```mermaid
flowchart LR
    Client["React web app"] --> API["Express API"]
    API --> Advisor["Hindi / English advisor"]
    Advisor --> Rules["Eligibility and pricing rules"]
    Advisor --> LLM["Optional Groq or Anthropic"]
    API --> KYC["OCR and document checks"]
    KYC --> Registry["Mock GSTIN and Udyam registries"]
    API --> Orders["Orders, tracker, and dashboard"]
    Orders --> DB["MongoDB / local JSON"]
```

**Eligibility and pricing come from the rules engine.** When the optional language model extracts business details, the server checks those details against the user's message and reference data. The agent's quoted amounts are checked against pricing-tool outputs. The built-in Hindi/English parser and templates provide a fallback when the AI provider is unavailable.

**Document checks run in the application.** The KYC service applies validation rules to OCR results and keeps the decision and a masked summary. See the [privacy note](docs/privacy-note.md) for how demo data is handled.

| Layer | Stack |
|---|---|
| Web app | React, Vite |
| API | Node.js 22, Express |
| Storage | MongoDB, with a JSON file fallback for local use |
| OCR and image processing | Tesseract.js, Sharp |
| Optional AI providers | Groq, Anthropic |
| Hosting | Vercel, with an Express serverless entry point |

## Run locally

Use **Node.js 22.12 or later in the Node 22 release line** and npm. A basic local run uses the rules-based advisor and local JSON storage.

```bash
npm --prefix server ci
npm --prefix client ci
npm run build
npm start
```

Open [http://localhost:8080](http://localhost:8080). For hot reload, run `npm run dev:server` and `npm run dev:client` in separate terminals, then open [http://localhost:5173](http://localhost:5173).

### Configuration

Copy [`.env.example`](.env.example) to `.env` when you want to change the local defaults. Store credentials in your local or hosting environment.

| Variable | Purpose |
|---|---|
| `AUTH_SECRET` | Signing secret for login sessions |
| `ADMIN_USER`, `ADMIN_PASSWORD` | Initial back-office credentials |
| `MONGODB_URI`, `MONGODB_DB` | MongoDB connection and database name |
| `GROQ_API_KEY`, `ANTHROPIC_API_KEY` | Optional keys for the AI advisor |
| `OTP_DEMO`, `TODAY`, `PORT` | Demo sign-in, fixed reference date for fixture checks, and local port |

For Vercel, [`vercel.json`](vercel.json) builds the React client and sends API requests to [`api/index.mjs`](api/index.mjs). Configure `MONGODB_URI`, `MONGODB_DB`, `AUTH_SECRET`, and `ADMIN_PASSWORD` in the Vercel project settings. The staff dashboard is at `/#/admin`.

## Tests and demo data

```bash
npm test
npm run eval:advisor
npm run kyc-report
```

- **Tests** cover catalogue rules, pricing, GSTIN checks, bilingual parsing, and AI response validation.
- **Advisor evaluation** uses 24 labeled messages. Provider-backed evaluation requires an API key.
- **KYC report** covers 12 synthetic applicants. The documented run verified five and rejected seven, including fixture cases with a blurry scan, an invalid GSTIN, and outdated address proof. See the [sample-by-sample results](docs/kyc-results.md).

## Repository layout

```text
client/       React screens for the advisor, quote, KYC, tracker, and back office
server/src/   Express API, pricing rules, OCR, AI advisor, and lead scoring
server/data/  Synthetic catalogue, registry, lead, and document fixtures
server/test/  Automated tests
api/          Vercel entry point
docs/         Architecture, demo walkthrough, KYC results, and privacy notes
```
