// Runtime secrets configured via `wrangler secret put` or `.dev.vars`
interface Env {
  GEMINI_API_KEY?: string;
  GEMINI_SUMMARY_MODEL?: string;
  GEMINI_THINKING_LEVEL?: string;
  GEMINI_FALLBACK_MODELS?: string;
}
