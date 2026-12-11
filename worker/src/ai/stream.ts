// Streaming answers for the app's guide: the first words reach the phone in
// about a second instead of after the whole explanation is written. Same
// model catalog as vision.ts; the image is optional so follow-up questions
// ("who painted it?") can be text-only with the conversation so far.

import Anthropic from "@anthropic-ai/sdk";
import { analyseImage, availableModels, MODEL_CATALOG, type ModelEntry, type VisionEnv } from "./vision";

export type ChatTurn = { role: "user" | "assistant"; content: string };

export type StreamInput = {
  model: string;
  prompt: string;
  system?: string;
  imageBase64?: string;           // raw base64, no "data:" prefix
  mediaType?: string;
  history?: ChatTurn[];           // earlier turns, oldest first
  maxTokens?: number;
};

/** What the client may be told when a stream fails. Details stay in the log. */
export class StreamError extends Error {
  code: "rate_limited" | "not_configured" | "declined" | "upstream";
  constructor(code: StreamError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** The model the app should use when the user has not picked one. */
export function defaultModel(env: VisionEnv & { ANALYZE_DEFAULT_MODEL?: string }): ModelEntry | null {
  const list = availableModels(env);
  return list.find((m) => m.id === env.ANALYZE_DEFAULT_MODEL)
    ?? list.find((m) => m.provider !== "cloudflare" && m.speed === "fast")
    ?? list[0]
    ?? null;
}

// A spoken-length explanation for a child, not an essay: a few hundred
// words. The cap also bounds what one request can cost.
const DEFAULT_MAX_TOKENS = 4096;

export async function* streamAnswer(env: VisionEnv, input: StreamInput): AsyncGenerator<string> {
  const model = MODEL_CATALOG.find((m) => m.id === input.model);
  if (!model) throw new StreamError("upstream", `unknown model ${input.model}`);
  switch (model.provider) {
    case "anthropic":
      yield* streamAnthropic(env, input);
      return;
    case "gemini":
      yield* streamGemini(env, input);
      return;
    case "cloudflare": {
      // Workers AI vision models answer in one piece; send it as one chunk.
      if (!input.imageBase64) throw new StreamError("upstream", "this model needs a photo");
      const prompt = input.system ? `${input.system}\n\n${input.prompt}` : input.prompt;
      const r = await analyseImage(env, { model: input.model, prompt, imageBase64: input.imageBase64, mediaType: input.mediaType, maxTokens: input.maxTokens ?? 2000 });
      yield r.text;
      return;
    }
  }
}

// ─── Anthropic ───

async function* streamAnthropic(env: VisionEnv, input: StreamInput): AsyncGenerator<string> {
  if (!env.ANTHROPIC_API_KEY) throw new StreamError("not_configured", "ANTHROPIC_API_KEY not configured");
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}) });

  const question: Anthropic.ContentBlockParam[] = [];
  if (input.imageBase64) {
    question.push({
      type: "image",
      source: { type: "base64", media_type: (input.mediaType ?? "image/jpeg") as Anthropic.Base64ImageSource["media_type"], data: input.imageBase64 },
    });
  }
  question.push({ type: "text", text: input.prompt });
  const messages: Anthropic.MessageParam[] = [
    ...(input.history ?? []).map((t): Anthropic.MessageParam => ({ role: t.role, content: t.content })),
    { role: "user", content: question },
  ];

  try {
    const stream = client.messages.stream({
      model: input.model,
      max_tokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(input.system ? { system: input.system } : {}),
      messages,
    });
    let sent = false;
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta" && event.delta.text) {
        sent = true;
        yield event.delta.text;
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal" && !sent) {
      throw new StreamError("declined", "the model declined to answer");
    }
  } catch (e) {
    if (e instanceof StreamError) throw e;
    if (e instanceof Anthropic.RateLimitError) throw new StreamError("rate_limited", e.message);
    if (e instanceof Anthropic.AuthenticationError) throw new StreamError("not_configured", e.message);
    if (e instanceof Anthropic.APIError) throw new StreamError("upstream", `Anthropic ${e.status}: ${e.message}`);
    throw new StreamError("upstream", e instanceof Error ? e.message : String(e));
  }
}

// ─── Google Gemini ───

async function* streamGemini(env: VisionEnv, input: StreamInput): AsyncGenerator<string> {
  if (!env.GEMINI_API_KEY) throw new StreamError("not_configured", "GEMINI_API_KEY not configured");
  const parts: Array<Record<string, unknown>> = [{ text: input.prompt }];
  if (input.imageBase64) parts.push({ inline_data: { mime_type: input.mediaType ?? "image/jpeg", data: input.imageBase64 } });
  const contents = [
    ...(input.history ?? []).map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content }] })),
    { role: "user", parts },
  ];
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(input.model)}:streamGenerateContent?alt=sse`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents,
        ...(input.system ? { system_instruction: { parts: [{ text: input.system }] } } : {}),
        generationConfig: { maxOutputTokens: input.maxTokens ?? DEFAULT_MAX_TOKENS },
      }),
    },
  );
  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    throw new StreamError(res.status === 429 ? "rate_limited" : "upstream", `Gemini ${res.status}: ${body.slice(0, 300)}`);
  }
  type Chunk = { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let chunk: Chunk;
      try { chunk = JSON.parse(payload) as Chunk; } catch { continue; }
      const text = (chunk.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
      if (text) yield text;
    }
  }
}
