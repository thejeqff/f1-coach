import React, { useState } from "react";
import { Loader2, Save, X } from "lucide-react";
import type { RegulationYear, SessionDetail, SessionListItem, SessionPatch } from "../../shared/types";

interface SessionEditModalProps {
  session: SessionListItem | SessionDetail;
  onClose: () => void;
  onSave: (id: string, patch: SessionPatch) => Promise<void>;
}

const SESSION_TYPES = [
  "GP",
  "SPRINT",
  "Q",
  "Q1",
  "Q2",
  "Q3",
  "SQ",
  "SQ1",
  "SQ2",
  "SQ3",
  "FP",
  "FP1",
  "FP2",
  "FP3",
  "TIME TRIAL",
];

const NOTE_PRESETS = ["DNF / Failed attempt", "Clean race", "Setup test", "Wet practice"];

export const SessionEditModal: React.FC<SessionEditModalProps> = ({
  session,
  onClose,
  onSave,
}) => {
  const [sessionType, setSessionType] = useState(session.session_type);
  const [trackCity, setTrackCity] = useState(session.track_city);
  const [carId, setCarId] = useState(session.car_id);
  const [regYear, setRegYear] = useState<RegulationYear>(session.regulation_year);
  const [userNotes, setUserNotes] = useState(session.user_notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(session.id, {
        session_type: sessionType,
        track_city: trackCity.trim() || session.track_city,
        car_id: carId.trim() || session.car_id,
        regulation_year: regYear,
        user_notes: userNotes.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save changes");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-950 p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">Edit Telemetry Metadata</h3>
            <p className="mt-0.5 truncate text-[11px] text-zinc-400" title={session.filename}>
              {session.filename}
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

        <div className="mt-4 space-y-3.5 text-xs">
          <div>
            <label className="mb-1.5 block font-medium text-zinc-300">Session Type</label>
            <div className="flex flex-wrap gap-1.5">
              {SESSION_TYPES.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setSessionType(t)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                    sessionType === t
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
              <label className="mb-1 block font-medium text-zinc-300">Track</label>
              <input
                value={trackCity}
                onChange={(e) => setTrackCity(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-zinc-300">Regulation Year</label>
              <select
                value={regYear}
                onChange={(e) => setRegYear(e.target.value as RegulationYear)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
              >
                <option value="2026">2026</option>
                <option value="2025">2025</option>
                <option value="2024">2024</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block font-medium text-zinc-300">Car</label>
            <input
              value={carId}
              onChange={(e) => setCarId(e.target.value)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block font-medium text-zinc-300">
              Status / Notes <span className="text-zinc-500">(visible to Coach)</span>
            </label>
            <input
              value={userNotes}
              onChange={(e) => setUserNotes(e.target.value)}
              placeholder="e.g., DNF / Failed attempt, wet setup test..."
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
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
