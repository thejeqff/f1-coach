import React, { useMemo, useState } from "react";
import { Loader2, Save, X } from "lucide-react";
import {
  formatSessionTypeLabel,
  KNOWN_SIM_OPTIONS,
  resolveEffectiveSim,
  resolveSimUiConfig,
} from "../../shared/simUiConfig";
import type {
  RacingDiscipline,
  SessionDetail,
  SessionFormat,
  SessionListItem,
  SessionPatch,
  SurfaceType,
} from "../../shared/types";

interface SessionEditModalProps {
  session: SessionListItem | SessionDetail;
  onClose: () => void;
  onSave: (id: string, patch: SessionPatch) => Promise<void>;
}

const DISCIPLINES: RacingDiscipline[] = ["formula", "gt", "prototype", "touring", "rally", "road", "other"];
const NOTE_PRESETS = ["DNF / Failed attempt", "Clean run", "Setup test", "Wet practice"];

export const SessionEditModal: React.FC<SessionEditModalProps> = ({
  session,
  onClose,
  onSave,
}) => {
  const initialEffectiveSim = resolveEffectiveSim(
    session.sim,
    session.discipline,
    session.filename,
    session.game_display_name
  );
  const initialSimMeta = KNOWN_SIM_OPTIONS.find((opt) => opt.sim === initialEffectiveSim);
  const initialWasReclassified =
    initialEffectiveSim !== (session.sim || "ea_f1").toLowerCase();
  const [sim, setSim] = useState(initialEffectiveSim);
  const [sessionType, setSessionType] = useState(() =>
    formatSessionTypeLabel(session.session_type)
  );
  const [trackCity, setTrackCity] = useState(session.track_city);
  const [carId, setCarId] = useState(session.car_id);
  const [carClass, setCarClass] = useState(session.car_class ?? "");
  const [regYear, setRegYear] = useState(session.regulation_year);
  const [discipline, setDiscipline] = useState<RacingDiscipline>(
    initialWasReclassified && initialSimMeta && (!session.discipline || session.discipline === "formula")
      ? initialSimMeta.defaultDiscipline
      : (session.discipline ?? "formula")
  );
  const [sessionFormat, setSessionFormat] = useState<SessionFormat>(session.session_format ?? "circuit");
  const [surfaceType, setSurfaceType] = useState<SurfaceType>(session.surface_type ?? "tarmac");
  const [userNotes, setUserNotes] = useState(session.user_notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedSimMeta = useMemo(
    () => KNOWN_SIM_OPTIONS.find((opt) => opt.sim === sim),
    [sim]
  );

  const simChangedFromOriginal = sim !== (session.sim || "ea_f1").toLowerCase();

  const ui = useMemo(
    () =>
      resolveSimUiConfig({
        sim,
        game_display_name: selectedSimMeta?.displayName ?? session.game_display_name,
        filename: session.filename,
        discipline,
        session_format: sessionFormat,
        surface_type: surfaceType,
        car_class: carClass,
        regulation_year: regYear,
        session_type: sessionType,
        capabilities: simChangedFromOriginal ? undefined : session.capabilities,
      }),
    [
      sim,
      selectedSimMeta,
      session.game_display_name,
      session.filename,
      session.capabilities,
      discipline,
      sessionFormat,
      surfaceType,
      carClass,
      regYear,
      sessionType,
      simChangedFromOriginal,
    ]
  );

  const handleSimChange = (nextSim: string) => {
    setSim(nextSim);
    const meta = KNOWN_SIM_OPTIONS.find((opt) => opt.sim === nextSim);
    if (meta) {
      setDiscipline(meta.defaultDiscipline);
      setSessionFormat(meta.defaultFormat);
      setSurfaceType(meta.defaultSurface);
      const nextUi = resolveSimUiConfig({
        sim: nextSim,
        game_display_name: meta.displayName,
        filename: session.filename,
        discipline: meta.defaultDiscipline,
        session_format: meta.defaultFormat,
        surface_type: meta.defaultSurface,
        regulation_year: regYear,
        session_type: sessionType,
      });
      if (!nextUi.editForm.showRegulationYear) {
        setRegYear("");
      } else if (!regYear) {
        setRegYear(nextUi.editForm.regulationOptions[1] ?? nextUi.editForm.regulationOptions[0] ?? "2026");
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const patch: SessionPatch = {
        session_type: sessionType,
        track_city: trackCity.trim() || session.track_city,
        car_id: carId.trim() || session.car_id,
        car_class: carClass.trim(),
        discipline,
        session_format: sessionFormat,
        surface_type: surfaceType,
        user_notes: userNotes.trim(),
      };
      if (simChangedFromOriginal) {
        patch.sim = sim;
        if (selectedSimMeta) {
          patch.game_display_name = selectedSimMeta.displayName;
        }
      }
      if (ui.editForm.showRegulationYear) {
        patch.regulation_year = regYear.trim() || session.regulation_year;
      } else if (session.regulation_year) {
        patch.regulation_year = "";
      }
      await onSave(session.id, patch);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save changes");
    } finally {
      setSaving(false);
    }
  };

  const showCustomSimOption = !KNOWN_SIM_OPTIONS.some((opt) => opt.sim === sim);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">Edit Telemetry Metadata</h3>
            <p className="mt-0.5 truncate text-[11px] text-zinc-400" title={session.filename}>
              {selectedSimMeta?.displayName ?? session.game_display_name} · {session.filename}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-medium text-zinc-300">Game / Sim</label>
              <select
                value={sim}
                onChange={(e) => handleSimChange(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                {showCustomSimOption && (
                  <option value={sim}>{session.game_display_name || sim}</option>
                )}
                {KNOWN_SIM_OPTIONS.map((opt) => (
                  <option key={opt.sim} value={opt.sim}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-medium text-zinc-300">Discipline</label>
              <select
                value={discipline}
                onChange={(e) => setDiscipline(e.target.value as RacingDiscipline)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs capitalize text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                {DISCIPLINES.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block font-medium text-zinc-300">Session Type</label>
            <div className="flex flex-wrap gap-1.5">
              {ui.editForm.sessionTypes.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setSessionType(t)}
                  className={`rounded-lg px-2 py-1 text-[10px] font-semibold transition ${
                    sessionType.toUpperCase() === t.toUpperCase()
                      ? "bg-emerald-500 text-zinc-950"
                      : "border border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700"
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block font-medium text-zinc-300">
                {sessionFormat === "stage" ? "Stage" : "Track"}
              </label>
              <input
                value={trackCity}
                onChange={(e) => setTrackCity(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-zinc-300">Car</label>
              <input
                value={carId}
                onChange={(e) => setCarId(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {ui.editForm.showSessionFormat && (
              <div>
                <label className="mb-1 block font-medium text-zinc-300">Format</label>
                <select
                  value={sessionFormat}
                  onChange={(e) => setSessionFormat(e.target.value as SessionFormat)}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-100"
                >
                  {ui.editForm.allowedFormats.map((fmt) => (
                    <option key={fmt} value={fmt}>
                      {fmt === "stage" ? "Stage" : "Circuit"}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="mb-1 block font-medium text-zinc-300">Surface</label>
              <select
                value={surfaceType}
                onChange={(e) => setSurfaceType(e.target.value as SurfaceType)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs capitalize text-zinc-100"
              >
                {ui.editForm.allowedSurfaces.map((s) => (
                  <option key={s} value={s}>{s.replace("_", " ")}</option>
                ))}
              </select>
            </div>
            {ui.editForm.showRegulationYear && (
              <div>
                <label className="mb-1 block font-medium text-zinc-300">
                  {ui.editForm.regulationLabel || "Regulation Year"}
                </label>
                <select
                  value={regYear}
                  onChange={(e) => setRegYear(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-100"
                >
                  {ui.editForm.regulationOptions.map((yr) => (
                    <option key={yr} value={yr}>{yr}</option>
                  ))}
                </select>
              </div>
            )}
            {ui.editForm.showCarClass && (
              <div>
                <label className="mb-1 block font-medium text-zinc-300">Car Class</label>
                <input
                  value={carClass}
                  onChange={(e) => setCarClass(e.target.value)}
                  placeholder="GT3, Rally1, LMP2..."
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
                />
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block font-medium text-zinc-300">
              Status / Notes <span className="text-zinc-500">(visible to Coach)</span>
            </label>
            <input
              value={userNotes}
              onChange={(e) => setUserNotes(e.target.value)}
              placeholder={
                sessionFormat === "stage"
                  ? "e.g., Col de Turini wet run, setup test..."
                  : "e.g., Race stint, brake bias test..."
              }
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500"
            />
            <div className="mt-1.5 flex flex-wrap gap-1">
              {NOTE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setUserNotes(preset)}
                  className="rounded-md border border-zinc-800 bg-zinc-900/80 px-2 py-0.5 text-[10px] text-zinc-400 hover:border-emerald-500/40 hover:text-emerald-300"
                >
                  + {preset}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2 border-t border-zinc-800 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-900"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save Changes
          </button>
        </div>
      </form>
    </div>
  );
};
