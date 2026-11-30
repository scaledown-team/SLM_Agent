/**
 * Single source of truth for what ScaleDown models can and cannot do.
 * Mirrors https://docs.scaledown.ai/api-reference/. Consumed by the
 * `get_scaledown_capabilities` / `get_tuning_requirements` MCP tools, the
 * migration report, and the skills (so prose is not duplicated in SKILL.md).
 */

export const OPPORTUNITY_TYPES = [
  "compression",
  "classification",
  "extraction",
  "summarization",
  "tool_routing",
] as const;

export type OpportunityType = (typeof OPPORTUNITY_TYPES)[number];

export type TuningStatus = "untuned" | "tuned" | "waived";

export const API_BASE_URL = "https://api.scaledown.ai";

export interface ModelCapability {
  opportunity_type: OpportunityType;
  sd_name: string;
  /** `model` value(s) to send; the "-1" form pins version 1 */
  model_ids: string[];
  endpoint: string;
  replaces: string;
  savings: string;
  pricing: string;
  limits: string[];
  inputs: string[];
  not_a_fit: string[];
}

export const MODELS: ModelCapability[] = [
  {
    opportunity_type: "classification",
    sd_name: "sd_classify",
    model_ids: ["classify", "classify-1"],
    endpoint: "POST /classify (also POST /v1/scaledown, the Jev-compatible Decisions API)",
    replaces:
      "LLM calls that pick a label/category, route, moderate, detect intent, tag, or answer yes/no or rate-on-a-scale questions",
    savings: "~95% per call",
    pricing: "$0.05 per 1M input tokens",
    limits: [
      "Single-label: up to 20 labels. Multi-label (`multi_label: true`): up to 16 labels.",
      "Every label needs a rubric: a positive yes/no question.",
      "`chunks` batches up to 50 inputs against one label set (profile billed once).",
      "`reasoning` defaults to true and roughly doubles billed input tokens; send false unless you read it.",
    ],
    inputs: ["text", "chunks", "document (base64 JPEG/PNG/TIFF/PDF + document_mime_type)"],
    not_a_fit: [
      "Open-ended label spaces (hundreds of free-text categories).",
      "Tasks that need long free-form reasoning before the answer.",
    ],
  },
  {
    opportunity_type: "extraction",
    sd_name: "sd_extract",
    model_ids: ["extract", "extract-1"],
    endpoint: "POST /v1/chat/completions (model: extract)",
    replaces:
      "LLM calls that pull entities/fields out of text, JSON-mode / structured-output extraction, receipt/invoice/form parsing",
    savings: "~95% per call",
    pricing: "$0.05 per 1M input tokens",
    limits: [
      "Define fields with `response_format` json_schema (preferred) or a flat top-level `entities` map.",
      "Up to 30 distinct values returned per entity type.",
      "Enum / oneOf-const properties are routed to the classifier (2-20 labels each).",
      "`$ref` / `$defs` are not supported: inline the schema.",
      "`threshold`, `top_n`, `context_chars`, `document`, `document_mime_type` are passed via extra_body.",
    ],
    inputs: ["last user message text", "document (base64 JPEG/PNG/TIFF/PDF + document_mime_type)"],
    not_a_fit: [
      "Fields that must be computed or inferred rather than found in the text (e.g. arithmetic, summaries).",
      "Free-form generation.",
    ],
  },
  {
    opportunity_type: "summarization",
    sd_name: "sd_summarize",
    model_ids: ["summarize", "summarize-1"],
    endpoint: "POST /v1/chat/completions (model: summarize)",
    replaces: "LLM calls that condense documents, tickets, transcripts or articles",
    savings: "~90% per call",
    pricing: "$0.05 per 1M input tokens",
    limits: [
      "`max_tokens` is capped at 1000 (default). `finish_reason: \"length\"` means the summary was cut off.",
      "System message carries optional style/focus instructions; last user message is the text.",
    ],
    inputs: ["last user message text", "document (base64) via extra_body"],
    not_a_fit: [
      "Summaries over 1000 output tokens.",
      "Creative rewriting or answering questions about the text (that is not summarization).",
    ],
  },
  {
    opportunity_type: "tool_routing",
    sd_name: "sd_toolcall",
    model_ids: ["toolcall", "toolcall-1"],
    endpoint: "POST /v1/chat/completions (model: toolcall) with `tools`",
    replaces:
      "LLM calls whose only job is to pick which function/tool to call and fill its arguments (agent routers, chatbot action mapping, parameter filling)",
    savings: "$0.05 per 1M input tokens, $0 output; ~750 ms median (several times faster than frontier models)",
    pricing: "$0.05 per 1M input tokens, $0 per 1M output tokens",
    limits: [
      "Exactly ONE tool call per response: no parallel tool calls.",
      "1-64 tools per request, unique names, `type: \"function\"` only.",
      "Always returns a tool call (`content` is always null); cannot decline.",
      "`tool_choice: \"none\"`, `stream: true` and `response_format` are rejected (400).",
      "Sampling params are accepted but ignored.",
      "Arguments always validate against the tool's JSON Schema.",
    ],
    inputs: [
      "multi-turn messages incl. assistant tool_calls and tool results",
      "text, image (url/base64) and file inputs in messages",
    ],
    not_a_fit: [
      "Calls that need the model to reply in prose or call a tool depending on a reasoning chain.",
      "Streaming UIs that depend on token streaming.",
      "Code paths that rely on parallel tool calls in one response (split into one request per action).",
      "Agent loops where the same model must also write the final natural-language answer: keep a frontier model for that step.",
    ],
  },
  {
    opportunity_type: "compression",
    sd_name: "sd_compress",
    model_ids: ["compress"],
    endpoint: "POST /compress/raw/",
    replaces: "Nothing: it shrinks the context you send to your existing LLM",
    savings: "50-70% on context tokens",
    pricing: "see docs.scaledown.ai",
    limits: [
      "Compresses `context`; the `prompt` (question) is kept intact and must still be sent to your LLM.",
      "Result is nested under `results`: check `results.success`, fall back to the original context if false.",
    ],
    inputs: ["context + prompt strings"],
    not_a_fit: [
      "Short contexts (< a few hundred tokens): nothing to gain.",
      "Contexts where exact wording must survive verbatim (legal quotes, code to be edited byte-for-byte).",
    ],
  },
];

export interface TuningRequirement {
  opportunity_type: OpportunityType;
  /** What is being tuned: the "prompt" for each model */
  prompt_surface: string;
  metric: string;
  min_samples: string;
  levers: string[];
  baseline: string;
  jev_note?: string;
}

export const TUNING: TuningRequirement[] = [
  {
    opportunity_type: "classification",
    prompt_surface: "label names + per-label rubrics (+ optional system_prompt)",
    metric:
      "Macro-F1 + confusion matrix (single-label); per-label precision/recall at the chosen threshold (multi-label); calibration (Brier / reliability) for noul-style yes/no questions; expected-value error for ordered scores",
    min_samples: "At least ~20 per label (50+ for rare classes); include hard negatives",
    levers: [
      "Rewrite each rubric as a specific positive yes/no question (no negations)",
      "Make rubrics independent: remove overlap that splits probability mass",
      "Merge or drop labels the model can't separate; stay within the 20-label cap",
      "Tune `threshold` (multi-label) on a held-out split",
      "Add a short `system_prompt` only if rubrics alone don't close the gap",
    ],
    baseline: "The frontier model / Jev output you are replacing, or confirmed ground truth",
    jev_note:
      "Do NOT reuse Jev `criteria`/`instructions` text as-is. Treat each Jev choice/noul/score question as a draft, rewrite it as rubrics (choice -> one rubric per option; noul -> one yes/no rubric; score -> ordered level descriptions), then tune against Jev's own answers as the baseline.",
  },
  {
    opportunity_type: "extraction",
    prompt_surface: "entity names + descriptions (+ system instruction)",
    metric:
      "Per-field precision / recall / F1 with a real-vs-empty split (a field can't look good by returning nothing); exact-match for classification keys",
    min_samples: "At least ~30 documents covering each field present AND absent",
    levers: [
      "Phrase descriptions as instructions ('Find the first and last name of the person'), not bare nouns",
      "Use lowercase / Title Case labels; test synonyms for the label name",
      "Avoid overlapping granularity (don't mix 'location' and 'city')",
      "Per-property `threshold` / `top_n`",
      "Move booleans/small categories to enum/oneOf classification keys, with per-label rubrics",
    ],
    baseline: "The frontier model's JSON output you are replacing, or confirmed ground truth",
  },
  {
    opportunity_type: "summarization",
    prompt_surface: "system-message instructions (style, focus, length)",
    metric: "Faithfulness (no unsupported claims) + ROUGE vs. baseline + length/format compliance + truncation rate",
    min_samples: "At least ~20 representative documents, including the longest",
    levers: [
      "State format and focus explicitly (bullets, audience, what to omit)",
      "Cap length via max_tokens (<= 1000) and watch finish_reason",
    ],
    baseline: "The frontier model's summaries you are replacing",
  },
  {
    opportunity_type: "tool_routing",
    prompt_surface: "tool names/descriptions, parameter descriptions/enums, system disambiguation rules",
    metric:
      "Tool-name accuracy + argument exact-match + schema-valid rate (BFCL-style), plus latency",
    min_samples: "At least ~10 requests per tool, including near-miss ambiguous ones",
    levers: [
      "Put formats in parameter descriptions ('city and state, e.g. Portland, OR')",
      "Use enum for closed vocabularies; describe units/conventions",
      "Mark only truly required parameters as required",
      "One tool per intent; add a system message with disambiguation rules",
    ],
    baseline: "The tool call your frontier model made for the same conversation",
  },
  {
    opportunity_type: "compression",
    prompt_surface: "compression rate + what is passed as `prompt` vs `context`",
    metric: "Compression ratio AND downstream answer correctness with your LLM (never ratio alone)",
    min_samples: "At least ~20 real (context, question) pairs",
    levers: [
      "Sweep `rate` ('auto' vs fixed values)",
      "Make sure the question goes in `prompt`, bulk text in `context`",
    ],
    baseline: "The LLM's answer on the uncompressed context",
  },
];

export const NOT_A_FIT_GLOBAL = [
  "Streaming responses (toolcall does not stream).",
  "Parallel tool calls in a single response (toolcall returns exactly one).",
  "Free-form generation, chat, code writing, reasoning chains: keep a frontier LLM.",
  "Calls whose prompt mixes several tasks: decompose first; only move the narrow sub-tasks.",
];

export const COMMON_ERRORS = [
  { status: "401/403", meaning: "Missing or wrong key", fix: "Send the key in `x-api-key` (chat completions also accepts `Authorization: Bearer`)" },
  { status: "404 / DNS", meaning: "Wrong host or path", fix: "The API host is api.scaledown.ai; check the path (e.g. /v1/chat/completions, /classify)" },
  { status: "400", meaning: "Contract violation", fix: "Toolcall: non-empty tools, no stream/response_format/tool_choice none. Batch: <= 50 items, model must be extract/summarize/classify" },
  { status: "422", meaning: "Malformed body", fix: "classify: labels need name+rubric and <= 20; extract: classification key needs 2-20 labels; unreadable document" },
  { status: "429 / 503", meaning: "Backpressure", fix: "Retry with exponential backoff + jitter; never silently fall back to a wrong answer" },
  { status: "502", meaning: "Transient upstream", fix: "Idempotent: safe to retry with backoff" },
];

export function getCapabilities() {
  return {
    base_url: API_BASE_URL,
    openai_compatible_base_url: `${API_BASE_URL}/v1`,
    auth: "x-api-key: $SCALEDOWN_API_KEY (chat completions also accepts Authorization: Bearer)",
    docs: "https://docs.scaledown.ai/api-reference/",
    models: MODELS,
    version_pinning: "Use `<model>-1` (e.g. toolcall-1) to pin version 1; the bare name tracks the latest.",
    openrouter: "Chat-completions models are listed on OpenRouter as scaledown/<model> (e.g. scaledown/toolcall).",
    other_apis: {
      decisions:
        "POST /v1/scaledown: Jev-compatible `state` + `questions` (choice | noul | score), backed by classify. Only state.text / state.document are read.",
      batch:
        "POST /v1/batches (JSONL, max 50 items, model extract|summarize|classify) -> poll GET /v1/batches/{id} -> GET /v1/batches/{id}/output",
    },
    not_a_fit: NOT_A_FIT_GLOBAL,
    common_errors: COMMON_ERRORS,
    prompt_tuning:
      "Prompts, rubrics and tool descriptions written for another model are DRAFTS. Tune them with the optimize skill before shipping; use get_tuning_requirements for the metric and levers per model.",
  };
}

export function getTuningRequirements(type?: OpportunityType) {
  return type ? TUNING.filter((t) => t.opportunity_type === type) : TUNING;
}
