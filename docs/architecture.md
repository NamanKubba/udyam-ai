# Solution architecture

**Principle: the AI explains, the rules decide.** The LLM never sets a price, never decides eligibility, never sees a document and never decides KYC.

```mermaid
flowchart LR
  owner["Owner on phone<br/>web app, Hindi / English<br/>(WhatsApp next)"] --> api

  subgraph api["API gateway (Express)"]
    direction TB
    adv["AI advisor<br/>slot-filling chat<br/>keyword parser + optional LLM"]
    rules["Rules engine<br/>eligibility · bundles · pricing<br/>25-product catalogue"]
    kyc["Smart KYC<br/>OCR · blur/deskew · GSTIN checksum<br/>registry lookups · cross-doc rules"]
    ord["Orders & tracker<br/>test-mode payment · timeline<br/>SMS / WhatsApp notifications"]
    bo["Back office<br/>KPIs · escalations · propensity · audit"]
  end

  adv -- "profile (no IDs)" --> rules
  rules -- "bundle + price" --> adv
  adv -. "facts only, no prices / IDs" .-> llm[("LLM (optional)")]
  kyc --> gst[("Mock GSTIN registry")]
  kyc --> ud[("Mock Udyam registry")]
  ord --> store[("MongoDB<br/>(JSON file fallback for offline demo)")]
  kyc -- "decision + masked summary" --> store
  bo --> store
  bo --> leads[("smb_leads.csv<br/>baseline + model")]
  ord -- "escalate after 2 failed KYC tries" --> bo
  adv -- "'talk to a person'" --> bo
```

## Data flows

1. **Advise.** The owner's message goes to `/api/advisor/chat`. The keyword parser (and the LLM, if a key is set) fills the profile slots: type, staff, sites, city → city tier, GSTIN yes/no, and needs. `rules.recommend()` builds the segment's base bundle, adds the requested items, offers relevant add-ons, and drops anything ineligible with a reason in both languages. The explanation is either written by the LLM (and rejected if it mentions a price) or comes from a template.
2. **Quote.** Every toggle or quantity change calls `/api/quote`. `validateSelection()` checks tier, minimum staff, minimum sites, GSTIN and `requires_one_of`, then `price()` returns the monthly total, GST, setup fee, contract (the longest product minimum) and install days (the slowest product).
3. **Verify.** `/api/orders/:id/kyc` is a multipart upload held **in memory only** and refused without `consent=true`. For each slot it runs: blur score (Laplacian variance), then OCR (with an automatic deskew retry), then document-type check, then field parsing. After that come the rule checks: GSTIN format and checksum (with OCR O/0 fixes based on the GSTIN layout), registry status (Active only), name match to the registry, Udyam lookup and match, business name consistent across all four documents, signatory validity and authority, bill date within 90 days, address match. The result is *verified*, *action needed* or *rejected*. The document data is discarded and only the decision and a masked summary are kept.
4. **Pay and track.** Payment is authorised only after KYC passes and captured on activation. Expected dates come from `typical_install_days`. Every stage change sends an SMS and a WhatsApp update (simulated).
5. **Back office.** Shows the baseline funnel and KPIs computed from `smb_leads.csv`, the live prototype funnel, the order list (with an "Advance" button to simulate field operations), escalations (assign to field sales or a channel partner, who keep credit for the sale), and propensity scores.

## Field sales and partners

The digital journey **adds to** field sales instead of replacing them. It hands a lead to a person when (a) the owner asks, (b) KYC fails twice, or (c) the lead is multi-site or a manufacturer that needs an assisted sale. The "Who to call" list ranks stalled leads by a logistic-regression score (GSTIN, Udyam, tier, size, spend, source, segment, current internet), and its hold-out AUC is shown in the UI.

## Production path

| Prototype | Production |
|---|---|
| Mock GSTIN/Udyam CSVs | GSTN via a GSP, Udyam API, DigiLocker pull with consent |
| tesseract.js | Document AI / Indic OCR + face match for signatory |
| MongoDB (local or Atlas) | MongoDB with encryption at rest, S3-compatible object store with TTL for documents |
| Test-mode payment | Payment gateway auth/capture + e-mandate (UPI AutoPay) |
| Simulated SMS/WhatsApp | DLT-registered SMS + WhatsApp Business API templates |
| Hindi + English | + Marathi, Tamil, Telugu, Kannada, Gujarati (top languages in the lead data), voice |
