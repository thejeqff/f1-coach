import { Hono } from "hono";
import type { DriverProfile, SkillMilestone } from "../../shared/types";

export const profileRoutes = new Hono<{ Bindings: Env }>();

profileRoutes.get("/", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM driver_profile WHERE id = 1").first<Record<string, unknown>>();
  const { results: skills } = await c.env.DB.prepare(
    "SELECT * FROM skill_milestones ORDER BY sort_order ASC"
  ).all<SkillMilestone>();

  if (!row) {
    return c.json({ error: "Profile not initialized" }, 404);
  }

  const profile: DriverProfile = {
    id: Number(row.id),
    display_name: String(row.display_name),
    rig_notes: String(row.rig_notes),
    goals: String(row.goals),
    coaching_tone: String(row.coaching_tone),
    preferred_units: String(row.preferred_units) === "mph" ? "mph" : "kph",
    latest_assists: JSON.parse(String(row.latest_assists_json || "{}")),
    assists_by_sim: JSON.parse(String(row.assists_by_sim_json || "{}")),
    track_pbs: JSON.parse(String(row.track_pbs_json || "{}")),
    updated_at: String(row.updated_at),
  };

  const normalizedSkills = skills.map((s) => ({
    ...s,
    discipline: (s.discipline || "universal") as SkillMilestone["discipline"],
  }));

  return c.json({ profile, skills: normalizedSkills });
});

profileRoutes.put("/", async (c) => {
  const body = (await c.req.json()) as Partial<DriverProfile>;
  await c.env.DB.prepare(
    `UPDATE driver_profile
     SET display_name = COALESCE(?, display_name),
         rig_notes = COALESCE(?, rig_notes),
         goals = COALESCE(?, goals),
         coaching_tone = COALESCE(?, coaching_tone),
         preferred_units = COALESCE(?, preferred_units),
         updated_at = datetime('now')
     WHERE id = 1`
  )
    .bind(
      body.display_name ?? null,
      body.rig_notes ?? null,
      body.goals ?? null,
      body.coaching_tone ?? null,
      body.preferred_units ?? null
    )
    .run();

  return c.json({ updated: true });
});

profileRoutes.patch("/skills/:id", async (c) => {
  const id = c.req.param("id");
  const body = (await c.req.json()) as { status?: SkillMilestone["status"]; coach_notes?: string };

  await c.env.DB.prepare(
    `UPDATE skill_milestones
     SET status = COALESCE(?, status),
         coach_notes = COALESCE(?, coach_notes),
         updated_at = datetime('now')
     WHERE id = ?`
  )
    .bind(body.status ?? null, body.coach_notes ?? null, id)
    .run();

  return c.json({ updated: true });
});
