import type { OpportunityType } from "./capabilities.js";
export type { OpportunityType } from "./capabilities.js";

/**
 * Which flavour of the integration a template shows.
 *  http       default: plain HTTP helper (no ScaleDown SDK exists)
 *  sdk        unmodified OpenAI SDK pointed at https://api.scaledown.ai/v1
 *             (extract / summarize / toolcall only; classify & compress have their own endpoints)
 *  schema     extract with a json_schema response_format (nested / array / classification keys)
 *  document   image / PDF input instead of text
 *  multilabel classify with several independent tags per input
 *  batch      many items via /v1/batches (extract / summarize / classify) or /classify chunks
 *  decisions  Jev-compatible /v1/scaledown (choice / noul / score)
 */
export type TemplateVariant =
  | "http"
  | "sdk"
  | "schema"
  | "document"
  | "multilabel"
  | "batch"
  | "decisions";

export type Language = "python" | "typescript";

export interface IntegrationTemplate {
  opportunity_type: OpportunityType;
  provider: string;
  language: Language;
  variant: TemplateVariant;
  description: string;
  /** pip/npm package to add ("" = nothing to install) */
  dependency: string;
  /** environment variable required */
  env_var: string;
  setup_snippet: string;
  before_snippet: string;
  after_snippet: string;
  notes: string[];
  /**
   * Prompts in after_snippet (rubrics, descriptions, instructions, tool
   * descriptions) are drafts. They must be tuned with the optimize skill
   * before this call site is considered done.
   */
  tuning_required: boolean;
  tuning_note: string;
}

// ═════════════════════════════════════════════════════════════════════════════
// Setup snippets. There is no ScaleDown SDK, so every http template talks to
// the API directly. All helpers retry 429 / 502 / 503 with backoff and raise
// on anything else (never silently fall back to a wrong answer).
// ═════════════════════════════════════════════════════════════════════════════

const PY_HELPER = `SCALEDOWN_URL = "https://api.scaledown.ai"
RETRY_STATUS = {429, 502, 503}


def scaledown_post(path, body, retries=4):
    for attempt in range(retries + 1):
        r = requests.post(
            SCALEDOWN_URL + path,
            json=body,
            headers={"x-api-key": os.environ["SCALEDOWN_API_KEY"]},
            timeout=60,
        )
        if r.status_code in RETRY_STATUS and attempt < retries:
            time.sleep(min(2 ** attempt, 20) + random.random())
            continue
        r.raise_for_status()
        return r.json()`;

const PY_SETUP = `import os
import random
import time

import requests

${PY_HELPER}`;

const PY_SETUP_CHAT = `import json
import os
import random
import time

import requests

${PY_HELPER}


def scaledown_chat(model, messages, **extra):
    # extract / summarize return their result as a JSON string in the message content
    data = scaledown_post("/v1/chat/completions", {"model": model, "messages": messages, **extra})
    return json.loads(data["choices"][0]["message"]["content"])`;

const PY_SETUP_TOOLCALL = `import json
import os
import random
import time

import requests

${PY_HELPER}`;

const PY_SETUP_SDK = `import json
import os

from openai import OpenAI

# The unmodified OpenAI SDK, pointed at ScaleDown. Only the base URL and key change.
sd = OpenAI(
    base_url="https://api.scaledown.ai/v1",
    api_key=os.environ["SCALEDOWN_API_KEY"],
    max_retries=4,  # the SDK backs off on 429 / 5xx
)`;

const TS_HELPER = `const SCALEDOWN_URL = "https://api.scaledown.ai";
const RETRY_STATUS = new Set([429, 502, 503]);

async function scaledownPost(path: string, body: unknown, retries = 4): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(SCALEDOWN_URL + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": process.env.SCALEDOWN_API_KEY!,
      },
      body: JSON.stringify(body),
    });
    if (RETRY_STATUS.has(res.status) && attempt < retries) {
      await new Promise((r) => setTimeout(r, Math.min(2 ** attempt * 1000, 20000) + Math.random() * 500));
      continue;
    }
    if (!res.ok) throw new Error(\`ScaleDown \${path} failed: \${res.status} \${await res.text()}\`);
    return res.json();
  }
}`;

const TS_SETUP = TS_HELPER;

const TS_SETUP_CHAT = `${TS_HELPER}

// extract / summarize return their result as a JSON string in the message content
async function scaledownChat(model: string, messages: object[], extra: object = {}): Promise<any> {
  const data = await scaledownPost("/v1/chat/completions", { model, messages, ...extra });
  return JSON.parse(data.choices[0].message.content);
}`;

const TS_SETUP_SDK = `import OpenAI from "openai";

// The unmodified OpenAI SDK, pointed at ScaleDown. Only the base URL and key change.
const sd = new OpenAI({
  baseURL: "https://api.scaledown.ai/v1",
  apiKey: process.env.SCALEDOWN_API_KEY!,
  maxRetries: 4, // the SDK backs off on 429 / 5xx
});`;

const PY_DEP = "requests";
const TS_DEP = "";
const TS_DEP_NOTE =
  "No package to install: uses the built-in fetch (Node 18+). On older Node, add node-fetch.";

interface SetupSpec {
  setup: string;
  dependency: string;
  /** note prepended to the template notes */
  note?: string;
}

const SETUPS: Record<Language, Record<"plain" | "chat" | "sdk", SetupSpec>> = {
  python: {
    plain: { setup: PY_SETUP, dependency: PY_DEP },
    chat: { setup: PY_SETUP_CHAT, dependency: PY_DEP },
    sdk: {
      setup: PY_SETUP_SDK,
      dependency: "openai",
      note: "If the project already uses the OpenAI SDK, keep that client for any non-ScaleDown calls and add this second client (`sd`). The only differences are base_url and api_key.",
    },
  },
  typescript: {
    plain: { setup: TS_SETUP, dependency: TS_DEP, note: TS_DEP_NOTE },
    chat: { setup: TS_SETUP_CHAT, dependency: TS_DEP, note: TS_DEP_NOTE },
    sdk: {
      setup: TS_SETUP_SDK,
      dependency: "openai",
      note: "If the project already uses the OpenAI SDK, keep that client for any non-ScaleDown calls and add this second client (`sd`). The only differences are baseURL and apiKey.",
    },
  },
};

// ═════════════════════════════════════════════════════════════════════════════
// After snippets (the ScaleDown call). They depend on task + variant + language
// only; the replaced provider call differs and lives in BEFORE below.
// ═════════════════════════════════════════════════════════════════════════════

interface AfterSpec {
  setup: "plain" | "chat" | "sdk";
  description: string;
  code: string;
  notes: string[];
  /** prompt surface being drafted, for the tuning note */
  prompts: string;
}

type AfterTable = Partial<
  Record<OpportunityType, Partial<Record<TemplateVariant, Partial<Record<Language, AfterSpec>>>>>
>;

const CLASSIFY_NOTES = [
  "Rubrics are positive yes/no questions: 'Does this text describe X?'. Avoid negations and overlap between labels.",
  'result["scores"] holds {label: probability}. Single-label scores sum to 1.0.',
  "Max 20 labels (16 in multi-label mode). Merge or drop labels beyond that.",
  'Send "reasoning": false unless you read result["reasoning"]; the default bills about 2x the input tokens.',
  "Typical latency ~50-200ms.",
];

const AFTER: AfterTable = {
  // ── classification ────────────────────────────────────────────────────────
  classification: {
    http: {
      python: {
        setup: "plain",
        description: "Replace an LLM classification call with sd_classify (POST /classify), ~95% cheaper",
        prompts: "label names and rubrics",
        code: `result = scaledown_post("/classify", {
    "text": text,
    "labels": [
        {"name": "billing",   "rubric": "Does this text describe a billing or payment issue?"},
        {"name": "technical", "rubric": "Does this text describe a technical or product issue?"},
        {"name": "general",   "rubric": "Is this a general inquiry not related to billing or technical issues?"},
    ],
    "reasoning": False,  # the default (True) roughly doubles billed input tokens
})
label = result["top_label"]  # result["scores"] has the full {label: probability} distribution`,
        notes: CLASSIFY_NOTES,
      },
      typescript: {
        setup: "plain",
        description: "Replace an LLM classification call with sd_classify (POST /classify), ~95% cheaper",
        prompts: "label names and rubrics",
        code: `const result = await scaledownPost("/classify", {
  text,
  labels: [
    { name: "billing",   rubric: "Does this text describe a billing or payment issue?" },
    { name: "technical", rubric: "Does this text describe a technical or product issue?" },
    { name: "general",   rubric: "Is this a general inquiry not related to billing or technical issues?" },
  ],
  reasoning: false, // the default (true) roughly doubles billed input tokens
});
const label: string = result.top_label; // result.scores has the full distribution`,
        notes: CLASSIFY_NOTES,
      },
    },
    multilabel: {
      python: {
        setup: "plain",
        description: "Attach several independent tags to one input with sd_classify multi_label",
        prompts: "label names, rubrics and the match threshold",
        code: `result = scaledown_post("/classify", {
    "text": text,
    "multi_label": True,   # each label is its own yes/no decision (max 16 labels)
    "threshold": 0.5,      # tune on held-out data
    "labels": [
        {"name": "refund_request", "rubric": "Is the sender asking for money back?"},
        {"name": "bug_report",     "rubric": "Is the sender reporting something that is broken?"},
        {"name": "urgent",         "rubric": "Does the sender need an immediate response?"},
    ],
})
tags = result["matched_labels"]  # every label scoring >= threshold; result["scores"] has all of them`,
        notes: [
          ...CLASSIFY_NOTES.slice(0, 1),
          "Scores are independent probabilities and do NOT sum to 1. matched_labels lists those >= threshold.",
          "Max 16 labels in multi-label mode. Multi-label requests never return reasoning.",
        ],
      },
      typescript: {
        setup: "plain",
        description: "Attach several independent tags to one input with sd_classify multi_label",
        prompts: "label names, rubrics and the match threshold",
        code: `const result = await scaledownPost("/classify", {
  text,
  multi_label: true, // each label is its own yes/no decision (max 16 labels)
  threshold: 0.5,    // tune on held-out data
  labels: [
    { name: "refund_request", rubric: "Is the sender asking for money back?" },
    { name: "bug_report",     rubric: "Is the sender reporting something that is broken?" },
    { name: "urgent",         rubric: "Does the sender need an immediate response?" },
  ],
});
const tags: string[] = result.matched_labels; // every label scoring >= threshold`,
        notes: [
          CLASSIFY_NOTES[0],
          "Scores are independent probabilities and do NOT sum to 1. matched_labels lists those >= threshold.",
          "Max 16 labels in multi-label mode. Multi-label requests never return reasoning.",
        ],
      },
    },
    document: {
      python: {
        setup: "plain",
        description: "Classify an image or PDF (scan, screenshot, photo) directly with sd_classify",
        prompts: "label names and rubrics",
        code: `import base64

with open(path, "rb") as f:
    document = base64.b64encode(f.read()).decode()

result = scaledown_post("/classify", {
    "document": document,
    "document_mime_type": "application/pdf",  # or image/jpeg, image/png, image/tiff
    "labels": [
        {"name": "invoice", "rubric": "Is this document an invoice requesting payment?"},
        {"name": "receipt", "rubric": "Is this document a receipt for a completed purchase?"},
    ],
    "reasoning": False,
})
label = result["top_label"]  # result["ocr_text"] is the text that was read from the file`,
        notes: [
          "Replaces an OCR step (Textract / pytesseract) plus the LLM call: send the file, not the text.",
          "Supports JPEG, PNG, TIFF, single- and multi-page PDF.",
          "If you also send `text`, the document text is appended after it.",
        ],
      },
      typescript: {
        setup: "plain",
        description: "Classify an image or PDF (scan, screenshot, photo) directly with sd_classify",
        prompts: "label names and rubrics",
        code: `import { readFileSync } from "node:fs";

const document = readFileSync(path).toString("base64");

const result = await scaledownPost("/classify", {
  document,
  document_mime_type: "application/pdf", // or image/jpeg, image/png, image/tiff
  labels: [
    { name: "invoice", rubric: "Is this document an invoice requesting payment?" },
    { name: "receipt", rubric: "Is this document a receipt for a completed purchase?" },
  ],
  reasoning: false,
});
const label: string = result.top_label; // result.ocr_text is the text read from the file`,
        notes: [
          "Replaces an OCR step (Textract / tesseract) plus the LLM call: send the file, not the text.",
          "Supports JPEG, PNG, TIFF, single- and multi-page PDF.",
        ],
      },
    },
    batch: {
      python: {
        setup: "plain",
        description: "Classify many inputs against one label set in a single /classify call (chunks)",
        prompts: "label names and rubrics",
        code: `result = scaledown_post("/classify", {
    "chunks": [{"id": str(i), "text": t} for i, t in enumerate(texts)],  # max 50 per request
    "labels": [
        {"name": "praise",     "rubric": "Is this text expressing satisfaction or positive feedback?"},
        {"name": "bug_report", "rubric": "Is this text reporting a bug or something not working?"},
    ],
})
by_id = {r["id"]: r["top_label"] for r in result["results"]}`,
        notes: [
          "The label profile is billed once per request instead of once per input.",
          "Max 50 chunks per request: split bigger lists. For thousands of items use the /v1/batches variant.",
          "Cannot be combined with `text` or `document`.",
        ],
      },
      typescript: {
        setup: "plain",
        description: "Classify many inputs against one label set in a single /classify call (chunks)",
        prompts: "label names and rubrics",
        code: `const result = await scaledownPost("/classify", {
  chunks: texts.map((t, i) => ({ id: String(i), text: t })), // max 50 per request
  labels: [
    { name: "praise",     rubric: "Is this text expressing satisfaction or positive feedback?" },
    { name: "bug_report", rubric: "Is this text reporting a bug or something not working?" },
  ],
});
const byId = Object.fromEntries(result.results.map((r: any) => [r.id, r.top_label]));`,
        notes: [
          "The label profile is billed once per request instead of once per input.",
          "Max 50 chunks per request: split bigger lists. For thousands of items use the /v1/batches variant.",
        ],
      },
    },
    decisions: {
      python: {
        setup: "plain",
        description:
          "Move a Jev Decisions integration to ScaleDown (/v1/scaledown) WITHOUT reusing the Jev prompts as-is",
        prompts: "choice criteria, noul questions and score level descriptions",
        code: `result = scaledown_post("/v1/scaledown", {
    "model": "classify-1",
    "state": text,  # or {"text": ...} / {"document": b64, "document_mime_type": "..."}
    "questions": {
        # DRAFTS rewritten from the Jev criteria: positive, specific, independent options.
        "category": {
            "type": "choice",
            "criteria": {
                "billing":   "The text is about a charge, invoice, refund or payment problem.",
                "technical": "The text reports a bug or something not working.",
            },
        },
        "is_angry": {"type": "noul", "instructions": "Does the writer express anger or strong frustration?"},
        "severity": {
            "type": "score",
            "criteria": [  # ordered lowest -> highest, 2-10 levels
                "Cosmetic; no impact on functionality",
                "Degraded feature but a workaround exists",
                "Blocking; no workaround",
            ],
        },
    },
})["answers"]
category = result["category"]["choice"]
p_angry = result["is_angry"]["noul"]
severity = result["severity"]["score"]  # probability-weighted expected level, e.g. 1.43`,
        notes: [
          "Same request/response shape as TypeSafe Jev's Decisions API, so the call itself is a base-URL change. The prompts are NOT: Jev criteria/instructions were written for a different model.",
          "Treat every question as a draft: tune with the optimize skill against Jev's own answers as the baseline before shipping.",
          "Only state.text / state.document are read; other state fields are ignored.",
          "choice -> one rubric per option; noul -> a single yes/no question; score -> 2-10 ordered level descriptions (score is an expected value, not a whole level).",
          "Need batching (chunks), multi-label or the reasoning explanation? Use /classify instead.",
        ],
      },
      typescript: {
        setup: "plain",
        description:
          "Move a Jev Decisions integration to ScaleDown (/v1/scaledown) WITHOUT reusing the Jev prompts as-is",
        prompts: "choice criteria, noul questions and score level descriptions",
        code: `const { answers } = await scaledownPost("/v1/scaledown", {
  model: "classify-1",
  state: text, // or { text } / { document: b64, document_mime_type: "..." }
  questions: {
    // DRAFTS rewritten from the Jev criteria: positive, specific, independent options.
    category: {
      type: "choice",
      criteria: {
        billing:   "The text is about a charge, invoice, refund or payment problem.",
        technical: "The text reports a bug or something not working.",
      },
    },
    is_angry: { type: "noul", instructions: "Does the writer express anger or strong frustration?" },
    severity: {
      type: "score",
      criteria: [ // ordered lowest -> highest, 2-10 levels
        "Cosmetic; no impact on functionality",
        "Degraded feature but a workaround exists",
        "Blocking; no workaround",
      ],
    },
  },
});
const category = answers.category.choice;
const pAngry = answers.is_angry.noul;
const severity = answers.severity.score; // probability-weighted expected level`,
        notes: [
          "Same request/response shape as TypeSafe Jev's Decisions API, so the call itself is a base-URL change. The prompts are NOT: Jev criteria/instructions were written for a different model.",
          "Treat every question as a draft: tune with the optimize skill against Jev's own answers as the baseline before shipping.",
          "Only state.text / state.document are read; other state fields are ignored.",
        ],
      },
    },
  },

  // ── extraction ────────────────────────────────────────────────────────────
  extraction: {
    http: {
      python: {
        setup: "chat",
        description: "Replace an LLM entity-extraction call with sd_extract, ~95% cheaper",
        prompts: "entity names and descriptions",
        code: `result = scaledown_chat(
    "extract",
    [{"role": "user", "content": text}],
    entities={
        "Name":  "Find the full name of each person",
        "Email": "Find each email address",
    },
)
# result["entities"] is a list of {"text", "type", "confidence", "start", "end", "context"}
names  = [e["text"] for e in result["entities"] if e["type"] == "Name"]
emails = [e["text"] for e in result["entities"] if e["type"] == "Email"]`,
        notes: [
          "Entity types are defined in natural language; descriptions work best written as instructions.",
          "Each distinct value is returned once, up to 30 per entity type.",
          "Put a global rule (dedup, ranking) in a system message.",
          "Pass threshold=0.5 or top_n=1 as extra keyword arguments to filter by confidence or count.",
        ],
      },
      typescript: {
        setup: "chat",
        description: "Replace an LLM entity-extraction call with sd_extract, ~95% cheaper",
        prompts: "entity names and descriptions",
        code: `const result = await scaledownChat(
  "extract",
  [{ role: "user", content: text }],
  {
    entities: {
      Name:  "Find the full name of each person",
      Email: "Find each email address",
    },
  },
);
// result.entities is a list of { text, type, confidence, start, end, context }
const names: string[]  = result.entities.filter((e: any) => e.type === "Name").map((e: any) => e.text);
const emails: string[] = result.entities.filter((e: any) => e.type === "Email").map((e: any) => e.text);`,
        notes: [
          "Entity types are defined in natural language; descriptions work best written as instructions.",
          "Each distinct value is returned once, up to 30 per entity type.",
          "Put a global rule (dedup, ranking) in a system message.",
        ],
      },
    },
    sdk: {
      python: {
        setup: "sdk",
        description: "Replace OpenAI structured-output / JSON-mode extraction with sd_extract via the OpenAI SDK",
        prompts: "schema property descriptions",
        code: `r = sd.chat.completions.create(
    model="extract",
    messages=[{"role": "user", "content": text}],
    response_format={
        "type": "json_schema",
        "json_schema": {
            "name": "contact",
            "schema": {
                "type": "object",
                "properties": {
                    "name":  {"type": "string", "description": "Find the full name of each person"},
                    "email": {"type": "string", "description": "Find each email address"},
                },
            },
        },
    },
)
result = json.loads(r.choices[0].message.content)  # {"entities": [...], "structured_result": ...}`,
        notes: [
          "Each schema property is an entity type; its description is the extraction hint.",
          "Non-standard options (threshold, top_n, context_chars, document, document_mime_type) go in extra_body={...}.",
          "The result is a JSON string in message.content: parse it, then read result['entities'].",
        ],
      },
      typescript: {
        setup: "sdk",
        description: "Replace OpenAI structured-output / JSON-mode extraction with sd_extract via the OpenAI SDK",
        prompts: "schema property descriptions",
        code: `const r = await sd.chat.completions.create({
  model: "extract",
  messages: [{ role: "user", content: text }],
  response_format: {
    type: "json_schema",
    json_schema: {
      name: "contact",
      schema: {
        type: "object",
        properties: {
          name:  { type: "string", description: "Find the full name of each person" },
          email: { type: "string", description: "Find each email address" },
        },
      },
    },
  },
});
const result = JSON.parse(r.choices[0].message.content!); // { entities, structured_result, ... }`,
        notes: [
          "Each schema property is an entity type; its description is the extraction hint.",
          "Non-standard options (threshold, top_n, document, ...) are extra body fields: spread them into the request object and cast, or use the http variant.",
        ],
      },
    },
    schema: {
      python: {
        setup: "chat",
        description:
          "Replace a nested / list / enum structured-output call with sd_extract (json_schema + classification keys)",
        prompts: "property descriptions and enum / oneOf rubrics",
        code: `result = scaledown_chat(
    "extract",
    [{"role": "user", "content": invoice_text}],
    response_format={
        "type": "json_schema",
        "json_schema": {
            "name": "invoice",
            "schema": {
                "type": "object",
                "properties": {
                    "vendor": {"type": "string", "description": "Find the company that issued the invoice"},
                    "line_items": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "description": {"type": "string", "description": "What was sold"},
                                "amount":      {"type": "string", "description": "Line total with currency"},
                            },
                        },
                    },
                    # constrained choice -> routed to the classifier
                    "status": {
                        "oneOf": [
                            {"const": "paid",    "description": "The invoice says it has been paid"},
                            {"const": "overdue", "description": "The invoice is past its due date"},
                        ]
                    },
                },
            },
        },
    },
)
vendor = [e["text"] for e in result["entities"] if e["type"] == "vendor"]
items = result["structured_result"]["line_items"]   # nested / array output
status = result["structured_result"]["status"]      # classification key`,
        notes: [
          "Scalar property -> span extraction (up to 30 values). Nested object / array of objects -> structured_result.",
          "Booleans and small categories are decisions, not spans: express them as enum or oneOf+const (2-20 labels). Per-label rubrics in oneOf improve accuracy.",
          "$ref / $defs are not supported: inline the schema. Per-property `threshold` / `top_n` override the global ones.",
          "Maps from Pydantic / zod / with_structured_output: convert the model to JSON Schema (inline), keep descriptions.",
        ],
      },
      typescript: {
        setup: "chat",
        description:
          "Replace a nested / list / enum structured-output call with sd_extract (json_schema + classification keys)",
        prompts: "property descriptions and enum / oneOf rubrics",
        code: `const result = await scaledownChat(
  "extract",
  [{ role: "user", content: invoiceText }],
  {
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "invoice",
        schema: {
          type: "object",
          properties: {
            vendor: { type: "string", description: "Find the company that issued the invoice" },
            line_items: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  description: { type: "string", description: "What was sold" },
                  amount:      { type: "string", description: "Line total with currency" },
                },
              },
            },
            // constrained choice -> routed to the classifier
            status: {
              oneOf: [
                { const: "paid",    description: "The invoice says it has been paid" },
                { const: "overdue", description: "The invoice is past its due date" },
              ],
            },
          },
        },
      },
    },
  },
);
const items = result.structured_result.line_items;
const status = result.structured_result.status;`,
        notes: [
          "Scalar property -> span extraction (up to 30 values). Nested object / array of objects -> structured_result.",
          "Booleans and small categories: express as enum or oneOf+const (2-20 labels), with per-label rubrics.",
          "$ref / $defs are not supported: inline the schema (zod: zod-to-json-schema with $refStrategy 'none').",
        ],
      },
    },
    document: {
      python: {
        setup: "chat",
        description: "Extract fields straight from an image or PDF (receipt, invoice, form, ID) with sd_extract",
        prompts: "entity names and descriptions",
        code: `import base64

with open(path, "rb") as f:
    document = base64.b64encode(f.read()).decode()

result = scaledown_chat(
    "extract",
    [{"role": "user", "content": "Receipt"}],
    entities={
        "merchant": "Find the name of the store",
        "total":    "Find the final amount paid, with currency",
        "date":     "Find the purchase date",
    },
    document=document,
    document_mime_type="image/jpeg",  # or application/pdf, image/png, image/tiff
)
# result["ocr_text"] is the text that was read from the file`,
        notes: [
          "Replaces a separate OCR step (Textract / pytesseract / a vision LLM) plus the extraction call.",
          "Supports JPEG, PNG, TIFF, single- and multi-page PDF.",
          "With the OpenAI SDK pass document / document_mime_type through extra_body={...}.",
        ],
      },
      typescript: {
        setup: "chat",
        description: "Extract fields straight from an image or PDF (receipt, invoice, form, ID) with sd_extract",
        prompts: "entity names and descriptions",
        code: `import { readFileSync } from "node:fs";

const document = readFileSync(path).toString("base64");

const result = await scaledownChat(
  "extract",
  [{ role: "user", content: "Receipt" }],
  {
    entities: {
      merchant: "Find the name of the store",
      total:    "Find the final amount paid, with currency",
      date:     "Find the purchase date",
    },
    document,
    document_mime_type: "image/jpeg", // or application/pdf, image/png, image/tiff
  },
);
// result.ocr_text is the text that was read from the file`,
        notes: [
          "Replaces a separate OCR step plus the extraction call.",
          "Supports JPEG, PNG, TIFF, single- and multi-page PDF.",
        ],
      },
    },
  },

  // ── summarization ─────────────────────────────────────────────────────────
  summarization: {
    http: {
      python: {
        setup: "chat",
        description: "Replace an LLM summarization call with sd_summarize, ~90% cheaper",
        prompts: "the system-message instructions",
        code: `result = scaledown_chat(
    "summarize",
    [
        {"role": "system", "content": "Be concise."},  # optional style / focus instructions
        {"role": "user", "content": long_text},
    ],
    max_tokens=1000,
)
summary = result["summary"]
if result.get("finish_reason") == "length":
    ...  # cut off at the 1000-token cap: shorten the input or ask for a tighter summary`,
        notes: [
          "sd_summarize is abstractive (rewrites, not just extracts sentences).",
          "System-message instructions extend the default behaviour (faithful, no commentary).",
          "max_tokens is capped at 1000. finish_reason == 'length' means the summary was cut off: handle it.",
          "Summaries that must exceed 1000 tokens are not a fit.",
        ],
      },
      typescript: {
        setup: "chat",
        description: "Replace an LLM summarization call with sd_summarize, ~90% cheaper",
        prompts: "the system-message instructions",
        code: `const result = await scaledownChat(
  "summarize",
  [
    { role: "system", content: "Be concise." }, // optional style / focus instructions
    { role: "user",   content: longText },
  ],
  { max_tokens: 1000 },
);
const summary: string = result.summary;
if (result.finish_reason === "length") {
  // cut off at the 1000-token cap: shorten the input or ask for a tighter summary
}`,
        notes: [
          "System-message instructions extend the default behaviour (faithful, no commentary).",
          "max_tokens is capped at 1000. finish_reason === 'length' means the summary was cut off: handle it.",
        ],
      },
    },
    sdk: {
      python: {
        setup: "sdk",
        description: "Replace an LLM summarization call with sd_summarize via the OpenAI SDK",
        prompts: "the system-message instructions",
        code: `r = sd.chat.completions.create(
    model="summarize",
    messages=[
        {"role": "system", "content": "Be concise."},
        {"role": "user", "content": long_text},
    ],
    max_tokens=1000,
)
result = json.loads(r.choices[0].message.content)
summary = result["summary"]`,
        notes: [
          "The result is a JSON string in message.content: parse it, then read result['summary'].",
          "max_tokens is capped at 1000; result['finish_reason'] == 'length' means it was cut off.",
        ],
      },
      typescript: {
        setup: "sdk",
        description: "Replace an LLM summarization call with sd_summarize via the OpenAI SDK",
        prompts: "the system-message instructions",
        code: `const r = await sd.chat.completions.create({
  model: "summarize",
  messages: [
    { role: "system", content: "Be concise." },
    { role: "user",   content: longText },
  ],
  max_tokens: 1000,
});
const result = JSON.parse(r.choices[0].message.content!);
const summary: string = result.summary;`,
        notes: [
          "The result is a JSON string in message.content: parse it, then read result.summary.",
          "max_tokens is capped at 1000; result.finish_reason === 'length' means it was cut off.",
        ],
      },
    },
    document: {
      python: {
        setup: "chat",
        description: "Summarize an image or PDF directly with sd_summarize",
        prompts: "the system-message instructions",
        code: `import base64

with open(path, "rb") as f:
    document = base64.b64encode(f.read()).decode()

result = scaledown_chat(
    "summarize",
    [
        {"role": "system", "content": "Be concise."},
        {"role": "user", "content": "Summarize the attached file."},
    ],
    document=document,
    document_mime_type="application/pdf",
    max_tokens=1000,
)
summary = result["summary"]`,
        notes: [
          "Replaces an OCR / PDF-to-text step plus the summarization call.",
          "The file text is appended after the user message text.",
        ],
      },
      typescript: {
        setup: "chat",
        description: "Summarize an image or PDF directly with sd_summarize",
        prompts: "the system-message instructions",
        code: `import { readFileSync } from "node:fs";

const document = readFileSync(path).toString("base64");

const result = await scaledownChat(
  "summarize",
  [
    { role: "system", content: "Be concise." },
    { role: "user",   content: "Summarize the attached file." },
  ],
  { document, document_mime_type: "application/pdf", max_tokens: 1000 },
);
const summary: string = result.summary;`,
        notes: ["Replaces an OCR / PDF-to-text step plus the summarization call."],
      },
    },
  },

  // ── tool routing ──────────────────────────────────────────────────────────
  tool_routing: {
    http: {
      python: {
        setup: "plain",
        description:
          "Replace an LLM call that only picks a tool and fills its arguments with sd_toolcall (guaranteed schema-valid)",
        prompts: "tool names, tool / parameter descriptions and system disambiguation rules",
        code: `resp = scaledown_post("/v1/chat/completions", {
    "model": "toolcall",
    "messages": messages,  # same OpenAI-format conversation you already send
    "tools": tools,        # same OpenAI function-tool list (1-64 tools, unique names)
    # "tool_choice": {"type": "function", "function": {"name": "book_restaurant"}},  # to force one tool
})
call = resp["choices"][0]["message"]["tool_calls"][0]  # exactly one call, never prose
name = call["function"]["name"]                        # always one of your tool names
args = json.loads(call["function"]["arguments"])       # always valid against that tool's schema
result = TOOL_REGISTRY[name](**args)                   # your app executes it`,
        notes: [
          "Exactly one tool call per response; content is always null. Parallel calls are not supported: send one request per action.",
          "Not supported (400): stream=true, response_format, tool_choice='none', empty tools. Max 64 tools, unique names, type 'function' only.",
          "It cannot decline: with tool_choice 'auto' it always picks a tool. If your agent sometimes answers in prose, keep that step on your frontier model.",
          "To continue a conversation, append the assistant tool_calls message and a `tool` message with the result, then call again (multi-turn is supported).",
          "Sampling params (temperature, ...) are accepted but ignored. 502 is transient: the helper retries it.",
          "Pair with the final-answer step on your existing LLM; toolcall only routes.",
        ],
      },
      typescript: {
        setup: "plain",
        description:
          "Replace an LLM call that only picks a tool and fills its arguments with sd_toolcall (guaranteed schema-valid)",
        prompts: "tool names, tool / parameter descriptions and system disambiguation rules",
        code: `const resp = await scaledownPost("/v1/chat/completions", {
  model: "toolcall",
  messages, // same OpenAI-format conversation you already send
  tools,    // same OpenAI function-tool list (1-64 tools, unique names)
  // tool_choice: { type: "function", function: { name: "book_restaurant" } }, // to force one tool
});
const call = resp.choices[0].message.tool_calls[0]; // exactly one call, never prose
const name: string = call.function.name;            // always one of your tool names
const args = JSON.parse(call.function.arguments);   // always valid against that tool's schema
const result = await toolRegistry[name](args);      // your app executes it`,
        notes: [
          TS_DEP_NOTE,
          "Exactly one tool call per response; content is always null. Parallel calls are not supported: send one request per action.",
          "Not supported (400): stream: true, response_format, tool_choice 'none', empty tools. Max 64 tools, unique names.",
          "It cannot decline: if your agent sometimes answers in prose, keep that step on your frontier model.",
        ],
      },
    },
    sdk: {
      python: {
        setup: "sdk",
        description:
          "Swap the model behind an OpenAI tool-calling call for sd_toolcall: change base_url, api key and model only",
        prompts: "tool names, tool / parameter descriptions and system disambiguation rules",
        code: `resp = sd.chat.completions.create(
    model="toolcall",
    messages=messages,
    tools=tools,  # unchanged
)
call = resp.choices[0].message.tool_calls[0]
name = call.function.name
args = json.loads(call.function.arguments)  # always schema-valid
result = TOOL_REGISTRY[name](**args)`,
        notes: [
          "Your messages and tools stay exactly as they are: this is a client + model swap.",
          "Exactly one tool call per response; no streaming; tool_choice 'none' and response_format are rejected.",
          "Also available on OpenRouter as scaledown/toolcall; pin the version with model='toolcall-1'.",
        ],
      },
      typescript: {
        setup: "sdk",
        description:
          "Swap the model behind an OpenAI tool-calling call for sd_toolcall: change baseURL, api key and model only",
        prompts: "tool names, tool / parameter descriptions and system disambiguation rules",
        code: `const resp = await sd.chat.completions.create({
  model: "toolcall",
  messages,
  tools, // unchanged
});
const call = resp.choices[0].message.tool_calls![0];
const name = call.function.name;
const args = JSON.parse(call.function.arguments); // always schema-valid
const result = await toolRegistry[name](args);`,
        notes: [
          "Your messages and tools stay exactly as they are: this is a client + model swap.",
          "Exactly one tool call per response; no streaming; tool_choice 'none' and response_format are rejected.",
        ],
      },
    },
    document: {
      python: {
        setup: "sdk",
        description:
          "Route a request that includes an image or PDF (receipt, screenshot, form) to a tool with sd_toolcall",
        prompts: "tool names, tool / parameter descriptions and system disambiguation rules",
        code: `import base64

with open(path, "rb") as f:
    b64 = base64.b64encode(f.read()).decode()

messages = [{
    "role": "user",
    "content": [
        {"type": "text", "text": "File this as an expense."},
        {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
        # or an https URL: {"type": "image_url", "image_url": {"url": "https://..."}}
        # PDF: {"type": "file", "file": {"filename": "receipt.pdf", "file_data": f"data:application/pdf;base64,{b64}"}}
    ],
}]
resp = sd.chat.completions.create(model="toolcall", messages=messages, tools=tools)
call = resp.choices[0].message.tool_calls[0]
args = json.loads(call.function.arguments)`,
        notes: [
          "toolcall accepts text, image (url or base64) and file inputs in messages, using the OpenAI content-part format.",
          "Verify the exact content-part shape for your file type with one live request before shipping (see the verify step).",
          "Same rules as text-only toolcall: one call per response, no streaming.",
        ],
      },
      typescript: {
        setup: "sdk",
        description:
          "Route a request that includes an image or PDF (receipt, screenshot, form) to a tool with sd_toolcall",
        prompts: "tool names, tool / parameter descriptions and system disambiguation rules",
        code: `import { readFileSync } from "node:fs";

const b64 = readFileSync(path).toString("base64");

const resp = await sd.chat.completions.create({
  model: "toolcall",
  tools,
  messages: [{
    role: "user",
    content: [
      { type: "text", text: "File this as an expense." },
      { type: "image_url", image_url: { url: \`data:image/jpeg;base64,\${b64}\` } },
      // or an https URL: { type: "image_url", image_url: { url: "https://..." } }
      // PDF: { type: "file", file: { filename: "receipt.pdf", file_data: \`data:application/pdf;base64,\${b64}\` } }
    ],
  }],
});
const call = resp.choices[0].message.tool_calls![0];
const args = JSON.parse(call.function.arguments);`,
        notes: [
          "toolcall accepts text, image (url or base64) and file inputs in messages, using the OpenAI content-part format.",
          "Verify the exact content-part shape for your file type with one live request before shipping.",
        ],
      },
    },
  },

  // ── compression ───────────────────────────────────────────────────────────
  compression: {
    http: {
      python: {
        setup: "plain",
        description: "Compress large context (RAG results, documents, history) before the LLM call, 50-70% fewer tokens",
        prompts: "the compression rate and the prompt/context split",
        code: `compressed = scaledown_post("/compress/raw/", {
    "context": context,
    "prompt": user_query,
    "scaledown": {"rate": "auto"},
})["results"]
# compressed_prompt is the compressed *context*; the query is not folded in
small_context = compressed["compressed_prompt"] if compressed["success"] else context

# ...then call your LLM exactly as before, using small_context instead of context
# prompt = small_context + "\\n\\n" + user_query`,
        notes: [
          "The 'context' variable should hold the large background text (retrieved docs, history). The 'prompt' is the user's query.",
          "The result is nested under 'results'. Check results['success'] and fall back to the original context if it is false.",
          "results['compressed_prompt'] is the compressed context only: keep sending the user's query alongside it.",
          "rate='auto' lets ScaleDown pick; a number 0-1 is the fraction of tokens to remove.",
        ],
      },
      typescript: {
        setup: "plain",
        description: "Compress large context (RAG results, documents, history) before the LLM call, 50-70% fewer tokens",
        prompts: "the compression rate and the prompt/context split",
        code: `const { results: compressed } = await scaledownPost("/compress/raw/", {
  context,
  prompt: userQuery,
  scaledown: { rate: "auto" },
});
// compressed_prompt is the compressed *context*; the query is not folded in
const smallContext = compressed.success ? compressed.compressed_prompt : context;

// ...then call your LLM exactly as before, using smallContext instead of context
// prompt = smallContext + "\\n\\n" + userQuery`,
        notes: [
          "The result is nested under 'results'. Check results.success and fall back to the original context if it is false.",
          "results.compressed_prompt is the compressed context only: keep sending the user's query alongside it.",
          "rate: 'auto' or a number between 0 and 1 (fraction of tokens to remove).",
        ],
      },
    },
  },
};

// Batch (/v1/batches): shared across extract / summarize / classify. Written
// once per language, attached to each of the three types.
const PY_BATCH_AFTER = (model: string, body: string, parse: string): AfterSpec => ({
  setup: "plain",
  description: `Run many ${model} requests asynchronously through the Batch API (/v1/batches)`,
  prompts: "the per-item body fields (labels / entities / instructions)",
  code: `import json

lines = "\\n".join(
    json.dumps({
        "custom_id": item_id,            # you assign it; returned verbatim in the output
        "method": "POST",
        "url": "/v1/chat/completions",
        "body": {"model": "${model}", ${body}},
    })
    for item_id, text in items            # max 50 per batch: split larger lists
)
r = requests.post(
    SCALEDOWN_URL + "/v1/batches",
    data=lines,
    headers={"x-api-key": os.environ["SCALEDOWN_API_KEY"], "content-type": "application/jsonl"},
    timeout=60,
)
r.raise_for_status()
batch_id = r.json()["id"]

headers = {"x-api-key": os.environ["SCALEDOWN_API_KEY"]}
while True:  # status: validating -> in_progress -> completed | failed
    status = requests.get(f"{SCALEDOWN_URL}/v1/batches/{batch_id}", headers=headers, timeout=30).json()
    if status["status"] in ("completed", "failed"):
        break
    time.sleep(5)

out = requests.get(f"{SCALEDOWN_URL}/v1/batches/{batch_id}/output", headers=headers, timeout=60).text
results = {}
for line in out.strip().splitlines():
    row = json.loads(line)
    if row["error"] or row["response"]["status_code"] != 200:
        continue  # handle per-item failures: retry them in a new batch
    content = json.loads(row["response"]["body"]["choices"][0]["message"]["content"])
    results[row["custom_id"]] = ${parse}`,
  notes: [
    "Use the Batch API for backlogs where latency does not matter; use the realtime call for user-facing requests.",
    "Max 50 requests per batch; model must be extract, summarize or classify (toolcall is not batchable).",
    "Each body has the same fields as the realtime call, plus model as the discriminator. Output lines match inputs by custom_id, in any order.",
    "Check each line's error / status_code: a batch can complete with failed items.",
  ],
});

const TS_BATCH_AFTER = (model: string, body: string, parse: string): AfterSpec => ({
  setup: "plain",
  description: `Run many ${model} requests asynchronously through the Batch API (/v1/batches)`,
  prompts: "the per-item body fields (labels / entities / instructions)",
  code: `const lines = items // [{ id, text }], max 50 per batch: split larger lists
  .map(({ id, text }) =>
    JSON.stringify({
      custom_id: id, // you assign it; returned verbatim in the output
      method: "POST",
      url: "/v1/chat/completions",
      body: { model: "${model}", ${body} },
    }),
  )
  .join("\\n");

const headers = { "x-api-key": process.env.SCALEDOWN_API_KEY! };
const created = await fetch(\`\${SCALEDOWN_URL}/v1/batches\`, {
  method: "POST",
  headers: { ...headers, "content-type": "application/jsonl" },
  body: lines,
});
if (!created.ok) throw new Error(await created.text());
const batchId: string = (await created.json()).id;

let status: any;
do { // validating -> in_progress -> completed | failed
  await new Promise((r) => setTimeout(r, 5000));
  status = await (await fetch(\`\${SCALEDOWN_URL}/v1/batches/\${batchId}\`, { headers })).json();
} while (!["completed", "failed"].includes(status.status));

const out = await (await fetch(\`\${SCALEDOWN_URL}/v1/batches/\${batchId}/output\`, { headers })).text();
const results: Record<string, unknown> = {};
for (const line of out.trim().split("\\n")) {
  const row = JSON.parse(line);
  if (row.error || row.response?.status_code !== 200) continue; // retry failed items in a new batch
  const content = JSON.parse(row.response.body.choices[0].message.content);
  results[row.custom_id] = ${parse};
}`,
  notes: [
    TS_DEP_NOTE,
    "Max 50 requests per batch; model must be extract, summarize or classify (toolcall is not batchable).",
    "Output lines match inputs by custom_id, in any order. Check each line's error / status_code.",
  ],
});

// The /classify `chunks` variant above is classification.batch; the asynchronous
// /v1/batches flavour is registered for extraction / summarization below.
const ASYNC_BATCH: AfterTable = {
  extraction: {
    batch: {
      python: PY_BATCH_AFTER(
        "extract",
        `"text": text, "entities": {"company": "Find the company name", "revenue": "Find the revenue figure with currency and period"}`,
        `content["entities"]`
      ),
      typescript: TS_BATCH_AFTER(
        "extract",
        `text, entities: { company: "Find the company name", revenue: "Find the revenue figure with currency and period" }`,
        `content.entities`
      ),
    },
  },
  summarization: {
    batch: {
      python: PY_BATCH_AFTER("summarize", `"text": text, "instructions": "Use bullet points."`, `content["summary"]`),
      typescript: TS_BATCH_AFTER("summarize", `text, instructions: "Use bullet points."`, `content.summary`),
    },
  },
};
for (const [type, variants] of Object.entries(ASYNC_BATCH) as [OpportunityType, NonNullable<AfterTable[OpportunityType]>][]) {
  AFTER[type] = { ...AFTER[type], ...variants };
}

// ═════════════════════════════════════════════════════════════════════════════
// Before snippets: the provider call being replaced.
// ═════════════════════════════════════════════════════════════════════════════

type BeforeTable = Partial<
  Record<OpportunityType, Partial<Record<Language, Record<string, string>>>>
>;

const BEFORE: BeforeTable = {
  classification: {
    python: {
      openai: `response = client.chat.completions.create(
    model="gpt-4o",
    messages=[
        {"role": "system", "content": "Classify the following text as one of: billing, technical, general. Reply with just the label."},
        {"role": "user", "content": text},
    ],
)
label = response.choices[0].message.content.strip()`,
      anthropic: `message = client.messages.create(
    model="claude-sonnet-4-5",
    max_tokens=10,
    system="Classify the following text as one of: billing, technical, general. Reply with just the label.",
    messages=[{"role": "user", "content": text}],
)
label = message.content[0].text.strip()`,
      langchain: `chain = ChatPromptTemplate.from_messages([
    ("system", "Classify the text as one of: billing, technical, general. Reply with just the label."),
    ("human", "{text}"),
]) | ChatOpenAI(model="gpt-4o") | StrOutputParser()
label = chain.invoke({"text": text}).strip()`,
      llamaindex: `from llama_index.llms.openai import OpenAI
llm = OpenAI(model="gpt-4o")
label = str(llm.complete(f"Classify as billing, technical or general. Reply with just the label.\\n\\n{text}")).strip()`,
      google_genai: `response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents=f"Classify as billing, technical or general. Reply with just the label.\\n\\n{text}",
)
label = response.text.strip()`,
      cohere: `response = co.chat(
    model="command-r-plus",
    messages=[{"role": "user", "content": f"Classify as billing, technical or general. Reply with just the label.\\n\\n{text}"}],
)
label = response.message.content[0].text.strip()`,
    },
    typescript: {
      openai: `const response = await openai.chat.completions.create({
  model: "gpt-4o",
  messages: [
    { role: "system", content: "Classify as: billing, technical, or general. Reply with just the label." },
    { role: "user",   content: text },
  ],
});
const label = response.choices[0].message.content?.trim();`,
      anthropic: `const message = await client.messages.create({
  model: "claude-sonnet-4-5",
  max_tokens: 10,
  system: "Classify as: billing, technical, or general. Reply with just the label.",
  messages: [{ role: "user", content: text }],
});
const label = message.content[0].type === "text" ? message.content[0].text.trim() : "";`,
      langchain: `const chain = ChatPromptTemplate.fromMessages([
  ["system", "Classify as: billing, technical, or general. Reply with just the label."],
  ["human", "{text}"],
]).pipe(new ChatOpenAI({ model: "gpt-4o" })).pipe(new StringOutputParser());
const label = (await chain.invoke({ text })).trim();`,
      vercel_ai: `const { text: label } = await generateText({
  model: openai("gpt-4o"),
  system: "Classify as: billing, technical, or general. Reply with just the label.",
  prompt: text,
});`,
    },
  },
  extraction: {
    python: {
      openai: `response = client.chat.completions.create(
    model="gpt-4o",
    messages=[
        {"role": "system", "content": 'Extract all person names and email addresses from the text. Return as JSON: {"names": [...], "emails": [...]}'},
        {"role": "user", "content": text},
    ],
    response_format={"type": "json_object"},
)
data = json.loads(response.choices[0].message.content)`,
      anthropic: `message = client.messages.create(
    model="claude-sonnet-4-5",
    max_tokens=1024,
    system='Extract all person names and email addresses. Return only JSON: {"names": [...], "emails": [...]}',
    messages=[{"role": "user", "content": text}],
)
data = json.loads(message.content[0].text)`,
      langchain: `class Contacts(BaseModel):
    names: list[str]
    emails: list[str]

data = ChatOpenAI(model="gpt-4o").with_structured_output(Contacts).invoke(text)`,
      llamaindex: `from llama_index.program.openai import OpenAIPydanticProgram
program = OpenAIPydanticProgram.from_defaults(output_cls=Contacts, prompt_template_str="Extract contacts from: {text}")
data = program(text=text)`,
      google_genai: `response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents=f"Extract names and emails as JSON.\\n\\n{text}",
    config={"response_mime_type": "application/json"},
)
data = json.loads(response.text)`,
    },
    typescript: {
      openai: `const response = await openai.chat.completions.create({
  model: "gpt-4o",
  messages: [
    { role: "system", content: 'Extract all person names and email addresses. Return JSON: {"names": [...], "emails": [...]}' },
    { role: "user",   content: text },
  ],
  response_format: { type: "json_object" },
});
const data = JSON.parse(response.choices[0].message.content!);`,
      anthropic: `const message = await client.messages.create({
  model: "claude-sonnet-4-5",
  max_tokens: 1024,
  system: 'Extract all person names and email addresses. Return only JSON: {"names": [...], "emails": [...]}',
  messages: [{ role: "user", content: text }],
});
const data = JSON.parse(message.content[0].type === "text" ? message.content[0].text : "{}");`,
      langchain: `const Contacts = z.object({ names: z.array(z.string()), emails: z.array(z.string()) });
const data = await new ChatOpenAI({ model: "gpt-4o" }).withStructuredOutput(Contacts).invoke(text);`,
      vercel_ai: `const { object: data } = await generateObject({
  model: openai("gpt-4o"),
  schema: z.object({ names: z.array(z.string()), emails: z.array(z.string()) }),
  prompt: text,
});`,
    },
  },
  summarization: {
    python: {
      openai: `response = client.chat.completions.create(
    model="gpt-4o",
    messages=[
        {"role": "system", "content": "Summarize the following document concisely."},
        {"role": "user", "content": long_text},
    ],
)
summary = response.choices[0].message.content`,
      anthropic: `message = client.messages.create(
    model="claude-sonnet-4-5",
    max_tokens=1024,
    system="Summarize the following document concisely.",
    messages=[{"role": "user", "content": long_text}],
)
summary = message.content[0].text`,
      langchain: `summary = (ChatPromptTemplate.from_messages([
    ("system", "Summarize the following document concisely."), ("human", "{doc}"),
]) | ChatOpenAI(model="gpt-4o") | StrOutputParser()).invoke({"doc": long_text})`,
      llamaindex: `from llama_index.core import SummaryIndex
summary = str(SummaryIndex.from_documents(docs).as_query_engine(response_mode="tree_summarize").query("Summarize concisely."))`,
      google_genai: `response = client.models.generate_content(model="gemini-2.5-flash", contents=f"Summarize concisely:\\n\\n{long_text}")
summary = response.text`,
    },
    typescript: {
      openai: `const response = await openai.chat.completions.create({
  model: "gpt-4o",
  messages: [
    { role: "system", content: "Summarize the following document concisely." },
    { role: "user",   content: longText },
  ],
});
const summary = response.choices[0].message.content;`,
      anthropic: `const message = await client.messages.create({
  model: "claude-sonnet-4-5",
  max_tokens: 1024,
  system: "Summarize the following document concisely.",
  messages: [{ role: "user", content: longText }],
});
const summary = message.content[0].type === "text" ? message.content[0].text : "";`,
      langchain: `const summary = await ChatPromptTemplate.fromMessages([
  ["system", "Summarize the following document concisely."], ["human", "{doc}"],
]).pipe(new ChatOpenAI({ model: "gpt-4o" })).pipe(new StringOutputParser()).invoke({ doc: longText });`,
      vercel_ai: `const { text: summary } = await generateText({
  model: openai("gpt-4o"),
  system: "Summarize the following document concisely.",
  prompt: longText,
});`,
    },
  },
  tool_routing: {
    python: {
      openai: `response = client.chat.completions.create(
    model="gpt-4o",
    messages=messages,
    tools=tools,
    tool_choice="auto",
)
call = response.choices[0].message.tool_calls[0]
args = json.loads(call.function.arguments)`,
      anthropic: `message = client.messages.create(
    model="claude-sonnet-4-5",
    max_tokens=1024,
    messages=messages,
    tools=anthropic_tools,  # {"name", "description", "input_schema"}
)
call = next(b for b in message.content if b.type == "tool_use")
args = call.input`,
      langchain: `llm = ChatOpenAI(model="gpt-4o").bind_tools(tools)
ai_msg = llm.invoke(messages)
call = ai_msg.tool_calls[0]  # {"name", "args", "id"}`,
      llamaindex: `from llama_index.llms.openai import OpenAI
llm = OpenAI(model="gpt-4o")
resp = llm.predict_and_call(tools, user_msg=text)`,
      google_genai: `response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents=text,
    config={"tools": [tool_fn_a, tool_fn_b]},
)
call = response.function_calls[0]`,
    },
    typescript: {
      openai: `const response = await openai.chat.completions.create({
  model: "gpt-4o",
  messages,
  tools,
  tool_choice: "auto",
});
const call = response.choices[0].message.tool_calls![0];
const args = JSON.parse(call.function.arguments);`,
      anthropic: `const message = await client.messages.create({
  model: "claude-sonnet-4-5",
  max_tokens: 1024,
  messages,
  tools: anthropicTools, // { name, description, input_schema }
});
const call = message.content.find((b) => b.type === "tool_use");`,
      langchain: `const llm = new ChatOpenAI({ model: "gpt-4o" }).bindTools(tools);
const aiMsg = await llm.invoke(messages);
const call = aiMsg.tool_calls![0]; // { name, args, id }`,
      vercel_ai: `const { toolCalls } = await generateText({
  model: openai("gpt-4o"),
  tools, // { name: tool({ description, parameters, execute? }) }
  toolChoice: "auto",
  prompt: text,
});
const call = toolCalls[0];`,
    },
  },
  compression: {
    python: {
      openai: `response = client.chat.completions.create(
    model="gpt-4o",
    messages=[
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": context + "\\n\\n" + user_query},
    ],
)`,
      anthropic: `message = client.messages.create(
    model="claude-sonnet-4-5",
    max_tokens=1024,
    messages=[{"role": "user", "content": context + "\\n\\n" + user_query}],
)`,
      langchain: `answer = (prompt | ChatOpenAI(model="gpt-4o") | StrOutputParser()).invoke(
    {"context": context, "question": user_query}
)`,
      llamaindex: `response = index.as_query_engine(similarity_top_k=8).query(user_query)  # retrieved nodes are stuffed into the prompt`,
      google_genai: `response = client.models.generate_content(
    model="gemini-2.5-flash",
    contents=context + "\\n\\n" + user_query,
)`,
    },
    typescript: {
      openai: `const response = await openai.chat.completions.create({
  model: "gpt-4o",
  messages: [
    { role: "system", content: systemPrompt },
    { role: "user",   content: context + "\\n\\n" + userQuery },
  ],
});`,
      anthropic: `const message = await client.messages.create({
  model: "claude-sonnet-4-5",
  max_tokens: 1024,
  messages: [{ role: "user", content: context + "\\n\\n" + userQuery }],
});`,
      langchain: `const answer = await prompt.pipe(new ChatOpenAI({ model: "gpt-4o" })).pipe(new StringOutputParser())
  .invoke({ context, question: userQuery });`,
      vercel_ai: `const { text } = await generateText({
  model: openai("gpt-4o"),
  system: systemPrompt,
  prompt: context + "\\n\\n" + userQuery,
});`,
    },
  },
};

const JEV_BEFORE: Record<Language, string> = {
  python: `# TypeSafe Jev Decisions API (via OpenRouter)
r = requests.post(
    "https://openrouter.ai/api/alpha/decisions",
    headers={"Authorization": f"Bearer {OPENROUTER_API_KEY}"},
    json={
        "model": "...",
        "state": text,
        "questions": {
            "category": {"type": "choice", "criteria": {"billing": "...", "technical": "..."}},
            "is_angry": {"type": "noul", "instructions": "..."},
            "severity": {"type": "score", "criteria": ["...", "...", "..."]},
        },
    },
)
answers = r.json()["answers"]`,
  typescript: `// TypeSafe Jev Decisions API (via OpenRouter)
const r = await fetch("https://openrouter.ai/api/alpha/decisions", {
  method: "POST",
  headers: { Authorization: \`Bearer \${process.env.OPENROUTER_API_KEY}\`, "Content-Type": "application/json" },
  body: JSON.stringify({
    model: "...",
    state: text,
    questions: {
      category: { type: "choice", criteria: { billing: "...", technical: "..." } },
      is_angry: { type: "noul", instructions: "..." },
      severity: { type: "score", criteria: ["...", "...", "..."] },
    },
  }),
});
const { answers } = await r.json();`,
};

// ═════════════════════════════════════════════════════════════════════════════
// Template assembly
// ═════════════════════════════════════════════════════════════════════════════

const TUNING_NOTE_PREFIX =
  "UNTUNED DRAFT: prompts written for another model do not transfer. Run the optimize skill against your own samples and ship the tuned winner";

function draftBanner(language: Language): string {
  const c = language === "python" ? "#" : "//";
  return `${c} TODO(scaledown): UNTUNED DRAFT. Run optimize and replace the prompts below with the tuned winner before shipping.`;
}

function build(): IntegrationTemplate[] {
  const out: IntegrationTemplate[] = [];
  for (const [type, variants] of Object.entries(AFTER) as [
    OpportunityType,
    NonNullable<AfterTable[OpportunityType]>,
  ][]) {
    for (const [variant, langs] of Object.entries(variants) as [
      TemplateVariant,
      Partial<Record<Language, AfterSpec>>,
    ][]) {
      for (const [language, spec] of Object.entries(langs) as [Language, AfterSpec][]) {
        const setup = SETUPS[language][spec.setup];
        // Jev migrations: the "before" is the Jev call, whatever the provider.
        const providers: Record<string, string> =
          variant === "decisions"
            ? { jev: JEV_BEFORE[language] }
            : (BEFORE[type]?.[language] ?? {});
        for (const [provider, before] of Object.entries(providers)) {
          out.push({
            opportunity_type: type,
            provider,
            language,
            variant,
            description: spec.description,
            dependency: setup.dependency,
            env_var: "SCALEDOWN_API_KEY",
            setup_snippet: setup.setup,
            before_snippet: before,
            after_snippet: `${draftBanner(language)}\n${spec.code}`,
            notes: [...(setup.note ? [setup.note] : []), ...spec.notes],
            tuning_required: true,
            tuning_note: `${TUNING_NOTE_PREFIX} (${spec.prompts}).`,
          });
        }
      }
    }
  }
  return out;
}

const TEMPLATES: IntegrationTemplate[] = build();

/** Returns all templates, optionally filtered */
export function getTemplates(filters?: {
  opportunity_type?: OpportunityType;
  provider?: string;
  language?: Language;
  variant?: TemplateVariant;
}): IntegrationTemplate[] {
  let results = TEMPLATES;
  if (filters?.opportunity_type)
    results = results.filter((t) => t.opportunity_type === filters.opportunity_type);
  if (filters?.provider) {
    const provider = filters.provider.toLowerCase();
    results = results.filter((t) => t.provider === provider);
  }
  if (filters?.language) results = results.filter((t) => t.language === filters.language);
  if (filters?.variant) results = results.filter((t) => t.variant === filters.variant);
  return results;
}

export interface TemplateMatch {
  template: IntegrationTemplate;
  /** true only when task, provider, language and variant all match */
  exact_match: boolean;
}

/** Variant used when none is requested: sdk only for the OpenAI SDK + chat models */
function defaultVariant(type: OpportunityType): TemplateVariant {
  return type === "classification" || type === "compression" || type === "extraction" || type === "summarization" || type === "tool_routing"
    ? "http"
    : "http";
}

/** All variants that exist for a task, so callers can offer them */
export function listVariants(type: OpportunityType): TemplateVariant[] {
  return [...new Set(TEMPLATES.filter((t) => t.opportunity_type === type).map((t) => t.variant))];
}

/**
 * Returns the best template for a task. Falls back to another provider in the
 * same language/variant, then to the other language, then to the default variant.
 */
export function getBestTemplate(
  opportunity_type: OpportunityType,
  provider: string,
  language: Language,
  variant?: TemplateVariant
): TemplateMatch | undefined {
  const wanted = provider.toLowerCase();
  const v = variant ?? defaultVariant(opportunity_type);
  const ofType = TEMPLATES.filter((t) => t.opportunity_type === opportunity_type);

  const exact = ofType.find(
    (t) => t.provider === wanted && t.language === language && t.variant === v
  );
  if (exact) return { template: exact, exact_match: true };

  const fallback =
    ofType.find((t) => t.language === language && t.variant === v) ??
    ofType.find((t) => t.variant === v) ??
    // requested variant doesn't exist for this task: fall back to the default one
    (variant
      ? ofType.find((t) => t.language === language && t.variant === defaultVariant(opportunity_type))
      : undefined) ??
    ofType.find((t) => t.language === language) ??
    ofType[0];
  return fallback ? { template: fallback, exact_match: false } : undefined;
}
