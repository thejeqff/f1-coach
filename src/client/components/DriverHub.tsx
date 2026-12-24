import React, { useEffect, useMemo, useRef, useState } from "react";
import { Award, CheckCircle2, Circle, Lock, Save, Trophy, User } from "lucide-react";
import { formatSimShortName } from "../../shared/disciplineReferenceData";
import type { DriverProfile, SkillMilestone } from "../../shared/types";
import { formatLapTime } from "../api";

interface DriverHubProps {
  profile: DriverProfile | null;
  skills: SkillMilestone[];
  onSaveProfile: (patch: Partial<DriverProfile>) => Promise<void>;
  onUpdateSkill: (
    id: string,
    patch: { status?: SkillMilestone["status"]; coach_notes?: string }
  ) => Promise<void>;
}

const NEXT_STATUS: Record<SkillMilestone["status"], SkillMilestone["status"]> = {
  locked: "active",
  active: "mastered",
  mastered: "locked",
};

type SkillFilter = "all" | "universal" | "formula" | "gt" | "rally";

const DriverHubInner: React.FC<DriverHubProps> = ({
  profile,
  skills,
  onSaveProfile,
  onUpdateSkill,
}) => {
  const [name, setName] = useState(profile?.display_name ?? "Driver");
  const [rig, setRig] = useState(profile?.rig_notes ?? "");
  const [goals, setGoals] = useState(profile?.goals ?? "");
  const [tone, setTone] = useState(profile?.coaching_tone ?? "");
  const [skillFilter, setSkillFilter] = useState<SkillFilter>("all");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!profile) return;
    setName(profile.display_name);
    setRig(profile.rig_notes);
    setGoals(profile.goals);
    setTone(profile.coaching_tone);
  }, [profile]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = null;
      }
    };
  }, []);

  const filteredSkills = useMemo(() => {
    if (skillFilter === "all") return skills;
    return skills.filter((s) => (s.discipline || "universal") === skillFilter);
  }, [skills, skillFilter]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveProfile({ display_name: name, rig_notes: rig, goals, coaching_tone: tone });
      setSavedNotice(true);
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = window.setTimeout(() => {
        savedTimerRef.current = null;
        setSavedNotice(false);
      }, 2000);
    } finally {
      setSaving(false);
    }
  };

  if (!profile) {
    return <div className="p-8 text-sm text-zinc-400">Loading driver profile...</div>;
  }

  const assistsBySim =
    profile.assists_by_sim && Object.keys(profile.assists_by_sim).length > 0
      ? profile.assists_by_sim
      : Object.keys(profile.latest_assists).length > 0
        ? { ea_f1: profile.latest_assists }
        : {};

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6 p-4 lg:grid-cols-12">
      <div className="space-y-5 lg:col-span-5">
        <form
          onSubmit={handleSave}
          className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <User className="h-4 w-4 text-emerald-400" />
            Driver Profile &amp; Coaching Context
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
            <label className="mb-1 block text-xs text-zinc-400">Rig / Hardware</label>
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

        {/* Per-Sim Auto-Detected Assists */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-emerald-400">
            Auto-Detected Assists By Sim
          </h3>
          {Object.keys(assistsBySim).length === 0 ? (
            <p className="text-xs text-zinc-500">
              Upload a telemetry file and each game&apos;s detected assists appear here automatically.
            </p>
          ) : (
            <div className="space-y-3">
              {Object.entries(assistsBySim).map(([sim, map]) => (
                <div key={sim}>
                  <div className="mb-1.5 text-[11px] font-semibold text-zinc-300">
                    {formatSimShortName(sim)}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 text-xs">
                    {Object.entries(map).map(([k, v]) => (
                      <div key={k} className="rounded-lg bg-zinc-950/70 px-2.5 py-1.5">
                        <div className="text-[10px] text-zinc-500">{k}</div>
                        <div className="font-medium text-zinc-100">{v}</div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Multi-Discipline Track / Stage PBs */}
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5">
          <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-400">
            <Trophy className="h-3.5 w-3.5" />
            Personal Bests By Sim, Track &amp; Class
          </div>
          {Object.keys(profile.track_pbs).length === 0 ? (
            <p className="text-xs text-zinc-500">No valid laps or stage runs recorded yet.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {Object.entries(profile.track_pbs).map(([key, pb]) => (
                <div
                  key={key}
                  className="flex items-center justify-between rounded-lg bg-zinc-950/70 px-3 py-2"
                >
                  <div>
                    <div className="font-medium text-zinc-100">{key}</div>
                    <div className="text-[10px] text-zinc-500">
                      {pb.car_id}
                      {pb.discipline ? ` · ${pb.discipline.toUpperCase()}` : ""}
                    </div>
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

      {/* Discipline-Filtered Skill Tree */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 lg:col-span-7">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Award className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">
                Multi-Discipline Skill Progression Tree
              </h2>
              <p className="text-xs text-zinc-400">
                Click any badge to cycle Locked → Active → Mastered.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1 text-[11px]">
            {(
              [
                ["all", "All"],
                ["universal", "Core"],
                ["formula", "Formula"],
                ["gt", "GT"],
                ["rally", "Rally"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSkillFilter(id)}
                className={`rounded px-2 py-0.5 font-medium transition ${
                  skillFilter === id
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2.5">
          {filteredSkills.map((sk) => {
            const Icon =
              sk.status === "mastered" ? CheckCircle2 : sk.status === "active" ? Circle : Lock;
            const badgeStyle =
              sk.status === "mastered"
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : sk.status === "active"
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  : "border-zinc-700 bg-zinc-900 text-zinc-500";
            const disc = sk.discipline || "universal";

            return (
              <div
                key={sk.id}
                className="flex items-start justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                      {disc === "universal" ? "Core" : disc}
                    </span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
                      {sk.category}
                    </span>
                    <h3 className="text-sm font-semibold text-zinc-100">{sk.title}</h3>
                  </div>
                  <p className="mt-1 text-xs text-zinc-400">{sk.description}</p>
                  <div className="mt-1.5 font-mono text-[11px] text-emerald-400/80">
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

export const DriverHub = React.memo(DriverHubInner);
DriverHub.displayName = "DriverHub";
