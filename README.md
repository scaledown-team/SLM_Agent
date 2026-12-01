# SLM Agent by ScaleDown

An MCP server + Claude Code plugin that scans your codebase for AI API calls and shows you exactly where and how to integrate [ScaleDown](https://scaledown.ai) SLMs to cut costs by up to 95%.

> **Privacy**: This plugin analyzes your code locally. No source code or codebase data is ever sent to ScaleDown servers. The only network calls are to ScaleDown's API endpoints at runtime, when *your application* calls them with the `SCALEDOWN_API_KEY` you provide.

## What it does

1. **Evaluates**: scans your project for OpenAI, Anthropic, LangChain, LlamaIndex, Cohere, Google GenAI and Vercel AI SDK calls and works out what each call is really doing.
2. **Plans**: maps each call site to the ScaleDown model that fits, and flags what is **not** a fit:
   - `sd_toolcall`: replace LLM tool/function-routing calls with schema-valid tool calls (~750 ms, $0.05/1M input, $0 output)
   - `sd_classify`: replace frontier LLM classification calls (~95% cheaper); also the Jev-compatible Decisions API
   - `sd_extract`: replace frontier LLM entity / structured-output extraction (~95% cheaper), including images and PDFs
   - `sd_summarize`: replace frontier LLM summarization calls (~90% cheaper)
   - `sd_compress`: reduce context tokens 50-70% before your LLM call (RAG, long docs)
3. **Tunes**: rewrites and optimizes the prompts, rubrics and tool descriptions against **your** data *before* anything ships (see below).
4. **Migrates**: applies the changes to your code with your approval, adapting to your real variable names.
5. **Verifies**: runs one real request per migrated call site.

### Prompts written for another model do not transfer

A prompt, rubric or tool description written for GPT, Claude or **Jev** is a draft for a ScaleDown
model. If you are moving off Jev or another decision model, do **not** reuse your old criteria
as-is: the agent rewrites them as ScaleDown rubrics and runs `optimize` against your own samples,
using your current model's outputs as the baseline. Every call site shows as **Untuned** in
`scaledown-report.md` until that has run, and untuned integrations carry a
`TODO(scaledown): UNTUNED DRAFT` marker in the code.

```
Discover -> Plan -> Tune (gate) -> Eval vs. baseline -> Migrate -> Verify
```

## Quickstart (3 steps)

```bash
export SCALEDOWN_API_KEY=...          # free key + 50M tokens: https://scaledown.ai/dashboard
```
```
/slm-agent:evaluate                   # 1. find calls, write scaledown-report.md, tune prompts, migrate
/slm-agent:optimize                   # 2. (re)tune one call site's prompt against your own samples
```
Then run your app. The API is served from `https://api.scaledown.ai`; the chat-completions models
(`extract`, `summarize`, `toolcall`) are OpenAI-compatible under `https://api.scaledown.ai/v1`, so an
unmodified OpenAI SDK works with only the base URL, key and model changed.

## Installation

### Claude Code (recommended)

First add the ScaleDown marketplace:

```
/plugin marketplace add scaledown-team/SLM_Agent
```

Then install the plugin:
```
/plugin install slm-agent@scaledown
```

Finally, reload your plugins:
```
/reload-plugins
```

You are now ready to use the SLM Agent. Go to any project and run:

```
/slm-agent:evaluate    # find & migrate AI calls to ScaleDown SLMs
/slm-agent:optimize    # tune a ScaleDown prompt against your own data
```

The plugin automatically configures the MCP server and registers the `/slm-agent:evaluate` and `/slm-agent:optimize` skills. No further setup needed.

### Cursor

Add to your project's `.cursor/mcp.json` (or `~/.cursor/mcp.json` for global):

```json
{
  "mcpServers": {
    "scaledown-migration-agent": {
      "command": "npx",
      "args": ["-y", "@scaledown/migration-agent"]
    }
  }
}
```

Then ask Cursor: *"Use the scaledown-migration-agent tools to evaluate this codebase for ScaleDown integration opportunities."*

#### Using `optimize` in Cursor (Agent Skills)

Cursor natively loads [Agent Skills](https://cursor.com/docs/skills) — the same `SKILL.md` format Claude Code plugins use — from `.agents/skills/`, `.cursor/skills/`, or their `~`-global equivalents. This package ships `optimize` (and `evaluate`) at `.agents/skills/`, so no MCP setup is required for `optimize` specifically:

1. Install the package so its files are on disk somewhere Cursor can see, either:
   - `npm install @scaledown/migration-agent` in your project (skills land in `node_modules/@scaledown/migration-agent/.agents/skills/` — copy or symlink that `optimize/` folder into your project's own `.agents/skills/optimize/` so Cursor's project-scoped loader picks it up), or
   - clone [github.com/scaledown-team/SLM_Agent](https://github.com/scaledown-team/SLM_Agent) and copy `.agents/skills/optimize/` into your project's `.agents/skills/` directly.
2. Restart Cursor (or reload the window) so it re-scans skill directories.
3. In Cursor's Agent chat, ask it to *"optimize my ScaleDown prompt"* (or similar) — it discovers and runs the `optimize` skill, driving the same phased tuning loop (sample ingestion, error clustering, targeted iteration, final report) as `/slm-agent:optimize` does in Claude Code. It runs with whichever model you've selected in Cursor, not just Claude.

The `evaluate` skill is exposed the same way, but its instructions call the `scaledown-migration-agent` MCP tools above (keep that server name so the skill's tool names resolve) for codebase scanning and report generation, so configure the MCP server too if you want to use `evaluate` in Cursor. `optimize` has no MCP dependency — it only needs shell/file access, which Cursor's agent already has.

### VS Code (Copilot / any MCP-compatible extension)

Add to your workspace `.vscode/mcp.json`:

```json
{
  "servers": {
    "scaledown-migration-agent": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@scaledown/migration-agent"]
    }
  }
}
```

### Manual (any MCP client)

```bash
npm install -g @scaledown/migration-agent
```

Then configure your MCP client to run: `scaledown-agent`

## MCP Tools

The server exposes six tools that any MCP-compatible AI assistant can call:

| Tool | Description |
|---|---|
| `get_ai_detection_patterns` | Returns grep-compatible regex patterns for all supported AI providers, plus task-shape signals (tool calling, structured output, Jev, bulk loops, image/PDF input) |
| `get_integration_template` | Returns before/after code for a model + provider + language, with optional `variant` (`sdk`, `schema`, `document`, `multilabel`, `batch`, `decisions`). Every template is an untuned draft |
| `get_scaledown_capabilities` | Docs-derived models, endpoints, limits, accepted inputs, pricing and what is NOT a fit |
| `get_tuning_requirements` | The metric, sample size and levers to tune per model before shipping |
| `generate_migration_plan` | Generates a full structured markdown migration plan from a list of findings |
| `save_migration_report` | Writes the migration plan markdown to `scaledown-report.md` in the user's project root |

## Migration report

After evaluation, a file named **`scaledown-report.md`** is saved in your project root. It is a markdown document with a fixed section layout (report schema version `1`, shown in its header) and contains:

| Section | Content |
|---|---|
| **Summary table** | Files scanned, files with AI calls, total opportunities, providers detected |
| **Complexity breakdown** | Count of calls at each complexity level (trivial → highly_complex) |
| **Prompt tuning status** | Per call site: Untuned / Tuned / Waived. Nothing is Ready until tuned |
| **Per-opportunity sections** | Files, line numbers, complexity score, confidence level, and action for each of `sd_toolcall` / `sd_classify` / `sd_extract` / `sd_summarize` / `sd_compress` |
| **Limits and non-fits** | Per-model limits (one tool call per response, 20 labels, 1000 summary tokens, ...) and what to keep on a frontier LLM |
| **Complex call decompositions** | For calls scoring 3+/5, a step-by-step breakdown showing which sub-tasks can move to a ScaleDown SLM and which still need a frontier LLM |
| **HTTP API reference** | Request/response shapes for `/classify`, `/v1/scaledown`, `/v1/batches`, `/compress/raw/` and `/v1/chat/completions` (extract, summarize, toolcall), plus errors and retry guidance |

The report header looks like:

```markdown
# ScaleDown Migration Plan — my-app

> Generated: 2025-05-19T10:00:00.000Z
> Report version: 1

## Summary
| Metric | Value |
|---|---|
| Files scanned | 42 |
| Files with AI API calls | 7 |
| Total integration opportunities | 11 |
| Providers detected | openai, langchain |

### Call Complexity Breakdown
| Complexity | Count |
|---|---|
| simple | 4 |
| moderate | 2 |
| complex | 1 |
```

## Prompt optimization (`/slm-agent:optimize`)

Migrating a call to `sd_extract` / `sd_classify` / `sd_summarize` / `sd_toolcall` / `sd_compress`
is only half the job. The other half, which `evaluate` runs *before* it signs off a migration, is making the SLM's output match — or beat — the frontier
model it replaced, on **your** data. The `optimize` skill runs that loop. It is
general: it adapts the eval metric to your task type (Macro-F1 + confusion matrix
for classification, per-field precision/recall for extraction, ROUGE/faithfulness
for summarization, tool-name accuracy + argument match for toolcall, ratio + downstream
correctness for compression) and to your own
success criterion.

1. **Collects** your ScaleDown API key (read from the environment, never written
   to disk) and a small set of labeled samples.
2. **Creates samples if you have none** — it finds representative inputs in your
   project, agrees a field/label schema with you, and records a baseline answer
   per sample (from your original model call, or your confirmed ground truth),
   then validates the set.
3. **Runs a reproducible eval** (`scaledown-eval/run_eval.py`) with a metric that
   fits the task — one that can't be gamed by a degenerate strategy (e.g. Macro-F1
   so a rare class can't be ignored; a per-field real-vs-empty split so a field
   can't look accurate just by returning empty).
4. **Iterates the prompt** one scoped change at a time, always re-running the
   current best in the same batch and **twice**, so it can separate a real
   improvement from API run-to-run noise, and always scores the whole task so a
   win on one class/field that quietly regresses another is caught.

Everything it produces lives under `scaledown-eval/` — the samples, each prompt
version, per-round metrics, and an `optimization-report.md` with the winning
prompt and the exact command to reproduce it. Your sample data is only ever sent
to the ScaleDown endpoint you provide a key for.

```
export SCALEDOWN_API_KEY=...
/slm-agent:optimize
```

## Integration flavours

| Variant | Use when |
|---|---|
| `http` (default) | Plain HTTP helper with 429/502/503 backoff; no SDK needed |
| `sdk` | You already use the OpenAI SDK: point it at `https://api.scaledown.ai/v1` |
| `schema` | Structured output with nested objects, lists, enums (extract `json_schema` + classification keys) |
| `document` | Photos, scans, PDFs sent directly (extract, classify, summarize, toolcall) instead of OCR + LLM |
| `multilabel` | Several independent tags per input |
| `batch` | Backlogs: `/v1/batches` (max 50 per batch) or `/classify` `chunks` |
| `decisions` | Moving off Jev: same request shape, rewritten and tuned criteria |

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| 401 / 403 | Key missing or wrong. Send it as `x-api-key` (chat completions also accepts `Authorization: Bearer`) |
| 404 | Wrong path. Use `/classify`, `/compress/raw/` (trailing slash), `/v1/chat/completions`, `/v1/scaledown`, `/v1/batches` |
| 400 on toolcall | `stream`, `response_format`, `tool_choice: "none"`, empty `tools`, duplicate tool names or more than 64 tools |
| 400 on batch | More than 50 items, or `model` not `extract` / `summarize` / `classify` |
| 422 on classify / extract | Labels need `name` + `rubric` (max 20; 16 multi-label); classification keys need 2-20 labels; unreadable file |
| 429 / 502 / 503 | Transient. The templates retry with exponential backoff; do not fall back to a guess |
| `finish_reason: "length"` on summarize | The 1000-token cap was hit; tighten the instructions or shorten the input |
| Empty `entities` | Phrase descriptions as instructions ("Find the ..."), check the `threshold`, and tune with `optimize` |
| Quality worse than your old model | You probably reused the old prompt. Run `/slm-agent:optimize` |

## Supported providers

| Provider | Language |
|---|---|
| OpenAI (v0 and v1; Chat Completions and Responses APIs) | Python, TypeScript/JS |
| Anthropic | Python, TypeScript/JS |
| LangChain | Python, TypeScript/JS |
| LlamaIndex | Python |
| Cohere | Python |
| Google Gen AI (`google-genai`) and legacy Generative AI (`google-generativeai`) | Python |
| Vercel AI SDK | TypeScript/JS |

Files scanned: `.py` for Python; `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` for TypeScript/JS.

A file counts as using a provider when it imports that provider's SDK, or makes a call distinctive enough to identify it on its own (e.g. `chat.completions.create` on a client passed in from elsewhere). Generic names such as `messages.create` or `generateText` only count in files that import the SDK, so Twilio calls or a project's own `generateText()` aren't reported.

## Example output

```
## ScaleDown Migration Plan — my-app

| Metric | Value |
|---|---|
| Files with AI API calls | 7 |
| Total integration opportunities | 11 |
| Providers detected | openai, langchain |

## 1. Replace Classification Calls with `sd_classify`
Estimated savings: ~95% per call

| File | Line |
|---|---|
| `src/triage.py` | 42 |
| `src/router.py` | 88 |

## 2. Add Context Compression with `sd_compress`
Estimated savings: 50-70% on context tokens

| File | Line |
|---|---|
| `src/rag_pipeline.py` | 117 |
| `src/chat.py` | 55 |
```

## Development

```bash
git clone https://github.com/scaledown-team/SLM_Agent
cd SLM_Agent
npm install
npm run build       # compile TypeScript → dist/
npm run dev         # run without compiling (via tsx)
```

## Get a ScaleDown API key

Sign up at [scaledown.ai/dashboard](https://scaledown.ai/dashboard) — **50 million free tokens** included.

## Remote mode (Streamable HTTP)

By default the agent is a local stdio server. To run it as a remote MCP server instead, for example behind an MCP gateway or federation layer such as agentgateway, start it in HTTP mode:

```bash
npx -y @scaledown/migration-agent --http --port 3000 --host 0.0.0.0
# or: TRANSPORT=http PORT=3000 HOST=0.0.0.0 npx -y @scaledown/migration-agent
```

| | |
|---|---|
| Endpoint | `POST http://<host>:<port>/mcp` (Streamable HTTP, JSON-RPC) |
| Health check | `GET /healthz` returns `{"status":"ok",...}` |
| Defaults | `--port 3000` (`PORT`), `--host 127.0.0.1` (`HOST`, loopback only until you set it) |
| Auth | Set `MCP_AUTH_TOKEN` and every `/mcp` request must send `Authorization: Bearer <token>`. Leave it unset if your gateway handles auth. |
| State | Stateless: no sessions, so any number of replicas can sit behind a load balancer. `GET`/`DELETE` on `/mcp` return 405. |

Point your gateway or client at the URL:

```json
{ "mcpServers": { "scaledown-migration-agent": { "type": "http", "url": "https://your-host/mcp" } } }
```

Differences from stdio mode:
- `save_migration_report` is not exposed, because the server runs on a different machine from your code. `generate_migration_plan` returns the markdown and the calling agent saves it as `scaledown-report.md` itself.
- Everything else (detection patterns, templates, capabilities, tuning requirements) is identical. The server never reads your code and needs no ScaleDown API key.

A `Dockerfile` is included: `docker build -t scaledown-agent . && docker run -p 3000:3000 -e MCP_AUTH_TOKEN=... scaledown-agent`.

## Extending to other IDEs

- **Codex (OpenAI)**: Add to `~/.codex/config.toml`:
  ```toml
  [mcp_servers.scaledown-migration-agent]
  command = "npx"
  args = ["-y", "@scaledown/migration-agent"]
  ```
- **JetBrains**: Use any MCP proxy plugin and point it at `npx @scaledown/migration-agent`
- **Neovim / Emacs**: Use any MCP client plugin with the same npx command
