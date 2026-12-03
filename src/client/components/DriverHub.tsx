import React, { useState } from "react";
import { Award, CheckCircle2, Circle, Lock, Save, Trophy, User } from "lucide-react";
import type { DriverProfile, SkillMilestone } from "../../shared/types";
import { formatLapTime } from "../api";

interface DriverHubProps {
  profile: DriverProfile | null;
  skills: SkillMilestone[];
  onSaveProfile: (patch: Partial<DriverProfile>) => Promise<void>;
  onUpdateSkill: (id: string, patch: { status?: SkillMilestone["status"]; coach_notes?: string }) => Promise<void>;
}

const NEXT_STATUS: Record<SkillMilestone["status"], SkillMilestone["status"]> = {
  locked: "active",
  active: "mastered",
  mastered: "locked",
};

export const DriverHub: React.FC<DriverHubProps> = ({
  profile,
  skills,
  onSaveProfile,
  onUpdateSkill,
}) => {
  const [name, setName] = useState(profile?.display_name ?? "Driver");
  const [rig, setRig] = useState(profile?.rig_notes ?? "");
  const [goals, setGoals] = useState(profile?.goals ?? "");
  const [tone, setTone] = useState(profile?.coaching_tone ?? "");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveProfile({
        display_name: name,
        rig_notes: rig,
        goals,
        coaching_tone: tone,
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } finally {
      setSaving(false);
    }
  };

  if (!profile) {
    return <div className="p-8 text-sm text-zinc-400">Loading driver profile...</div>;
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 p-4 lg:grid-cols-12">
      {/* Left: Profile + Assists + PBs */}
      <div className="space-y-5 lg:col-span-5">
        <form
          onSubmit={handleSave}
          className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <User className="h-4 w-4 text-emerald-400" />
            Driver Profile & Coaching Context
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-400">Display Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-400">Rig / Hardware (Wheel, Pedals, Controller)</label>
            <input
              value={rig}
              onChange={(e) => setRig(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-400">Sim Racing Goals</label>
            <textarea
              rows={3}
              value={goals}
              onChange={(e) => setGoals(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-400">Coach Personality</label>
            <input
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? "Saving..." : savedNotice ? "Saved!" : "Save Profile"}
          </button>
        </form>

        {/* Auto-detected assists */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-emerald-400">
            Latest Auto-Detected Assists (From SRT)
          </h3>
          {Object.keys(profile.latest_assists).length === 0 ? (
            <p className="text-xs text-zinc-500">
              Upload your first SRT file and your exact in-game assists will appear here automatically.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-2 text-xs">
              {Object.entries(profile.latest_assists).map(([k, v]) => (
                <div key={k} className="rounded-lg bg-zinc-950/70 px-3 py-2">
                  <div className="text-[10px] text-zinc-500">{k}</div>
                  <div className="font-medium text-zinc-100">{v}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Track PBs */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5">
          <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-400">
            <Trophy className="h-3.5 w-3.5" />
            Personal Bests By Track & Regulation
          </div>
          {Object.keys(profile.track_pbs).length === 0 ? (
            <p className="text-xs text-zinc-500">No valid laps recorded yet.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {Object.entries(profile.track_pbs).map(([key, pb]) => (
                <div
                  key={key}
                  className="flex items-center justify-between rounded-lg bg-zinc-950/70 px-3 py-2"
                >
                  <div>
                    <div className="font-medium text-zinc-100">{key}</div>
                    <div className="text-[10px] text-zinc-500">{pb.car_id}</div>
                  </div>
                  <div className="font-mono font-semibold text-emerald-400">
                    {formatLapTime(pb.lap_time_s)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right: Scaffolded Skill Progression Tree */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 lg:col-span-7">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Award className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Sim Racing Upskilling Progression Tree
              </h2>
              <p className="text-xs text-zinc-400">
                Click any milestone badge to cycle status (Locked → Active → Mastered). Your coach uses
                this to scaffold drills at your pace.
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-2.5">
          {skills.map((sk) => {
            const Icon =
              sk.status === "mastered"
                ? CheckCircle2
                : sk.status === "active"
                ? Circle
                : Lock;
            const badgeStyle =
              sk.status === "mastered"
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : sk.status === "active"
                ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                : "border-zinc-700 bg-zinc-900 text-zinc-500";

            return (
              <div
                key={sk.id}
                className="flex items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
                      {sk.category}
                    </span>
                    <h3 className="text-sm font-semibold text-zinc-100">{sk.title}</h3>
                  </div>
                  <p className="mt-1 text-xs text-zinc-400">{sk.description}</p>
                  <div className="mt-1.5 text-[11px] font-mono text-emerald-400/80">
                    Target: {sk.target_assist_or_metric}
                  </div>
                </div>

                <button
                  onClick={() => onUpdateSkill(sk.id, { status: NEXT_STATUS[sk.status] })}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold capitalize transition ${badgeStyle}`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {sk.status}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
