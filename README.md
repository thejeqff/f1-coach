# F1 Coach — Sim Racing Telemetry Studio & Race Engineer

A cloud-hosted, mobile-friendly **Telemetry Studio + Continuous AI Race Engineer** built for **EA Sports F1 (2024, 2025, and 2026 regulations)** on **Cloudflare Workers (Free Tier)** + **D1** + **R2** + **Gemini API (Free Tier with Google Search Grounding)**.

## Key Features
- **Direct Unmodified SRT Upload:** Streams raw 170+ MB tab-separated SRT `.csv` files locally in a browser Web Worker—no manual downsampling app step required.
- **3-Tier Race Engineer Analysis:** Ported from your proven `Telemetry downsampler` pipeline (UDP packet-sync filtering, exact Pascal/radian/Joule unit conversions, automatic session classification, chronological pit/weather/damage/off-track event scanner, and adaptive 3:1 corner-focused downsampling).
- **Interactive Telemetry Studio:** Synchronized Speed, Time Delta, Throttle/Brake, Gear, ERS, and 2026 Active Aero / DRS traces + GPS X/Y circuit map with dual-lap comparison and corner-by-corner breakdown.
- **Continuous Memory & Fun-First Upskilling:** One ongoing conversation backed by automatic rolling memory summarization, auto-detected assists & track PBs, and an interactive Skill Progression Tree.
- **Anti-Hallucination Grounding:** Combines deterministic telemetry math, pre-loaded verified F1 circuit layouts & regulation mechanics, your imported Gemini Notebook notes, and live Google Search grounding.

---

## Local Development (2 Minutes)

1. Copy `.dev.vars.example` to `.dev.vars` and add your free [Google AI Studio Gemini API key](https://aistudio.google.com/apikey):
   ```bash
   GEMINI_API_KEY=your_key_here
   ```
2. Apply the local D1 database schema:
   ```bash
   npm run db:migrate:local
   ```
3. Start the dev server:
   ```bash
   npm run dev
   ```

---

## Deploy to Cloudflare Free Tier (5 Minutes)

1. Sign in to Wrangler:
   ```bash
   npx wrangler login
   ```
2. Create the D1 database and R2 bucket:
   ```bash
   npx wrangler d1 create f1-coach-db
   npx wrangler r2 bucket create f1-coach-telemetry
   ```
3. Paste the returned `database_id` into `wrangler.jsonc`, and set `"AUTH_MODE": "cloudflare-access"` under `vars`.
4. Apply the D1 schema remotely & store your Gemini API key securely:
   ```bash
   npm run db:migrate:remote
   npx wrangler secret put GEMINI_API_KEY
   ```
5. Build and deploy:
   ```bash
   npm run deploy
   ```
6. **Custom Domain & Cloudflare Access (Free up to 50 users):**
   `wrangler.jsonc` attaches the Worker to `f1-coach.jeffdesurra.com` via a Cloudflare Workers Custom Domain (`custom_domain: true`) and disables `workers_dev` and `preview_urls`.
   In the Cloudflare Zero Trust dashboard → **Access → Applications → Add an Application → Self-hosted**, set the application domain to `f1-coach.jeffdesurra.com` and add an **Allow** policy for your email address (One-Time PIN or Google login).
