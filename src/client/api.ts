import type {
  ChatSendResponse,
  ChatSyncResponse,
  DriverProfile,
  KnowledgeDoc,
  KnowledgeDocDetail,
  KnownTelemetryFile,
  ParsedSessionPayload,
  SessionDetail,
  SessionListItem,
  SessionPatch,
  SkillMilestone,
} from "../shared/types";
import type { GzippedFullLap } from "../telemetry/srtWorker";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryable: boolean;

  constructor(message: string, status: number, code?: string, retryable = false) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export function friendlyHttpError(
  status: number,
  serverMessage?: string,
  serverRetryable?: boolean
): { message: string; retryable: boolean } {
  const cleaned = typeof serverMessage === "string" ? serverMessage.trim() : "";
  if (cleaned && !/^\s*</.test(cleaned)) {
    return {
      message: cleaned,
      retryable: serverRetryable ?? (status >= 500 || status === 429 || status === 408),
    };
  }

  if (status === 401) {
    return {
      message: "Your session has expired. Refresh the page to sign back in.",
      retryable: false,
    };
  }
  if (status === 403) {
    return {
      message: "You don't have permission for this action. Try refreshing the page.",
      retryable: false,
    };
  }
  if (status === 429) {
    return {
      message:
        "API usage or rate limit reached. Check your Gemini quota/spend cap or try again shortly.",
      retryable: false,
    };
  }
  if (status === 408 || status === 504 || status === 524) {
    return {
      message: "The coach took too long to respond. Please try sending your message again.",
      retryable: true,
    };
  }
  if (status === 502 || status === 503) {
    return {
      message: "The coach service is temporarily unavailable. Please try again in a moment.",
      retryable: true,
    };
  }
  return {
    message: "Something went wrong talking to the server. Please try again in a moment.",
    retryable: true,
  };
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(
      "Couldn't reach Pit Wall Coach — check your internet connection and try again.",
      0,
      "network_error",
      true
    );
  }

  if (!res.ok) {
    const parsed = (await res.json().catch(() => null)) as {
      error?: string;
      code?: string;
      retryable?: boolean;
    } | null;
    const { message, retryable } = friendlyHttpError(res.status, parsed?.error, parsed?.retryable);
    throw new ApiError(message, res.status, parsed?.code, retryable);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () =>
    apiFetch<{
      ok: boolean;
      model: string;
      summary_model?: string;
      thinking_level?: string;
      auth_mode: string;
      gemini_configured: boolean;
    }>("/api/health"),

  listSessions: () => apiFetch<{ sessions: SessionListItem[] }>("/api/sessions"),
  listKnownFilenames: () =>
    apiFetch<{ filenames: string[]; files?: KnownTelemetryFile[] }>("/api/sessions/filenames"),
  getSession: (id: string) => apiFetch<{ session: SessionDetail }>(`/api/sessions/${id}`),
  saveSession: (payload: ParsedSessionPayload) =>
    apiFetch<{
      id: string;
      status: string;
      skipped?: boolean;
      upgraded?: boolean;
      gained_laps?: boolean;
      reparsed?: boolean;
    }>("/api/sessions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  uploadSession60HzTraces: async (
    sessionId: string,
    laps: GzippedFullLap[],
    onBatchProgress?: (uploadedLaps: number, totalLaps: number) => void
  ): Promise<{ storedLaps: number; committed: boolean }> => {
    const BATCH_SIZE = 6;
    let storedLaps = 0;
    let committed = false;

    for (let i = 0; i < laps.length; i += BATCH_SIZE) {
      const batch = laps.slice(i, i + BATCH_SIZE);
      const isLast = i + BATCH_SIZE >= laps.length;
      const formData = new FormData();
      for (const lap of batch) {
        formData.append(
          `lap_${lap.lap_number}`,
          new Blob([lap.gz], { type: "application/gzip" }),
          `lap-${lap.lap_number}.json.gz`
        );
      }
      if (isLast) {
        formData.append("commit", "true");
      }

      let res: Response;
      try {
        res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/traces-60hz`, {
          method: "POST",
          body: formData,
        });
      } catch {
        throw new ApiError(
          "Couldn't finish uploading 60 Hz telemetry traces — check your internet connection.",
          0,
          "network_error",
          true
        );
      }

      if (!res.ok) {
        const parsed = (await res.json().catch(() => null)) as {
          error?: string;
          code?: string;
          retryable?: boolean;
        } | null;
        const { message, retryable } = friendlyHttpError(res.status, parsed?.error, parsed?.retryable);
        throw new ApiError(message, res.status, parsed?.code, retryable);
      }

      const data = (await res.json()) as { stored_laps?: number; committed?: boolean };
      storedLaps += Number(data.stored_laps ?? batch.length);
      committed = Boolean(data.committed);
      if (onBatchProgress) {
        onBatchProgress(Math.min(laps.length, i + batch.length), laps.length);
      }
    }

    return { storedLaps, committed };
  },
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
  getKnowledgeDoc: (id: string) =>
    apiFetch<{ doc: KnowledgeDocDetail }>(`/api/knowledge/${encodeURIComponent(id)}`),
  addKnowledge: (body: { title: string; category?: string; source_filename?: string; content: string }) =>
    apiFetch<{ id: string; chunk_count: number; doc?: KnowledgeDoc }>("/api/knowledge", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateKnowledgeDoc: (id: string, body: { title: string; category: string; content: string }) =>
    apiFetch<{ updated: boolean; chunk_count: number; doc: KnowledgeDoc }>(
      `/api/knowledge/${encodeURIComponent(id)}`,
      {
        method: "PUT",
        body: JSON.stringify(body),
      }
    ),
  deleteKnowledge: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/knowledge/${encodeURIComponent(id)}`, { method: "DELETE" }),

  getChat: (opts?: {
    limit?: number;
    before_created_at?: string;
    before_id?: string;
    sync_token?: string;
  }) => {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.before_created_at) params.set("before_created_at", opts.before_created_at);
    if (opts?.before_id) params.set("before_id", opts.before_id);
    if (opts?.sync_token) params.set("sync_token", opts.sync_token);
    const qs = params.toString();
    return apiFetch<ChatSyncResponse>(qs ? `/api/chat?${qs}` : "/api/chat");
  },
  sendChat: (body: {
    message: string;
    session_id?: string | null;
    lap_numbers?: number[];
    allow_web_search?: boolean;
  }) =>
    apiFetch<ChatSendResponse>("/api/chat", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  resolveChatAction: (
    actionId: string,
    body: {
      decision: "approve" | "decline";
      edited_web_search?: { queries: string[]; urls?: string[]; note?: string };
      edited_knowledge?: { title: string; category: string; content: string };
    }
  ) =>
    apiFetch<ChatSendResponse>(`/api/chat/actions/${encodeURIComponent(actionId)}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteUnansweredMessage: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/chat/${encodeURIComponent(id)}`, {
      method: "DELETE",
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
