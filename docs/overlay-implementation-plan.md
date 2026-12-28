# Phase 1 Implementation Plan — Pit Wall Coach Live Overlay (F1 25)

> **Status:** Implemented (`1824ea8`) and refined (`5464426`: 2x HUD scale at `560×940`, body-only damage markers excluding engine/PU/gearbox/ERS, and smooth green → yellow → orange → red tire wear gradient).

## Goal Description

Build **Phase 1** of the Pit Wall Coach in-game HUD overlay targeting **EA Sports F1 25** (with a sim-extensible telemetry contract so ACC and EA Sports WRC can plug into the same HUD in Phase 2).

Rather than creating a competing UDP listener (which would conflict on port `20777`), we extend the existing local receiver ([`tools/f1-udp-recorder.mjs`](../tools/f1-udp-recorder.mjs)) into a unified local telemetry hub that simultaneously:
1. Records completed sessions as Pit Wall Coach CSV files in your watched sync folder (with new explicit **Pause/Resume recording** support that keeps the live HUD updating — no SRT app needed).
2. Streams normalized live F1 25 telemetry snapshots at ~15 Hz over Server-Sent Events (`GET /stream`) and snapshot JSON (`GET /live`) on the existing local HTTP API (`http://127.0.0.1:20778`).

A dedicated, isolated **Electron desktop overlay** in `overlay/` connects to `127.0.0.1:20778` and renders a sleek, high-contrast HUD over F1 25 in Borderless Windowed mode:
- **Position, Size & Opacity**: Aligned **full left center** on the primary display at **60% default opacity** and **2x size** (`560×940`, capped to display height), keeping the driving sightline unobstructed while remaining easy to read at a glance.
- **Telemetry Panels (Imperial °F / lbs default, with °C / kg toggle)**:
  - **Track Status**: Weather icon + condition label, track temperature, air temperature, and safety car badge when active.
  - **Tire Status (FL / FR / RL / RR)**: Compound badge & tire age, wear % with smooth green → yellow → orange → red gradient, surface temperature, carcass (`tyresInnerTemp`) temperature, thermal color coding, and F1 25 blistering alerts.
  - **Car Status**: Fuel level (`lbs`/`kg`) + tank bar + **laps possible with current fuel load** (`m_fuelRemainingLaps`, plus Race +/- lap delta pill), and a **top-down F1 car SVG body-damage diagram** with color-coded visual markers for FL/FR wings, rear wing (+ DRS fault), floor, diffuser, sidepods, and wheel/brake damage (engine/PU/gearbox/ERS excluded).
- **Pit Wall Coach Controls**: Start/Stop UDP listener, Pause/Resume session recording, Move Overlay (drag + Reset Left-Center), Opacity slider (20%–100%), Unit toggle (°F/°C), Click-Through Lock/Unlock, Windows System Tray menu, and global hotkeys.

### System Architecture

```mermaid
flowchart LR
  F1["EA Sports F1 25\n(UDP 60Hz -> :20777)"] -->|"Direct Binary UDP"| Rec["tools/f1-udp-recorder.mjs\n(Pit Wall Coach Local Receiver + HTTP :20778)"]
  Sim["tools/f1-udp-simulator.mjs\n(Optional Dev/Test Feed)"] -.->|"Simulated UDP"| Rec
  Rec -->|"Session CSV (pauses on /pause)"| Folder["Watched Sync Folder\n-> Pit Wall Coach Cloud"]
  Rec -->|"HTTP /status /start /stop /pause /resume"| Web["Pit Wall Coach Web App\n(UdpListenerButton)"]
  Rec -->|"SSE /stream (15Hz) + Control API (:20778)"| Elec["overlay/ Electron App\n(Transparent Always-on-Top HUD)"]
```

---

## Key Requirements & Notes

- **Display Mode Requirement (Anti-Cheat Safe):** To avoid DLL/DirectX injection (which conflicts with EA Javelin Anti-Cheat in F1 25), the Electron overlay floats natively as an always-on-top desktop window. Set **F1 25 → Settings → Video Mode → Display Mode** to **Windowed (Fullscreen) / Borderless**.
- **One-Time Local Install for Overlay:** Because `overlay/` is isolated from the Cloudflare Worker package (`package.json`), running the desktop overlay locally requires a one-time `cd overlay && npm install` (installs `electron` only — zero runtime impact on `npm run build` or `wrangler deploy`).
- **Default Interaction & Global Hotkeys:**
  - Starts **Unlocked (Interactive)** so you can click Start/Stop/Pause, drag, or adjust opacity immediately; click **Lock** (or press `Ctrl+Shift+L`) when driving to enable full mouse click-through so clicks never steal focus from F1 25.
  - Global hotkeys work even while F1 25 has focus:
    - `Ctrl+Shift+O` — Show / Hide overlay
    - `Ctrl+Shift+L` — Toggle Click-Through Lock / Interactive
    - `Ctrl+Shift+M` — Toggle Move Mode
    - `Ctrl+Shift+P` — Pause / Resume CSV telemetry recording
    - `Ctrl+Shift+R` — Start / Stop UDP listener
  - A Windows **System Tray** icon also gives instant access to Lock, Move, Reset Left-Center, Opacity presets, Units, and Quit.

---

## Implementation Breakdown

### 1. Local F1 UDP Hub & Live Telemetry Stream (`tools/`)

#### [MODIFY] [`tools/f1-udp-recorder.mjs`](../tools/f1-udp-recorder.mjs)
Extend the zero-dependency Node.js receiver to extract the remaining F1 25 HUD fields, support manual recording pause/resume, and broadcast normalized live telemetry to the overlay:

1. **Enrich `decodeCarStatusPacket` (Packet ID 7)** — add offsets present in F1 24/25/26 `CarStatusData`:
   - `fuelMix` (`uint8` at `base + 2`: 0=Lean, 1=Standard, 2=Rich, 3=Max)
   - `pitLimiterStatus` (`uint8` at `base + 4`)
   - `fuelCapacity` (`float32` at `base + 9`, kg)
   - `fuelRemainingLaps` (`float32` at `base + 13`, laps possible with current fuel load)
2. **Enrich `decodeCarDamagePacket` (Packet ID 10)** — add remaining F1 24/25/26 `CarDamageData` fields:
   - `tyresDamage` (`uint8[4]` at `base + 16..19`)
   - `brakesDamage` (`uint8[4]` at `base + 20..23`)
   - `tyreBlisters` (`uint8[4]` at `base + 24..27`, F1 25+ only)
   - `engineBlown` (`uint8` at `dOff + 16`)
   - `engineSeized` (`uint8` at `dOff + 17`)
3. **Add `buildLiveF1TelemetrySnapshot(state)`** — returns a clean, sim-extensible JSON snapshot (wheels remapped from UDP `[RL, RR, FL, FR]` to display `[FL, FR, RL, RR]`):
   ```js
   {
     schemaVersion: 1,
     sim: "f1",
     packetFormat: 2025,
     timestamp: Date.now(),
     connected: true, // true when F1 packets arrived within last 3s
     gamePaused: false,
     inGarage: false,
     session: {
       trackName: "Silverstone",
       sessionType: 15,
       sessionLabel: "Race",
       currentLap: 4,
       totalLaps: 18,
       lapProgress: 0.42,
       safetyCarStatus: 0,
       safetyCarLabel: "None",
     },
     track: {
       weatherCode: 0,
       weatherLabel: "Clear",
       trackTempC: 34,
       airTempC: 22,
     },
     tires: {
       visualCompound: 16,
       compoundLabel: "Soft",
       compoundCode: "S",
       ageLaps: 4,
       // [FL, FR, RL, RR]
       wearPct: [10.4, 11.2, 14.0, 15.1],
       surfaceTempC: [95, 96, 100, 102],
       carcassTempC: [98, 99, 103, 104],
       damagePct: [0, 0, 0, 0],
       blisterPct: [0, 0, 0, 0],
       pressurePsi: [22.4, 22.4, 20.5, 20.5],
     },
     fuel: {
       inTankKg: 42.5,
       capacityKg: 110.0,
       remainingLaps: 15.2,      // m_fuelRemainingLaps (laps possible with current fuel load)
       raceDeltaLaps: 0.62,      // computed vs remaining race laps when totalLaps > 1, else null
       mix: 1,
     },
     damage: {
       flWing: 5,
       frWing: 0,
       rearWing: 0,
       floor: 0,
       diffuser: 0,
       sidepod: 0,
       gearbox: 0,
       engine: 0,
       drsFault: false,
       ersFault: false,
       engineBlown: false,
       engineSeized: false,
       brakes: [0, 0, 0, 0],
       tyres: [0, 0, 0, 0],
     }
   }
   ```
4. **Manual Recording Pause / Resume in `createF1RecorderController`**:
   - Adds `manualPaused` state (`pauseRecording()`, `resumeRecording()`).
   - While `manualPaused === true`, `handleMessage` still ingests UDP packets into `state` (keeping live HUD telemetry updating) while skipping CSV row writes and preventing idle timeout closure.
   - Uses `pendingManualResume` flag on `F1SessionState` so `paused` clears immediately on `/resume` while keeping lap-shift protection on the next frame.
   - Adds throttled subscriber registry (`subscribeLive(fn)`) at ~15 Hz (`66 ms`).
5. **Control HTTP Server (`createControlHttpServer`)**:
   - `POST /pause` and `POST /resume`
   - `GET /live` returning `{ status, telemetry }`
   - `GET /stream` (`text/event-stream` with initial `snapshot`, ~15 Hz `telemetry`, immediate `status`, and 1 Hz keepalive heartbeats)
   - Allows Electron `file://` (`origin === "null"`) alongside `f1-coach.jeffdesurra.com` and `localhost`/`127.0.0.1` in CORS headers.

#### [NEW] [`tools/f1-udp-simulator.mjs`](../tools/f1-udp-simulator.mjs)
Zero-dependency F1 25 binary UDP packet generator (`node tools/f1-udp-simulator.mjs --port 20777 --hz 20 --damage`) that starts tires fresh (`~0.5–2%` wear) and cycles evolving weather, tire warm-up/overheat/wear, fuel burn, and body/wing/floor/sidepod/DRS damage for testing without F1 25 open.

---

### 2. Pit Wall Coach Web Client Sync (`src/client/`)

#### [MODIFY] [`src/client/udpListener.ts`](../src/client/udpListener.ts)
- Added `manualPaused?: boolean` to `UdpListenerStatus`.
- Exported `pauseUdpRecording(baseUrl)` and `resumeUdpRecording(baseUrl)`.

#### [MODIFY] [`src/client/components/UdpListenerButton.tsx`](../src/client/components/UdpListenerButton.tsx)
- Displays `Rec Paused` label/tooltip when manually paused from the overlay while live HUD telemetry continues streaming.

---

### 3. Electron Desktop Overlay (`overlay/`)

Isolated sub-package under `overlay/` so the main Pit Wall Coach Vite/Cloudflare Worker build remains unaffected.

- [`overlay/package.json`](../overlay/package.json) — Private package (`pitwall-coach-overlay`) with `electron` devDependency.
- [`overlay/lib/overlayLayout.mjs`](../overlay/lib/overlayLayout.mjs) — Pure layout & config helpers (`560×940` default size, `0.60` opacity, `imperial` units, `computeLeftCenterBounds`, `clampWindowPosition`, `clampOpacity`).
- [`overlay/lib/telemetryFormat.mjs`](../overlay/lib/telemetryFormat.mjs) — Pure °F/lbs & °C/kg formatters, thermal windows, smooth `getWearColor` gradient (`0–20%` green → `45%` yellow → `58%` orange → `70%+` red), and body-only `getActiveDamageItems`.
- [`overlay/main.cjs`](../overlay/main.cjs) & [`overlay/preload.cjs`](../overlay/preload.cjs) — Frameless, transparent, always-on-top (`screen-saver`) window, click-through lock, drag-to-move mode, Reset Left-Center, system tray menu, global hotkeys, and persisted config.
- [`overlay/renderer/index.html`](../overlay/renderer/index.html), [`overlay/renderer/overlay.css`](../overlay/renderer/overlay.css), [`overlay/renderer/app.js`](../overlay/renderer/app.js) — 2x high-contrast HUD UI with neutral dark carbon engine cover/spine silhouette and color-coded body/aero/wheel damage markers.

---

### 4. Convenience Scripts & Documentation

- [`package.json`](../package.json) — Added `udp:recorder`, `udp:sim`, and `overlay` scripts.
- [`docs/telemetry-setup.md`](../docs/telemetry-setup.md) — Added **In-Game HUD Overlay (F1 25 — Phase 1)** setup, data flow, and hotkey guide.

---

## Verification Plan

### Automated Tests
1. `npm test` — Runs [`tests/f1Overlay.test.ts`](../tests/f1Overlay.test.ts) plus all existing tests:
   - F1 25 `CarStatusData` and `CarDamageData` decoding offsets.
   - `buildLiveF1TelemetrySnapshot()` wheel order remapping (`[FL, FR, RL, RR]`), fuel laps + race delta math, and weather/compound labeling.
   - `POST /pause`, `POST /resume`, `GET /live`, and `GET /stream` SSE behavior.
   - `overlay/lib/overlayLayout.mjs` 2x dimensions, left-center calculation, multi-display clamping, and opacity clamping.
   - `overlay/lib/telemetryFormat.mjs` Imperial/Metric formatting, smooth tire wear gradient, thermal windows, and body-only damage filtering.
2. `npm run typecheck` — Verifies TypeScript types.
3. `npm run build` — Confirms Cloudflare Worker + Vite production bundle builds cleanly.

### Manual Verification (Windows + F1 25)
1. Run `cd overlay && npm install` once.
2. Start the receiver: `node tools/f1-udp-recorder.mjs --out "C:\YourSyncFolder" --standby` (or active mode).
3. Launch the overlay: `npm run overlay`.
4. Confirm the HUD appears aligned **full left center** at **60% opacity** and **2x size**.
5. Launch **F1 25** in **Windowed (Fullscreen) / Borderless** mode, enable UDP Telemetry (`127.0.0.1:20777`, 60Hz), and verify live telemetry, body-only damage markers, smooth tire wear gradient progression, and `Ctrl+Shift+L` click-through lock while driving.

---

# Phase 2 Implementation — Multi-Sim Live Overlay (ACC + EA Sports WRC)

> **Status:** Implemented. Extends the unified UDP hub (`tools/f1-udp-recorder.mjs`) and Electron HUD (`overlay/`) so **Assetto Corsa Competizione (ACC)** and **EA Sports WRC** automatically stream into the same always-on-top overlay with sim-specific layouts and honest channel reporting.

## What Was Added in Phase 2

1. **ACC Live Telemetry (`tools/acc-shm-bridge.py`, `tools/acc-udp-protocol.mjs`)**:
   - Enriched `build_packet()` with `maxFuel`, `fuelEstLaps`, `fuelXLap`, `numLaps`, `timeLeft`, `tSurf` (I/M/O average fallback), `suspDmg`, `rain10`, and `rain30`.
   - Added `buildLiveAccTelemetrySnapshot(accState)` emitting `sim: "acc"` with pretty track/car names, rain + Track Grip + 10-min forecast + flag badges, 4-corner hot PSI / core temp / brake temp / optional wear (`100 - tW`), fuel volume (`L` / `gal`) + estimated laps, GT3 electronics (`TC`, `TC2`, `ABS`, `BB%`, `MAP`), and 5-zone GT3 body + 4-corner suspension damage.
2. **EA Sports WRC Live Telemetry & Unified Recording (`tools/wrc-udp-recorder.mjs`, `tools/f1-udp-recorder.mjs`)**:
   - Exported `isWrcUdpPacket()`, `WrcSessionState`, `matchWrcStageName()`, and `buildLiveWrcTelemetrySnapshot(wrcState)` (remapping WRC `[BL, BR, FL, FR]` → `[FL, FR, RL, RR]`, computing local-frame G-forces, and explicitly marking absent channels `track`, `tires`, `fuel`, and `damage` as `available: false`).
   - Integrated both ACC live streaming and EA Sports WRC recording + live streaming into `createF1RecorderController` on UDP `:20777` + SSE/HTTP `:20778` (including live HUD updates while CSV recording is manually paused).
3. **Adaptive Multi-Sim HUD (`overlay/`)**:
   - Auto-switches layout via `data-sim="f1" | "acc" | "ea_wrc"` and dynamically resizes window height.
   - **ACC GT3 view:** Track Grip + forecast badges, color-coded GT3 hot PSI windows (`26.0–27.0` dry / `29.5–30.5` wet), core + brake temps, volume fuel (`gal`/`L`) + burn rate, GT3 electronics strip, and top-down 5-zone GT3 SVG damage diagram.
   - **EA Sports WRC view:** Stage clock & remaining distance progress bar, rally cockpit (gear, speed in `MPH`/`KM/H`, RPM shift-light bar, live Throttle / Brake / Handbrake / Clutch / Steering inputs, G-forces), and 4-corner brake temps, wheel slip (`LOCK` / `SPIN` / `GRIP`), and suspension travel.
4. **Multi-Sim Simulator & Tests (`tools/f1-udp-simulator.mjs`, `package.json`, `tests/f1Overlay.test.ts`)**:
   - Added `--sim f1|acc|wrc` modes (`npm run udp:sim:acc` and `npm run udp:sim:wrc`).
   - Added Phase 2 regression tests covering ACC/WRC snapshot builders, packet discrimination, unified hub streaming/recording, and formatting/classification helpers.
