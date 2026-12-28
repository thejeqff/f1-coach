# Multi-Discipline Telemetry Setup — Pit Wall Coach

Pit Wall Coach supports **one single watched telemetry folder**. Drop exports from any game into that folder—the app auto-detects the format from each file's header/magic bytes, uploads new or upgraded sessions, and automatically organizes processed files into `Processed/<Game>/` subfolders.

> **Are previously processed files safe to delete?**
> Yes—once a file finishes uploading at full rate (`60hz` / native rate) and is moved into `Processed/<Game>/`, Pit Wall Coach stores the session summary, lap metrics, corner diagnostics, and full-rate compressed traces in Cloudflare D1 + R2. The only reason to keep raw originals is if you ever want to re-parse unmodeled raw channels (e.g., `exhaust_temp`, `force_feedback`) or analyze them in external software like MoTeC i2.
>
> **Re-parsing a previously processed file:** Move or copy it back into the **top-level** watched folder (with **Auto-Clean** enabled and write permission granted) or re-upload it manually via **Upload Telemetry**. Pit Wall Coach will re-parse and update the existing session in place—preserving your notes and manual edits—before moving it back into `Processed/<Game>/`.

---

## 1. EA Sports F1 (F1 24 / 25 / 26 / 27+)

You have **two** fully supported options:

### Option A — Direct UDP Receiver (Zero extra software / no SRT app required)
Pit Wall Coach includes a zero-dependency Node.js receiver (`tools/f1-udp-recorder.mjs`) that auto-detects F1 24, F1 25 (22-car), and F1 26 / F1 25 2026 Season Pack (24-car + Active Aero / Overtake) UDP packets and writes Pit Wall Coach CSV sessions straight into your watched sync folder:
1. In the game, open **Settings → Telemetry Settings**, enable **UDP Telemetry**, and point it at your PC's IP on port `20777` (60Hz recommended; consoles work over LAN too).
2. Run the receiver pointing at your watched sync folder (use `--standby` if you want it ready at Windows login and controlled from the **Start UDP** button in Pit Wall Coach or the live overlay):
   ```bash
   node tools/f1-udp-recorder.mjs --out "C:\YourSyncFolder" --port 20777 --standby
   ```
   *(Local HTTP + live SSE API runs on `http://127.0.0.1:20778` — customize with `--control-port` or disable with `--no-control`. No Steam or SRT app required, so your Steam Deck stays free.)*
3. Each completed session (`SEND`, new `SSTA` with a different `sessionUID`, `sessionUID` change, true restart, idle beyond `--pause-grace-ms`, or clicking Stop) saves atomically as `F1YYYY-<epoch>.csv` and uploads automatically. Mid-session pauses and pit garage visits stay inside the same session file (`--pause-grace-ms` defaults to 10 minutes).

### In-Game HUD Overlay (F1 25 · ACC · EA Sports WRC — Phase 1 & 2)
The desktop overlay lives in the isolated `overlay/` folder and reads live telemetry straight from the unified Pit Wall Coach receiver on `http://127.0.0.1:20778` (no second UDP port needed — automatically switches HUD layout across **F1 24/25/26**, **ACC**, and **EA Sports WRC**):
- **Data flow:** `F1 25 / ACC Bridge / EA WRC (UDP :20777)` → `tools/f1-udp-recorder.mjs` → `Overlay HUD (SSE/HTTP :20778)`
- **One-time install:**
  ```bash
  cd overlay && npm install
  ```
- **Run:**
  ```bash
  npm run overlay
  ```
  *(Tip: Test any sim without launching a game using `npm run udp:sim -- --damage` for F1 25, `npm run udp:sim:acc -- --damage` for ACC GT3, or `npm run udp:sim:wrc` for EA Sports WRC.)*
- **Display mode:** Set your sim's **Display Mode** to **Windowed (Fullscreen) / Borderless** so the transparent always-on-top HUD renders cleanly without any DLL/DirectX injection.
- **Defaults & adaptive sim panels:** Full left-center alignment at **70% opacity** and 2x size (`560×940`), Imperial units (`°F` / `lbs` / `gal` / `mph` / `mi`) with a Metric toggle (`°C` / `kg` / `L` / `km/h` / `km`), plus **Pit Wall Coach toggles** (Start/Stop UDP, Pause/Resume CSV recording while keeping the HUD live, Move, Lock click-through, Reset Left-Center, and Opacity slider):
  - **EA Sports F1 24/25/26:** Track Status (weather, track/air temp, SC/VSC), Tire Status (wear % with smooth green → red gradient, surface/carcass temp, compound/age, blistering), and Car Status (fuel load + estimated laps remaining + top-down F1 SVG body-only damage diagram).
  - **Assetto Corsa Competizione (ACC):** Track Status (rain, Track Grip pill, 10-min rain forecast, flags, track/air temp), GT3 Tires & Brakes (hot **PSI** color-coded to 26.0–27.0 dry / 29.5–30.5 wet target windows, core temp, brake temp, wear bar), Fuel (`gal`/`L` + laps est. + burn rate), GT3 Electronics strip (`TC`, `TC2`, `ABS`, `BB%`, `MAP`), and top-down **GT3 5-Zone Body + Suspension SVG** damage diagram.
  - **EA Sports WRC:** Stage Progress (stage name/clock, remaining distance, progress bar), Rally Cockpit (Speed, Gear, RPM shift-lights, live Throttle / Brake / Handbrake / Clutch / Steering bars, G-forces), and 4-Corner Brakes / Wheel Slip (`LOCK` / `SPIN` / `GRIP`) / Suspension travel — honestly noting that EA Sports WRC UDP does not emit tyre temps, wear, fuel, or damage.
- **Global hotkeys** (work while your sim is focused):
  - `Ctrl+Shift+O` — Show / Hide overlay
  - `Ctrl+Shift+L` — Lock / Unlock mouse click-through
  - `Ctrl+Shift+M` — Toggle Move Mode
  - `Ctrl+Shift+P` — Pause / Resume CSV recording
  - `Ctrl+Shift+R` — Start / Stop UDP listener

### Option B — Sim Racing Telemetry (SRT) `.csv` (Legacy / Optional)
1. Open **Sim Racing Telemetry (SRT)** and record your session as usual.
2. Export CSV files (`F12026-<timestamp>.csv`, `F12027-<timestamp>.csv`, etc.) directly into your watched sync folder.
3. Pit Wall Coach detects `F1YYYY-<epoch>.csv` automatically, applies the right regulation guide (including Active Aero & Overtake for 2026+), and discovers any new future-season columns automatically.

---

## 2. Assetto Corsa Competizione (ACC)

You have **three** fully supported options:

### Option A — Live Shared Memory → UDP Bridge (SRT replacement)
ACC's native UDP Broadcasting API (port `9000`) is a spectator/timing feed and does **not** include throttle, brake, steering, RPM, tyre temperatures/pressures, brake temps, suspension, or fuel. Full 60Hz+ telemetry lives in Windows Shared Memory (`Local\acpmf_*`).

Pit Wall Coach includes a zero-dependency Python 3 bridge (`tools/acc-shm-bridge.py`) that reads ACC Shared Memory and forwards compact JSON datagrams into the **same** UDP receiver (`tools/f1-udp-recorder.mjs`) controlled by the **Start UDP** button in Pit Wall Coach:
1. Run the unified UDP receiver (supports F1 24/25/26 and ACC simultaneously on port `20777`):
   ```bash
   node tools/f1-udp-recorder.mjs --out "C:\YourSyncFolder" --port 20777 --standby
   ```
2. On the Windows PC running ACC, start the bridge (Python stdlib only — no `pip install` needed):
   ```bash
   python tools/acc-shm-bridge.py --host 127.0.0.1 --port 20777 --hz 60
   ```
   *(Use `--setup-check` to verify struct sizes and ACC config, or `--print-once` to inspect one live packet.)*
3. Each completed session (session/track/car change, `ACC_OFF`, idle timeout, or clicking Stop) saves atomically as `ACC-<epoch>.csv` and uploads automatically. The bridge sends pause and pit-garage keepalives (with session metadata) so staying paused or in the garage keeps the same session file open until session exit or session change.

### Option B — Sim Racing Telemetry (SRT) `.csv`
- Export ACC sessions from SRT (`ACC-<timestamp>.csv`) straight into your watched sync folder.
- Pit Wall Coach parses the full 143-column ACC SRT schema: inverted clutch polarity, negated longitudinal G, hot tyre pressures (Pa → PSI), core tyre temps, brake temps, suspension travel (m → mm), ABS/TC interventions, setup parameters (`TC`, `TC Cut`, `ABS`, `Engine Map`, `Brake Bias`, brake pad compounds), 5-zone damage events, and auto-discovered channels (`turbo`, `water_temp`, etc.).

### Option C — Native MoTeC `.ld` + `.ldx` (Zero extra software!)
1. In ACC **Setup → Electronics**, set **Telemetry Laps** > 0 (e.g., 20).
2. ACC writes paired `.ld` + `.ldx` files to:
   `%USERPROFILE%\Documents\Assetto Corsa Competizione\MoTeC\`
3. To auto-sync them into your single Pit Wall Coach folder without copying, run an optional Windows directory junction (Administrator CMD or standard PowerShell):
   ```cmd
   mklink /J "C:\YourSyncFolder\ACC_MoTeC" "%USERPROFILE%\Documents\Assetto Corsa Competizione\MoTeC"
   ```
   Pit Wall Coach scans subfolders recursively, pairs matching `.ld` + `.ldx` files automatically, and moves both files together into `Processed\ACC\` after upload! *(If an `.ld` file is uploaded before its `.ldx` exists, re-syncing later automatically upgrades the session with lap beacons.)*

---

## 3. EA Sports WRC

EA Sports WRC does not write `.csv` or `.ld` files directly—instead, it broadcasts official UDP telemetry packets. Pit Wall Coach includes a zero-dependency Node.js recorder (`tools/wrc-udp-recorder.mjs`).

1. **One-time config setup** (writes `%USERPROFILE%\Documents\My Games\WRC\telemetry\config.json` on UDP port `20777`):
   ```bash
   node tools/wrc-udp-recorder.mjs --setup-wrc
   ```
2. **Record stages directly into your sync folder:**
   ```bash
   node tools/wrc-udp-recorder.mjs --out "C:\YourSyncFolder" --stage "Col de Turini" --car "Toyota GR Yaris Rally1" --class Rally1 --surface mixed
   ```
   *(All metadata flags like `--stage`, `--car`, `--class`, and `--surface` are optional—you can leave them blank and edit the session inside Pit Wall Coach or let stage-length hints auto-tag known stages.)*
3. Each completed stage or restart automatically saves atomically as `WRC-<stage>-<timestamp>.csv` with `# sim=ea_wrc` metadata headers.

> **Honest channel note:** EA Sports WRC UDP packets do **not** emit tyre temperatures, tyre pressures, or tyre wear. Pit Wall Coach flags those capabilities as unavailable so the AI coach never fabricates tyre temps for WRC runs.

---

## 4. Other & Future Sims (LMU, rF2, AC, AMS2, iRacing, etc.)

- **Le Mans Ultimate / rFactor 2 / AC (ACTI) / RBR (NGP) / iRacing (Mu):** Drop native MoTeC `.ld` (+ `.ldx`) pairs directly into the sync folder.
- **AMS2 / Assetto Corsa / Assetto Corsa EVO / PCARS 2 / Future SRT games:** Export TSV `.csv` from SRT. Unknown prefixes and unseen channels are automatically discovered and plotted!
- **MoTeC i2 CSV / Telemetry Tool / SimHub / Custom CSV:** Export `.csv` or `.tsv` with Speed, Time/Distance, Throttle, and Brake columns. Pit Wall Coach auto-detects delimiters, units (`m/s`, `mph`, `km/h`, `bar`/`kPa`/`Pa` → `PSI`), clutch polarity, and extra dynamic channels on the fly.
