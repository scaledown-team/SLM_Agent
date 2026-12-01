/** File extensions scanned for each language. Single source of truth. */
export const PYTHON_EXTENSIONS = [".py"];
export const TS_JS_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

export interface ProviderPattern {
  provider: string;
  language: "python" | "typescript" | "javascript" | "any";
  /**
   * grep -E patterns for the provider's import/require lines. A file counts as
   * using this provider if any of these match.
   */
  import_patterns: string[];
  /**
   * grep -E patterns that locate the call lines. Some are generic names (e.g.
   * `messages.create`, `generateText`) that other libraries also use, so a
   * match only counts when the same file also matches an import pattern.
   */
  call_patterns: string[];
  /**
   * Call patterns distinctive enough to flag a file on their own, without an
   * import — e.g. a client object injected from another module.
   */
  strong_call_patterns: string[];
  /** human-readable description of what these patterns detect */
  description: string;
  /** file extensions to search */
  extensions: string[];
}

// Matches `from "pkg"`, `from 'pkg/sub'`, `require("pkg")`, `import("pkg")`
const jsImport = (pkg: string) => [
  `from ['"]${pkg}(/[^'"]*)?['"]`,
  `(require|import)\\(['"]${pkg}(/[^'"]*)?['"]\\)`,
];

export const AI_PROVIDER_PATTERNS: ProviderPattern[] = [
  // ── Python: OpenAI v1 ────────────────────────────────────────────────────
  {
    provider: "openai",
    language: "python",
    import_patterns: ["^[[:space:]]*from openai(\\.[a-z_.]+)? import", "^[[:space:]]*import openai"],
    call_patterns: [
      "chat\\.completions\\.create",
      "completions\\.create",
      "responses\\.create",
    ],
    strong_call_patterns: ["chat\\.completions\\.create", "responses\\.create"],
    description: "OpenAI Python SDK v1 (openai>=1.0), Chat Completions and Responses APIs",
    extensions: PYTHON_EXTENSIONS,
  },
  // ── Python: OpenAI v0 (legacy) ───────────────────────────────────────────
  {
    provider: "openai_legacy",
    language: "python",
    import_patterns: ["^[[:space:]]*import openai"],
    call_patterns: [
      "openai\\.ChatCompletion\\.create",
      "openai\\.Completion\\.create",
      "openai\\.Embedding\\.create",
    ],
    strong_call_patterns: [
      "openai\\.ChatCompletion\\.create",
      "openai\\.Completion\\.create",
    ],
    description: "OpenAI Python SDK v0 (openai<1.0, legacy)",
    extensions: PYTHON_EXTENSIONS,
  },
  // ── Python: Anthropic ────────────────────────────────────────────────────
  {
    provider: "anthropic",
    language: "python",
    import_patterns: ["^[[:space:]]*from anthropic(\\.[a-z_.]+)? import", "^[[:space:]]*import anthropic"],
    call_patterns: [
      "messages\\.create",
      "messages\\.stream",
      "anthropic\\.(Async)?Anthropic\\(",
    ],
    strong_call_patterns: [],
    description: "Anthropic Python SDK",
    extensions: PYTHON_EXTENSIONS,
  },
  // ── Python: LangChain ────────────────────────────────────────────────────
  {
    provider: "langchain",
    language: "python",
    import_patterns: ["^[[:space:]]*from langchain", "^[[:space:]]*import langchain"],
    call_patterns: [
      "ChatOpenAI",
      "ChatAnthropic",
      "LLMChain",
      "RetrievalQA",
      "VectorstoreIndexCreator",
      "load_qa_chain",
      "ConversationalRetrievalChain",
      "\\.invoke\\(",
    ],
    strong_call_patterns: [],
    description: "LangChain (Python), including langchain_openai / langchain_core packages",
    extensions: PYTHON_EXTENSIONS,
  },
  // ── Python: LlamaIndex ───────────────────────────────────────────────────
  {
    provider: "llamaindex",
    language: "python",
    import_patterns: ["^[[:space:]]*from llama_index", "^[[:space:]]*import llama_index"],
    call_patterns: [
      "VectorStoreIndex",
      "ServiceContext",
      "QueryEngine",
      "as_query_engine",
      "llama_index\\.llms",
      "\\.query\\(",
    ],
    strong_call_patterns: [],
    description: "LlamaIndex (Python)",
    extensions: PYTHON_EXTENSIONS,
  },
  // ── Python: Cohere ───────────────────────────────────────────────────────
  {
    provider: "cohere",
    language: "python",
    import_patterns: ["^[[:space:]]*import cohere", "^[[:space:]]*from cohere import"],
    call_patterns: [
      "co\\.chat",
      "co\\.generate",
      "co\\.classify",
      "co\\.summarize",
      "cohere\\.(Client|ClientV2)",
    ],
    strong_call_patterns: [],
    description: "Cohere Python SDK",
    extensions: PYTHON_EXTENSIONS,
  },
  // ── Python: Google Gen AI (current) + Generative AI (legacy) ─────────────
  {
    provider: "google_genai",
    language: "python",
    import_patterns: [
      "^[[:space:]]*from google import genai",
      "^[[:space:]]*import google\\.genai",
      "^[[:space:]]*from google\\.genai",
      "^[[:space:]]*import google\\.generativeai",
      "^[[:space:]]*from google\\.generativeai",
      "^[[:space:]]*from google import generativeai",
    ],
    call_patterns: [
      "genai\\.Client\\(",
      "models\\.generate_content",
      "generate_content_stream",
      "chats\\.create",
      "genai\\.GenerativeModel",
      "\\.generate_content",
      "genai\\.configure",
    ],
    strong_call_patterns: ["models\\.generate_content"],
    description:
      "Google Gen AI Python SDK (google-genai: `from google import genai`) and the legacy Generative AI SDK (google-generativeai)",
    extensions: PYTHON_EXTENSIONS,
  },
  // ── TypeScript/JS: OpenAI ────────────────────────────────────────────────
  {
    provider: "openai",
    language: "typescript",
    import_patterns: jsImport("openai"),
    call_patterns: [
      "chat\\.completions\\.create",
      "completions\\.create",
      "responses\\.create",
    ],
    strong_call_patterns: ["chat\\.completions\\.create", "responses\\.create"],
    description: "OpenAI Node.js SDK, Chat Completions and Responses APIs",
    extensions: TS_JS_EXTENSIONS,
  },
  // ── TypeScript/JS: Anthropic ─────────────────────────────────────────────
  {
    provider: "anthropic",
    language: "typescript",
    import_patterns: jsImport("@anthropic-ai/sdk"),
    call_patterns: ["messages\\.create", "messages\\.stream"],
    strong_call_patterns: [],
    description: "Anthropic Node.js SDK",
    extensions: TS_JS_EXTENSIONS,
  },
  // ── TypeScript/JS: LangChain ─────────────────────────────────────────────
  {
    provider: "langchain",
    language: "typescript",
    import_patterns: [...jsImport("@langchain/[^'\"]+"), ...jsImport("langchain")],
    call_patterns: [
      "ChatOpenAI",
      "ChatAnthropic",
      "LLMChain",
      "RetrievalQAChain",
      "\\.invoke\\(",
    ],
    strong_call_patterns: [],
    description: "LangChain.js",
    extensions: TS_JS_EXTENSIONS,
  },
  // ── TypeScript/JS: Vercel AI SDK ─────────────────────────────────────────
  {
    provider: "vercel_ai",
    language: "typescript",
    import_patterns: [...jsImport("ai"), ...jsImport("@ai-sdk/[^'\"]+")],
    call_patterns: [
      "generateText",
      "streamText",
      "generateObject",
      "streamObject",
    ],
    strong_call_patterns: [],
    description: "Vercel AI SDK",
    extensions: TS_JS_EXTENSIONS,
  },
];

/** Returns all patterns as a flat list, optionally filtered by language */
export function getDetectionPatterns(
  language?: "python" | "typescript" | "javascript"
): ProviderPattern[] {
  if (!language) return AI_PROVIDER_PATTERNS;
  const lang = language === "javascript" ? "typescript" : language;
  return AI_PROVIDER_PATTERNS.filter(
    (p) => p.language === lang || p.language === "any"
  );
}

/** Returns the unique file extensions to scan for a given language */
export function getExtensionsForLanguage(
  language: "python" | "typescript" | "javascript" | "all"
): string[] {
  if (language === "python") return PYTHON_EXTENSIONS;
  if (language === "typescript" || language === "javascript")
    return TS_JS_EXTENSIONS;
  return [...PYTHON_EXTENSIONS, ...TS_JS_EXTENSIONS];
}

// ── Task-shape signals ───────────────────────────────────────────────────────
// Provider patterns find *where* an LLM is called. These find *what the call
// is doing* so the right ScaleDown model (and template variant) is chosen.

export interface FeaturePattern {
  id: string;
  /** opportunity type this signal points to, or a delivery mode */
  suggests: string;
  template_variant?: string;
  description: string;
  /** grep -E patterns; a hit near an LLM call site is a signal, not proof */
  patterns: string[];
  /** read the surrounding code before concluding */
  caveat: string;
}

export const FEATURE_PATTERNS: FeaturePattern[] = [
  {
    id: "tool_calling",
    suggests: "tool_routing",
    description: "LLM picks a function/tool and fills its arguments",
    patterns: [
      "tools[[:space:]]*=",
      "tools:[[:space:]]",
      "tool_choice",
      "tool_calls",
      "bind_tools|bindTools",
      "create_react_agent|createReactAgent|AgentExecutor|create_tool_calling_agent",
      "function_call(ing)?s?\\b",
      "toolCalls|toolChoice",
      "tool_use",
    ],
    caveat:
      "Only a fit if the call's job is routing + argument filling. Needs parallel calls, streaming, or the same call also writes the final prose answer? Not a fit (see not_a_fit).",
  },
  {
    id: "structured_output",
    suggests: "extraction",
    description: "LLM returns JSON / typed objects parsed from text",
    patterns: [
      "response_format",
      "json_object|json_schema",
      "with_structured_output|withStructuredOutput",
      "generateObject|streamObject",
      "PydanticOutputParser|JsonOutputParser|StructuredOutputParser",
      "instructor\\.|from instructor",
      "json\\.loads\\(.*(content|text)",
    ],
    caveat:
      "Fits extraction when values are found in the input. If the model must compute or infer values, or the enum/label fields are the real task, consider classification or keep the LLM.",
  },
  {
    id: "jev_decisions",
    suggests: "classification",
    template_variant: "decisions",
    description: "TypeSafe Jev / OpenRouter Decisions API (choice, noul, score)",
    patterns: [
      "api/alpha/decisions",
      "\\bjev\\b|typesafe",
      "[\"']type[\"']:[[:space:]]*[\"'](choice|noul|score)[\"']",
    ],
    caveat:
      "Endpoint can be swapped, but the criteria/instructions were written for another model: rewrite as rubrics and tune before shipping.",
  },
  {
    id: "bulk_processing",
    suggests: "batch",
    template_variant: "batch",
    description: "Many LLM calls over a backlog (latency-insensitive)",
    patterns: [
      "asyncio\\.gather|Promise\\.all|ThreadPoolExecutor|ProcessPoolExecutor|p-limit|pLimit",
      "batches\\.create|batch\\.create|create_batch|/v1/batches",
      "for .* in .*(docs|documents|tickets|rows|records|items)",
    ],
    caveat:
      "Use /v1/batches (max 50 per batch; extract/summarize/classify) only when users are not waiting on the result.",
  },
  {
    id: "vision_or_ocr",
    suggests: "document_input",
    template_variant: "document",
    description: "Image / PDF input via a vision LLM or an OCR step feeding an LLM",
    patterns: [
      "image_url|input_image|inline_data|base64",
      "textract|pytesseract|tesseract|easyocr|pdfplumber|PyPDF2|pypdf|fitz\\.open",
      "document_mime_type|application/pdf|image/(jpeg|png|tiff)",
    ],
    caveat:
      "extract / classify / summarize / toolcall can take the file directly (JPEG, PNG, TIFF, PDF), replacing OCR + LLM.",
  },
  {
    id: "classification_shape",
    suggests: "classification",
    description: "Prompt asks the model to pick from a fixed label set",
    patterns: [
      "classif(y|ication)|categori[sz]e|sentiment|intent|moderat|triage|route (the|this)",
      "one of:|choose (one|from)|reply with (just|only) the (label|category)",
    ],
    caveat: "Check that the label set is stable and <= 20 labels.",
  },
  {
    id: "summarization_shape",
    suggests: "summarization",
    description: "Prompt asks the model to condense text",
    patterns: ["summari[sz]e|tl;?dr|condense|key points|digest"],
    caveat: "Output must fit within 1000 tokens.",
  },
  {
    id: "rag_context",
    suggests: "compression",
    description: "Retrieved or historical context stuffed into a prompt",
    patterns: [
      "retriev(er|al)|similarity_search|as_retriever|vector_?store|query_engine|top_k",
      "chat_history|conversation_history|memory\\.",
    ],
    caveat: "Only worth compressing when the context is large (hundreds of tokens or more).",
  },
];

export function getFeaturePatterns(): FeaturePattern[] {
  return FEATURE_PATTERNS;
}
