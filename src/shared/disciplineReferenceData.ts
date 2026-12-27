import {
  F1_2026_CALENDAR,
  getRegulationMechanicsGuide,
  SETUP_MECHANICS_GUIDE,
  TRACK_REFERENCES,
  type TrackReference,
} from "./f1ReferenceData";
import type { RacingDiscipline, SurfaceType } from "./types";

export { F1_2026_CALENDAR, getRegulationMechanicsGuide, SETUP_MECHANICS_GUIDE, TRACK_REFERENCES };
export type { TrackReference };

export const GT_TRACK_REFERENCES: Record<string, TrackReference> = {
  Monza: {
    city: "Monza",
    circuit_name: "Autodromo Nazionale Monza",
    country: "Italy",
    length_m: 5793,
    turns_count: 11,
    downforce_profile: "Low",
    key_characteristics:
      "Temple of Speed: long full-throttle straights, massive braking zones into chicanes, heavy kerb riding, and low-drag setups.",
    corners: [
      { turn: "T1-T2", name: "Variante del Rettifilo", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.14, cue: "Brake hard in a straight line from top speed; prioritize T2 exit." },
      { turn: "T3", name: "Curva Grande", direction: "R", type: "high-speed", approx_dist_pct: 0.25, cue: "Flat-out sweeping right; keep steering smooth to avoid scrubbing speed." },
      { turn: "T4-T5", name: "Variante della Roggia", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.36, cue: "Hard braking left-right; ride kerbs cleanly without unsettling suspension." },
      { turn: "T6", name: "Lesmo 1", direction: "R", type: "medium", approx_dist_pct: 0.45, cue: "Trail brake into the camber and carry mid-corner momentum." },
      { turn: "T7", name: "Lesmo 2", direction: "R", type: "medium", approx_dist_pct: 0.51, cue: "Slightly tighter right; clip inside kerb and nail exit toward Serraglio." },
      { turn: "T8-T10", name: "Variante Ascari", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.69, cue: "Fast L-R-L flowing chicane; T8 entry sets up flat T9-T10 exit onto back straight." },
      { turn: "T11", name: "Parabolica (Alboreto)", direction: "R", type: "high-speed", approx_dist_pct: 0.89, cue: "Long accelerating right-hander; trail brake deep, then unwind smoothly onto main straight." },
    ],
  },
  Silverstone: {
    city: "Silverstone",
    circuit_name: "Silverstone Grand Prix Circuit",
    country: "United Kingdom",
    length_m: 5891,
    turns_count: 18,
    downforce_profile: "Medium-High",
    key_characteristics:
      "Fast, flowing ex-airfield circuit rewarding high-speed aero balance, commitment through Maggotts/Becketts, and front-left tyre management.",
    corners: [
      { turn: "T1-T2", name: "Abbey / Farm", direction: "R", type: "high-speed", approx_dist_pct: 0.08, cue: "Fast right entry into flat left; keep minimum speed high." },
      { turn: "T3-T4", name: "Village / The Loop", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.16, cue: "Slow right-left complex; late apex on Loop for Wellington Straight drive." },
      { turn: "T6-T7", name: "Brooklands / Luffield", direction: "Chicane", type: "medium", approx_dist_pct: 0.31, cue: "Trail brake deep into Brooklands left, then patient long right around Luffield." },
      { turn: "T9", name: "Copse", direction: "R", type: "high-speed", approx_dist_pct: 0.48, cue: "Ultra-fast blind right; minimal lift/brake, stay wide on entry." },
      { turn: "T10-T14", name: "Maggotts / Becketts / Chapel", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.62, cue: "Iconic high-speed L-R-L-R; sacrifice mid-complex slightly for huge Chapel exit onto Hangar Straight." },
      { turn: "T15", name: "Stowe", direction: "R", type: "high-speed", approx_dist_pct: 0.78, cue: "Fast downhill braking right; trail brake gently to keep rear planted." },
      { turn: "T16-T17", name: "Vale / Club", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.90, cue: "Heavy braking left-right onto start/finish straight." },
    ],
  },
  Imola: {
    city: "Imola",
    circuit_name: "Autodromo Enzo e Dino Ferrari",
    country: "Italy",
    length_m: 4909,
    turns_count: 19,
    downforce_profile: "Medium-High",
    key_characteristics:
      "Old-school anti-clockwise Italian circuit with aggressive kerbs, steep elevation changes, heavy braking, and narrow gravel runoff.",
    corners: [
      { turn: "T2-T4", name: "Tamburello Chicane", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.18, cue: "Fast L-R-L chicane; ride kerbs decisively without bouncing the rear." },
      { turn: "T5-T6", name: "Villeneuve Chicane", direction: "Chicane", type: "medium", approx_dist_pct: 0.29, cue: "Medium-speed left-right setting up the Tosa hairpin." },
      { turn: "T7", name: "Tosa", direction: "L", type: "hairpin", approx_dist_pct: 0.37, cue: "Uphill hairpin; trail brake deep, rotate cleanly, strong exit up the hill." },
      { turn: "T9", name: "Piratella", direction: "L", type: "high-speed", approx_dist_pct: 0.49, cue: "Fast downhill cresting left; brush brake to settle nose before turn-in." },
      { turn: "T11-T13", name: "Acque Minerali", direction: "R", type: "heavy-braking", approx_dist_pct: 0.59, cue: "Downhill plunge into double right; avoid locking fronts and commit uphill on exit." },
      { turn: "T14-T15", name: "Variante Alta", direction: "Chicane", type: "chicane", approx_dist_pct: 0.72, cue: "Steep kerb-hopping chicane; keep wheels straight over high sausage kerbs." },
      { turn: "T17-T18", name: "Rivazza 1 & 2", direction: "L", type: "heavy-braking", approx_dist_pct: 0.88, cue: "Steep downhill braking into T17 left, hug inside for T18 exit onto main straight." },
    ],
  },
  "Brands Hatch": {
    city: "Brands Hatch",
    circuit_name: "Brands Hatch GP Circuit",
    country: "United Kingdom",
    length_m: 3916,
    turns_count: 9,
    downforce_profile: "Medium-High",
    key_characteristics:
      "Dramatic elevation changes, blind crests, cambered corners, and zero room for error on the fast GP woodland loop.",
    corners: [
      { turn: "T1", name: "Paddock Hill Bend", direction: "R", type: "high-speed", approx_dist_pct: 0.10, cue: "Steep plunging blind right; brake straight at the crest and let compression catch the car." },
      { turn: "T2", name: "Druids", direction: "R", type: "hairpin", approx_dist_pct: 0.22, cue: "Uphill hairpin; brake late uphill, rotate smoothly, clean drive down to Graham Hill." },
      { turn: "T3", name: "Graham Hill Bend", direction: "L", type: "medium", approx_dist_pct: 0.30, cue: "Downhill off-camber left; avoid trailing too hard and snapping the rear." },
      { turn: "T4", name: "Surtees", direction: "L", type: "medium", approx_dist_pct: 0.42, cue: "Late-apex left feeding straight onto Pilgrim's Drop." },
      { turn: "T5", name: "Hawthorn", direction: "R", type: "high-speed", approx_dist_pct: 0.56, cue: "Blind fast right after the drop; smooth steering entry." },
      { turn: "T6", name: "Westfield", direction: "R", type: "high-speed", approx_dist_pct: 0.67, cue: "Fast undulating right; brief lift/brush brake." },
      { turn: "T7", name: "Sheene Curve", direction: "R", type: "medium", approx_dist_pct: 0.77, cue: "Late-apex right guarding against exit grass." },
      { turn: "T8", name: "Stirlings", direction: "L", type: "medium", approx_dist_pct: 0.85, cue: "Sharp left; keep car tight to line up Clark Curve." },
      { turn: "T9", name: "Clark Curve", direction: "R", type: "medium", approx_dist_pct: 0.93, cue: "Accelerating right onto Brabham Straight; carry exit speed." },
    ],
  },
  Bathurst: {
    city: "Bathurst",
    circuit_name: "Mount Panorama Circuit",
    country: "Australia",
    length_m: 6213,
    turns_count: 23,
    downforce_profile: "Medium-Low",
    key_characteristics:
      "Legendary mountain street-like track combining two huge straights with a breathtaking concrete-walled mountain section.",
    corners: [
      { turn: "T1", name: "Hell Corner", direction: "L", type: "heavy-braking", approx_dist_pct: 0.05, cue: "90° left up Mountain Straight; prioritize exit traction." },
      { turn: "T2", name: "Griffin's Bend", direction: "R", type: "medium", approx_dist_pct: 0.24, cue: "Uphill cresting right; clip inside wall gently." },
      { turn: "T3-T4", name: "The Cutting", direction: "L", type: "hairpin", approx_dist_pct: 0.30, cue: "Steep blind uphill left; stay patient on throttle." },
      { turn: "T11-T16", name: "Skyline / The Esses", direction: "Chicane", type: "medium", approx_dist_pct: 0.45, cue: "Blind steep descent between walls; smooth weight transfer is everything." },
      { turn: "T18", name: "Forrest's Elbow", direction: "L", type: "hairpin", approx_dist_pct: 0.56, cue: "Crucial left onto Conrod Straight; kiss exit wall carefully." },
      { turn: "T20-T21", name: "The Chase", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.84, cue: "Huge high-speed kink into heavy downhill braking left." },
      { turn: "T23", name: "Murray's Corner", direction: "L", type: "heavy-braking", approx_dist_pct: 0.95, cue: "Final 90° left onto Pit Straight." },
    ],
  },
  Nurburgring: {
    city: "Nurburgring",
    circuit_name: "Nurburgring Grand Prix Circuit",
    country: "Germany",
    length_m: 5148,
    turns_count: 16,
    downforce_profile: "Medium-High",
    key_characteristics:
      "Technical modern GP track with camber-sensitive hairpins, strong traction zones, and the iconic NGK Chicane.",
    corners: [
      { turn: "T1", name: "Castrol-S", direction: "R", type: "hairpin", approx_dist_pct: 0.09, cue: "Heavy braking right into Arena sequence." },
      { turn: "T3-T4", name: "Mercedes Arena", direction: "L", type: "medium", approx_dist_pct: 0.19, cue: "Flowing left-right requiring smooth trail braking." },
      { turn: "T5-T6", name: "Ford Kurve / Dunlop", direction: "R", type: "hairpin", approx_dist_pct: 0.37, cue: "Long downhill hairpin; late apex onto uphill Schumacher S approach." },
      { turn: "T8-T9", name: "Schumacher S", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.54, cue: "Fast L-R flick; keep platform settled." },
      { turn: "T13-T14", name: "NGK Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.82, cue: "Heavy braking right-left; smooth kerb crossing." },
      { turn: "T16", name: "Coca-Cola Kurve", direction: "R", type: "medium", approx_dist_pct: 0.93, cue: "Final right onto main straight." },
    ],
  },
  Misano: {
    city: "Misano",
    circuit_name: "Misano World Circuit Marco Simoncelli",
    country: "Italy",
    length_m: 4226,
    turns_count: 16,
    downforce_profile: "Medium-High",
    key_characteristics:
      "Flat, wide, fast-flowing seaside track where bold track-limit use and high minimum speed through Curvone unlock huge lap time.",
    corners: [
      { turn: "T1-T2", name: "Variante del Parco", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.12, cue: "Right-left chicane with wide exit kerb." },
      { turn: "T4", name: "Rio", direction: "R", type: "medium", approx_dist_pct: 0.25, cue: "Tight right into flowing infield." },
      { turn: "T8", name: "Quercia", direction: "L", type: "hairpin", approx_dist_pct: 0.48, cue: "Crucial hairpin onto back straight." },
      { turn: "T11", name: "Curvone", direction: "R", type: "high-speed", approx_dist_pct: 0.67, cue: "Ultra-fast commitment right; smooth single turn-in." },
      { turn: "T14", name: "Carro", direction: "R", type: "hairpin", approx_dist_pct: 0.82, cue: "Slow right leading into final left-right sequence." },
      { turn: "T16", name: "Misano", direction: "R", type: "medium", approx_dist_pct: 0.93, cue: "Final accelerating right onto pit straight." },
    ],
  },
  Zolder: {
    city: "Zolder",
    circuit_name: "Circuit Zolder",
    country: "Belgium",
    length_m: 4011,
    turns_count: 10,
    downforce_profile: "Medium",
    key_characteristics:
      "Stop-start Belgian circuit punishing brakes and traction, famous for aggressive chicane kerbs and narrow exits.",
    corners: [
      { turn: "T1", name: "Eerste Linkse", direction: "L", type: "medium", approx_dist_pct: 0.10, cue: "Fast left sweeping downhill." },
      { turn: "T2", name: "Sterrenwachtbocht", direction: "R", type: "medium", approx_dist_pct: 0.22, cue: "Medium right heading to Kanaal." },
      { turn: "T5-T6", name: "Kleine Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.50, cue: "Heavy braking kerb chicane; keep car straight over bumps." },
      { turn: "T8-T9", name: "Villeneuve Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.72, cue: "Fast commitment right-left chicane." },
      { turn: "T10", name: "Jacky Ickx Chicane", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.90, cue: "Final tight chicane onto start/finish." },
    ],
  },
  "Laguna Seca": {
    city: "Laguna Seca",
    circuit_name: "WeatherTech Raceway Laguna Seca",
    country: "USA",
    length_m: 3602,
    turns_count: 11,
    downforce_profile: "High",
    key_characteristics:
      "Iconic California road course featuring the plunging Corkscrew, dusty off-line surface, and heavy elevation changes.",
    corners: [
      { turn: "T2", name: "Andretti Hairpin", direction: "L", type: "hairpin", approx_dist_pct: 0.16, cue: "Double-apex downhill hairpin; late second apex." },
      { turn: "T5", name: "Turn 5", direction: "L", type: "medium", approx_dist_pct: 0.42, cue: "Uphill banked left; get on power early." },
      { turn: "T6", name: "Turn 6", direction: "L", type: "high-speed", approx_dist_pct: 0.54, cue: "Fast blind uphill left toward Rahal Straight." },
      { turn: "T8-T8A", name: "The Corkscrew", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.72, cue: "Blind crest drop left-right; aim over crest straight before braking gently down the plunge." },
      { turn: "T9", name: "Rainey Curve", direction: "L", type: "high-speed", approx_dist_pct: 0.80, cue: "Steep downhill fast left; huge commitment." },
      { turn: "T11", name: "Turn 11", direction: "L", type: "hairpin", approx_dist_pct: 0.94, cue: "Tight final hairpin onto main straight." },
    ],
  },
  "Watkins Glen": {
    city: "Watkins Glen",
    circuit_name: "Watkins Glen International (GP)",
    country: "USA",
    length_m: 5472,
    turns_count: 11,
    downforce_profile: "Medium",
    key_characteristics:
      "Fast, undulating American classic with huge commitment through the Esses, Inner Loop bus stop, and the Boot.",
    corners: [
      { turn: "T1", name: "The Ninety", direction: "R", type: "heavy-braking", approx_dist_pct: 0.08, cue: "Downhill 90° right; use wide exit run-off smoothly." },
      { turn: "T2-T4", name: "The Esses", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.22, cue: "Full-throttle uphill sweepers." },
      { turn: "T5", name: "Inner Loop (Bus Stop)", direction: "Chicane", type: "chicane", approx_dist_pct: 0.42, cue: "Fast heavy-brake right-left-left-right kerb complex." },
      { turn: "T6", name: "Outer Loop", direction: "R", type: "medium", approx_dist_pct: 0.49, cue: "Sweeping right plunging down into the Boot." },
      { turn: "T7-T9", name: "The Chute / Toe / Heel", direction: "R", type: "hairpin", approx_dist_pct: 0.65, cue: "Off-camber downhill rights and uphill climbing exit." },
      { turn: "T10-T11", name: "Turn 10-11", direction: "L", type: "high-speed", approx_dist_pct: 0.88, cue: "Fast final left-right onto start/finish." },
    ],
  },
  Kyalami: {
    city: "Kyalami",
    circuit_name: "Kyalami Grand Prix Circuit",
    country: "South Africa",
    length_m: 4522,
    turns_count: 16,
    downforce_profile: "Medium-High",
    key_characteristics:
      "High-altitude (~1,500m) rhythmic South African track with sweeping downhill drops and technical traction corners.",
    corners: [
      { turn: "T1-T2", name: "Crowthorne / Jukskei", direction: "R", type: "heavy-braking", approx_dist_pct: 0.12, cue: "Big braking right into fast downhill left." },
      { turn: "T5-T6", name: "Sunset / Clubhouse", direction: "R", type: "medium", approx_dist_pct: 0.34, cue: "High-speed right into flowing left." },
      { turn: "T8-T10", name: "Mineshaft / Crocodiles", direction: "L", type: "high-speed", approx_dist_pct: 0.58, cue: "Fast downhill commitment into heavy braking left." },
      { turn: "T12", name: "Leeukop", direction: "L", type: "hairpin", approx_dist_pct: 0.78, cue: "Slow uphill hairpin; traction matters." },
    ],
  },
  Donington: {
    city: "Donington",
    circuit_name: "Donington Park GP",
    country: "United Kingdom",
    length_m: 4020,
    turns_count: 12,
    downforce_profile: "Medium-High",
    key_characteristics:
      "Flowing British track highlighted by the plunging Craner Curves, Old Hairpin compression, and final Foggy Esses.",
    corners: [
      { turn: "T1", name: "Redgate", direction: "R", type: "medium", approx_dist_pct: 0.08, cue: "Uphill braking right launching down Craner Curves." },
      { turn: "T2-T3", name: "Craner Curves", direction: "Chicane", type: "high-speed", approx_dist_pct: 0.22, cue: "Fast downhill left-right sweep." },
      { turn: "T4", name: "Old Hairpin", direction: "R", type: "medium", approx_dist_pct: 0.32, cue: "Steep compression right; use front load to rotate." },
      { turn: "T7", name: "Coppice", direction: "R", type: "medium", approx_dist_pct: 0.58, cue: "Double-apex cresting right onto Dunlop Straight." },
      { turn: "T9-T10", name: "Foggy Esses", direction: "Chicane", type: "chicane", approx_dist_pct: 0.80, cue: "Fast braking right-left; smooth kerb attack." },
      { turn: "T11-T12", name: "Melbourne / Goddards", direction: "Chicane", type: "hairpin", approx_dist_pct: 0.92, cue: "Slow technical hairpin pair onto pit straight." },
    ],
  },
  "Paul Ricard": {
    city: "Paul Ricard",
    circuit_name: "Circuit Paul Ricard",
    country: "France",
    length_m: 5770,
    turns_count: 15,
    downforce_profile: "Medium",
    key_characteristics:
      "High-grip flat circuit pairing the massive Mistral Straight and flat-out Signes right with technical Sector 3 curves.",
    corners: [
      { turn: "T1-T2", name: "Verrerie", direction: "Chicane", type: "heavy-braking", approx_dist_pct: 0.11, cue: "Left-right opening complex." },
      { turn: "T8-T9", name: "Mistral Chicane", direction: "Chicane", type: "chicane", approx_dist_pct: 0.48, cue: "Heavy braking midway down Mistral Straight." },
      { turn: "T10", name: "Signes", direction: "R", type: "high-speed", approx_dist_pct: 0.65, cue: "Huge flat-out right leading into Beausset." },
      { turn: "T11", name: "Double Droite du Beausset", direction: "R", type: "medium", approx_dist_pct: 0.72, cue: "Long tightening double-apex right." },
    ],
  },
  Valencia: {
    city: "Valencia",
    circuit_name: "Circuit Ricardo Tormo",
    country: "Spain",
    length_m: 4005,
    turns_count: 14,
    downforce_profile: "High",
    key_characteristics:
      "Stadium bowl circuit with constant turning, heavy left-hander loading, and minimal rest between corners.",
    corners: [
      { turn: "T1", name: "Aspar", direction: "L", type: "medium", approx_dist_pct: 0.14, cue: "Fast braking left at end of main straight." },
      { turn: "T2", name: "Doohan", direction: "L", type: "hairpin", approx_dist_pct: 0.24, cue: "Slow hairpin feeding infield." },
      { turn: "T8", name: "Bernat Martinez", direction: "L", type: "hairpin", approx_dist_pct: 0.60, cue: "Slow corner demanding crisp rotation." },
      { turn: "T14", name: "Adrián Campos", direction: "L", type: "hairpin", approx_dist_pct: 0.90, cue: "Tight final left launching onto long straight." },
    ],
  },
};

export const ALL_TRACK_REFERENCES: Record<string, TrackReference> = {
  ...GT_TRACK_REFERENCES,
  ...TRACK_REFERENCES,
};

const TRACK_ALIASES: Record<string, string> = {
  monza: "Monza",
  "autódromo nazionale monza": "Monza",
  silverstone: "Silverstone",
  imola: "Imola",
  "enzo e dino ferrari": "Imola",
  brands_hatch: "Brands Hatch",
  "brands hatch": "Brands Hatch",
  mount_panorama: "Bathurst",
  "mount panorama": "Bathurst",
  bathurst: "Bathurst",
  nurburgring_24h: "Nurburgring 24h",
  "nurburgring 24h": "Nurburgring 24h",
  "nürburgring 24h": "Nurburgring 24h",
  nurburgring: "Nurburgring",
  nürburgring: "Nurburgring",
  misano: "Misano",
  zolder: "Zolder",
  laguna_seca: "Laguna Seca",
  "laguna seca": "Laguna Seca",
  watkins_glen: "Watkins Glen",
  "watkins glen": "Watkins Glen",
  kyalami: "Kyalami",
  donington: "Donington",
  paul_ricard: "Paul Ricard",
  "paul ricard": "Paul Ricard",
  valencia: "Valencia",
  hungaroring: "Budapest",
  red_bull_ring: "Spielberg",
  "red bull ring": "Spielberg",
  spa: "Spa",
  "spa-francorchamps": "Spa",
  "spa francorchamps": "Spa",
  barcelona: "Barcelona",
  catalunya: "Barcelona",
  zandvoort: "Zandvoort",
  suzuka: "Suzuka",
  cota: "Austin",
  "circuit of the americas": "Austin",
  snetterton: "Snetterton",
  oulton_park: "Oulton Park",
  indianapolis: "Indianapolis",
};

export const KNOWN_TRACK_LENGTHS_M: Record<string, number> = {
  Misano: 4226,
  Monza: 5793,
  Spa: 7004,
  Imola: 4909,
  Silverstone: 5891,
  "Brands Hatch": 3916,
  Bathurst: 6213,
  Nurburgring: 5148,
  "Nurburgring 24h": 25378,
  Zolder: 4011,
  "Laguna Seca": 3602,
  "Watkins Glen": 5472,
  Kyalami: 4522,
  Donington: 4020,
  "Paul Ricard": 5770,
  Valencia: 4005,
  Barcelona: 4655,
  Budapest: 4381,
  Suzuka: 5807,
  Zandvoort: 4259,
  Snetterton: 4779,
  "Oulton Park": 4307,
  Austin: 5513,
  Indianapolis: 3925,
  Spielberg: 4318,
};

export function normalizeTrackName(raw: string, _sim?: string): string {
  const cleaned = (raw || "").trim();
  if (!cleaned) return "Unknown Track";
  const lower = cleaned.toLowerCase().replace(/[_-]+/g, " ").trim();
  const compactKey = cleaned.toLowerCase().trim();
  if (TRACK_ALIASES[compactKey]) return TRACK_ALIASES[compactKey];
  if (TRACK_ALIASES[lower]) return TRACK_ALIASES[lower];
  for (const [alias, canonical] of Object.entries(TRACK_ALIASES)) {
    if (lower.includes(alias.replace(/_/g, " "))) return canonical;
  }
  return cleaned
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export function getAnyTrackReference(trackName: string): TrackReference | null {
  if (!trackName) return null;
  if (ALL_TRACK_REFERENCES[trackName]) return ALL_TRACK_REFERENCES[trackName];
  const canonical = normalizeTrackName(trackName);
  if (ALL_TRACK_REFERENCES[canonical]) return ALL_TRACK_REFERENCES[canonical];
  const lower = trackName.toLowerCase();
  for (const [k, v] of Object.entries(ALL_TRACK_REFERENCES)) {
    if (k.toLowerCase() === lower || v.circuit_name.toLowerCase().includes(lower)) {
      return v;
    }
  }
  return null;
}

export function getKnownTrackLengthM(trackName: string): number {
  if (!trackName) return 0;
  const canonical = normalizeTrackName(trackName);
  if (KNOWN_TRACK_LENGTHS_M[canonical]) return KNOWN_TRACK_LENGTHS_M[canonical];
  if (KNOWN_TRACK_LENGTHS_M[trackName]) return KNOWN_TRACK_LENGTHS_M[trackName];
  const ref = getAnyTrackReference(canonical);
  return ref?.length_m ?? 0;
}

export const ACC_CAR_MAP: Record<string, { name: string; carClass: string }> = {
  bmw_m4_gt3: { name: "BMW M4 GT3", carClass: "GT3" },
  bmw_m6_gt3: { name: "BMW M6 GT3", carClass: "GT3" },
  ferrari_296_gt3: { name: "Ferrari 296 GT3", carClass: "GT3" },
  ks_ferrari_296_gt3: { name: "Ferrari 296 GT3", carClass: "GT3" },
  ferrari_488_gt3_evo: { name: "Ferrari 488 GT3 Evo", carClass: "GT3" },
  ferrari_488_gt3: { name: "Ferrari 488 GT3", carClass: "GT3" },
  porsche_992_gt3_r: { name: "Porsche 992 GT3 R", carClass: "GT3" },
  porsche_991ii_gt3_r: { name: "Porsche 911 II GT3 R", carClass: "GT3" },
  porsche_991_gt3_r: { name: "Porsche 911 GT3 R", carClass: "GT3" },
  amr_v8_vantage_gt3: { name: "Aston Martin V8 Vantage GT3", carClass: "GT3" },
  amr_v12_vantage_gt3: { name: "Aston Martin V12 Vantage GT3", carClass: "GT3" },
  audi_r8_lms_evo_ii: { name: "Audi R8 LMS Evo II", carClass: "GT3" },
  audi_r8_lms_evo: { name: "Audi R8 LMS Evo", carClass: "GT3" },
  audi_r8_lms: { name: "Audi R8 LMS", carClass: "GT3" },
  lamborghini_huracan_gt3_evo2: { name: "Lamborghini Huracán GT3 Evo2", carClass: "GT3" },
  lamborghini_huracan_gt3_evo: { name: "Lamborghini Huracán GT3 Evo", carClass: "GT3" },
  lamborghini_huracan_gt3: { name: "Lamborghini Huracán GT3", carClass: "GT3" },
  mclaren_720s_gt3_evo: { name: "McLaren 720S GT3 Evo", carClass: "GT3" },
  mclaren_720s_gt3: { name: "McLaren 720S GT3", carClass: "GT3" },
  mclaren_650s_gt3: { name: "McLaren 650S GT3", carClass: "GT3" },
  mercedes_amg_gt3_evo: { name: "Mercedes-AMG GT3 Evo", carClass: "GT3" },
  mercedes_amg_gt3: { name: "Mercedes-AMG GT3", carClass: "GT3" },
  ford_mustang_gt3: { name: "Ford Mustang GT3", carClass: "GT3" },
  bentley_continental_gt3_2018: { name: "Bentley Continental GT3", carClass: "GT3" },
  honda_nsx_gt3_evo: { name: "Honda NSX GT3 Evo", carClass: "GT3" },
  lexus_rc_f_gt3: { name: "Lexus RC F GT3", carClass: "GT3" },
  nissan_gt_r_gt3_2018: { name: "Nissan GT-R Nismo GT3", carClass: "GT3" },
  porsche_992_gt3_cup: { name: "Porsche 992 GT3 Cup", carClass: "Cup" },
  porsche_991ii_gt3_cup: { name: "Porsche 991 II GT3 Cup", carClass: "Cup" },
  lamborghini_huracan_st_evo2: { name: "Lamborghini Super Trofeo Evo2", carClass: "ST" },
  ferrari_488_challenge_evo: { name: "Ferrari 488 Challenge Evo", carClass: "Challenge" },
  bmw_m2_cs_racing: { name: "BMW M2 CS Racing", carClass: "TCX" },
  alpine_a110_gt4: { name: "Alpine A110 GT4", carClass: "GT4" },
  aston_martin_vantage_amr_gt4: { name: "Aston Martin Vantage AMR GT4", carClass: "GT4" },
  audi_r8_gt4: { name: "Audi R8 LMS GT4", carClass: "GT4" },
  bmw_m4_gt4: { name: "BMW M4 GT4", carClass: "GT4" },
  chevrolet_camaro_gt4r: { name: "Chevrolet Camaro GT4.R", carClass: "GT4" },
  ginetta_g55_gt4: { name: "Ginetta G55 GT4", carClass: "GT4" },
  ktm_xbow_gt4: { name: "KTM X-Bow GT4", carClass: "GT4" },
  maserati_mc_gt4: { name: "Maserati GranTurismo MC GT4", carClass: "GT4" },
  mclaren_570s_gt4: { name: "McLaren 570S GT4", carClass: "GT4" },
  mercedes_amg_gt4: { name: "Mercedes-AMG GT4", carClass: "GT4" },
  porsche_718_cayman_gt4: { name: "Porsche 718 Cayman GT4 CS", carClass: "GT4" },
  audi_r8_lms_gt2: { name: "Audi R8 LMS GT2", carClass: "GT2" },
  ktm_xbow_gt2: { name: "KTM X-Bow GT2", carClass: "GT2" },
  maserati_mc20_gt2: { name: "Maserati MC20 GT2", carClass: "GT2" },
  mercedes_amg_gt2: { name: "Mercedes-AMG GT2", carClass: "GT2" },
  porsche_935: { name: "Porsche 935", carClass: "GT2" },
  porsche_911_gt2_rs_cs_evo: { name: "Porsche 911 GT2 RS CS Evo", carClass: "GT2" },
};

const ACRONYMS = new Set(["bmw", "amr", "amg", "gt2", "gt3", "gt4", "gt", "lms", "cs", "rs", "nsx", "ktm", "tcx", "st", "evo2", "r", "v8", "v12", "ii"]);

export function decodeAccCar(rawId: string): { name: string; carClass: string } {
  const cleaned = (rawId || "").trim();
  if (!cleaned) return { name: "Unknown Car", carClass: "GT3" };
  const key = cleaned.toLowerCase();
  if (ACC_CAR_MAP[key]) return ACC_CAR_MAP[key];
  const stripped = key.replace(/^ks_/, "");
  if (ACC_CAR_MAP[stripped]) return ACC_CAR_MAP[stripped];

  let carClass = "GT3";
  if (/\bgt4\b/.test(stripped) || stripped.includes("_gt4")) carClass = "GT4";
  else if (/\bgt2\b/.test(stripped) || stripped.includes("_gt2")) carClass = "GT2";
  else if (stripped.includes("cup")) carClass = "Cup";
  else if (stripped.includes("challenge")) carClass = "Challenge";
  else if (stripped.includes("tcx") || stripped.includes("m2_cs")) carClass = "TCX";
  else if (stripped.includes("_st")) carClass = "ST";

  const humanized = stripped
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((tok) => {
      if (ACRONYMS.has(tok)) return tok.toUpperCase();
      return tok.charAt(0).toUpperCase() + tok.slice(1);
    })
    .join(" ");

  return { name: humanized || cleaned, carClass };
}

export interface WrcStageHint {
  length_m: number;
  stage: string;
  rally: string;
  surface: SurfaceType;
}

export const WRC_STAGE_HINTS: WrcStageHint[] = [
  { length_m: 16895, stage: "Col de Turini", rally: "Rallye Monte Carlo", surface: "mixed" },
  { length_m: 18442, stage: "La Bollene-Vesubie", rally: "Rallye Monte Carlo", surface: "mixed" },
  { length_m: 9850, stage: "Les Boreons", rally: "Rallye Monte Carlo", surface: "tarmac" },
  { length_m: 10912, stage: "Umea", rally: "Rally Sweden", surface: "snow" },
  { length_m: 14198, stage: "Vargasen", rally: "Rally Sweden", surface: "snow" },
  { length_m: 11260, stage: "Ouninpohja (Short)", rally: "Rally Finland", surface: "gravel" },
  { length_m: 16244, stage: "Laukaa", rally: "Rally Finland", surface: "gravel" },
  { length_m: 19402, stage: "Fafe", rally: "Rally de Portugal", surface: "gravel" },
  { length_m: 11420, stage: "El Condor", rally: "Rally Argentina", surface: "gravel" },
  { length_m: 14820, stage: "Soysambu", rally: "Safari Rally Kenya", surface: "gravel" },
  { length_m: 12180, stage: "Lousada / Baltar", rally: "Rally de Portugal", surface: "gravel" },
];

export function matchWrcStageHint(stageLengthM: number): WrcStageHint | null {
  if (!Number.isFinite(stageLengthM) || stageLengthM <= 500) return null;
  let best: WrcStageHint | null = null;
  let bestDiff = 25;
  for (const h of WRC_STAGE_HINTS) {
    const diff = Math.abs(h.length_m - stageLengthM);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = h;
    }
  }
  return best;
}

export function formatSimShortName(sim: string, gameDisplayName?: string): string {
  const s = (sim || "").toLowerCase();
  if (s === "ea_f1") return "EA F1";
  if (s === "acc") return "ACC";
  if (s === "ea_wrc") return "EA WRC";
  if (s === "ac") return "AC";
  if (s === "ace") return "AC EVO";
  if (s === "ams2") return "AMS2";
  if (s === "pc2") return "PCARS 2";
  if (s === "lmu") return "LMU";
  if (s === "rf2") return "rFactor 2";
  if (s === "iracing") return "iRacing";
  if (s === "rbr") return "RBR";
  if (gameDisplayName) {
    return gameDisplayName.replace(/\s*\(SRT\)\s*/i, "").replace(/\s*\(MoTeC\)\s*/i, "").trim().slice(0, 18);
  }
  return sim ? sim.toUpperCase() : "Sim";
}

export function getGameFolderName(sim: string, gameDisplayName?: string): string {
  const s = (sim || "").toLowerCase();
  if (s === "ea_f1") return "EA Sports F1";
  if (s === "acc") return "ACC";
  if (s === "ea_wrc") return "EA Sports WRC";
  if (s === "ac") return "Assetto Corsa";
  if (s === "ace") return "Assetto Corsa EVO";
  if (s === "ams2") return "Automobilista 2";
  if (s === "pc2") return "Project CARS 2";
  if (s === "lmu") return "Le Mans Ultimate";
  if (s === "rf2") return "rFactor 2";
  if (s === "iracing") return "iRacing";
  if (s === "rbr") return "Richard Burns Rally";
  const cleaned = (gameDisplayName || sim || "Other")
    .replace(/\s*\((?:SRT|MoTeC|CSV|UDP)\)\s*/gi, "")
    .replace(/[<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "Other";
}

export const GT3_ACC_RACE_FORMAT_GUIDE = `GT3 / ACC Race Formats, Rules & Completion Parameters:
- **Non-Race Sessions vs Races:** \`PRACTICE\`, \`QUALIFYING\`, \`SUPERPOLE\`, \`HOTLAP\`, \`HOTSTINT\`, \`TIME ATTACK\`, and \`TIME TRIAL\` are **NEVER races**. Any \`Timing P#\` shown in Practice/Qualifying is live timing-sheet rank by fastest lap — NOT a race finishing position.
- **Time-Based Races:** Unlike F1's fixed lap count, ACC / SRO GT World Challenge races run on a **countdown clock** (e.g., 10/15/20/30/60 min Sprint, 3H/6H/24H Endurance, or scaled Career/single-player durations) plus finishing the current lap after \`0:00\` to the checkered flag.
- **ACC Sprint Cup Rules:** 1 mandatory pit stop inside a centered **Pit Window** (e.g., 10 min in a 60-min race; 6 min in a 10-min Career sprint) requiring tyre change + driver swap with **NO refueling allowed**. Missing the pit window or mandatory stop causes **DSQ (\`Disqualified_IgnoredMandatoryPit\`)**.
- **ACC Endurance Rules:** Longer timed races with **driver stint timers** (e.g., 65 min max driver stint in 3H Endurance), refueling + tyres + driver swaps. Exceeding stint limits or ignoring mandatory pits triggers a Drive-Through or **DSQ**.
- **Starts, Pit Lane & Penalties:** Rolling starts (70 kph / ~43 mph limiter until green), 50 kph (~31 mph) pit lane speed limit (Drive-Through / Stop & Go 30s / DSQ), and track-cut warnings escalating to Drive-Through / Stop & Go / Post-Race Time Penalty / DSQ.
- **Telemetry Recording Limits (SRT & MoTeC):** Sim Racing Telemetry (\`.csv\`) **discards out-laps and incomplete laps** — so if a driver crashes, retires, or quits mid-race, the last recorded lap is still \`[VALID]\` with a \`P#\` and NO checkered flag! MoTeC (\`.ld\`) stops at its \`Telemetry Laps\` cap and has no checkered-flag channel. Never assume a driver finished a race just because the last recorded lap is \`[VALID]\`!`;

export const GT_SETUP_MECHANICS_GUIDE = `GT / Sportscar Setup Reference (ACC & GT3/GT4):
- Tyre Pressures (Hot): In ACC v1.9+, target **26.0–27.0 PSI** hot on dry slicks (~29.5–30.5 PSI on wets). Under-pressure overheats shoulders and feels sluggish; over-pressure narrows contact patch and triggers ABS/TC early.
- Electronics (Factory Race Aids): In GT3/GT4 cars, **ABS and TC are real racing tools — NOT beginner crutches!** Lower ABS only if you're smoothly threshold braking without buzz; raise TC/TC2 as tyres degrade or rain increases.
- Brake Bias: Forward (higher %) stabilizes heavy braking straight-line; rearward (lower %) helps rotate the nose on trail braking while increasing rear snap risk.
- Brake Pad Compounds (ACC): Pad 1 = peak sprint bite & rapid fade resistance; Pad 2 = endurance balanced; Pad 3 = wet/low-temp feel.
- Aero Balance & Rake: Lower front / higher rear ride height increases front downforce (sharper turn-in), while checking bumpstop hits prevents sudden bottoming out over kerbs.
- Anti-Roll Bars & Springs: Softer front ARB = more turn-in grip; softer rear ARB = better traction off slow corners.`;

export const RALLY_SETUP_MECHANICS_GUIDE = `Rally Stage Technique & Setup Reference (EA Sports WRC & Loose Surfaces):
- Intentional Left-Foot Braking (LFB): Unlike circuit racing where throttle+brake overlap is usually a mistake, **controlled LFB overlap in rally is a deliberate technique** used to settle the front axle over crests, keep turbo boost spooled, and pivot the car on gravel/snow. Coach on *purposeful vs uncontrolled* LFB, never scold it generically!
- Handbrake Hairpins: A crisp, short handbrake pull (<0.8s) breaks rear traction to rotate around tight hairpins—release promptly and get straight back on throttle with the steering unwinding.
- Slip Angle & Surfaces: Gravel and snow require maintaining controlled yaw/drift angles rather than razor-straight circuit lines; tarmac rally rewards cleaner circuit-like inputs while respecting bumps and cuts.
- Jumps & Crests: Lift/balance pitch before takeoff and land with **straight wheels** to avoid losing speed or snapping into trees/banks on compression.
- Rally Setup: Softer springs & higher ride height absorb rough gravel/jumps; tarmac runs stiffer/lower. Diff lock controls rotation vs straight-line drive; shift brake bias slightly rearward on loose grip to aid turn-in.`;

export function getDisciplineMechanicsGuide(args: {
  discipline: RacingDiscipline;
  sim: string;
  regulationYear?: string;
  carClass?: string;
  surfaceType?: SurfaceType;
  gameDisplayName?: string;
}): string {
  const { discipline, sim, regulationYear, carClass, surfaceType, gameDisplayName } = args;

  if (discipline === "formula") {
    if (sim === "ea_f1") {
      return `${getRegulationMechanicsGuide(regulationYear || "2026")}\n\n${SETUP_MECHANICS_GUIDE}`;
    }
    return [
      `Formula / Open-Wheel Mechanics (${gameDisplayName || sim}${carClass ? ` · ${carClass}` : ""}):`,
      "- High-downforce cars rely on aero load at high speed: peak braking pressure early when aero load is highest, then bleed off smoothly as speed and downforce fall.",
      "- Avoid unnecessary simultaneous throttle/brake overlap and protect tyres from sliding.",
      "- Use Google Search grounding if you need game- or car-specific regulations/systems.",
    ].join("\n");
  }

  if (discipline === "gt") {
    return [
      `GT / Sportscar Mechanics (${gameDisplayName || sim}${carClass ? ` · ${carClass}` : ""}):`,
      "- **IMPORTANT:** Factory ABS and Traction Control are authentic race systems in GT3/GT4 cars — NEVER tell the driver to turn them off as a beginner goal! Instead, coach on *minimizing excessive ABS/TC intervention %* through cleaner trail braking and progressive throttle.",
      "- Heavier (~1,250–1,400 kg) with softer suspension than formula cars: smooth weight transfer and deep trail braking rotate the nose cleanly into the apex.",
      "- Optimal GT3 dry slick core tyre temps: typically **~167–203°F (75–95°C)**; brake discs operate hot under heavy braking (~350–650°C depending on compound).",
      "",
      GT3_ACC_RACE_FORMAT_GUIDE,
      "",
      GT_SETUP_MECHANICS_GUIDE,
    ].join("\n");
  }

  if (discipline === "rally") {
    return [
      `Rally Stage Mechanics (${gameDisplayName || sim}${carClass ? ` · ${carClass}` : ""}${surfaceType ? ` · Surface: ${surfaceType}` : ""}):`,
      "- Point-to-point stage discipline: finishing cleanly with consistent pace-note rhythm beats risky one-corner bravery.",
      "- Note: Never fabricate tyre temperatures or tyre wear if the session's capabilities report them unavailable (e.g., EA Sports WRC UDP does not emit tyre temps/wear).",
      "",
      RALLY_SETUP_MECHANICS_GUIDE,
    ].join("\n");
  }

  return [
    `General Vehicle Dynamics Guide (${gameDisplayName || sim}${carClass ? ` · ${carClass}` : ""}):`,
    "- Focus on repeatable braking markers, smooth weight transfer, trail braking into apexes, minimizing dead coasting, and clean progressive throttle exits.",
    "- Because this is an uncatalogued or newer sim/car class, rely on the session's actual discovered channels & setup parameters, and use live Google Search grounding when discussing game-specific mechanics or rules.",
  ].join("\n");
}
