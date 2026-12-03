import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Award,
  BookOpen,
  Gauge,
  Loader2,
  MessageSquare,
  Upload,
} from "lucide-react";
import type {
  ChatMessage,
  DriverProfile,
  KnowledgeDoc,
  SessionDetail,
  SessionListItem,
  SkillMilestone,
} from "../shared/types";
import type { ParseProgress } from "../telemetry/adapter";
import type { SrtWorkerMessage } from "../telemetry/srtWorker";
import { api } from "./api";
import { TelemetryStudio } from "./components/TelemetryStudio";
import { CoachChat } from "./components/CoachChat";
import { DriverHub } from "./components/DriverHub";
import { KnowledgeLibrary } from "./components/KnowledgeLibrary";

type NavView = "studio" | "driver" | "knowledge";
type MobilePane = "telemetry" | "chat";

export const App: React.FC = () => {
  const [view, setView] = useState<NavView>("studio");
  const [mobilePane, setMobilePane] = useState<MobilePane>("telemetry");

  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [activeSession, setActiveSession] = useState<SessionDetail | null>(null);
  const [loadingSession, setLoadingSession] = useState(false);
  const [primaryLapNum, setPrimaryLapNum] = useState<number | null>(null);
  const [compareLapNum, setCompareLapNum] = useState<number | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [memorySummaryCount, setMemorySummaryCount] = useState(0);
  const [sendingChat, setSendingChat] = useState(false);
  const [draftPrompt, setDraftPrompt] = useState("");

  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [skills, setSkills] = useState<SkillMilestone[]>([]);
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);

  const [parseProgress, setParseProgress] = useState<ParseProgress | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadSessionDetail = useCallback(async (id: string) => {
    setLoadingSession(true);
    try {
      const { session } = await api.getSession(id);
      setActiveSession(session);
      const best = session.laps.find((l) => l.is_best) ?? session.laps[0] ?? null;
      setPrimaryLapNum(best ? best.lap_number : null);
      const second = session.laps.find((l) => l.is_valid && !l.is_partial && l.lap_number !== best?.lap_number);
      setCompareLapNum(second ? second.lap_number : null);
    } finally {
      setLoadingSession(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    const [sessRes, chatRes, profRes, kbRes] = await Promise.all([
      api.listSessions(),
      api.getChat(),
      api.getProfile(),
      api.listKnowledge(),
    ]);
    setSessions(sessRes.sessions);
    setMessages(chatRes.messages);
    setMemorySummaryCount(chatRes.memory_summary_count);
    setProfile(profRes.profile);
    setSkills(profRes.skills);
    setDocs(kbRes.docs);

    if (sessRes.sessions.length > 0 && !activeSession) {
      await loadSessionDetail(sessRes.sessions[0].id);
    }
  }, [activeSession, loadSessionDetail]);

  useEffect(() => {
    refreshAll().catch((err) => console.error("Initial load error:", err));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSrtFile = useCallback(
    (file: File) => {
      setUploadError(null);
      setParseProgress({ bytesRead: 0, totalBytes: file.size, rowsProcessed: 0, stage: "reading" });

      const worker = new Worker(new URL("../telemetry/srtWorker.ts", import.meta.url), {
        type: "module",
      });

      worker.onmessage = async (ev: MessageEvent<SrtWorkerMessage>) => {
        const msg = ev.data;
        if (msg.type === "progress") {
          setParseProgress(msg.progress);
        } else if (msg.type === "result") {
          worker.terminate();
          try {
            const { id } = await api.saveSession(msg.payload);
            const [sessRes, profRes] = await Promise.all([api.listSessions(), api.getProfile()]);
            setSessions(sessRes.sessions);
            setProfile(profRes.profile);
            await loadSessionDetail(id);
            setView("studio");
          } catch (err) {
            setUploadError(err instanceof Error ? err.message : "Failed to save session");
          } finally {
            setParseProgress(null);
          }
        } else if (msg.type === "error") {
          worker.terminate();
          setUploadError(msg.message);
          setParseProgress(null);
        }
      };

      worker.onerror = (err) => {
        worker.terminate();
        setUploadError(err.message || "Telemetry worker failed");
        setParseProgress(null);
      };

      worker.postMessage({ file });
    },
    [loadSessionDetail]
  );

  const handleSendChat = useCallback(
    async (text: string, attachContext: boolean) => {
      const lapNums: number[] = [];
      if (attachContext && activeSession) {
        if (primaryLapNum !== null) lapNums.push(primaryLapNum);
        if (compareLapNum !== null) lapNums.push(compareLapNum);
      }

      const optimisticUser: ChatMessage = {
        id: `temp-${Date.now()}`,
        role: "user",
        content: text,
        attached_session_id: attachContext ? activeSession?.id ?? null : null,
        attached_lap_numbers: lapNums,
        grounding_sources: [],
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUser]);
      setSendingChat(true);

      try {
        const { message } = await api.sendChat({
          message: text,
          session_id: attachContext ? activeSession?.id ?? null : null,
          lap_numbers: lapNums,
        });
        setMessages((prev) => [...prev, message]);
        // Refresh profile in case the coach auto-saved the driver's name
        api.getProfile().then((res) => setProfile(res.profile)).catch(() => {});
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: "assistant",
            content: `⚠️ ${err instanceof Error ? err.message : "Could not reach coach"}`,
            attached_session_id: null,
            attached_lap_numbers: [],
            grounding_sources: [],
            created_at: new Date().toISOString(),
          },
        ]);
      } finally {
        setSendingChat(false);
      }
    },
    [activeSession, primaryLapNum, compareLapNum]
  );

  const pct =
    parseProgress && parseProgress.totalBytes > 0
      ? Math.min(100, Math.round((parseProgress.bytesRead / parseProgress.totalBytes) * 100))
      : 0;

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-100"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const f = e.dataTransfer.files?.[0];
        if (f && f.name.toLowerCase().endsWith(".csv")) handleSrtFile(f);
      }}
    >
      {/* Top Navbar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950/90 px-4 py-2.5 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500 text-zinc-950">
            <Gauge className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-zinc-100">F1 Coach</h1>
            <p className="hidden text-[10px] text-zinc-500 sm:block">
              Telemetry Studio & Personal Race Engineer
            </p>
          </div>
        </div>

        <nav className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900/70 p-1 text-xs">
          {(
            [
              ["studio", "Studio + Coach", Activity],
              ["driver", "Profile & Skills", Award],
              ["knowledge", "Knowledge Library", BookOpen],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setView(id)}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                view === id ? "bg-zinc-800 text-emerald-400" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.tsv,.txt"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleSrtFile(f);
              e.target.value = "";
            }}
          />
          <button
            disabled={Boolean(parseProgress)}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
          >
            {parseProgress ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            <span>Upload SRT</span>
          </button>
        </div>
      </header>

      {/* Streaming Parse Progress Bar */}
      {parseProgress && (
        <div className="border-b border-emerald-500/30 bg-emerald-950/40 px-4 py-2 text-xs">
          <div className="flex items-center justify-between text-emerald-300">
            <span>
              {parseProgress.stage === "reading"
                ? `Streaming raw SRT locally... ${parseProgress.rowsProcessed.toLocaleString()} rows`
                : "Analyzing corners, setup & adaptive traces..."}
            </span>
            <span className="font-mono">{pct}%</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-900">
            <div
              className="h-full bg-emerald-400 transition-all duration-150"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {uploadError && (
        <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-950/40 px-4 py-2 text-xs text-rose-300">
          <span>Upload error: {uploadError}</span>
          <button onClick={() => setUploadError(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 overflow-hidden">
        {view === "studio" && (
          <div className="flex h-full flex-col lg:grid lg:grid-cols-12 lg:gap-4 lg:p-4">
            {/* Mobile Pane Switcher */}
            <div className="flex border-b border-zinc-800 bg-zinc-900/60 p-1.5 text-xs lg:hidden">
              <button
                onClick={() => setMobilePane("telemetry")}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium ${
                  mobilePane === "telemetry" ? "bg-zinc-800 text-emerald-400" : "text-zinc-400"
                }`}
              >
                <Activity className="h-3.5 w-3.5" /> Telemetry Studio
              </button>
              <button
                onClick={() => setMobilePane("chat")}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium ${
                  mobilePane === "chat" ? "bg-zinc-800 text-emerald-400" : "text-zinc-400"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" /> Coach Chat
              </button>
            </div>

            <div
              className={`h-full overflow-hidden p-3 lg:col-span-7 lg:block lg:p-0 ${
                mobilePane === "telemetry" ? "block" : "hidden"
              }`}
            >
              <TelemetryStudio
                sessions={sessions}
                activeSession={activeSession}
                loadingSession={loadingSession}
                primaryLapNum={primaryLapNum}
                compareLapNum={compareLapNum}
                onSelectSession={loadSessionDetail}
                onDeleteSession={async (id) => {
                  await api.deleteSession(id);
                  const { sessions: next } = await api.listSessions();
                  setSessions(next);
                  if (next.length > 0) await loadSessionDetail(next[0].id);
                  else setActiveSession(null);
                }}
                onSelectPrimaryLap={setPrimaryLapNum}
                onSelectCompareLap={setCompareLapNum}
                onUploadClick={() => fileInputRef.current?.click()}
                onAskCoach={(prompt) => {
                  setDraftPrompt(prompt);
                  setMobilePane("chat");
                }}
              />
            </div>

            <div
              className={`h-full overflow-hidden p-3 lg:col-span-5 lg:block lg:p-0 ${
                mobilePane === "chat" ? "block" : "hidden"
              }`}
            >
              <CoachChat
                messages={messages}
                memorySummaryCount={memorySummaryCount}
                sending={sendingChat}
                driverName={profile?.display_name ?? "Driver"}
                onSetDriverName={async (name) => {
                  await api.updateProfile({ display_name: name });
                  const { profile: updated } = await api.getProfile();
                  setProfile(updated);
                }}
                activeSession={activeSession}
                primaryLapNum={primaryLapNum}
                compareLapNum={compareLapNum}
                draftPrompt={draftPrompt}
                onDraftChange={setDraftPrompt}
                onSend={handleSendChat}
              />
            </div>
          </div>
        )}

        {view === "driver" && (
          <div className="h-full overflow-y-auto">
            <DriverHub
              profile={profile}
              skills={skills}
              onSaveProfile={async (patch) => {
                await api.updateProfile(patch);
                const { profile: updated } = await api.getProfile();
                setProfile(updated);
              }}
              onUpdateSkill={async (id, patch) => {
                await api.updateSkill(id, patch);
                const { skills: updated } = await api.getProfile();
                setSkills(updated);
              }}
            />
          </div>
        )}

        {view === "knowledge" && (
          <div className="h-full overflow-y-auto">
            <KnowledgeLibrary
              docs={docs}
              onAddDoc={async (doc) => {
                await api.addKnowledge(doc);
                const { docs: next } = await api.listKnowledge();
                setDocs(next);
              }}
              onDeleteDoc={async (id) => {
                await api.deleteKnowledge(id);
                const { docs: next } = await api.listKnowledge();
                setDocs(next);
              }}
            />
          </div>
        )}
      </main>
    </div>
  );
};
