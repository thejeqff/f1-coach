import type { RegulationYear } from "./types";

export interface TrackCornerRef {
  turn: string;
  name?: string;
  direction: "L" | "R" | "Chicane";
  type: "heavy-braking" | "medium" | "high-speed" | "hairpin" | "chicane";
  approx_dist_pct: number; // 0..1 along lap
  cue: string;
}

export interface TrackReference {
  city: string;
  circuit_name: string;
  country: string;
  length_m: number;
  turns_count: number;
  downforce_profile: "Low" | "Medium-Low" | "Medium" | "Medium-High" | "High";
  key_characteristics: string;
  corners: TrackCornerRef[];
}

/**
 * Verified F1 circuit layouts to prevent LLM hallucinations on turn numbers,
 * corner directions, and braking zones.
 */
export const TRACK_REFERENCES: Record<string, TrackReference> = {
  Zandvoort: {
    city: "Zandvoort",
    circuit_name: "Circuit Zandvoort",
    country: "Netherlands",
    length_m: 4259,
    turns_count: 14,
    downforce_profile: "High",
    key_characteristics:
      "Old-school, narrow, flowing circuit with banked corners (T3 Hugenholtzbocht and T14 Arie Luyendykbocht), gravel traps, and heavy front-left tyre loading.",
    corners: [
      { turn: "T1", name: "Tarzanbocht", direction: "R", type: "hairpin", approx_dist_pct: 0.09, cue: "Heavy braking from 300+ kph; late apex opens exit toward T2." },
      { turn: "T2-T3", name: "Gerlachbocht / Hugenholtzbocht", direction: "L", type: "medium", approx_dist_pct: 0.21, cue: "Banked left-hander; trail brake in and use the banking to carry exit speed up the hill." },
      { turn: "T4-T6", name: "Hunserug / Scheivlak Approach", direction: "R", type: "high-speed", approx_dist_pct: 0.34, cue: "Blind crest into fast right; smooth steering to avoid snap oversteer." },
      { turn: "T7", name: "Scheivlak", direction: "R", type: "high-speed", approx_dist_pct: 0.44, cue: "Fast downhill right; brief lift/brush brake, hug the inside kerb." },
      { turn: "T8-T9", name: "Mastersbocht / Marlborobocht", direction: "R", type: "medium", approx_dist_pct: 0.57, cue: "Medium-speed double right; patience on throttle to protect rear tyres." },
      { turn: "T10", name: "Renaultbocht", direction: "L", type: "medium", approx_dist_pct: 0.68, cue: "Tightening left; brake straight before turning in." },
      { turn: "T11-T12", name: "Hans Ernst Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.78, cue: "Heavy braking right-left chicane; sacrifice T11 slightly for a strong T12 exit." },
      { turn: "T13", name: "Kumhobocht", direction: "R", type: "medium", approx_dist_pct: 0.87, cue: "Medium right leading onto the banked final corner; keep car settled." },
      { turn: "T14", name: "Arie Luyendykbocht", direction: "R", type: "high-speed", approx_dist_pct: 0.94, cue: "18-degree banked flat-out right onto the main straight." },
    ],
  },
  Melbourne: {
    city: "Melbourne",
    circuit_name: "Albert Park Circuit",
    country: "Australia",
    length_m: 5278,
    turns_count: 14,
    downforce_profile: "Medium-High",
    key_characteristics:
      "Fast semi-street circuit with heavy traction zones, bumpy kerbs, and the ultra-fast T9-T10 chicane.",
    corners: [
      { turn: "T1-T2", name: "Jones / Brabham", direction: "Chicane", type: "chicane", approx_dist_pct: 0.08, cue: "Right-left chicane; ride T1 kerb lightly and maximize T2 exit onto the straight." },
      { turn: "T3-T4", name: "Sports Centre", direction: "R", type: "heavy-braking", approx_dist_pct: 0.25, cue: "Heavy braking right-hander into flowing left T4; avoid front-right lockup." },
      { turn: "T5", name: "Turn 5", direction: "R", type: "high-speed", approx_dist_pct: 0.35, cue: "Fast flat/near-flat right; keep smooth steering." },
      { turn: "T6-T7", name: "Turn 6-7", direction: "R", type: "medium", approx_dist_pct: 0.44, cue: "Quick right-hander with exit kerb; avoid bottoming out or snapping on exit." },
      { turn: "T9-T10", name: "Lakeside Chicane", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.65, cue: "High-speed left-right; slight lift/tap brake for T9, stay off aggressive sausage kerbs." },
      { turn: "T11", name: "Waite", direction: "L", type: "heavy-braking", approx_dist_pct: 0.78, cue: "Hard braking 90-degree left; trail brake to rotate the nose." },
      { turn: "T12", name: "Turn 12", direction: "R", type: "medium", approx_dist_pct: 0.85, cue: "Medium right; keep car tight to set up T13." },
      { turn: "T13", name: "Ascari", direction: "R", type: "heavy-braking", approx_dist_pct: 0.90, cue: "Slow right-hander; late apex for traction." },
      { turn: "T14", name: "Prost", direction: "L", type: "medium", approx_dist_pct: 0.95, cue: "Final left onto start/finish; progressive throttle to avoid wall on exit." },
    ],
  },
  Suzuka: {
    city: "Suzuka",
    circuit_name: "Suzuka International Racing Course",
    country: "Japan",
    length_m: 5807,
    turns_count: 18,
    downforce_profile: "High",
    key_characteristics:
      "Figure-eight technical masterpiece. Rhythm through the Esses (T3-T7) and commitment through Degners, Spoon, and 130R define lap time.",
    corners: [
      { turn: "T1-T2", name: "First Curve", direction: "R", type: "high-speed", approx_dist_pct: 0.10, cue: "Fast entry into T1, trail braking deeply into the slower T2." },
      { turn: "T3-T6", name: "The Esses", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.22, cue: "Rhythmic L-R-L-R; stay ahead of the rhythm—missing one apex ruins the next three." },
      { turn: "T7", name: "Dunlop Curve", direction: "L", type: "high-speed", approx_dist_pct: 0.32, cue: "Long uphill left; full throttle or tiny lift depending on fuel/tyres." },
      { turn: "T8-T9", name: "Degner 1 & 2", direction: "R", type: "medium", approx_dist_pct: 0.42, cue: "Fast T8 right, then hard brake in a straight line for tight T9 right; watch exit gravel." },
      { turn: "T11", name: "Hairpin", direction: "R", type: "hairpin", approx_dist_pct: 0.53, cue: "Slowest corner; brake straight, rotate on trail brake, clean exit." },
      { turn: "T13-T14", name: "Spoon Curve", direction: "L", type: "medium", approx_dist_pct: 0.68, cue: "Double-apex left; sacrifice T13 entry slightly so T14 exit onto the back straight is huge." },
      { turn: "T15", name: "130R", direction: "L", type: "high-speed", approx_dist_pct: 0.85, cue: "Iconic flat-out left-hander; smooth single steering input." },
      { turn: "T16-T17", name: "Casio Triangle", direction: "Chicane", type: "chicane", approx_dist_pct: 0.92, cue: "Heavy braking right-left chicane; watch rear locking and kerb bounce." },
    ],
  },
  Jeddah: {
    city: "Jeddah",
    circuit_name: "Jeddah Corniche Circuit",
    country: "Saudi Arabia",
    length_m: 6174,
    turns_count: 27,
    downforce_profile: "Medium-Low",
    key_characteristics:
      "Fastest street circuit on the calendar. Blind walls, flowing high-speed sweeps, and three long flat-out sectors.",
    corners: [
      { turn: "T1-T2", name: "Turn 1-2 Chicane", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.08, cue: "Hard braking left-right; clip inside kerbs cleanly for exit speed." },
      { turn: "T4-T10", name: "High-Speed Esses", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.28, cue: "Blind flowing sweeps; stay tight to inside walls and keep inputs calm." },
      { turn: "T13", name: "Banked Hairpin", direction: "L", type: "hairpin", approx_dist_pct: 0.47, cue: "12-degree banked left hairpin; trail brake deep and get on power early." },
      { turn: "T22-T23", name: "Fast Left-Right Chicane", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.72, cue: "Huge commitment; short lift/brake for T22, avoid wall on T23 exit." },
      { turn: "T27", name: "Final Hairpin", direction: "L", type: "hairpin", approx_dist_pct: 0.90, cue: "Heavy braking left hairpin onto main straight; do not lock inside front." },
    ],
  },
  Miami: {
    city: "Miami",
    circuit_name: "Miami International Autodrome",
    country: "USA",
    length_m: 5412,
    turns_count: 19,
    downforce_profile: "Medium",
    key_characteristics:
      "Mix of long straights, high-speed Sector 1 sweeps, and the ultra-tight slow T14-T16 chicane under the overpass.",
    corners: [
      { turn: "T1", name: "Turn 1", direction: "R", type: "heavy-braking", approx_dist_pct: 0.07, cue: "Heavy braking right; watch exit kerb." },
      { turn: "T4-T8", name: "Sweeping Esses", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.25, cue: "High-speed rhythm leading into long tightening left T7-T8." },
      { turn: "T11-T13", name: "Overpass Entry", direction: "L", type: "heavy-braking", approx_dist_pct: 0.56, cue: "Hard braking left into quick right-left." },
      { turn: "T14-T15", name: "Tight Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.64, cue: "Very slow uphill left-right; patience and zero kerb hopping." },
      { turn: "T17", name: "Back Straight Hairpin", direction: "L", type: "hairpin", approx_dist_pct: 0.87, cue: "Biggest braking zone after long straight; late apex for traction." },
    ],
  },
  Montreal: {
    city: "Montreal",
    circuit_name: "Circuit Gilles-Villeneuve",
    country: "Canada",
    length_m: 4361,
    turns_count: 14,
    downforce_profile: "Medium-Low",
    key_characteristics:
      "Classic stop-start circuit: heavy braking, kerb riding through chicanes, traction out of T10 hairpin, and the Wall of Champions.",
    corners: [
      { turn: "T1-T2", name: "Senna S", direction: "Chicane", type: "medium", approx_dist_pct: 0.09, cue: "Quick left into long right hairpin T2; focus on T2 exit." },
      { turn: "T3-T4", name: "Turn 3-4 Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.23, cue: "Fast right-left kerb chicane; stay off exit wall." },
      { turn: "T6-T7", name: "Turn 6-7 Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.41, cue: "Heavy braking left-right; ride kerbs smoothly." },
      { turn: "T8-T9", name: "Turn 8-9 Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.57, cue: "Medium-speed right-left; watch rear stability on kerb exit." },
      { turn: "T10", name: "L'Epingle Hairpin", direction: "R", type: "hairpin", approx_dist_pct: 0.72, cue: "Hardest braking zone; straight-line brake, smooth traction onto back straight." },
      { turn: "T13-T14", name: "Wall of Champions Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.93, cue: "Heavy braking right-left; keep off high T14 kerb to avoid bouncing into the right wall." },
    ],
  },
  Monaco: {
    city: "Monaco",
    circuit_name: "Circuit de Monaco",
    country: "Monaco",
    length_m: 3337,
    turns_count: 19,
    downforce_profile: "High",
    key_characteristics:
      "Ultimate precision street circuit. Max downforce, soft mechanical grip, zero margin for error, and rhythm over raw bravery.",
    corners: [
      { turn: "T1", name: "Sainte Devote", direction: "R", type: "heavy-braking", approx_dist_pct: 0.08, cue: "Bumpy braking zone uphill right; avoid locking fronts." },
      { turn: "T3-T4", name: "Massenet / Casino", direction: "L", type: "medium", approx_dist_pct: 0.25, cue: "Long sweeping left into blind right; watch bump on T4 exit." },
      { turn: "T5", name: "Mirabeau Haute", direction: "R", type: "heavy-braking", approx_dist_pct: 0.35, cue: "Steep downhill braking right; easy to lock front-left." },
      { turn: "T6", name: "Fairmont Hairpin", direction: "L", type: "hairpin", approx_dist_pct: 0.42, cue: "Slowest corner in F1 (1st gear); full lock, smooth throttle." },
      { turn: "T8", name: "Portier", direction: "R", type: "medium", approx_dist_pct: 0.51, cue: "Crucial exit speed into the Tunnel." },
      { turn: "T10-T11", name: "Nouvelle Chicane", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.67, cue: "Bumpy braking out of the tunnel; brake straight on the left." },
      { turn: "T12", name: "Tabac", direction: "L", type: "high-speed", approx_dist_pct: 0.74, cue: "Fast left; brush brake and kiss the inside barrier." },
      { turn: "T13-T16", name: "Swimming Pool", direction: "Chicane", type: "chicane", approx_dist_pct: 0.82, cue: "Flat-out L-R then heavy-brake R-L; clip T15 kerb carefully." },
      { turn: "T18", name: "La Rascasse", direction: "R", type: "hairpin", approx_dist_pct: 0.92, cue: "Tight right; late apex and clean drive into Anthony Noghes (T19)." },
    ],
  },
  Barcelona: {
    city: "Barcelona",
    circuit_name: "Circuit de Barcelona-Catalunya",
    country: "Spain",
    length_m: 4657,
    turns_count: 14,
    downforce_profile: "High",
    key_characteristics:
      "The classic aero benchmark track with long loaded right-handers (T3, T9) that punish front-left tyres.",
    corners: [
      { turn: "T1-T2", name: "Elf", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.14, cue: "Heavy braking right-left at end of long straight." },
      { turn: "T3", name: "Renault", direction: "R", type: "high-speed", approx_dist_pct: 0.25, cue: "Long high-G right-hander; smooth steering saves front-left tyre." },
      { turn: "T4", name: "Repsol", direction: "R", type: "medium", approx_dist_pct: 0.36, cue: "Trail-braking downhill right; avoid running wide." },
      { turn: "T5", name: "Seat", direction: "L", type: "hairpin", approx_dist_pct: 0.46, cue: "Slow downhill left; easy to lock inside front." },
      { turn: "T7-T8", name: "Wurth", direction: "Chicane", type: "medium", approx_dist_pct: 0.56, cue: "Uphill left-right; carry speed onto T9 approach." },
      { turn: "T9", name: "Campsa", direction: "R", type: "high-speed", approx_dist_pct: 0.65, cue: "Blind cresting fast right; huge lap time if committed." },
      { turn: "T10", name: "La Caixa", direction: "L", type: "heavy-braking", approx_dist_pct: 0.78, cue: "Heavy braking sweeping left; trail brake to apex." },
      { turn: "T13-T14", name: "Final Sweeps", direction: "R", type: "high-speed", approx_dist_pct: 0.91, cue: "Fast double right onto main straight; stay smooth to keep aero planted." },
    ],
  },
  "Mexico City": {
    city: "Mexico City",
    circuit_name: "Autodromo Hermanos Rodriguez",
    country: "Mexico",
    length_m: 4304,
    turns_count: 17,
    downforce_profile: "High",
    key_characteristics:
      "High altitude (~2,200m) means thin air: run maximum wing angles yet still feel low grip and long braking zones.",
    corners: [
      { turn: "T1-T3", name: "Moises Solana Chicane", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.20, cue: "Massive braking zone from 340+ kph; brake early in thin air." },
      { turn: "T4-T6", name: "Turn 4-6", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.42, cue: "Hard braking left into tight right-left; smooth traction." },
      { turn: "T7-T11", name: "High-Speed Esses", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.65, cue: "Flowing sweeps; clip inside kerbs without unsettling the floor." },
      { turn: "T12-T15", name: "Foro Sol Stadium", direction: "Chicane", type: "medium", approx_dist_pct: 0.84, cue: "Slow technical stadium section; trail brake T12 and maximize T16-T17 exit." },
    ],
  },
  Spielberg: {
    city: "Spielberg",
    circuit_name: "Red Bull Ring",
    country: "Austria",
    length_m: 4318,
    turns_count: 10,
    downforce_profile: "Medium",
    key_characteristics:
      "Short, punchy mountain circuit with big elevation changes, heavy uphill braking (T1, T3), and strict track-limit kerbs at T9-T10.",
    corners: [
      { turn: "T1", name: "Niki Lauda Kurve", direction: "R", type: "heavy-braking", approx_dist_pct: 0.12, cue: "Uphill braking lets you brake slightly later; avoid exit sausage kerbs." },
      { turn: "T3", name: "Remus", direction: "R", type: "hairpin", approx_dist_pct: 0.36, cue: "Steep uphill right hairpin; crucial traction onto downhill straight." },
      { turn: "T4", name: "Schlossgold", direction: "R", type: "heavy-braking", approx_dist_pct: 0.56, cue: "Downhill braking right; easy to lock front-right, brake earlier than T3." },
      { turn: "T6-T7", name: "Rauch / Wurth", direction: "L", type: "high-speed", approx_dist_pct: 0.72, cue: "Fast double left; carry apex speed, respect gravel on exit." },
      { turn: "T9-T10", name: "Rindt / Red Bull Mobile", direction: "R", type: "high-speed", approx_dist_pct: 0.90, cue: "Fast double right; watch track limits on both exits." },
    ],
  },
  Spa: {
    city: "Spa",
    circuit_name: "Circuit de Spa-Francorchamps",
    country: "Belgium",
    length_m: 7004,
    turns_count: 19,
    downforce_profile: "Medium-Low",
    key_characteristics:
      "Longest track on the calendar. Setup compromise between Sector 1/3 straight-line speed and Sector 2 high-speed downforce.",
    corners: [
      { turn: "T1", name: "La Source", direction: "R", type: "hairpin", approx_dist_pct: 0.05, cue: "Tight hairpin; late apex and clean traction for the entire Kemmel run." },
      { turn: "T2-T4", name: "Eau Rouge / Raidillon", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.14, cue: "Flat-out uphill L-R-L; clip bottom left cleanly so you don't scrub speed at the crest." },
      { turn: "T5-T7", name: "Les Combes", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.30, cue: "Heavy braking right-left-right after Kemmel Straight." },
      { turn: "T8", name: "Bruxelles (Rivage)", direction: "R", type: "hairpin", approx_dist_pct: 0.39, cue: "Long downhill right; trail brake and stay patient on throttle." },
      { turn: "T10", name: "Pouhon", direction: "L", type: "high-speed", approx_dist_pct: 0.52, cue: "Double-apex downhill high-speed left; brief lift/downshift, huge commitment." },
      { turn: "T12-T14", name: "Fagnes / Stavelot", direction: "Chicane", type: "medium", approx_dist_pct: 0.67, cue: "Right-left then crucial T14 exit onto the full-throttle Sector 3." },
      { turn: "T17", name: "Blanchimont", direction: "L", type: "high-speed", approx_dist_pct: 0.87, cue: "Flat-out left-hander into final braking zone." },
      { turn: "T18-T19", name: "Bus Stop Chicane", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.96, cue: "Heavy braking right-left; smooth throttle on T19 exit." },
    ],
  },
};

export function getTrackReference(trackCity: string): TrackReference | null {
  if (TRACK_REFERENCES[trackCity]) return TRACK_REFERENCES[trackCity];
  const lower = trackCity.toLowerCase();
  for (const [k, v] of Object.entries(TRACK_REFERENCES)) {
    if (k.toLowerCase() === lower || v.circuit_name.toLowerCase().includes(lower)) {
      return v;
    }
  }
  return null;
}

export function getRegulationMechanicsGuide(regYear: RegulationYear): string {
  const yearNum = Number.parseInt(String(regYear || "2026"), 10);
  if (Number.isFinite(yearNum) && yearNum >= 2026) {
    const lines = [
      `EA Sports F1 — ${regYear} Regulations Mechanics:`,
      "- Active Aero replaces classic DRS: X-Mode (low drag straight-line mode, activeAero_mode=1) is available on designated straights for ALL cars; Z-Mode (high downforce cornering mode, activeAero_mode=0) engages for braking/corners.",
      "- Manual Overtake Mode (overtake=1) replaces the DRS overtaking boost when within 1 second, granting extra electrical power deployment.",
      "- Power Unit: 50/50 ICE & MGU-K split (no MGU-H), higher electrical harvest/deploy dynamics — managing battery (ers_store_pct) and per-lap harvest limit (ers_harv_limit in MJ) is critical.",
      "- Narrower, lighter cars with slightly less peak ground-effect downforce than 2024/2025, making braking stability and traction modulation even more rewarding.",
    ];
    if (yearNum > 2026) {
      lines.push(
        `- Note: ${regYear} is newer than the built-in 2026 reference. Rely on the session's discovered telemetry channels and verify any ${regYear}-specific rule tweaks via live Google Search grounding rather than assuming 2026 rules didn't change.`
      );
    }
    return lines.join("\n");
  }
  return [
    `EA Sports F1 — ${regYear || "Ground-Effect Era"} Regulations Mechanics:`,
    "- Classic DRS (drs=1) opens rear wing flap in DRS zones during Quali/TT or within 1s in Race.",
    "- Ground-effect era cars with both MGU-K and MGU-H harvesting (4 MJ battery store, 4 MJ/lap deploy cap).",
    "- Optimal dry tyre carcass temperatures: typically ~90-105°C (Softs prefer slightly cooler ~90-100°C, Hards handle ~95-108°C). Overheating >110°C causes rapid grip loss and rear snap.",
  ].join("\n");
}

export const F1_2026_CALENDAR = `VERIFIED 2026 FIA FORMULA 1 WORLD CHAMPIONSHIP CALENDAR (24 Rounds, source: FIA / Formula1.com):
1. R1 (Mar 6–8): Australian GP — Melbourne
2. R2 (Mar 13–15): Chinese GP — Shanghai (Sprint)
3. R3 (Mar 27–29): Japanese GP — Suzuka
4. R4 (Apr 10–12): Bahrain GP — Sakhir
5. R5 (Apr 17–19): Saudi Arabian GP — Jeddah
6. R6 (May 1–3): Miami GP — Miami (Sprint)
7. R7 (May 22–24): Canadian GP — Montreal (Sprint)
8. R8 (Jun 5–7): Monaco GP — Monte Carlo
9. R9 (Jun 12–14): Barcelona-Catalunya GP — Barcelona
10. R10 (Jun 26–28): Austrian GP — Spielberg
11. R11 (Jul 3–5): British GP — Silverstone (Sprint)
12. R12 (Jul 17–19): Belgian GP — Spa-Francorchamps
13. R13 (Jul 24–26): Hungarian GP — Budapest
14. R14 (Aug 21–23): Dutch GP — Zandvoort (Sprint)
15. R15 (Sep 4–6): Italian GP — Monza
16. R16 (Sep 11–13): Spanish GP — Madrid (Madring circuit debut)
17. R17 (Sep 25–27): Azerbaijan GP — Baku (Saturday Race)
18. R18 (Oct 9–11): Singapore GP — Singapore (Sprint)
19. R19 (Oct 23–25): United States GP — Austin (COTA)
20. R20 (Oct 30–Nov 1): Mexico City GP — Mexico City
21. R21 (Nov 6–8): Sao Paulo GP — Interlagos
22. R22 (Nov 19–21): Las Vegas GP — Las Vegas
23. R23 (Nov 27–29): Qatar GP — Lusail
24. R24 (Dec 4–6): Abu Dhabi GP — Yas Marina`;

export const SETUP_MECHANICS_GUIDE = `EA Sports F1 Setup Reference:
- Wings (Front/Rear): Higher front relative to rear = sharper turn-in / more oversteer. Higher rear = more traction & high-speed stability.
- On-Throttle Differential: Lower (50-55%) = better traction and smoother exit; Higher (70%+) = sharper exit rotation but higher wheelspin risk.
- Off-Throttle Differential: Lower = more entry rotation off-power; Higher = more entry stability.
- Brake Bias: Higher front % (56-60%) = more braking stability, risk of front lockups; Lower (53-55%) = better rotation into apex, risk of rear locking.
- Tyre Pressures: Higher PSI = quicker warm-up and higher peak temps; Lower PSI = cooler carcass temps on high-load tracks.`;
