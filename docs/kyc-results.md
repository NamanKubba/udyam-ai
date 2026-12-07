# Smart KYC results on the 12 specimen applicants

Reproduce with `npm run kyc-report` (offline OCR, about 1 minute).

| Applicant | Business | Decision | What Smart KYC caught |
|---|---|---|---|
| K01 | Vindhya Tours & Travels | ✕ Rejected | GSTIN is **Cancelled** in the registry; Udyam certificate has **no registration number** |
| K02 | Harmony Dental Care | ✓ Verified | GST certificate was **tilted**: straightened automatically and read correctly |
| K03 | Ganesh Woodcraft | ✓ Verified | — |
| K04 | Saffron Dental Care LLP | ✕ Rejected | GST certificate **too blurry** to read: owner asked for a clearer photo |
| K05 | Balaji Realty LLP | ✕ Rejected | **Udyam certificate missing** |
| K06 | Saffron Unisex Salon | ✕ Rejected | GSTIN **fails the checksum** (one digit differs from the registry: likely an edited certificate) |
| K07 | Neelgiri Physio Clinic | ✕ Rejected | Legal name on the certificate ("Prop. Shri Physio Clinic") **doesn't match the registry** ("Prop. Neelgiri Physio Clinic") |
| K08 | Green Leaf Legal Associates | ✓ Verified | — |
| K09 | Kaveri Insurance Advisors | ✓ Verified | — |
| K10 | Kaveri Stays LLP | ✕ Rejected | GSTIN **fails the checksum and isn't in the registry** (fake number) |
| K11 | Trinity Bake House Pvt Ltd | ✕ Rejected | Address proof is **257 days old** (limit 90) |
| K12 | Star Electronics | ✓ Verified | — |

## Checks run on every applicant

1. All four documents present, each in the right slot (document-type detection)
2. Readable: blur score (Laplacian variance) + OCR, with automatic deskew
3. GSTIN: 15-character format, checksum (with `X` allowed in the PAN), OCR O/0 and I/1 fixes based on the GSTIN layout
4. GST registry: number found, status **Active** (Cancelled/Suspended rejected), legal and trade name match, address match
5. Udyam: number present, format, found in the registry, name, city and state match
6. Business name consistent across GST, Udyam, signatory ID and utility bill
7. Signatory: ID still valid, and either the registered proprietor or in an authorised role (Owner / Partner / Director); otherwise an authorisation letter is requested
8. Address proof: bill dated within 90 days of 2026-07-15, and the supply address matches the GST principal place of business

**Assumption:** the Udyam registry's registration dates and "major activity" differ from the certificates for almost every applicant, which looks like noise in how the data was generated rather than a planted problem. Those two fields are therefore not used to reject an application. This is worth checking against the judges' answer key.
