import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Brain,
  ChevronUp,
  ExternalLink,
  Globe,
  Loader2,
  MapPin,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { getPendingReplyStatus } from "../../shared/chatState";
import { resolveSimUiConfig, type ResolvedSimUiConfig } from "../../shared/simUiConfig";
import type { ChatMessage, PendingCoachAction, SessionDetail } from "../../shared/types";
import {
  formatTextareaMirrorValue,
  shouldEnterSubmitComposer,
} from "../mobileViewport";
import {
  CoachActionModal,
  type ResolveCoachActionExtra,
} from "./CoachActionModal";

// Hoisted to module scope so ReactMarkdown never invalidates memoized renders
const REMARK_PLUGINS = [remarkGfm];

export interface ChatSendError {
  message: string;
  code?: string;
  retryable: boolean;
  failedText: string;
  attachContext: boolean;
  allowWebSearch?: boolean;
  sessionId: string | null;
  lapNumbers: number[];
}

interface CoachChatProps {
  messages: ChatMessage[];
  hasMoreMessages?: boolean;
  loadingOlderMessages?: boolean;
  onLoadEarlier?: () => void;
  memorySummaryCount: number;
  sending: boolean;
  syncing?: boolean;
  lastSyncedAt?: Date | null;
  onSync?: () => void;
  serverClockOffsetMs?: number;
  pendingAction?: PendingCoachAction | null;
  resolvingAction?: boolean;
  actionError?: string | null;
  onResolveAction?: (
    actionId: string,
    decision: "approve" | "decline",
    extra?: ResolveCoachActionExtra
  ) => Promise<void> | void;
  chatError?: ChatSendError | null;
  onRetryError?: () => void;
  onEditError?: () => void;
  onDismissError?: () => void;
  onRetryStalled?: (msg: ChatMessage) => Promise<void> | void;
  onDismissStalled?: (msgId: string) => Promise<void> | void;
  driverName: string;
  onSetDriverName: (name: string) => Promise<void>;
  activeSession: SessionDetail | null;
  primaryLapNum: number | null;
  compareLapNum: number | null;
  draftPrompt: string;
  onDraftConsumed: () => void;
  onSend: (message: string, attachContext: boolean, allowWebSearch: boolean) => void;
  isVisible?: boolean;
  isMobileKeyboardOpen?: boolean;
}

const DEFAULT_QUICK_PROMPTS = [
  "Debrief my latest session — what went well and what are my top 2 focus areas?",
  "Compare my recent laps or runs and tell me where I'm leaving the most time.",
  "How are my braking, tyre temps, and pedal inputs looking?",
  "Based on my current assists and goals, what's a fun next skill drill to try?",
];

interface ChatMessageItemProps {
  message: ChatMessage;
}

const ChatMessageItem: React.FC<ChatMessageItemProps> = React.memo(({ message: m }) => (
  <div className={`flex flex-col ${m.role === "user" ? "items-end" : "items-start"}`}>
    <div
      className={`max-w-[92%] rounded-2xl px-4 py-3 text-base leading-relaxed ${
        m.role === "user"
          ? "border border-emerald-500/30 bg-emerald-500/20 text-zinc-100"
          : "border border-zinc-800 bg-zinc-900 text-zinc-200"
      }`}
    >
      {m.role === "assistant" ? (
        <div className="prose prose-invert prose-base max-w-none prose-p:my-1.5 prose-ul:my-1.5 prose-li:my-0.5 prose-headings:text-emerald-300 prose-strong:text-zinc-100 prose-code:text-emerald-300">
          <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{m.content}</ReactMarkdown>
        </div>
      ) : (
        <p className="whitespace-pre-wrap">{m.content}</p>
      )}

      {m.role === "assistant" && m.grounding_sources.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-zinc-800 pt-2">
          {m.grounding_sources.map((src, i) => {
            const icon =
              src.type === "web" ? (
                <Globe className="h-3 w-3 text-sky-400" />
              ) : src.type === "knowledge" ? (
                <BookOpen className="h-3 w-3 text-violet-400" />
              ) : src.type === "telemetry" ? (
                <Activity className="h-3 w-3 text-emerald-400" />
              ) : (
                <MapPin className="h-3 w-3 text-amber-400" />
              );

            return src.url ? (
              <a
                key={`${src.type}-${src.url}-${i}`}
                href={src.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/80 px-2 py-0.5 text-[11px] text-sky-300 hover:border-sky-500/40"
              >
                {icon}
                <span className="max-w-[160px] truncate">{src.title}</span>
                <ExternalLink className="h-2.5 w-2.5 opacity-60" />
              </a>
            ) : (
              <span
                key={`${src.type}-${src.title}-${i}`}
                title={src.title}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/80 px-2 py-0.5 text-[11px] text-zinc-400"
              >
                {icon}
                <span className="max-w-[280px] truncate">{src.title}</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  </div>
));

ChatMessageItem.displayName = "ChatMessageItem";

interface ChatComposerProps {
  sending: boolean;
  resolvingAction: boolean;
  attachContext: boolean;
  onToggleAttachContext: (next: boolean) => void;
  activeSession: SessionDetail | null;
  primaryLapNum: number | null;
  compareLapNum: number | null;
  ui: ResolvedSimUiConfig | null;
  draftPrompt: string;
  onDraftConsumed: () => void;
  onSend: (message: string, attachContext: boolean, allowWebSearch: boolean) => void;
  isMobileKeyboardOpen: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
}

const ChatComposer: React.FC<ChatComposerProps> = React.memo(
  ({
    sending,
    resolvingAction,
    attachContext,
    onToggleAttachContext,
    activeSession,
    primaryLapNum,
    compareLapNum,
    ui,
    draftPrompt,
    onDraftConsumed,
    onSend,
    isMobileKeyboardOpen,
    textareaRef,
  }) => {
    const [input, setInput] = useState("");
    const [allowWebSearch, setAllowWebSearch] = useState(false);
    const enterSubmits = useMemo(() => shouldEnterSubmitComposer(), []);

    useEffect(() => {
      if (draftPrompt) {
        setInput(draftPrompt);
        onDraftConsumed();
        textareaRef.current?.focus();
      }
    }, [draftPrompt, onDraftConsumed, textareaRef]);

    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = input.trim();
      if (!trimmed || sending || resolvingAction) return;
      onSend(trimmed, attachContext, allowWebSearch);
      setInput("");
      setAllowWebSearch(false);
    };

    return (
      <form
        onSubmit={handleSubmit}
        className={`w-full max-w-full shrink-0 border-t border-zinc-800 bg-zinc-900/80 px-3 ${
          isMobileKeyboardOpen ? "py-2" : "pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        } lg:p-3`}
      >
        <div
          className={`${
            isMobileKeyboardOpen ? "mb-1.5" : "mb-2"
          } flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs`}
        >
          {activeSession ? (
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-zinc-400">
              <input
                type="checkbox"
                checked={attachContext}
                onChange={(e) => onToggleAttachContext(e.target.checked)}
                className="shrink-0 rounded border-zinc-700 bg-zinc-950 text-emerald-500 focus:ring-emerald-500"
              />
              <span className="truncate">
                Prioritize{" "}
                <strong className="text-emerald-400">
                  {activeSession.track_city} ({ui?.chatContextTag ?? activeSession.game_display_name})
                </strong>
                {primaryLapNum !== null && ` · ${ui?.unitLabel ?? "Lap"} ${primaryLapNum}`}
                {compareLapNum !== null && ` vs ${ui?.unitLabel ?? "Lap"} ${compareLapNum}`}
                <span className="text-zinc-500"> · all sims searchable</span>
              </span>
            </label>
          ) : (
            <span className="flex-1 text-[11px] text-zinc-500">
              {enterSubmits
                ? "Enter to send · Shift+Enter for new line"
                : "Return adds a new line · Tap send button"}
            </span>
          )}

          <button
            type="button"
            aria-pressed={allowWebSearch}
            onClick={() => setAllowWebSearch((prev) => !prev)}
            title="Pre-approve web search for this next message (resets to Off after sending)"
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
              allowWebSearch
                ? "border-sky-500/60 bg-sky-500/20 text-sky-200"
                : "border-zinc-700 bg-zinc-950/70 text-zinc-400 hover:border-sky-500/40 hover:text-sky-300"
            }`}
          >
            <Globe className="h-3 w-3" />
            <span>{allowWebSearch ? "Web search: On" : "Allow web search"}</span>
          </button>
        </div>

        <div className="flex items-end gap-2">
          <div className="grid min-w-0 flex-1">
            <div
              aria-hidden="true"
              className="pointer-events-none invisible col-start-1 row-start-1 max-h-32 min-h-[76px] overflow-hidden whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-xl border border-transparent px-3.5 py-3 text-base leading-6 sm:max-h-36"
            >
              {formatTextareaMirrorValue(input)}
            </div>
            <textarea
              ref={textareaRef}
              rows={2}
              enterKeyHint={enterSubmits ? "send" : "enter"}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmit(e);
                  return;
                }
                if (
                  enterSubmits &&
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  handleSubmit(e);
                }
              }}
              placeholder={`Ask your race engineer about your ${
                ui?.unitLabel === "Run" ? "stage runs" : "laps"
              }, corners, setup, or next skill...`}
              className="col-start-1 row-start-1 h-full max-h-32 min-h-[76px] w-full resize-none overflow-y-auto overscroll-contain break-words [overflow-wrap:anywhere] rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-3 text-base leading-6 text-zinc-100 placeholder-zinc-500 focus:border-emerald-500 focus:outline-none sm:max-h-36"
            />
          </div>
          <button
            type="submit"
            aria-label="Send message"
            disabled={sending || resolvingAction || !input.trim()}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-40"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>
    );
  }
);

ChatComposer.displayName = "ChatComposer";

const CoachChatInner: React.FC<CoachChatProps> = ({
  messages,
  hasMoreMessages = false,
  loadingOlderMessages = false,
  onLoadEarlier,
  memorySummaryCount,
  sending,
  syncing = false,
  lastSyncedAt = null,
  onSync,
  serverClockOffsetMs = 0,
  pendingAction = null,
  resolvingAction = false,
  actionError = null,
  onResolveAction,
  chatError = null,
  onRetryError,
  onEditError,
  onDismissError,
  onRetryStalled,
  onDismissStalled,
  driverName,
  onSetDriverName,
  activeSession,
  primaryLapNum,
  compareLapNum,
  draftPrompt,
  onDraftConsumed,
  onSend,
  isVisible = true,
  isMobileKeyboardOpen = false,
}) => {
  const [attachContext, setAttachContext] = useState(true);
  const [nameInput, setNameInput] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [stalledBusy, setStalledBusy] = useState(false);
  const [modalMinimized, setModalMinimized] = useState(false);

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const hasInitialScrolledRef = useRef(false);
  const wasNearBottomRef = useRef(true);
  const prevVisibleRef = useRef(isVisible);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prevFirstMsgIdRef = useRef<string | null>(null);
  const prependScrollRef = useRef<{ prevScrollHeight: number; prevScrollTop: number } | null>(
    null
  );
  const messageCountRef = useRef(messages.length);
  const scrollRafRef = useRef<number | null>(null);

  const ui = useMemo(
    () => (activeSession ? resolveSimUiConfig(activeSession) : null),
    [activeSession]
  );

  const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
  const lastMsgId = lastMsg?.id ?? null;
  const firstMsgId = messages[0]?.id ?? null;
  const pendingStatus = getPendingReplyStatus(
    messages,
    sending,
    nowMs + serverClockOffsetMs,
    undefined,
    Boolean(pendingAction)
  );

  useEffect(() => {
    messageCountRef.current = messages.length;
  }, [messages.length]);

  useEffect(() => {
    setModalMinimized(false);
  }, [pendingAction?.id]);

  useEffect(() => {
    setNowMs(Date.now());
  }, [lastMsgId, pendingAction?.id]);

  useEffect(() => {
    if (pendingStatus !== "replying_other_device") return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [pendingStatus]);

  // Preserve scroll offset when older messages are prepended
  useLayoutEffect(() => {
    const el = messagesContainerRef.current;
    const snap = prependScrollRef.current;
    if (el && snap && firstMsgId !== prevFirstMsgIdRef.current) {
      const delta = el.scrollHeight - snap.prevScrollHeight;
      el.scrollTop = snap.prevScrollTop + delta;
      prependScrollRef.current = null;
    }
    prevFirstMsgIdRef.current = firstMsgId;
  }, [firstMsgId, messages.length]);

  // Jump straight to bottom on initial load / mobile pane switch; smooth-scroll only on new trailing messages or sending
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;

    const justBecameVisible = isVisible && !prevVisibleRef.current;
    prevVisibleRef.current = isVisible;

    const lastChanged = lastMsgId !== prevLastMsgIdRef.current;
    prevLastMsgIdRef.current = lastMsgId;

    if (el.clientHeight === 0) return;

    if (!hasInitialScrolledRef.current || justBecameVisible) {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        el.scrollTop = el.scrollHeight;
        if (messageCountRef.current > 0) {
          hasInitialScrolledRef.current = true;
          wasNearBottomRef.current = true;
        }
      });
      return () => {
        if (scrollRafRef.current !== null) {
          window.cancelAnimationFrame(scrollRafRef.current);
          scrollRafRef.current = null;
        }
      };
    }

    if (lastChanged || sending || pendingStatus === "replying_other_device") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
  }, [lastMsgId, sending, isVisible, pendingStatus]);

  // Create ResizeObserver once and disconnect on unmount (no churn per message)
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    let prevHeight = el.clientHeight;
    const observer = new ResizeObserver(() => {
      const nextHeight = el.clientHeight;
      if (nextHeight === 0) {
        prevHeight = 0;
        return;
      }
      if ((prevHeight === 0 && !hasInitialScrolledRef.current) || wasNearBottomRef.current) {
        el.scrollTop = el.scrollHeight;
        if (messageCountRef.current > 0) {
          hasInitialScrolledRef.current = true;
          wasNearBottomRef.current = true;
        }
      }
      prevHeight = nextHeight;
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const handleLoadEarlierClick = () => {
    if (!onLoadEarlier || loadingOlderMessages) return;
    const el = messagesContainerRef.current;
    if (el) {
      prependScrollRef.current = {
        prevScrollHeight: el.scrollHeight,
        prevScrollTop: el.scrollTop,
      };
    }
    onLoadEarlier();
  };

  const quickPrompts = ui ? ui.quickPrompts : DEFAULT_QUICK_PROMPTS;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-zinc-900/40 lg:rounded-2xl lg:border lg:border-zinc-800">
      {/* Header */}
      <div
        className={`flex shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900/80 ${
          isMobileKeyboardOpen ? "px-3 py-1.5 lg:px-4 lg:py-3" : "px-3 py-2 sm:px-4 sm:py-3"
        }`}
      >
        <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
          <div
            className={`flex shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ${
              isMobileKeyboardOpen ? "h-6 w-6 lg:h-8 lg:w-8" : "h-8 w-8"
            }`}
          >
            <Sparkles
              className={isMobileKeyboardOpen ? "h-3.5 w-3.5 lg:h-4 lg:w-4" : "h-4 w-4"}
            />
          </div>
          <div className="min-w-0">
            <h2
              className={`truncate font-semibold text-zinc-100 ${
                isMobileKeyboardOpen ? "text-sm lg:text-base" : "text-sm sm:text-base"
              }`}
            >
              Race Engineer & Coach
            </h2>
            <p
              className={`text-xs text-zinc-400 ${
                isMobileKeyboardOpen ? "hidden lg:block" : "hidden sm:block"
              }`}
            >
              Continuous memory · Permission-gated search · Fun-first upskilling
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isMobileKeyboardOpen && (
            <button
              type="button"
              onClick={() => {
                textareaRef.current?.blur();
                if (
                  document.activeElement instanceof HTMLElement &&
                  document.activeElement !== document.body
                ) {
                  document.activeElement.blur();
                }
              }}
              className="rounded-lg border border-zinc-700 bg-zinc-800/80 px-2.5 py-1 text-xs font-medium text-emerald-400 transition hover:bg-zinc-800 lg:hidden"
            >
              Done
            </button>
          )}
          <div
            className={`items-center gap-1.5 ${
              isMobileKeyboardOpen ? "hidden lg:flex" : "flex"
            }`}
          >
            {onSync && (
              <button
                type="button"
                onClick={onSync}
                disabled={syncing || sending}
                title={
                  lastSyncedAt
                    ? `Auto-syncs every 15s & on tab focus · Last synced ${lastSyncedAt.toLocaleTimeString()}`
                    : "Sync chat across devices"
                }
                className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1 text-[11px] text-zinc-400 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${syncing ? "animate-spin text-emerald-400" : ""}`} />
                <span className="hidden sm:inline">{syncing ? "Syncing..." : "Synced"}</span>
              </button>
            )}
            <div
              title="Older messages are automatically summarized into long-term driver memory"
              className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1 text-[11px] text-zinc-400"
            >
              <Brain className="h-3.5 w-3.5 text-violet-400" />
              <span className="sm:hidden">{memorySummaryCount} mem</span>
              <span className="hidden sm:inline">
                {memorySummaryCount} memory block{memorySummaryCount === 1 ? "" : "s"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* First-Run Name Prompt */}
      {driverName === "Driver" && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const trimmed = nameInput.trim();
            if (!trimmed || savingName) return;
            setSavingName(true);
            try {
              await onSetDriverName(trimmed);
              setNameInput("");
            } finally {
              setSavingName(false);
            }
          }}
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-emerald-500/20 bg-emerald-950/30 px-4 py-2.5 text-xs"
        >
          <span className="text-emerald-300">What should your race engineer call you?</span>
          <div className="flex min-w-[180px] flex-1 items-center gap-1.5">
            <input
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Your first name..."
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-base text-zinc-100 placeholder-zinc-500 focus:border-emerald-500 focus:outline-none sm:text-xs"
            />
            <button
              type="submit"
              disabled={!nameInput.trim() || savingName}
              className="shrink-0 rounded-lg bg-emerald-500 px-3 py-1 font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-40"
            >
              {savingName ? "..." : "Save"}
            </button>
          </div>
        </form>
      )}

      {/* Messages */}
      <div
        ref={messagesContainerRef}
        onScroll={() => {
          const el = messagesContainerRef.current;
          if (!el || el.clientHeight === 0) return;
          wasNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4"
      >
        {hasMoreMessages && onLoadEarlier && (
          <div className="flex justify-center">
            <button
              type="button"
              disabled={loadingOlderMessages}
              onClick={handleLoadEarlierClick}
              className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-950/80 px-3 py-1 text-xs font-medium text-zinc-300 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-50"
            >
              {loadingOlderMessages ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
              ) : (
                <ChevronUp className="h-3.5 w-3.5" />
              )}
              <span>{loadingOlderMessages ? "Loading earlier..." : "Load earlier messages"}</span>
            </button>
          </div>
        )}

        {messages.length === 0 && (
          <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-4 text-base text-zinc-300">
            <p className="font-medium text-emerald-400">Hey! Welcome to Pit Wall Coach.</p>
            <p className="mt-1.5 text-sm leading-relaxed text-zinc-400">
              I&apos;m your multi-discipline race engineer and coach across Formula, GT/Sportscars,
              Rally, and more. Upload F1/ACC/AC/AMS2 SRT CSVs, native MoTeC{" "}
              <code className="text-emerald-300">.ld/.ldx</code> files, EA Sports WRC stage logs, or
              generic telemetry CSVs on the left—or ask me anything about driving technique, setup,
              or your next skill step!
            </p>
          </div>
        )}

        {messages.map((m) => (
          <ChatMessageItem key={m.id} message={m} />
        ))}

        {sending && (
          <div className="flex items-center gap-2 text-sm text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Analyzing telemetry &amp; checking track references...</span>
          </div>
        )}

        {pendingAction && modalMinimized && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-950/30 px-3.5 py-2.5 text-xs text-sky-100">
            <div className="flex items-center gap-2">
              {pendingAction.action_type === "web_search" ? (
                <Globe className="h-4 w-4 shrink-0 text-sky-400" />
              ) : (
                <BookOpen className="h-4 w-4 shrink-0 text-violet-400" />
              )}
              <span>
                {pendingAction.action_type === "web_search"
                  ? "Pit Wall Coach is waiting for your approval to search the web."
                  : "Pit Wall Coach is waiting for your approval to save a Knowledge Library resource."}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setModalMinimized(false)}
              className="rounded-lg bg-sky-500/20 px-3 py-1 font-medium text-sky-200 transition hover:bg-sky-500/30"
            >
              Review
            </button>
          </div>
        )}

        {pendingStatus === "replying_other_device" && (
          <div className="flex items-center gap-2 text-sm text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Coach is replying on another device...</span>
          </div>
        )}

        {pendingStatus === "stalled" && lastMsg && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>Coach didn&apos;t finish replying to your last message.</span>
            </div>
            <div className="flex items-center gap-1.5">
              {onRetryStalled && (
                <button
                  type="button"
                  disabled={stalledBusy || sending}
                  onClick={async () => {
                    setStalledBusy(true);
                    try {
                      await onRetryStalled(lastMsg);
                    } finally {
                      setStalledBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500/20 px-2.5 py-1 font-medium text-amber-100 transition hover:bg-amber-500/30 disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Retry</span>
                </button>
              )}
              {onDismissStalled && (
                <button
                  type="button"
                  disabled={stalledBusy || sending}
                  onClick={async () => {
                    setStalledBusy(true);
                    try {
                      await onDismissStalled(lastMsg.id);
                    } finally {
                      setStalledBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 px-2.5 py-1 font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
                >
                  <X className="h-3 w-3" />
                  <span>Dismiss</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Quick Prompts */}
      <div
        className={`${
          isMobileKeyboardOpen ? "hidden lg:flex" : "flex"
        } shrink-0 gap-1.5 overflow-x-auto border-t border-zinc-800/70 bg-zinc-950/40 px-3 py-2`}
      >
        {quickPrompts.map((q) => (
          <button
            key={q}
            disabled={sending || resolvingAction}
            onClick={() => onSend(q, attachContext, false)}
            className="shrink-0 rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 text-xs text-zinc-300 transition hover:border-emerald-500/40 hover:text-emerald-300 disabled:opacity-40"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Persistent Send Error Banner */}
      {chatError && (
        <div
          role="alert"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-rose-500/30 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span className="leading-relaxed">{chatError.message}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onRetryError && (
              <button
                type="button"
                disabled={sending}
                onClick={onRetryError}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-500/20 px-2.5 py-1 font-medium text-rose-100 transition hover:bg-rose-500/30 disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Retry</span>
              </button>
            )}
            {onEditError && (
              <button
                type="button"
                disabled={sending}
                onClick={onEditError}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-2.5 py-1 font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Pencil className="h-3 w-3" />
                <span>Edit</span>
              </button>
            )}
            {onDismissError && (
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={onDismissError}
                className="rounded-lg p-1 text-rose-300 transition hover:bg-rose-500/20 hover:text-rose-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Isolated Composer */}
      <ChatComposer
        sending={sending}
        resolvingAction={resolvingAction}
        attachContext={attachContext}
        onToggleAttachContext={setAttachContext}
        activeSession={activeSession}
        primaryLapNum={primaryLapNum}
        compareLapNum={compareLapNum}
        ui={ui}
        draftPrompt={draftPrompt}
        onDraftConsumed={onDraftConsumed}
        onSend={onSend}
        isMobileKeyboardOpen={isMobileKeyboardOpen}
        textareaRef={textareaRef}
      />

      {pendingAction && !modalMinimized && onResolveAction && (
        <CoachActionModal
          action={pendingAction}
          busy={resolvingAction}
          error={actionError}
          onMinimize={() => setModalMinimized(true)}
          onResolve={(decision, extra) =>
            onResolveAction(pendingAction.id, decision, extra)
          }
        />
      )}
    </div>
  );
};

export const CoachChat = React.memo(CoachChatInner);
CoachChat.displayName = "CoachChat";
