import "dotenv/config";

// NVIDIA API Catalog (build.nvidia.com), OpenAI-compatible. Plain fetch, no SDK.
// Models picked by live probing on 2026-11-19 (GET /v1/models): llama-3.3-70b,
// nv-embedqa-1b-v2 and the hosted rerankers had all reached end of life.
const API_BASE = "https://integrate.api.nvidia.com/v1";

// Hosted models get retired often; override without a deploy via NVIDIA_CHAT_MODEL.
export const CHAT_MODEL = process.env.NVIDIA_CHAT_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b";
export const EMBEDDING_MODEL = "nvidia/nemotron-3.5-embed-8b";
// Matryoshka model: 768 is requested explicitly so the vector(768) column fits.
export const EMBEDDING_DIMENSIONS = 768;
// The hosted embedder rejects batches (HTTP 500 for >1 input), so inputs go one
// per request, a few in parallel.
const EMBED_CONCURRENCY = 4;
// Free-tier endpoints rate-limit (429, no Retry-After header) and overload
// (5xx); 429s get more patience than server errors.
const MAX_ATTEMPTS: Record<number, number> = { 429: 6, 500: 3, 502: 3, 503: 3, 504: 3 };

export function isLlmConfigured() {
  return Boolean(process.env.NVIDIA_API_KEY);
}

async function post<T>(path: string, body: object): Promise<T> {
  if (!isLlmConfigured()) throw new Error("NVIDIA_API_KEY is not configured");
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
    if (response.ok) return response.json() as Promise<T>;
    const detail = (await response.text()).slice(0, 300);
    if (attempt >= (MAX_ATTEMPTS[response.status] ?? 1)) {
      throw new Error(`NVIDIA API ${response.status}: ${detail}`);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, 1_000 * 2 ** attempt)));
  }
}

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type Tool = { type: "function"; function: { name: string; description: string; parameters: object } };
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

type ChatOptions = {
  tools?: Tool[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** false disables hidden reasoning (Nemotron: ~6x faster on short JSON tasks). */
  thinking?: boolean;
};

export async function chat(messages: ChatMessage[], options: ChatOptions = {}) {
  const data = await post<{ choices: { finish_reason?: string; message: { content: string | null; tool_calls?: ToolCall[] } }[] }>(
    "/chat/completions",
    {
      model: options.model ?? CHAT_MODEL,
      messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 8192,
      ...(options.tools ? { tools: options.tools } : {}),
      ...(options.thinking === false ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    },
  );
  const choice = data.choices?.[0];
  if (!choice?.message) throw new Error("NVIDIA API returned no choices");
  const content = stripThinking(choice.message.content ?? "");
  const toolCalls = choice.message.tool_calls ?? [];
  // Reasoning models can spend the whole budget thinking and return nothing.
  if (!content && toolCalls.length === 0 && choice.finish_reason === "length") {
    throw new Error("Model hit max_tokens before answering");
  }
  return { content, toolCalls };
}

/** One-shot prompt whose answer must be JSON (reasoning off unless asked). Callers validate the shape. */
export async function chatJson(prompt: string, options: Omit<ChatOptions, "tools"> = {}): Promise<unknown> {
  const { content } = await chat([{ role: "user", content: prompt }], { thinking: false, ...options });
  return parseModelJson(content);
}

export async function embed(texts: string[], inputType: "query" | "passage"): Promise<number[][]> {
  const vectors = new Array<number[]>(texts.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(EMBED_CONCURRENCY, texts.length) }, async () => {
    while (next < texts.length) {
      const index = next++;
      const data = await post<{ data: { embedding: number[] }[] }>("/embeddings", {
        model: EMBEDDING_MODEL,
        input: [texts[index]],
        input_type: inputType,
        dimensions: EMBEDDING_DIMENSIONS,
        encoding_format: "float",
        truncate: "END",
      });
      vectors[index] = data.data[0].embedding;
    }
  }));
  return vectors;
}

/** Reasoning models may prepend <think>...</think>; strip it from answers. */
export function stripThinking(text: string) {
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

/**
 * Hosted models don't uniformly support JSON mode, so JSON is prompted for and
 * extracted here: tolerates ```json fences and prose around the object/array.
 */
export function parseModelJson(text: string): unknown {
  const cleaned = stripThinking(text).replace(/```(?:json)?/gi, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.search(/[[{]/);
    const end = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
    if (start === -1 || end <= start) throw new Error("Model did not return JSON");
    return JSON.parse(cleaned.slice(start, end + 1));
  }
}
