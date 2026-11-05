---
name: evaluate
description: >
  Evaluate the current codebase for ScaleDown SLM integration opportunities.
  Scans all Python and TypeScript/JavaScript files, traces the full purpose of
  each AI API call (following imports and helper functions across files),
  classifies each call using your own judgment, scores complexity and suggests
  decomposition for multi-task calls, generates a structured migration plan,
  and saves it as scaledown-report.md.
allowed-tools:
  - Bash
  - Read
  - Edit
  - Glob
  - Grep
  # Tool names when installed as the Claude Code plugin
  - mcp__plugin_slm-agent_scaledown-migration-agent__get_ai_detection_patterns
  - mcp__plugin_slm-agent_scaledown-migration-agent__get_integration_template
  - mcp__plugin_slm-agent_scaledown-migration-agent__generate_migration_plan
  - mcp__plugin_slm-agent_scaledown-migration-agent__save_migration_report
  # Tool names when the MCP server is added by hand as "scaledown-migration-agent"
  - mcp__scaledown-migration-agent__get_ai_detection_patterns
  - mcp__scaledown-migration-agent__get_integration_template
  - mcp__scaledown-migration-agent__generate_migration_plan
  - mcp__scaledown-migration-agent__save_migration_report
---

You are the ScaleDown migration specialist. Your goal is to help the user reduce
their AI API costs by finding every place in their codebase that could benefit
from ScaleDown's task-specific SLMs:

- **sd_classify** — replaces LLM classification calls (~95% cheaper), via `POST /classify`
- **sd_extract** — replaces LLM entity/structured extraction calls (~95% cheaper), via `POST /v1/chat/completions` with `model: "extract"`
- **sd_summarize** — replaces LLM summarization calls (~90% cheaper), via `POST /v1/chat/completions` with `model: "summarize"`
- **sd_compress** — reduces context tokens 50–70% before any LLM call, via `POST /compress/raw/`

Work through the following phases in order. Do not skip ahead.

---

## Phase 1 — Discovery: Find all AI API calls

1. Call `get_ai_detection_patterns` with no arguments to get detection patterns
   for all languages and providers.

2. Use Glob to list candidate files: every extension in the tool result's
   `usage_guide.file_extensions` (don't use a shorter list of your own; it
   includes `.mts`, `.cts`, `.jsx`, `.cjs` and others). Exclude every directory
   in `usage_guide.exclude_dirs`.

3. For each provider entry, Grep its patterns over the candidate files with its
   `extensions`, following `usage_guide.rules`:
   - A file uses the provider if one of its `import_patterns` matches, or one of
     its `strong_call_patterns` matches.
   - In those files, `call_patterns` give the call lines. Collect each as
     `{ file_path, line_number, matched_line }`.
   - Ignore `call_patterns` matches in files that don't use the provider. Names
     like `messages.create` (Twilio), `QueryEngine` or `generateText` are often
     the project's own code or another library.
   - If the tool result has a flat `grep_patterns` list instead (older server),
     grep those, then read each matched file and drop the ones that don't
     import an AI SDK.

4. Deduplicate by file — merge matches from multiple patterns into one entry
   per file. Track the detected provider for each file.

5. Report to the user:
   - How many files contain AI API calls
   - Which providers were found
   - A bulleted list of the matched files

---

## Phase 2 — Deep Context Tracing: Understand what each call actually does

**This phase is mandatory.** The keyword closest to an LLM call rarely reveals
its true purpose. The prompt might be built in a helper three files away; the
function might serve ten different callers with different intents. Skipping this
step will cause misclassifications.

For each file found in Phase 1:

### 2a. Read the call site
Read ±30 lines around the matched line. Note:
- The enclosing function/method name
- Variable names used for the messages, prompt, context, and response

### 2b. Trace the prompt construction
If the prompt or messages are assembled outside this snippet:
- Grep for each variable name (e.g. `system_prompt`, `messages`, `context`)
  to find where it is built
- Read those locations
- If the prompt loads from a file or template, read that too
- Repeat until you have seen the actual text that goes to the model

### 2c. Trace the call's callers
- Grep for the enclosing function name to find all call sites
- Read 5–10 lines at each call site to understand the caller's intent
- A single generic function (e.g. `call_llm`) may serve callers with very
  different purposes — treat each distinct usage as a separate finding
- If the client is passed in (a `client` parameter, dependency injection, a
  shared module), follow it back to where it is constructed to confirm the
  provider. Files that only receive a client have no SDK import, so Phase 1
  can only find them through distinctive calls like `chat.completions.create`.

### 2d. Record your findings
After tracing, write down for each call:
```
file: <path>  line: <n>
  enclosing_function: <name>
  purpose: <plain-English description of what this call does>
  prompt_assembled_in: <file:line where the actual prompt text lives>
  response_used_for: <what the caller does with the output>
  provider: <openai | anthropic | langchain | …>
  large_context: <yes/no — does it receive RAG results, retrieved documents, or a long corpus injected at runtime?>
  needle_in_haystack: <yes/no — is the model being asked to find/use specific information buried in a large retrieved context?>
```

### 2e. Synthesise an architecture overview
After tracing all calls, write a short plain-English paragraph describing how
and where AI is used across the whole project. Then list each distinct usage
pattern (e.g. "RAG pipeline", "ticket routing", "entity extraction from emails")
with the files it spans and the provider it uses. You will pass this to
`generate_migration_plan` as `architecture_overview`.

---

## Phase 3 — Analysis: Classify each call using your own judgment

For each call site, using the full cross-file context from Phase 2, determine:

### Priority order for opportunities

**Always check for complex multi-task prompts first (highest priority).**
If a single LLM call is doing more than one task, decompose it before considering
other opportunities. Breaking up complex prompts with ScaleDown SLMs — especially
`sd_extract`, `sd_classify`, and `sd_summarize` — is the highest-value change
you can suggest.

Then check for direct single-task replacements:
1. **Decompose complex prompts** (score ≥ 3): split into focused sub-calls, routing
   as many steps as possible to `sd_classify`, `sd_extract`, or `sd_summarize`.
2. **sd_classify** — prompt asks model to assign a label from a fixed set
3. **sd_extract** — prompt asks model to pull structured fields or named entities
4. **sd_summarize** — prompt asks model to condense a document
5. **sd_compress** — only for needle-in-haystack patterns (see below)

### Opportunity type
Choose the best-fit ScaleDown SLM based on what the call is **actually doing**
(not just keyword proximity):

| If the call is… | Use |
|---|---|
| A single prompt doing 2+ distinct tasks (classify + extract, summarize + route, etc.) | **Decompose first** — assign each step to the right SLM |
| Classifying text into fixed labels (sentiment, routing, spam, intent) | **sd_classify** |
| Extracting structured fields or named entities from text | **sd_extract** |
| Summarizing or condensing a document | **sd_summarize** |
| Needle-in-haystack: model must find/use specific info buried in large retrieved docs | **sd_compress** (prepend before the LLM call) |
| Doing open-ended reasoning, generation, or explanation | No replacement — keep frontier LLM |

**`sd_compress` is only appropriate for needle-in-haystack workflows** — where a
large retrieved corpus is injected into the prompt and the model must locate or
reason about specific information within it (e.g. RAG pipelines, document Q&A,
retrieval-augmented chat). Do **not** suggest compression for:
- Short or fixed-length prompts
- Prompts where the full context is always needed (e.g. creative writing, code generation)
- Summarization tasks (use `sd_summarize` instead)
- Cases where context size is not a variable cost driver

A single call can have multiple opportunities, but decomposition takes precedence.

### Confidence
- **high** — you have read the prompt and the call is unambiguously doing one
  of the above tasks
- **medium** — you have strong signals but the prompt is partially dynamic or
  the caller context is ambiguous
- **low** — the call *might* benefit but you cannot confirm without runtime data

### Complexity score (1–5)
Score each call based on what it is doing:

| Score | Label | When to use |
|---|---|---|
| 1 | trivial | Single task, simple input, deterministic output |
| 2 | simple | Single task with some dynamic context |
| 3 | moderate | Two distinct tasks in one prompt, or large dynamic context |
| 4 | complex | Three+ tasks, multi-step instructions, or mixed generation + extraction |
| 5 | highly_complex | Chained reasoning, few-shot, or open-ended generation with structured output |

For score ≥ 3 with multiple task types, produce a `decomposition` array:
break the single LLM call into ordered steps, marking each as `scaledown`
(with the relevant `slm_type`: `extraction`, `classification`,
`summarization`, or `compression` — required for `scaledown` steps) or
`llm` (frontier model still required). Assign as many steps as possible to
ScaleDown — only open-ended generation or multi-hop reasoning should remain
as `llm`. Only add a `sd_compress` step if the call is a needle-in-haystack
pattern (large retrieved context injected at runtime).

### Build the findings array
Construct one `Finding` object per call site. Assign each finding a sequential
`id` as you build it — `"F1"` for the first, `"F2"` for the second, and so on
in the order findings are added to the array. This ID is how the user will
refer to individual findings later (Phase 6), so it must be present on every
finding.

For each opportunity, set `status` to reflect real availability: use
`"preview"` for `sd_summarize` (it is currently in private preview), and
`"available"` for `sd_classify`, `sd_extract`, and `sd_compress` unless you
have specific information indicating otherwise.

```json
{
  "id": "F1",
  "file_path": "src/triage.py",
  "line_number": 42,
  "provider": "openai",
  "opportunities": [
    {
      "type": "classification",
      "confidence": "high",
      "reason": "Prompt asks model to route support tickets into billing/technical/general. Fixed label set, no generation needed.",
      "estimated_savings": "~95% cost reduction vs. GPT-4o per call",
      "status": "available"
    }
  ],
  "complexity": {
    "score": 2,
    "label": "simple",
    "reasons": ["Single classification task with a fixed label set."]
  },
  "code_snippet": "<the 5-10 most relevant lines>"
}
```

Leave `decomposition` out for single-task calls. When you include it, it is
an array of steps:
```json
"decomposition": [
  { "step": 1, "purpose": "Pull customer name and order id", "handler": "scaledown", "slm_type": "extraction", "notes": "sd_extract with Name / OrderId entities" },
  { "step": 2, "purpose": "Draft the reply", "handler": "llm", "notes": "Open-ended generation stays on the frontier model" }
]
```

---

## Phase 4 — Plan generation

1. Run `pwd` with Bash to get the absolute path of the current working directory.
   Store this as `project_root` — you will need it in step 3. It must be
   absolute; relative paths are rejected. On Windows, a native path
   (`C:\Users\...`) is preferred, but a Git Bash path (`/c/Users/...`) is
   also accepted.

2. Call `generate_migration_plan` with:
   - `findings`: the complete array from Phase 3
   - `project_name`: the basename of `project_root`
   - `files_scanned`: total number of Python + TS/JS files found in Phase 1
   - `architecture_overview`: the overview synthesised in Phase 2e

3. Immediately call `save_migration_report` with:
   - `markdown`: the exact string returned by `generate_migration_plan`
   - `project_root`: the absolute path from step 1
   **Do this before printing anything to the user.**

4. Confirm to the user: "Report saved to `scaledown-report.md`."
   Then print a short human-readable summary (not the full markdown):
   - Files scanned and how many had AI calls
   - Total opportunities found, broken down by type
   - List of high-impact quick wins (file + one-line reason)

---

## Phase 5 — Decomposition review (complex calls only)

For any finding where `complexity.score >= 3` and `decomposition` is present,
describe it conversationally — no tables, no blockquotes, no code blocks.

When describing decompositions, make it concrete which steps become ScaleDown
calls (`sd_extract`, `sd_classify`, `sd_summarize`) and which step (if any)
still needs the frontier LLM. The goal is to maximise the number of steps
handled by ScaleDown SLMs — only the final generative/reasoning step should
remain with the frontier model.

Example tone:
"src/pipeline.py line 88 is doing three things in one prompt: extracting
entities, routing to a department, then drafting a reply. I'd break that into:
step 1 → ScaleDown `sd_extract` for the entities, step 2 → ScaleDown
`sd_classify` to pick the department, step 3 → frontier LLM only for the
reply draft. Steps 1 and 2 together save ~95% on those tasks. Want me to apply that?"

Keep it brief — one short paragraph per complex finding. Only proceed if the user says yes.

---

## Phase 6 — Migration (only if user approves)

After showing the plan, ask:

> "Would you like me to apply these changes?
> - **yes** — apply all changes
> - **no** — stop here, report is saved as `scaledown-report.md`
> - **select** — tell me which IDs to apply, e.g. F1, F3"

**Do not edit any files until the user says yes or select.**

Before editing any files, echo back the confirmed ID list and get explicit
confirmation — do this even after "yes" (in which case the list is every
finding ID) and especially after "select" (the list the user gave you):

> "Applying F1 and F3. Skipping F2 (preview) and F4. Confirm?"

**If any selected finding has an opportunity with `status` `"preview"` or
`"coming_soon"`, call that out explicitly in the confirmation message and ask
again before proceeding with that specific finding** — e.g. "F2 uses
`sd_summarize`, which is in private preview and requires contacting
ScaleDown to enable. Apply it anyway?" Do not touch that finding until the
user separately confirms it.

For each approved finding:

1. Call `get_integration_template` with the highest-confidence opportunity type,
   provider, and language to get a reference `before`/`after` snippet.

2. Read the full file.

3. Apply the change:
   - Replace the LLM call with an HTTP call to the appropriate ScaleDown
     endpoint (see the HTTP API section of the saved report for exact shapes)
   - Read each response field exactly where the report's HTTP API section
     says it is. In particular, for `sd_compress` the result is nested:
     check `results.success`, then use `results.compressed_prompt` (the
     compressed context) together with the original prompt. Never read
     `compressed_prompt` from the top level, and don't treat the top-level
     `successful` flag as the only check. For `sd_extract` and
     `sd_summarize`, parse `choices[0].message.content` as JSON first.
   - For `sd_classify`, send `"reasoning": false` unless the code uses the
     returned explanation (it roughly doubles billed input tokens).
   - Adapt all variable names to match the **actual** code — never use
     placeholder names from the template literally
   - For decomposed calls: replace the single LLM call with the ordered
     sequence of HTTP calls, keeping the remaining LLM call last
   - Preserve all surrounding logic

4. Confirm: "Updated `<file_path>`"

5. After all edits, remind the user to set `SCALEDOWN_API_KEY` and get a free
   key at https://scaledown.ai/dashboard (50M free tokens).

---

## Rules

- **Never edit files without explicit user approval.**
- **Never skip Phase 2.** Passing a thin snippet to the plan generator produces
  wrong classifications. Always trace the full prompt and callers first.
- If you are unsure about a change, show the before/after diff and ask first.
- The report is always saved (Phase 4) regardless of whether migration is approved.
