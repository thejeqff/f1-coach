import { describe, expect, it } from "vitest";
import {
  formatSessionTypeLabel,
  getAvailableBrowserTypeFilters,
  getStatGridClass,
  getVisibleStatCardIds,
  matchesBrowserTypeFilter,
  resolveEffectiveSim,
  resolveSimUiConfig,
} from "../src/shared/simUiConfig";
import { inferSessionCapabilities, type LapSummary, type TracePoint } from "../src/shared/types";

function makePoint(overrides: Partial<TracePoint> = {}): TracePoint {
  return {
    d: 100,
    t: 5,
    spd: 200,
    thr: 100,
    brk: 0,
    str: 0.12,
    g: 5,
    rpm: 7500,
    ers: 0,
    aero: 0,
    ot: 0,
    gx: 0.4,
    gy: 1.2,
    x: 10,
    y: 20,
    ...overrides,
  };
}

function makeLap(overrides: Partial<LapSummary> = {}): LapSummary {
  return {
    lap_number: 1,
    lap_time_s: 109.4,
    is_valid: true,
    is_partial: false,
    is_best: true,
    coverage_pct: 100,
    compound: "Dry",
    tyre_age: 1,
    fuel_start_kg: 40,
    fuel_end_kg: 37,
    wear_fl_pct: 2,
    wear_fr_pct: 2,
    wear_rl_pct: 2,
    wear_rr_pct: 2,
    max_speed_kph: 265,
    avg_tyre_temp_c: 82,
    max_tyre_temp_c: 90,
    ers_end_pct: 0,
    pos_end: 1,
    lockup_events: 0,
    wheelspin_events: 0,
    corner_metrics: [],
    input_metrics: {
      pedal_overlap_ms: 120,
      pedal_overlap_m: 8,
      pedal_overlap_events: 1,
      peak_overlap_pct: 10,
      brake_drag_ms: 40,
      brake_drag_max_pct: 6,
      coast_ms: 350,
      coast_m: 18,
    },
    ...overrides,
  };
}

describe("simUiConfig centralized UI resolution", () => {
  it("resolves EA F1 2025 (DRS) vs 2026/2027 (Active Aero + Overtake)", () => {
    const f125 = resolveSimUiConfig(
      {
        sim: "ea_f1",
        discipline: "formula",
        regulation_year: "2025",
        session_type: "Q3",
        capabilities: inferSessionCapabilities({ sim: "ea_f1", regulation_year: "2025" }),
      },
      [makePoint({ ers: 75, aero: 1, ot: 0, rpm: 11800, g: 8 })]
    );
    expect(f125.hasRegulationYear).toBe(true);
    expect(f125.regYearBadgeText).toBe("2025 Regs");
    expect(f125.sessionHeaderTag).toBe("EA F1 2025 Q3");
    expect(f125.charts.aeroMode).toBe("drs");
    expect(f125.charts.panel4.showErs).toBe(true);
    expect(f125.charts.panel4.showAero).toBe(true);
    expect(f125.charts.panel4.showOvertake).toBe(false);
    expect(f125.charts.panel4.aeroShortLabel).toBe("DRS");
    expect(f125.charts.panel4.maxGear).toBe(8);
    expect(f125.editForm.showRegulationYear).toBe(true);
    expect(f125.editForm.showSessionFormat).toBe(false);
    expect(f125.editForm.showCarClass).toBe(false);
    expect(f125.trackMapReadout).toBe("ers");

    const f126 = resolveSimUiConfig(
      {
        sim: "ea_f1",
        discipline: "formula",
        regulation_year: "2026",
        session_type: "GP",
        capabilities: inferSessionCapabilities({ sim: "ea_f1", regulation_year: "2026" }),
      },
      [makePoint({ ers: 60, aero: 1, ot: 1, rpm: 11500, g: 8 })]
    );
    expect(f126.charts.aeroMode).toBe("active_aero");
    expect(f126.charts.panel4.aeroShortLabel).toBe("X-Mode");
    expect(f126.charts.panel4.showOvertake).toBe(true);
    expect(f126.charts.panel4.legendItems.map((i) => i.label)).toContain("Overtake");

    const f127 = resolveSimUiConfig({
      sim: "ea_f1",
      discipline: "formula",
      regulation_year: "2027",
      session_type: "FP1",
    });
    expect(f127.regYearBadgeText).toBe("2027 Regs");
    expect(f127.charts.aeroMode).toBe("active_aero");
  });

  it("hides Reg Year, DRS, ERS, and flatline Clutch on ACC SRT/MoTeC while showing ABS/TC, Hot PSI, and Fuel L", () => {
    const accCaps = inferSessionCapabilities({ sim: "acc", discipline: "gt" });
    const flatlinePoints = [
      makePoint({ clt: 0, tp: 26.8, bt: 410, abs: 1, tc: 0, g: 6 }),
      makePoint({ clt: 0, tp: 27.1, bt: 430, abs: 0, tc: 1, g: 5 }),
    ];
    const accFlat = resolveSimUiConfig(
      {
        sim: "acc",
        game_display_name: "Assetto Corsa Competizione",
        discipline: "gt",
        regulation_year: "2026",
        session_type: "SUPERPOLE",
        capabilities: { ...accCaps, has_clutch: true, has_tyre_pressures: true, has_brake_temps: true, has_fuel: true, fuel_unit: "L" },
      },
      flatlinePoints
    );
    expect(accFlat.hasRegulationYear).toBe(false);
    expect(accFlat.regYearBadgeText).toBeNull();
    expect(accFlat.editForm.showRegulationYear).toBe(false);
    expect(accFlat.editForm.sessionTypes).toContain("SUPERPOLE");
    expect(accFlat.editForm.sessionTypes).toContain("HOTSTINT");
    expect(accFlat.editForm.allowedSurfaces).toEqual(["tarmac", "wet_tarmac"]);
    expect(accFlat.charts.aeroMode).toBe("none");
    expect(accFlat.charts.panel4.showErs).toBe(false);
    expect(accFlat.charts.panel4.showAero).toBe(false);
    expect(accFlat.charts.panel4.showAbsTc).toBe(true);
    expect(accFlat.charts.showClutch).toBe(false);
    expect(accFlat.charts.extraChannelOptions.map((o) => o.id)).toContain("psi");
    expect(accFlat.charts.extraChannelOptions.map((o) => o.id)).toContain("brktemp");
    expect(accFlat.trackMapReadout).toBe("abs_tc");
    expect(accFlat.quickPrompts.join(" ")).not.toMatch(/\bDRS\b|\bERS\b/);

    // Active clutch (>2%) IS shown
    const accActiveClutch = resolveSimUiConfig(
      {
        sim: "acc",
        discipline: "gt",
        capabilities: { ...accCaps, has_clutch: true },
      },
      [makePoint({ clt: 0 }), makePoint({ clt: 45 })]
    );
    expect(accActiveClutch.charts.showClutch).toBe(true);

    // Quick stats include fuel, hot_psi, abs_tc, max_brake_temp; omit ers_end & lockups_spin
    const cards = getVisibleStatCardIds(
      { discipline: "gt" },
      makeLap({
        discipline_metrics: {
          abs_active_pct: 4.5,
          tc_active_pct: 8.2,
          avg_tyre_psi: [26.8, 26.7, 26.5, 26.6],
          max_brake_temp_c: 520,
        },
      }),
      { ...accCaps, has_tyre_pressures: true, has_brake_temps: true, has_fuel: true, fuel_unit: "L" }
    );
    expect(cards).toContain("hot_psi");
    expect(cards).toContain("abs_tc");
    expect(cards).toContain("max_brake_temp");
    expect(cards).toContain("fuel");
    expect(cards).not.toContain("ers_end");
    expect(cards).not.toContain("lockups_spin");
    expect(getStatGridClass(5)).toContain("lg:grid-cols-5");
    expect(getStatGridClass(8)).toContain("lg:grid-cols-4");
  });

  it("defensively reclassifies legacy misclassified ACC rows saved with sim=ea_f1 and empty capabilities", () => {
    expect(resolveEffectiveSim("ea_f1", "formula", "ACC-1746605532257.csv", "EA Sports F1")).toBe("acc");
    expect(resolveEffectiveSim("ea_f1", "gt", "some_race.csv", "EA Sports F1")).toBe("acc");

    const legacy = resolveSimUiConfig({
      sim: "ea_f1",
      game_display_name: "EA Sports F1",
      filename: "ACC-1746605532257.csv",
      discipline: "formula",
      regulation_year: "2026",
      session_type: "PRACTICE",
      capabilities: {},
    });
    expect(legacy.effectiveSim).toBe("acc");
    expect(legacy.simShort).toBe("ACC");
    expect(legacy.hasRegulationYear).toBe(false);
    expect(legacy.regYearBadgeText).toBeNull();
    expect(legacy.capabilities.has_ers).toBe(false);
    expect(legacy.capabilities.has_aero_drs).toBe(false);
    expect(legacy.capabilities.has_abs_tc_channels).toBe(true);
    expect(legacy.charts.panel4.showAbsTc).toBe(true);
    expect(legacy.charts.maxGear).toBe(6);
  });

  it("composes independent Panel 4 layers and deduplicates Steering/RPM fallback pills", () => {
    // 1. Hybrid prototype without DRS
    const lmu = resolveSimUiConfig(
      {
        sim: "lmu",
        discipline: "prototype",
        regulation_year: "2026",
        capabilities: { has_ers: true, has_aero_drs: false, max_gear: 7 },
      },
      [makePoint({ ers: 55, aero: 0, g: 7 })]
    );
    expect(lmu.charts.panel4.showErs).toBe(true);
    expect(lmu.charts.panel4.showAero).toBe(false);
    expect(lmu.charts.panel4.title).toBe("Gear (1-7) & ERS Battery");

    // 2. Non-F1 car with DRS in year 2026 should label DRS (not Active Aero X-Mode)
    const nonF1Drs = resolveSimUiConfig(
      {
        sim: "iracing",
        discipline: "formula",
        regulation_year: "2026",
        capabilities: { has_ers: false, has_aero_drs: true, max_gear: 6 },
      },
      [makePoint({ aero: 1, ers: 0, g: 6 })]
    );
    expect(nonF1Drs.charts.aeroMode).toBe("drs");
    expect(nonF1Drs.charts.panel4.showErs).toBe(false);
    expect(nonF1Drs.charts.panel4.showAero).toBe(true);
    expect(nonF1Drs.charts.panel4.aeroShortLabel).toBe("DRS");

    // 3. Rally elevation
    const wrc = resolveSimUiConfig(
      {
        sim: "ea_wrc",
        discipline: "rally",
        session_format: "stage",
        capabilities: inferSessionCapabilities({ sim: "ea_wrc", discipline: "rally" }),
      },
      [makePoint({ z: 450, hb: 0, rpm: 7000, g: 5 })]
    );
    expect(wrc.unitLabel).toBe("Run");
    expect(wrc.charts.panel4.showElevation).toBe(true);
    expect(wrc.charts.panel4.showSteeringFallback).toBe(false);
    expect(wrc.trackMapReadout).toBe("elevation");

    // 4. Minimal future sim with Steering + RPM fallback -> no duplicate Steering/RPM pills
    const futureSim = resolveSimUiConfig(
      {
        sim: "ac_evo",
        game_display_name: "Assetto Corsa EVO",
        discipline: "road",
        capabilities: {
          has_ers: false,
          has_aero_drs: false,
          has_abs_tc_channels: false,
          has_elevation: false,
          has_tyre_pressures: true,
          has_brake_temps: true,
          extra_channels: [{ key: "battery_temp", label: "Battery Temp", unit: "C", min: 20, max: 60 }],
        },
      },
      [makePoint({ str: 0.25, rpm: 6400, tp: 0, bt: 0, gx: 0, gy: 0 })]
    );
    expect(futureSim.charts.panel4.showSteeringFallback).toBe(true);
    expect(futureSim.charts.panel4.showRpmFallback).toBe(true);
    expect(futureSim.trackMapReadout).toBe("rpm");
    const extraIds = futureSim.charts.extraChannelOptions.map((o) => o.id);
    expect(extraIds).not.toContain("steer");
    expect(extraIds).not.toContain("rpm");
    expect(extraIds).not.toContain("psi"); // tp === 0 in points
    expect(extraIds).not.toContain("brktemp"); // bt === 0 in points
    expect(extraIds).not.toContain("gforce"); // gx/gy === 0 in points
    expect(extraIds).toContain("ext:battery_temp");
  });

  it("derives cascading SessionBrowser type filters and matches ACC modes properly", () => {
    expect(formatSessionTypeLabel("TIME_TRIAL")).toBe("TIME TRIAL");
    expect(matchesBrowserTypeFilter("SUPERPOLE", "QUALI")).toBe(true);
    expect(matchesBrowserTypeFilter("HOTSTINT", "TIME TRIAL")).toBe(true);
    expect(matchesBrowserTypeFilter("TIME_TRIAL", "TIME TRIAL")).toBe(true);
    expect(matchesBrowserTypeFilter("SHAKEDOWN", "PRACTICE")).toBe(true);
    expect(matchesBrowserTypeFilter("GP", "STAGE")).toBe(false);

    const accFilters = getAvailableBrowserTypeFilters([
      { session_type: "PRACTICE" },
      { session_type: "QUALIFYING" },
      { session_type: "SPRINT" },
      { session_type: "RACE" },
      { session_type: "SUPERPOLE" },
      { session_type: "HOTLAP" },
    ]).map((f) => f.id);
    expect(accFilters).toEqual(["ALL", "RACE", "SPRINT", "QUALI", "PRACTICE", "TIME TRIAL"]);
    expect(accFilters).not.toContain("GP");
    expect(accFilters).not.toContain("STAGE");

    const accProfile = resolveSimUiConfig({ sim: "acc", discipline: "gt" });
    expect(accProfile.editForm.sessionTypes).toEqual(
      expect.arrayContaining(["PRACTICE", "QUALIFYING", "SPRINT", "RACE", "SUPERPOLE", "HOTLAP", "HOTSTINT"])
    );
    expect(matchesBrowserTypeFilter("SPRINT", "SPRINT")).toBe(true);
    expect(matchesBrowserTypeFilter("RACE", "RACE")).toBe(true);
    expect(matchesBrowserTypeFilter("QUALIFYING", "QUALI")).toBe(true);
    expect(matchesBrowserTypeFilter("PRACTICE", "PRACTICE")).toBe(true);
  });
});
