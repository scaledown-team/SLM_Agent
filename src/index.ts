#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { startHttpServer } from "./http.js";
import { z } from "zod";
import { getDetectionPatterns, getFeaturePatterns } from "./tools/patterns.js";
import { getBestTemplate, listVariants } from "./tools/templates.js";
import {
  OPPORTUNITY_TYPES,
  getCapabilities,
  getTuningRequirements,
} from "./tools/capabilities.js";
import { generateMigrationPlanMarkdown } from "./tools/analyzer.js";
import type { Finding, ArchitectureOverview } from "./tools/analyzer.js";
import { writeFileSync, mkdirSync, readFileSync } from "fs";
import { join, dirname, isAbsolute } from "path";
import type { OpportunityType } from "./tools/templates.js";
import { PYTHON_EXTENSIONS, TS_JS_EXTENSIONS } from "./tools/patterns.js";

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
) as { version: string };

/**
 * Builds a fully-registered server. `remote` is true when serving over HTTP:
 * the process then runs on a shared host, not the user's machine, so the one
 * tool that writes to the local filesystem (save_migration_report) is not
 * registered and the plan is returned inline for the client to save itself.
 *
 * The body is deliberately not re-indented: several tool descriptions are
 * multi-line template literals whose content must stay byte-for-byte identical.
 */
function createServer({ remote = false }: { remote?: boolean } = {}): McpServer {
const server = new McpServer({
  name: "scaledown-migration-agent",
  version,
});

// ── Tool 1: get_ai_detection_patterns ────────────────────────────────────────

server.tool(
  "get_ai_detection_patterns",
  `Returns grep-compatible regex patterns for finding AI API calls in a codebase.
Use these patterns with Grep or Bash to locate all files that call AI providers
(OpenAI, Anthropic, LangChain, LlamaIndex, Cohere, Google GenAI, Vercel AI SDK).
Returns patterns for both Python and TypeScript/JavaScript.
Each provider has import_patterns (decide whether a file uses the provider),
call_patterns (locate the call lines; generic names only count when the file also
imports the provider) and strong_call_patterns (distinctive enough to count alone).
See usage_guide.rules.
Also returns task_shape_signals: greppable hints for what a call is doing (tool calling,
structured output, Jev decisions, bulk processing, image/PDF input, classification or
summarization prompts, RAG context) so you can pick the right ScaleDown model and variant.`,
  {
    language: z
      .enum(["python", "typescript", "javascript", "all"])
      .optional()
      .describe(
        "Filter patterns by language. Omit or pass 'all' to get patterns for all languages."
      ),
  },
  async ({ language }) => {
    const lang =
      language === "all" || language === undefined ? undefined : language;
    const patterns = getDetectionPatterns(lang as "python" | "typescript" | "javascript" | undefined);

    const result = {
      patterns,
      task_shape_signals: getFeaturePatterns(),
      usage_guide: {
        bash_example:
          "grep -rn --include='*.py' 'chat\\.completions\\.create' ./src",
        note: "All patterns are grep -E (extended regex) compatible.",
        rules: [
          "Only search files with the entry's `extensions`, skipping `exclude_dirs`.",
          "A file uses a provider if any of its import_patterns match, or any of its strong_call_patterns match.",
          "In a file that uses the provider, call_patterns give the line numbers of the calls.",
          "A call_patterns match in a file with no matching import (e.g. `messages.create` in a Twilio file, or a project's own `generateText`) is not an AI call.",
          "A client can be created in one file and used in another (passed in as a parameter). Phase 2 tracing must follow such clients back to where they are constructed.",
        ],
        file_extensions: {
          python: PYTHON_EXTENSIONS,
          typescript_javascript: TS_JS_EXTENSIONS,
        },
        exclude_dirs: [
          "node_modules",
          ".venv",
          "venv",
          "__pycache__",
          ".git",
          "dist",
          "build",
        ],
      },
    };

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }
);

// ── Tool 2: get_integration_template ─────────────────────────────────────────

server.tool(
  "get_integration_template",
  `Returns a concrete before/after code template showing exactly how to integrate
ScaleDown for a specific opportunity type, AI provider, and language.
Use this to get the exact code changes to make in a file. Templates call the ScaleDown
HTTP API directly (no ScaleDown SDK); the sdk variant points the unmodified OpenAI SDK
at ScaleDown. EVERY template is an UNTUNED DRAFT: its prompts (rubrics, descriptions, tool
descriptions) must be tuned with the optimize skill before shipping. If no template exists for the exact provider,
the closest one is returned with exact_match: false — its after_snippet still
applies, only before_snippet shows a different provider's SDK.

Opportunity types:
- compression:     Add sd_compress before an LLM call to reduce context tokens 50-70%
- classification:  Replace an LLM classification call with sd_classify (~95% cheaper)
- extraction:      Replace an LLM extraction call with sd_extract (~95% cheaper)
- summarization:   Replace an LLM summarization call with sd_summarize (~90% cheaper)
- tool_routing:    Replace an LLM tool/function-calling call with sd_toolcall (schema-valid, ~750 ms)

Optional variant (default http): sdk (OpenAI SDK pointed at ScaleDown), schema (extract with
json_schema + classification keys), document (image/PDF input), multilabel, batch, decisions (Jev).`,
  {
    opportunity_type: z
      .enum(OPPORTUNITY_TYPES)
      .describe("The type of ScaleDown integration to apply."),
    provider: z
      .string()
      .describe(
        "The AI provider in the original code (e.g. 'openai', 'anthropic', 'langchain')."
      ),
    language: z
      .enum(["python", "typescript"])
      .describe("Programming language."),
    variant: z
      .enum(["http", "sdk", "schema", "document", "multilabel", "batch", "decisions"])
      .optional()
      .describe("Template flavour. Omit for the default (http)."),
  },
  async ({ opportunity_type, provider, language, variant }) => {
    const match = getBestTemplate(
      opportunity_type as OpportunityType,
      provider,
      language,
      variant
    );

    if (!match) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                found: false,
                message: `No template for ${opportunity_type}. Use the request/response shapes in the "ScaleDown HTTP API" section of scaledown-report.md, or https://docs.scaledown.ai/api-reference/.`,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    const { template, exact_match } = match;
    const notes: string[] = [];
    if (variant && template.variant !== variant)
      notes.push(
        `No "${variant}" variant exists for ${opportunity_type}; returning "${template.variant}". Available variants: ${listVariants(opportunity_type as OpportunityType).join(", ")}.`
      );
    if (template.provider !== provider.toLowerCase())
      notes.push(
        `No ${provider} template exists; before_snippet shows the ${template.provider} SDK. The after_snippet (the ScaleDown call) is the same for every provider — adapt the surrounding code to ${provider}.`
      );
    if (template.language !== language)
      notes.push(
        `No ${language} template exists; this one is ${template.language}. Port the HTTP call to ${language}.`
      );

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              found: true,
              exact_match,
              matched_provider: template.provider,
              matched_language: template.language,
              available_variants: listVariants(opportunity_type as OpportunityType),
              ...(notes.length ? { match_note: notes.join(" ") } : {}),
              ...template,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// ── Tool 3: generate_migration_plan ──────────────────────────────────────────

// Models often use the short verb forms; accept them and store the long names.
const SHORT_SLM_TYPES: Record<string, OpportunityType> = {
  compress: "compression",
  classify: "classification",
  extract: "extraction",
  summarize: "summarization",
  toolcall: "tool_routing",
  tool_call: "tool_routing",
  tools: "tool_routing",
};

const decompositionStepSchema = z
  .object({
    step: z.number(),
    purpose: z.string(),
    handler: z.enum(["scaledown", "llm"]),
    slm_type: z
      .preprocess(
        (v) => (typeof v === "string" ? SHORT_SLM_TYPES[v] ?? v : v),
        z.enum(OPPORTUNITY_TYPES)
      )
      .optional()
      .describe('Required when handler is "scaledown".'),
    notes: z.string(),
  })
  .superRefine((d, ctx) => {
    if (d.handler === "scaledown" && !d.slm_type)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["slm_type"],
        message: 'slm_type is required when handler is "scaledown"',
      });
  });

const findingSchema = z.object({
  file_path: z.string(),
  line_number: z.number().nullable().optional(),
  provider: z.string(),
  opportunities: z.array(
    z.object({
      type: z.enum(OPPORTUNITY_TYPES),
      confidence: z.enum(["high", "medium", "low"]),
      reason: z.string(),
      estimated_savings: z.string(),
    })
  ),
  complexity: z
    .object({
      score: z.number(),
      label: z.string(),
      reasons: z.array(z.string()),
      decomposition: z
        .array(decompositionStepSchema)
        .nullable()
        .optional()
        .describe("Steps for multi-task calls (score >= 3). Omit or null for single-task calls."),
    }),
  code_snippet: z.string(),
  tuning_status: z
    .enum(["untuned", "tuned", "waived"])
    .optional()
    .describe(
      "Prompt-tuning gate. Default 'untuned'. Set 'tuned' only after optimize produced a winning prompt (pass tuning_report); 'waived' only if the user explicitly declined tuning."
    ),
  tuning_report: z
    .string()
    .optional()
    .describe("Path to the optimization-report.md that justifies tuning_status 'tuned'."),
});

const architectureOverviewSchema = z.object({
  description: z.string().describe("Plain-English summary of how and where AI is used in the system."),
  patterns: z.array(
    z.object({
      name: z.string().describe("Short name for this usage pattern (e.g. 'RAG pipeline', 'ticket routing')."),
      files: z.array(z.string()).describe("Files involved in this pattern."),
      provider: z.string().describe("AI provider used (e.g. 'openai', 'anthropic')."),
      purpose: z.string().describe("What this pattern does."),
    })
  ).describe("Each distinct AI usage pattern found in the codebase."),
});

server.tool(
  "generate_migration_plan",
  `Generates a structured markdown migration plan from a list of findings.
Call this after you have analyzed all AI API call sites in the codebase.
The plan includes an architecture overview, summary table, complexity breakdown,
per-opportunity sections with confidence levels, a Prompt tuning status table (every call site is
Untuned until optimize has run), complex call decompositions, model limits / non-fits and the HTTP API reference.
${remote
  ? "The markdown is returned as text. Save it into the project yourself (this server is remote and cannot write to your filesystem)."
  : "The markdown is returned as text — use save_migration_report to persist it to disk."}`,
  {
    findings: z
      .array(findingSchema)
      .describe("Array of findings assembled by Claude, one per AI API call site."),
    project_name: z
      .string()
      .optional()
      .describe("Name of the project/codebase (used in the plan heading)."),
    files_scanned: z
      .number()
      .optional()
      .describe("Total number of files scanned (for the summary table)."),
    architecture_overview: architectureOverviewSchema
      .optional()
      .describe("Overview of how the project currently uses AI — populated from Phase 2 analysis."),
  },
  async ({ findings, project_name, files_scanned, architecture_overview }: { findings: Finding[]; project_name?: string; files_scanned?: number; architecture_overview?: ArchitectureOverview }) => {
    const plan = generateMigrationPlanMarkdown(
      findings,
      project_name,
      files_scanned ?? 0,
      architecture_overview
    );
    return {
      content: [{ type: "text", text: plan }],
    };
  }
);

// ── Tool 5: get_scaledown_capabilities ───────────────────────────────────────

server.tool(
  "get_scaledown_capabilities",
  `Returns the authoritative, docs-derived description of every ScaleDown model: endpoint,
model ids, what it replaces, limits, accepted inputs, pricing and what is NOT a fit
(for example toolcall: one call per response, no streaming; summarize: 1000-token cap;
classify: 20 labels). Also lists the Decisions (Jev-compatible) and Batch APIs, OpenAI
SDK / OpenRouter compatibility, and common errors. Call this before recommending a model.`,
  {},
  async () => ({
    content: [{ type: "text", text: JSON.stringify(getCapabilities(), null, 2) }],
  })
);

// ── Tool 6: get_tuning_requirements ──────────────────────────────────────────

server.tool(
  "get_tuning_requirements",
  `Returns what must be tuned before a migrated call site is considered done: the prompt
surface (rubrics / entity descriptions / tool descriptions / instructions), the metric to
optimize, minimum sample size, the levers to try first, and the baseline to compare against.
Prompts written for another model (GPT, Claude, Jev, ...) are drafts and do not transfer:
tuning happens BEFORE the eval and before integration sign-off. Omit opportunity_type for all models.`,
  {
    opportunity_type: z
      .enum(OPPORTUNITY_TYPES)
      .optional()
      .describe("Filter to one model. Omit for all."),
  },
  async ({ opportunity_type }) => ({
    content: [
      {
        type: "text",
        text: JSON.stringify(getTuningRequirements(opportunity_type), null, 2),
      },
    ],
  })
);

// ── Tool 4: save_migration_report ─────────────────────────────────────────────

/**
 * Returns an absolute project root, or undefined if the path is relative/empty.
 * On Windows, converts a Git Bash path (`/c/Users/...`), which Node would
 * otherwise resolve to `C:\c\Users\...`.
 */
function normalizeProjectRoot(projectRoot: string): string | undefined {
  let p = projectRoot.trim();
  if (process.platform === "win32") {
    const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
    if (m) p = `${m[1].toUpperCase()}:${(m[2] ?? "/").replace(/\//g, "\\")}`;
  }
  return p && isAbsolute(p) ? p : undefined;
}

if (!remote) {
server.tool(
  "save_migration_report",
  `Saves the migration report as a markdown file inside the user's project.
Always call this after generate_migration_plan so the report is persisted.
The file is written to <project_root>/scaledown-report.md.
Returns the absolute path of the saved file.`,
  {
    markdown: z
      .string()
      .describe("The markdown string returned by generate_migration_plan."),
    project_root: z
      .string()
      .describe(
        "Absolute path to the root of the user's project (the directory being evaluated)."
      ),
  },
  async ({ markdown, project_root }: { markdown: string; project_root: string }) => {
    const root = normalizeProjectRoot(project_root);
    if (!root) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              saved: false,
              error: `project_root must be an absolute path (got ${JSON.stringify(project_root)}). A relative path would resolve against the MCP server's working directory, not the project.`,
            }),
          },
        ],
      };
    }
    const outPath = join(root, "scaledown-report.md");
    try {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, markdown, "utf8");
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ saved: true, path: outPath }, null, 2),
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              saved: false,
              error: String(err),
              path: outPath,
            }),
          },
        ],
      };
    }
  }
);
}

return server;
}

// ── Start server ──────────────────────────────────────────────────────────────

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const http =
    process.argv.includes("--http") ||
    (process.env.TRANSPORT ?? "").toLowerCase() === "http";

  if (http) {
    const port = Number(argValue("--port") ?? process.env.PORT ?? 3000);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`Invalid port: ${argValue("--port") ?? process.env.PORT}`);
    }
    await startHttpServer({
      createServer: () => createServer({ remote: true }),
      port,
      // Loopback by default; set --host 0.0.0.0 (or HOST) to expose it, e.g. in a container.
      host: argValue("--host") ?? process.env.HOST ?? "127.0.0.1",
      authToken: process.env.MCP_AUTH_TOKEN || undefined,
      version,
    });
    return;
  }

  const transport = new StdioServerTransport();
  await createServer().connect(transport);
}

main().catch((err) => {
  console.error("ScaleDown migration agent failed to start:", err);
  process.exit(1);
});
