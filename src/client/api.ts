import type {
  ChatMessage,
  DriverProfile,
  KnowledgeDoc,
  ParsedSessionPayload,
  SessionDetail,
  SessionListItem,
  SessionPatch,
  SkillMilestone,
} from "../shared/types";

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ error: res.statusText }))) as { error?: string };
    throw new Error(err.error || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () =>
    apiFetch<{ ok: boolean; model: string; auth_mode: string; gemini_configured: boolean }>(
      "/api/health"
    ),

  listSessions: () => apiFetch<{ sessions: SessionListItem[] }>("/api/sessions"),
  listKnownFilenames: () => apiFetch<{ filenames: string[] }>("/api/sessions/filenames"),
  getSession: (id: string) => apiFetch<{ session: SessionDetail }>(`/api/sessions/${id}`),
  saveSession: (payload: ParsedSessionPayload) =>
    apiFetch<{ id: string; status: string; skipped?: boolean }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateSession: (id: string, patch: SessionPatch) =>
    apiFetch<{ updated: boolean }>(`/api/sessions/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteSession: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/sessions/${id}`, { method: "DELETE" }),

  getProfile: () => apiFetch<{ profile: DriverProfile; skills: SkillMilestone[] }>("/api/profile"),
  updateProfile: (patch: Partial<DriverProfile>) =>
    apiFetch<{ updated: boolean }>("/api/profile", {
      method: "PUT",
      body: JSON.stringify(patch),
    }),
  updateSkill: (id: string, patch: { status?: SkillMilestone["status"]; coach_notes?: string }) =>
    apiFetch<{ updated: boolean }>(`/api/profile/skills/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  listKnowledge: () => apiFetch<{ docs: KnowledgeDoc[] }>("/api/knowledge"),
  addKnowledge: (body: { title: string; category?: string; source_filename?: string; content: string }) =>
    apiFetch<{ id: string; chunk_count: number }>("/api/knowledge", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteKnowledge: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/knowledge/${id}`, { method: "DELETE" }),

  getChat: () => apiFetch<{ messages: ChatMessage[]; memory_summary_count: number }>("/api/chat"),
  sendChat: (body: { message: string; session_id?: string | null; lap_numbers?: number[] }) =>
    apiFetch<{ user_message?: ChatMessage; message: ChatMessage }>("/api/chat", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};

export function formatLapTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds <= 0) return "--:--.---";
  const mins = Math.floor(seconds / 60);
  const rem = seconds - mins * 60;
  const secs = Math.floor(rem);
  const ms = Math.round((rem - secs) * 1000);
  return `${mins}:${String(secs).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}
