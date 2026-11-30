import type { OpportunityType, TuningStatus } from "./capabilities.js";
import { MODELS, NOT_A_FIT_GLOBAL, COMMON_ERRORS, TUNING } from "./capabilities.js";

// ── Shared types (filled in by Claude, not by heuristics) ────────────────────

export interface Opportunity {
  type: OpportunityType;
  confidence: "high" | "medium" | "low";
  reason: string;
  estimated_savings: string;
}

/**
 * Complexity score (1–5) assessed by Claude based on full cross-file context.
 * 1 = trivial single-purpose call; 5 = highly complex multi-step reasoning.
 */
export interface ComplexityAnalysis {
  /** Expected range 1–5 (1 = trivial, 5 = highly complex). */
  score: number;
  /** Expected: "trivial" | "simple" | "moderate" | "complex" | "highly_complex". */
  label: string;
  reasons: string[];
  /**
   * When score >= 3, Claude-suggested decomposition: break the call into
   * simpler sub-calls where some can be handled by ScaleDown SLMs.
   */
  decomposition?: DecompositionStep[] | null;
}

export interface DecompositionStep {
  step: number;
  purpose: string;
  /** "scaledown" = replace with an SLM; "llm" = still needs a frontier model */
  handler: "scaledown" | "llm";
  slm_type?: OpportunityType;
  notes: string;
}

export interface Finding {
  file_path: string;
  line_number?: number | null;
  provider: string;
  opportunities: Opportunity[];
  complexity: ComplexityAnalysis;
  code_snippet: string;
  /** untuned (default) | tuned | waived. A site is only Ready once tuned or explicitly waived. */
  tuning_status?: TuningStatus;
  /** path to the optimization report that justifies `tuned` */
  tuning_report?: string;
}

// ── Standardised report schema (version "1") ─────────────────────────────────

export interface ReportFinding {
  file: string;
  line: number | null;
  provider: string;
  complexity_score: number;
  complexity_label: string;
  opportunities: Array<{
    type: OpportunityType;
    confidence: "high" | "medium" | "low";
    estimated_savings: string;
    reason: string;
  }>;
  decomposition: DecompositionStep[] | null;
  snippet_preview: string;
  tuning_status: TuningStatus;
  tuning_report: string | null;
}

export interface ArchitectureOverview {
  /** Plain-English summary of how and where AI is used in the system */
  description: string;
  /** Each distinct AI usage pattern found (e.g. "RAG pipeline", "ticket routing") */
  patterns: Array<{
    name: string;
    files: string[];
    provider: string;
    purpose: string;
  }>;
}

export interface MigrationReport {
  version: "1";
  generated_at: string;
  project_name: string;
  architecture?: ArchitectureOverview;
  summary: {
    files_scanned: number;
    files_with_ai_calls: number;
    total_opportunities: number;
    providers_detected: string[];
    complexity_breakdown: Record<string, number>;
  };
  findings: ReportFinding[];
  api: {
    base_url: string;
    auth: string;
    docs_url: string;
  };
}

// ── Report builder ────────────────────────────────────────────────────────────

export function buildReport(
  findings: Finding[],
  projectName: string = "your project",
  filesScanned: number = 0,
  architecture?: ArchitectureOverview
): MigrationReport {
  const complexityBreakdown: Record<string, number> = {};
  for (const f of findings) {
    const label = f.complexity?.label ?? "unknown";
    complexityBreakdown[label] = (complexityBreakdown[label] ?? 0) + 1;
  }

  return {
    version: "1",
    generated_at: new Date().toISOString(),
    project_name: projectName,
    ...(architecture ? { architecture } : {}),
    summary: {
      files_scanned: filesScanned,
      files_with_ai_calls: new Set(findings.map((f) => f.file_path)).size,
      total_opportunities: findings.reduce(
        (n, f) => n + f.opportunities.length,
        0
      ),
      providers_detected: [
        ...new Set(findings.map((f) => f.provider).filter(Boolean)),
      ],
      complexity_breakdown: complexityBreakdown,
    },
    findings: findings.map((f) => ({
      file: f.file_path,
      line: f.line_number ?? null,
      provider: f.provider,
      complexity_score: f.complexity?.score ?? 1,
      complexity_label: f.complexity?.label ?? "trivial",
      opportunities: f.opportunities.map((o) => ({
        type: o.type,
        confidence: o.confidence,
        estimated_savings: o.estimated_savings,
        reason: o.reason,
      })),
      decomposition: f.complexity?.decomposition ?? null,
      snippet_preview: f.code_snippet.split("\n").slice(0, 3).join("\n"),
      tuning_status: f.tuning_status ?? "untuned",
      tuning_report: f.tuning_report ?? null,
    })),
    api: {
      base_url: "https://api.scaledown.ai",
      auth: "x-api-key: $SCALEDOWN_API_KEY",
      docs_url: "https://docs.scaledown.ai/api-reference/",
    },
  };
}

// ── Migration plan markdown ───────────────────────────────────────────────────

const ORDER: OpportunityType[] = [
  "tool_routing",
  "classification",
  "extraction",
  "summarization",
  "compression",
];
const TITLES: Record<OpportunityType, string> = {
  tool_routing: "Replace Tool-Routing Calls with `sd_toolcall`",
  classification: "Replace Classification Calls with `sd_classify`",
  extraction: "Replace Extraction Calls with `sd_extract`",
  summarization: "Replace Summarization Calls with `sd_summarize`",
  compression: "Add Context Compression with `sd_compress`",
};
const SAVINGS: Record<OpportunityType, string> = {
  tool_routing: "$0.05/1M input, $0 output; ~750 ms median",
  classification: "~95% per call",
  extraction: "~95% per call",
  summarization: "~90% per call",
  compression: "50–70% on context tokens",
};
const ACTIONS: Record<OpportunityType, string> = {
  tool_routing:
    "Replace the frontier LLM call with a POST to `/v1/chat/completions` (`model: \"toolcall\"`) using the same `messages` and `tools`; read the single `tool_calls[0]`. Keep a frontier model for any step that writes prose.",
  classification:
    "Replace the frontier LLM call with a POST to `/classify`.",
  extraction:
    "Replace the frontier LLM call with a POST to `/v1/chat/completions` (`model: \"extract\"`).",
  summarization:
    "Replace the frontier LLM call with a POST to `/v1/chat/completions` (`model: \"summarize\"`).",
  compression:
    "Before the LLM call, POST the context to `/compress/raw/`, check `results.success`, and pass `results.compressed_prompt` (the compressed context) plus the original prompt to the LLM.",
};

function slmName(type: OpportunityType): string {
  const map: Record<OpportunityType, string> = {
    tool_routing: "sd_toolcall → POST /v1/chat/completions (model: toolcall)",
    compression: "sd_compress → POST /compress/raw/",
    classification: "sd_classify → POST /classify",
    extraction: "sd_extract → POST /v1/chat/completions (model: extract)",
    summarization: "sd_summarize → POST /v1/chat/completions (model: summarize)",
  };
  return map[type];
}

export function generateMigrationPlanMarkdown(
  findings: Finding[],
  projectName: string = "your project",
  filesScanned: number = 0,
  architecture?: ArchitectureOverview
): string {
  const report = buildReport(findings, projectName, filesScanned, architecture);

  if (findings.length === 0) {
    return `# ScaleDown Migration Plan — ${projectName}\n\nNo AI API calls were found.\n\n---\n*Generated by ScaleDown Migration Agent at ${report.generated_at}*\n`;
  }

  // Group findings by opportunity type (deduplicated per finding)
  const byType: Record<string, Finding[]> = {};
  for (const f of findings) {
    for (const o of f.opportunities) {
      if (!byType[o.type]) byType[o.type] = [];
      if (!byType[o.type].includes(f)) byType[o.type].push(f);
    }
  }

  const { summary } = report;
  const complexRows = Object.entries(summary.complexity_breakdown)
    .map(([label, count]) => `| ${label} | ${count} |`)
    .join("\n");

  // Architecture overview section
  let architectureSection = "";
  if (architecture) {
    const patternRows = architecture.patterns
      .map(
        (p) =>
          `| ${p.name} | ${p.provider} | ${p.files.map((f) => `\`${f}\``).join(", ")} | ${p.purpose} |`
      )
      .join("\n");
    architectureSection = `## Current AI Architecture

${architecture.description}

| Usage Pattern | Provider | Files | Purpose |
|---|---|---|---|
${patternRows}

`;
  }

  let md = `# ScaleDown Migration Plan — ${projectName}

> Generated: ${report.generated_at}
> Report version: ${report.version}

${architectureSection}## Summary

| Metric | Value |
|---|---|
| Files scanned | ${summary.files_scanned} |
| Files with AI API calls | ${summary.files_with_ai_calls} |
| Total integration opportunities | ${summary.total_opportunities} |
| Providers detected | ${summary.providers_detected.join(", ")} |

### Call Complexity Breakdown

| Complexity | Count |
|---|---|
${complexRows}

`;

  // Prompt tuning gate: every call site is Untuned until optimize has run.
  {
    const rows = report.findings
      .map((f) => `| \`${f.file}\` | ${f.line ?? "?"} | ${f.opportunities.map((o) => o.type).join(", ")} | ${
        f.tuning_status === "tuned"
          ? `Tuned${f.tuning_report ? ` (\`${f.tuning_report}\`)` : ""}`
          : f.tuning_status === "waived"
            ? "Waived by user"
            : "**Untuned**"
      } |`)
      .join("\n");
    const untuned = report.findings.filter((f) => f.tuning_status === "untuned").length;
    md += `## Prompt tuning status

> **Do not ship prompts, rubrics or tool descriptions written for another model as-is** (GPT, Claude, Jev, ...). They are drafts. Run \`/scaledown-agent:optimize\` on each call site against your own samples, then use the tuned winner. A call site is only **Ready** once it is Tuned (or you explicitly waive tuning).

**${untuned} of ${report.findings.length} call sites are untuned.**

| File | Line | Opportunity | Status |
|---|---|---|---|
${rows}

`;
  }

  let sectionNum = 1;
  for (const type of ORDER) {
    if (!byType[type]) continue;
    md += `## ${sectionNum++}. ${TITLES[type]}

**Estimated savings: ${SAVINGS[type]}**

| File | Line | Complexity | Confidence |
|---|---|---|---|
${byType[type]
  .map((f) => {
    const opp = f.opportunities.find((o) => o.type === type)!;
    return `| \`${f.file_path}\` | ${f.line_number ?? "?"} | ${f.complexity?.label ?? "?"} (${f.complexity?.score ?? "?"}/5) | ${opp.confidence} |`;
  })
  .join("\n")}

**Action:** ${ACTIONS[type]}

`;
  }

  // Complex call decompositions
  const complexFindings = findings.filter(
    (f) => (f.complexity?.score ?? 0) >= 3 && f.complexity?.decomposition?.length
  );
  if (complexFindings.length > 0) {
    md += `## ${sectionNum++}. Complex Call Decompositions

The following calls handle multiple tasks in a single LLM prompt.
Breaking them into focused sub-calls reduces cost and improves reliability.

`;
    for (const f of complexFindings) {
      md += `### \`${f.file_path}\`${f.line_number ? ` (line ${f.line_number})` : ""}

**Complexity:** ${f.complexity.label} (${f.complexity.score}/5)
**Reasons:** ${f.complexity.reasons.join("; ")}

| Step | Purpose | Handler | Notes |
|---|---|---|---|
${f.complexity
  .decomposition!.map(
    (d) =>
      `| ${d.step} | ${d.purpose} | ${
        d.handler === "scaledown"
          ? `ScaleDown \`${slmName(d.slm_type!)}\``
          : "Frontier LLM"
      } | ${d.notes} |`
  )
  .join("\n")}

`;
    }
  }

  // Limits, non-fits and tuning levers, straight from the capabilities module.
  md += `## ${sectionNum++}. Model limits and what is NOT a fit

| Model | Endpoint | Limits |
|---|---|---|
${MODELS.map((m) => `| \`${m.sd_name}\` | ${m.endpoint} | ${m.limits.join(" ")} |`).join("\n")}

**Keep these on a frontier LLM:**

${NOT_A_FIT_GLOBAL.map((n) => `- ${n}`).join("\n")}

### What to tune per model

| Model | Prompt surface | Metric | First levers |
|---|---|---|---|
${TUNING.map((t) => `| \`${slmName(t.opportunity_type).split(" ")[0]}\` | ${t.prompt_surface} | ${t.metric} | ${t.levers.slice(0, 2).join("; ")} |`).join("\n")}

`;

  md += `## ScaleDown HTTP API

All ScaleDown SLMs are called via REST. No SDK required.

**Base URL:** \`https://api.scaledown.ai\`
**Auth:** \`x-api-key: $SCALEDOWN_API_KEY\` (\`/v1/chat/completions\` also accepts \`Authorization: Bearer $SCALEDOWN_API_KEY\`)
**Docs:** https://docs.scaledown.ai/api-reference/

### sd_classify

\`\`\`http
POST /classify
Content-Type: application/json
x-api-key: $SCALEDOWN_API_KEY

{
  "text": "<input text>",
  "labels": [
    { "name": "billing",   "rubric": "Does this describe a billing issue?" },
    { "name": "technical", "rubric": "Does this describe a technical issue?" }
  ],
  "reasoning": false
}
\`\`\`

\`reasoning\` defaults to \`true\`, which adds a written explanation and roughly doubles the billed input tokens. Send \`false\` unless you read the \`reasoning\` field.

Response: \`{ "top_label": "billing", "scores": { "billing": 0.99, "technical": 0.01 }, "labels": [...], "results": [...], "chunk_count": 1, "input_tokens": 250, "reasoning": "", "ocr_text": null }\` — read \`top_label\` (and \`scores\` for the full distribution).

### sd_extract

\`\`\`http
POST /v1/chat/completions
Content-Type: application/json
x-api-key: $SCALEDOWN_API_KEY

{
  "model": "extract",
  "messages": [
    { "role": "system", "content": "<optional global instruction>" },
    { "role": "user",   "content": "<input text>" }
  ],
  "entities": {
    "Name":  "Full name of a person",
    "Email": "Email address"
  }
}
\`\`\`

Response: a standard \`chat.completion\`. The result is a JSON **string** in \`choices[0].message.content\`; parse it to get \`{ "entities": [{ "text": "Alice", "type": "Name", "confidence": 0.98, "start": 0, "end": 5, "context": "..." }], "structured_result": null, "input_tokens": 229, "ocr_text": null }\`. Group \`entities[]\` by \`type\` to get per-field values (up to 30 distinct values per type). \`structured_result\` is \`null\` for flat fields like these; it is only filled for nested object or array schemas.

### sd_compress

\`\`\`http
POST /compress/raw/
Content-Type: application/json
x-api-key: $SCALEDOWN_API_KEY

{
  "context": "<retrieved documents or long background text>",
  "prompt":  "<user query or instruction>",
  "scaledown": { "rate": "auto" }
}
\`\`\`

Response: \`{ "results": { "success": true, "compressed_prompt": "...", "original_prompt": "...", "original_prompt_tokens": 4200, "compressed_prompt_tokens": 1400, "compression_ratio": 0.33 }, "successful": true, "total_original_tokens": 4200, "total_compressed_tokens": 1400, "num_successful": 1, "latency_ms": 52, "model_used": "gpt-4o" }\`

The compression result is nested under \`results\` (a single object). Check \`results.success\`, then send \`results.compressed_prompt\` (the compressed **context**; the prompt is not folded in) together with your original prompt to the LLM.

### sd_summarize

\`\`\`http
POST /v1/chat/completions
Content-Type: application/json
x-api-key: $SCALEDOWN_API_KEY

{
  "model": "summarize",
  "messages": [
    { "role": "system", "content": "Be concise." },
    { "role": "user",   "content": "<document to summarize>" }
  ],
  "max_tokens": 1000
}
\`\`\`

Response: a standard \`chat.completion\`. Parse \`choices[0].message.content\` (a JSON string) to get \`{ "summary": "...", "input_chars": 4200, "output_chars": 380, "latency_ms": 120, "input_tokens": 1050, "finish_reason": "stop", "notice": null, "ocr_text": null }\` and read \`summary\`. \`max_tokens\` is capped at 1000; \`finish_reason: "length"\` means the summary was cut off.

### sd_toolcall

\`\`\`http
POST /v1/chat/completions
Content-Type: application/json
x-api-key: $SCALEDOWN_API_KEY

{
  "model": "toolcall",
  "messages": [{ "role": "user", "content": "Book Le Petit Bistro for 2 tonight at 8pm" }],
  "tools": [{ "type": "function", "function": { "name": "book_restaurant", "description": "Book a table", "parameters": { "type": "object", "properties": { "restaurant": { "type": "string" }, "party_size": { "type": "integer" }, "time": { "type": "string" } }, "required": ["restaurant", "party_size", "time"] } } }]
}
\`\`\`

Response: a standard \`chat.completion\` with \`content: null\` and exactly one \`choices[0].message.tool_calls[0]\` (\`function.name\` is always one of your tools; \`function.arguments\` is a JSON string that validates against its schema). \`finish_reason\` is always \`"tool_calls"\`. Not supported (400): \`stream\`, \`response_format\`, \`tool_choice: "none"\`, empty \`tools\`; max 64 tools. Accepts text, image (url/base64) and file inputs in messages.

### Decisions API (Jev-compatible classify)

\`\`\`http
POST /v1/scaledown
{ "model": "classify-1", "state": "<text>", "questions": { "category": { "type": "choice", "criteria": { "billing": "..." } }, "angry": { "type": "noul", "instructions": "..." }, "severity": { "type": "score", "criteria": ["low", "mid", "high"] } } }
\`\`\`

Response: \`{ "answers": { "category": { "type": "choice", "choice": "billing", "probabilities": {...}, "confidence": 0.9 }, "angry": { "type": "noul", "noul": 0.12 }, "severity": { "type": "score", "score": 1.43 } }, "usage": {...} }\`

### Batch API

\`\`\`http
POST /v1/batches        # JSONL, max 50 lines: {"custom_id","method":"POST","url":"/v1/chat/completions","body":{"model":"extract|summarize|classify", ...}}
GET  /v1/batches/{id}   # poll until status is completed | failed
GET  /v1/batches/{id}/output   # JSONL, one line per custom_id; parse choices[0].message.content as JSON
\`\`\`

### OpenAI SDK / OpenRouter

Point an unmodified OpenAI client at \`https://api.scaledown.ai/v1\` with your ScaleDown key and \`model\` set to \`extract\`, \`summarize\` or \`toolcall\` (\`-1\` suffix pins version 1). Also listed on OpenRouter as \`scaledown/<model>\`.

### Errors

| Status | Meaning | Fix |
|---|---|---|
${COMMON_ERRORS.map((e) => `| ${e.status} | ${e.meaning} | ${e.fix} |`).join("\n")}

Get a free API key (50M tokens free) at: https://scaledown.ai/dashboard

---
*Generated by ScaleDown Migration Agent at ${report.generated_at} · Report schema v${report.version}*
`;

  return md;
}
