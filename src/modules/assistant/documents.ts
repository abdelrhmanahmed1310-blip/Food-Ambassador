import "server-only";
import type {
  BetaContentBlockParam,
  MessageCreateParamsNonStreaming,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { AttachmentType } from "@/modules/attachments/rules";
import { recordUsage } from "@/modules/usage/service";
import { describeProviderError } from "./client";
import { FALLBACK_MODELS } from "./rules";
import { connectedAssistant } from "./service";

/**
 * Read a photo or PDF with Claude into JSON (ADR-273, ADR-276): one request
 * with the file and a JSON schema for the reply (structured outputs), through
 * the organization's own connection (ADR-122), with the tokens metered
 * (ADR-146). The caller checks the reply with its own parser: nothing read
 * from a document is trusted as it comes.
 */

export type ConnectedAssistant = NonNullable<Awaited<ReturnType<typeof connectedAssistant>>>;

export async function readDocumentAsJson<T>(
  organizationId: string,
  assistant: ConnectedAssistant,
  file: { bytes: Uint8Array; contentType: AttachmentType },
  request: JsonRequest<T>,
) {
  const data = Buffer.from(file.bytes).toString("base64");
  const source =
    file.contentType === "application/pdf"
      ? {
          type: "document" as const,
          source: { type: "base64" as const, media_type: "application/pdf" as const, data },
        }
      : {
          type: "image" as const,
          source: { type: "base64" as const, media_type: file.contentType, data },
        };
  return jsonRequest(organizationId, assistant, [source], request);
}

/**
 * Ask Claude for JSON from text alone (ADR-304: drafts of SOPs and HACCP
 * plans), with the same schema, metering and checks as a document read.
 */
export async function askAsJson<T>(
  organizationId: string,
  assistant: ConnectedAssistant,
  request: JsonRequest<T>,
) {
  return jsonRequest(organizationId, assistant, [], request);
}

interface JsonRequest<T> {
  system: string;
  schema: Record<string, unknown>;
  instruction: string;
  parse: (text: string) => T | null;
  /** What to say when the model declines, or the reply runs past the limit. */
  declined?: string;
  tooLong?: string;
}

async function jsonRequest<T>(
  organizationId: string,
  assistant: ConnectedAssistant,
  attached: BetaContentBlockParam[],
  request: JsonRequest<T>,
) {
  const params: MessageCreateParamsNonStreaming = {
    model: assistant.model,
    max_tokens: 16000,
    output_config: {
      effort: "medium",
      format: { type: "json_schema", schema: request.schema },
    },
    system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
    messages: [
      { role: "user", content: [...attached, { type: "text", text: request.instruction }] },
    ],
    // A declined request is re-run on Anthropic's recommended fallback model.
    ...(FALLBACK_MODELS.has(assistant.model)
      ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
      : {}),
  };
  let read: T | null = null;
  let error: string | null = null;
  let model: string = assistant.model;
  let inputTokens = 0;
  let outputTokens = 0;
  try {
    const response = await assistant.client.create(params);
    model = response.model;
    inputTokens = response.usage.input_tokens;
    outputTokens = response.usage.output_tokens;
    if (response.stop_reason === "refusal")
      error = request.declined ?? "The model declined to read this document.";
    else if (response.stop_reason === "max_tokens")
      error = request.tooLong ?? "The document has too many lines.";
    else {
      const text = response.content
        .flatMap((b) => (b.type === "text" ? [b.text] : []))
        .join("")
        .trim();
      read = request.parse(text);
      if (!read) error = "The reply could not be read.";
    }
  } catch (e) {
    error = describeProviderError(e);
  }
  await recordUsage(organizationId, "ai.input_tokens", inputTokens, model);
  await recordUsage(organizationId, "ai.output_tokens", outputTokens, model);
  return { read, error, model, inputTokens, outputTokens };
}

/** Whether photos and PDFs can be read: the assistant is switched on (ADR-122). */
export async function canReadDocuments(organizationId: string) {
  return (await connectedAssistant(organizationId)) !== null;
}
