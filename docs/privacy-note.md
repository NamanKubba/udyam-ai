# Data privacy & security note (1 page)

*Udyam AI prototype · designed to follow the Digital Personal Data Protection Act, 2023 · review by counsel pending*

**1. Consent first, for one purpose.** The KYC screen shows a plain-language consent notice in Hindi and English before any upload. The API refuses documents unless `consent=true` is sent. Consent covers one purpose only: verifying the business for this order. Documents are not used for marketing, scoring or model training.

**2. Collect only what each step needs.**
- *Advisor:* business type, staff, sites, city, and whether a GSTIN exists. No ID numbers, no documents.
- *Quote:* the contact name and mobile number for order updates.
- *KYC:* the four documents the process needs, and nothing else.

**3. Documents are processed, not stored.** Uploads stay in server memory (`multer.memoryStorage`) for the length of one request and are then dropped. They are never written to disk. Only the decision, the check results and a **masked** summary are kept (e.g. GSTIN `27••••••••••1ZP`, Udyam `UDYAM-MH-00-•••696`, ID `SYN-ID-•••312`, phone `••••••3210`).

**4. The AI never sees personal documents.** OCR runs locally (tesseract.js) inside our own service. The optional LLM only receives the business profile (type, size, needs) and the bundle facts, never documents, IDs, names or phone numbers. Its output is filtered so it cannot state prices. Every KYC and pricing decision comes from rules that can be audited.

**5. Masking everywhere.** Identifiers are masked in the UI, the API responses for tracking, the back office and the audit log. The back office's propensity list shows masked GSTINs.

**6. Security controls (production).**
- TLS in transit; encryption at rest (MongoDB encryption, KMS-managed keys).
- Role-based access for owner, admin and partner. A partner sees only the leads assigned to them.
- Upload checks: size limit (6 MB), image types only, a limit on the number of files.
- An audit trail of every KYC check, order and payment event.

**7. Retention and deletion.**
- Raw documents: 0 days in the prototype. In production, at most 30 days in an encrypted bucket with a TTL, only if a regulator or auditor requires it.
- KYC decision record: kept for the life of the contract plus the period telecom KYC rules require.
- Rejected applications: deleted after 90 days.
- The owner can withdraw consent and ask for deletion. A grievance contact is shown in the app.

**8. Fairness and fallback.** The owner is told exactly what failed and how to fix it, with no hidden scoring. Failing KYC means resubmitting at no charge. After two failures, a person takes over, so no applicant is rejected purely by a machine.

**9. Synthetic data.** All businesses, people and identifiers in this prototype are fictional. Registries and payments are mocked.
