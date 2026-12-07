# 3-minute demo script

**Before recording:** run `npm start`, open `/#/admin`, click **Reset demo**, then open `/` in a phone-sized window (390×844).

| Time | Screen | Do | Say |
|---|---|---|---|
| 0:00 | Advisor (EN) | — | "93% of Accel's small-business leads never activate. Udyam AI lets an owner buy and verify in one sitting." |
| 0:10 | Advisor | Switch to **हिं**. Type: `लखनऊ में मेरी किराना दुकान है, 3 लोग, GST नहीं है` → tap **1** → pick needs: इंटरनेट, बिलिंग, व्हाट्सऐप | "Hindi first. The AI asks only what's missing." |
| 0:35 | Recommendation | Point at "Not included: WhatsApp API needs GSTIN" | "Rules, not the LLM, decide eligibility and price. ₹2,196 a month, straight from the catalogue." |
| 0:50 | Advisor | **Start over**, switch to EN. Type: `Dental clinic in Pune, 8 staff, one location, GST registered. Need internet, email and call handling` | — |
| 1:00 | Quote | Switch on *Backup 4G/5G Failover*, then off. Raise staff from 8 → 9 | "One transparent price. Every change is re-checked against the rules." |
| 1:15 | Quote | Enter name + mobile → **Accept** | — |
| 1:25 | Verify | Tick consent. Load **K11** → Verify | "Consent first. OCR plus registry checks. Here it catches a 257-day-old electricity bill." |
| 1:50 | Verify | Load **K04** → Verify (blurry), then **K12** → Verify | "Blurry scan rejected with a clear fix. A good set passes in seconds." |
| 2:10 | Pay | **Authorise** (UPI, test mode) | "Payment is authorised only after KYC passes and captured on activation." |
| 2:20 | Tracker | Show timeline + WhatsApp/SMS updates | "Expected dates from install times. No more 3 status chases." |
| 2:35 | Back office | KPIs vs targets → Orders → **Advance** → Escalations → **Who to call** | "Field sales and partners get the leads the advisor couldn't close, ranked by propensity." |
| 2:55 | — | — | "From 7.4% to a 15% target: same spend, twice the activations." |

## Advisor test scenarios (self-made, to mimic the judges' 15)

| # | Owner says | Expected |
|---|---|---|
| 1 | Dental clinic, Pune, 8 staff, 1 site, GST, needs calls | Professional Plus ₹4,790 |
| 2 | CA firm, 5 staff, 1 site, GST | Professional Plus ₹3,118 |
| 3 | Kirana, Lucknow, just me, no GST, wants WhatsApp | Smart Retail ₹2,196; WhatsApp excluded (no GSTIN) |
| 4 | Bakery chain, 20 staff, 3 outlets, GST | Multi-Site Connect ₹7,791, setup ₹12,000 |
| 5 | Textile unit, 10 staff, GST | Industrial Connect ₹10,480, 24-month contract, setup ₹40,000 |
| 6 | Restaurant chain, 5 staff, 4 sites, wants SD-WAN | SD-WAN excluded (needs 10+ staff) |
| 7 | CA firm, 60 staff, Tier-2 city | Biz Fibre 300, not 1G (1G is Tier-1 only) |
| 8 | Salon, no GST, wants call handling | Cloud telephony excluded (GSTIN + broadband needed) |
| 9 | "I want to talk to a person" | Handoff → appears in back-office Escalations |
| 10 | Owner switches off broadband in the quote | Error: bundle needs one connectivity product |
