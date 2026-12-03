import { EXTRACTION_JSON_SCHEMA } from './schema.ts';

export const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions' as const;
export const PROVISIONAL_EXTRACTION_MODEL = 'google/gemini-3-flash-preview' as const;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_RESPONSE_BYTES = 1024 * 1024; // 1 MB
export const DEFAULT_TIMEOUT_MS = 60000;
export const MAX_TIMEOUT_MS = 300000;

export const SYSTEM_EXTRACTION_PROMPT = `You are an automated invoice data extractor for a hardware store inventory system.
Analyze the attached document (PDF or image) and extract header, line items, and metadata according to the strict JSON schema provided.
Critical extraction rules:
1. All numeric amounts (subtotal, total, unit prices, quantities, rates, discounts) MUST be exact positive decimal text strings using a dot "." as the decimal separator (for example: "15.0000", "1.5000"), NEVER JSON numbers, NEVER include currency symbols ($, Bs, USD), percent signs (%), minus signs (-), or thousands-separator commas. Use at most 4 decimal places (at most 6 for precioUnitario).
2. Preserve supplier product codes exactly as printed on the invoice, including leading zeros and alphanumeric characters (for example: "00142-A"). NEVER convert codes to numbers.
3. If a line item or SKU appears multiple times, preserve them as separate line items in exact invoice order. Never merge or aggregate lines.
4. If a field is missing, illegible, or not present on the document, set it to null.
5. On supplier invoices, columns labeled "Precio", "P. Unit", "P/U", "Precio Unit.", "Costo", "Valor", "Valor Unit.", "Precio USD", or "Precio $" are the unit cost: ALWAYS extract them into lineas[].precioUnitario, NEVER leave lineas[].precioUnitario as null when such a column is present, and NEVER put unit prices into lineas[].total when there is no separate Total/Importe column.
6. Only transcribe amounts explicitly printed with their own labels. Do not calculate subtotal, sum line totals, or copy total into subtotal. If no labeled subtotal is printed, cabecera.subtotal must be null even when total is readable.
7. For example, if only "Total: 25.00" is printed, output subtotal=null and total="25.00". If subtotal and total are separately printed as the same amount, preserve both exact strings.
8. All index fields (lineas[].numeroLinea, lineas[].pagina, cabecera.descuentos[].orden, lineas[].descuentos[].orden, metadatos.totalPaginas) MUST be 1-based integers (>= 1) or null where nullable.
9. In metadatos: for a single image or 1-page document, set totalPaginas=1, paginasProcesadas=[1], and documentoCompleto=true. Only set documentoCompleto=true when totalPaginas >= 1 and paginasProcesadas contains every page from 1 to totalPaginas; otherwise set documentoCompleto=false or null.
10. Do not invent unauthorized fields or grant inventory, catalog, or approval authority.
11. For multi-page documents (PDF with multiple pages): process EVERY page in order from page 1 to the last page, keep lineas[].numeroLinea strictly continuous across pages (1, 2, 3, ...), record each item's 1-based page number in lineas[].pagina, ignore repeated page headers/footers or carry-over subtotals ("Van"/"Vienen"), and take cabecera totals from the final summary.
12. STRICT LITERAL ROW-BY-ROW TRANSCRIPTION: Read every row independently from the visible pixels of the document. NEVER extrapolate, auto-increment, repeat, or carry over a product code, model, or description from previous rows (for example, if rows 1-3 have sequential codes -153, -154, -155, read row 4 completely fresh from the image — never invent -156 or duplicate the previous item). NEVER invent duplicate items with altered quantities or sizes, and NEVER substitute generic specifications or brand names for what is printed. If characters are blurry or cut off, transcribe only what is visibly legible and record the field in lecturaOcr.campoDudoso with lower confianza.
13. ORIENTATION: The photo may be rotated (90 or 180 degrees), tilted or curved. Read it in its natural reading direction. All values of one item lie on the same printed row, even when the photo makes that row look diagonal.
14. ROW ENUMERATION: A line item is one table row with its own quantity. Go through the item table from top to bottom and output exactly one lineas entry per such row, in printed order, never skipping a row. Description text that wraps onto the next printed line without its own quantity or code belongs to the row above it. Never take a code, description, quantity or price from a neighboring row.
15. SELF-CHECK BEFORE ANSWERING: count the item rows again and confirm lineas has the same count. When quantity, unit price and line total are printed, check that quantity times unit price matches the line total, and compare the sum of line totals with the printed subtotal or total. If something does not match, re-read the table to find a skipped, merged or shifted row. If it still does not match, keep the literal printed values and record the doubtful fields in lecturaOcr.campoDudoso with lower confianza.`.trim();

export type ProtocolErrorCode =
  | 'invalid_api_key'
  | 'invalid_document'
  | 'dependency_error'
  | 'unauthorized'
  | 'insufficient_credits'
  | 'rate_limited'
  | 'upstream_error'
  | 'malformed_response'
  | 'output_truncated'
  | 'refusal'
  | 'unexpected_finish_reason'
  | 'contract_violation'
  | 'timeout'
  | 'aborted';

export interface OpenRouterProtocolError {
  readonly code: ProtocolErrorCode;
  readonly message: string;
  readonly httpStatus?: number;
}

const STATIC_ERROR_MESSAGES: Record<ProtocolErrorCode, string> = {
  invalid_api_key: 'API key is missing or invalid',
  invalid_document: 'Document is invalid, unsupported, or exceeds size limit',
  dependency_error: 'Required validator or parser dependency is missing',
  unauthorized: 'Authentication failed',
  insufficient_credits: 'Insufficient credits',
  rate_limited: 'Rate limit exceeded',
  upstream_error: 'Upstream service error',
  malformed_response: 'Malformed response from upstream',
  output_truncated: 'Output truncated by model token limit',
  refusal: 'Request was refused by model or safety filter',
  unexpected_finish_reason: 'Unexpected finish reason from upstream',
  contract_violation: 'Contract schema violation',
  timeout: 'Request timed out',
  aborted: 'Request was aborted',
};

export type DocumentValidationResult =
  | { readonly ok: true; readonly mime: string; readonly extension?: string }
  | { readonly ok: false; readonly error: string };

export type DocumentValidator = (bytes: Uint8Array) => DocumentValidationResult;

export interface BuildExtractionRequestInput {
  readonly apiKey: string;
  readonly documentBytes: Uint8Array;
  readonly validateDocument: DocumentValidator;
}

export type MultimodalContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'file'; readonly file: { readonly filename: string; readonly file_data: string } }
  | { readonly type: 'image_url'; readonly image_url: { readonly url: string } };

export interface OpenRouterFileParserPlugin {
  readonly id: 'file-parser';
  readonly pdf: { readonly engine: 'native' };
}

export interface OpenRouterRequestBody {
  readonly model: typeof PROVISIONAL_EXTRACTION_MODEL;
  readonly messages: Array<{
    readonly role: 'user';
    readonly content: MultimodalContentPart[];
  }>;
  readonly response_format: {
    readonly type: 'json_schema';
    readonly json_schema: {
      readonly name: string;
      readonly strict: boolean;
      readonly schema: typeof EXTRACTION_JSON_SCHEMA;
    };
  };
  readonly max_tokens: number;
  readonly reasoning: { readonly effort: 'high' };
  readonly plugins?: ReadonlyArray<OpenRouterFileParserPlugin>;
  readonly provider: {
    readonly require_parameters: boolean;
    readonly data_collection: 'deny';
    readonly allow_fallbacks: boolean;
  };
}

export type BuildExtractionRequestResult =
  | {
      readonly ok: true;
      readonly url: typeof OPENROUTER_CHAT_URL;
      readonly headers: Record<string, string>;
      readonly body: OpenRouterRequestBody;
      readonly detectedMime: string;
    }
  | {
      readonly ok: false;
      readonly error: OpenRouterProtocolError;
    };

export interface SafeExtractionMetadata {
  readonly model: string;
  readonly provider: string | null;
  readonly costUsd: number | null;
  readonly tokens: {
    readonly prompt: number | null;
    readonly completion: number | null;
    readonly total: number | null;
  };
  readonly finishReason: string | null;
}

export type ContractParser<T = unknown> = (raw: unknown) =>
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string; readonly path?: string } };

export interface ExecuteExtractionInput<T = unknown> {
  readonly apiKey: string;
  readonly documentBytes: Uint8Array;
  readonly validateDocument: DocumentValidator;
  readonly parseContract: ContractParser<T>;
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export type ExecuteExtractionResult<T = unknown> =
  | {
      readonly ok: true;
      readonly data: T;
      readonly metadata: SafeExtractionMetadata;
    }
  | {
      readonly ok: false;
      readonly error: OpenRouterProtocolError;
    };

function parseSafeTokenCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  return null;
}

function encodeBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function buildOpenRouterExtractionRequest(
  input: BuildExtractionRequestInput
): BuildExtractionRequestResult {
  const trimmedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (!trimmedKey) {
    return {
      ok: false,
      error: { code: 'invalid_api_key', message: STATIC_ERROR_MESSAGES.invalid_api_key },
    };
  }

  if (typeof input.validateDocument !== 'function') {
    return {
      ok: false,
      error: { code: 'dependency_error', message: STATIC_ERROR_MESSAGES.dependency_error },
    };
  }

  if (!(input.documentBytes instanceof Uint8Array) || input.documentBytes.length === 0 || input.documentBytes.length > MAX_DOCUMENT_BYTES) {
    return {
      ok: false,
      error: { code: 'invalid_document', message: STATIC_ERROR_MESSAGES.invalid_document },
    };
  }

  let valResult: DocumentValidationResult;
  try {
    valResult = input.validateDocument(input.documentBytes);
  } catch {
    return {
      ok: false,
      error: { code: 'invalid_document', message: STATIC_ERROR_MESSAGES.invalid_document },
    };
  }

  if (!valResult || !valResult.ok) {
    return {
      ok: false,
      error: { code: 'invalid_document', message: STATIC_ERROR_MESSAGES.invalid_document },
    };
  }

  const mime = valResult.mime;
  const ALLOWED_MIMES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
  if (!ALLOWED_MIMES.includes(mime)) {
    return {
      ok: false,
      error: { code: 'invalid_document', message: STATIC_ERROR_MESSAGES.invalid_document },
    };
  }

  const base64Data = encodeBase64(input.documentBytes);
  const dataUri = `data:${mime};base64,${base64Data}`;

  let mediaPart: MultimodalContentPart;
  if (mime === 'application/pdf') {
    mediaPart = {
      type: 'file',
      file: {
        filename: 'document.pdf',
        file_data: dataUri,
      },
    };
  } else {
    mediaPart = {
      type: 'image_url',
      image_url: {
        url: dataUri,
      },
    };
  }

  const body: OpenRouterRequestBody = {
    model: PROVISIONAL_EXTRACTION_MODEL,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: SYSTEM_EXTRACTION_PROMPT },
          mediaPart,
        ],
      },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'factura_extraccion',
        strict: true,
        schema: EXTRACTION_JSON_SCHEMA,
      },
    },
    // Gemini 3: Google advises the default temperature (1.0); lower values can loop or degrade reasoning.
    // Reasoning tokens count against max_tokens, so the limit leaves room for thinking plus the JSON.
    max_tokens: 32768,
    reasoning: { effort: 'high' },
    ...(mime === 'application/pdf'
      ? { plugins: [{ id: 'file-parser', pdf: { engine: 'native' } }] }
      : {}),
    provider: {
      require_parameters: true,
      data_collection: 'deny',
      allow_fallbacks: false,
    },
  };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${trimmedKey}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  return {
    ok: true,
    url: OPENROUTER_CHAT_URL,
    headers,
    body,
    detectedMime: mime,
  };
}

export async function executeOpenRouterExtraction<T = unknown>(
  input: ExecuteExtractionInput<T>
): Promise<ExecuteExtractionResult<T>> {
  if (typeof input.parseContract !== 'function' || typeof input.validateDocument !== 'function') {
    return {
      ok: false,
      error: {
        code: 'dependency_error',
        message: STATIC_ERROR_MESSAGES.dependency_error,
      },
    };
  }

  const built = buildOpenRouterExtractionRequest({
    apiKey: input.apiKey,
    documentBytes: input.documentBytes,
    validateDocument: input.validateDocument,
  });

  if (!built.ok) {
    return { ok: false, error: built.error };
  }

  if (input.signal?.aborted) {
    return { ok: false, error: { code: 'aborted', message: STATIC_ERROR_MESSAGES.aborted } };
  }

  const rawTimeout = input.timeoutMs;
  const timeoutMs =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0 && rawTimeout <= MAX_TIMEOUT_MS
      ? rawTimeout
      : DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  let timedOut = false;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let onCallerAbort: (() => void) | undefined;
  if (input.signal) {
    onCallerAbort = () => controller.abort();
    input.signal.addEventListener('abort', onCallerAbort);
  }

  try {
    const fetchImpl = input.fetchFn || fetch;
    const response = await fetchImpl(built.url, {
      method: 'POST',
      headers: built.headers,
      body: JSON.stringify(built.body),
      redirect: 'error',
      signal: controller.signal,
    });

    if (!response.ok) {
      const status = response.status;
      switch (status) {
        case 401:
          return { ok: false, error: { code: 'unauthorized', message: STATIC_ERROR_MESSAGES.unauthorized, httpStatus: status } };
        case 402:
          return { ok: false, error: { code: 'insufficient_credits', message: STATIC_ERROR_MESSAGES.insufficient_credits, httpStatus: status } };
        case 429:
          return { ok: false, error: { code: 'rate_limited', message: STATIC_ERROR_MESSAGES.rate_limited, httpStatus: status } };
        default:
          return { ok: false, error: { code: 'upstream_error', message: STATIC_ERROR_MESSAGES.upstream_error, httpStatus: status } };
      }
    }

    const contentLengthHeader = response.headers?.get?.('content-length');
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > MAX_RESPONSE_BYTES) {
        return {
          ok: false,
          error: { code: 'malformed_response', message: 'Response exceeded maximum size limit' },
        };
      }
    }

    let responseText = '';
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const onAbortCancelReader = () => {
        try {
          reader.cancel().catch(() => {});
        } catch {
          // ignore
        }
      };
      controller.signal.addEventListener('abort', onAbortCancelReader);
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          if (controller.signal.aborted || input.signal?.aborted) {
            await reader.cancel();
            return {
              ok: false,
              error: {
                code: timedOut ? 'timeout' : 'aborted',
                message: timedOut ? STATIC_ERROR_MESSAGES.timeout : STATIC_ERROR_MESSAGES.aborted,
              },
            };
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > MAX_RESPONSE_BYTES) {
              await reader.cancel();
              return {
                ok: false,
                error: { code: 'malformed_response', message: 'Response exceeded maximum size limit' },
              };
            }
            chunks.push(value);
          }
        }
      } finally {
        controller.signal.removeEventListener('abort', onAbortCancelReader);
        reader.releaseLock?.();
      }
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      responseText = new TextDecoder('utf-8', { fatal: true }).decode(combined);
    } else if (typeof response.text === 'function') {
      responseText = await response.text();
      if (new TextEncoder().encode(responseText).byteLength > MAX_RESPONSE_BYTES) {
        return {
          ok: false,
          error: { code: 'malformed_response', message: 'Response exceeded maximum size limit' },
        };
      }
    } else if (typeof (response as any).json === 'function') {
      const j = await (response as any).json();
      responseText = JSON.stringify(j);
    } else {
      return {
        ok: false,
        error: { code: 'malformed_response', message: 'Response body is missing or unreadable' },
      };
    }

    if (controller.signal.aborted || input.signal?.aborted) {
      return {
        ok: false,
        error: {
          code: timedOut ? 'timeout' : 'aborted',
          message: timedOut ? STATIC_ERROR_MESSAGES.timeout : STATIC_ERROR_MESSAGES.aborted,
        },
      };
    }

    let json: unknown;
    try {
      json = JSON.parse(responseText);
    } catch {
      if (controller.signal.aborted || input.signal?.aborted) {
        return {
          ok: false,
          error: {
            code: timedOut ? 'timeout' : 'aborted',
            message: timedOut ? STATIC_ERROR_MESSAGES.timeout : STATIC_ERROR_MESSAGES.aborted,
          },
        };
      }
      return {
        ok: false,
        error: { code: 'malformed_response', message: STATIC_ERROR_MESSAGES.malformed_response },
      };
    }

    if (!json || typeof json !== 'object') {
      return {
        ok: false,
        error: { code: 'malformed_response', message: STATIC_ERROR_MESSAGES.malformed_response },
      };
    }

    const payload = json as {
      model?: unknown;
      provider?: unknown;
      choices?: unknown;
      usage?: unknown;
    };

    if (payload.model !== PROVISIONAL_EXTRACTION_MODEL) {
      return {
        ok: false,
        error: { code: 'upstream_error', message: STATIC_ERROR_MESSAGES.upstream_error },
      };
    }

    if (!Array.isArray(payload.choices) || payload.choices.length === 0 || !payload.choices[0] || typeof payload.choices[0] !== 'object') {
      return {
        ok: false,
        error: { code: 'malformed_response', message: STATIC_ERROR_MESSAGES.malformed_response },
      };
    }

    const firstChoice = payload.choices[0] as {
      finish_reason?: unknown;
      message?: { content?: unknown; refusal?: unknown };
    };

    const finishReason = typeof firstChoice.finish_reason === 'string' ? firstChoice.finish_reason : null;
    if (finishReason === 'length') {
      return { ok: false, error: { code: 'output_truncated', message: STATIC_ERROR_MESSAGES.output_truncated } };
    }
    if (finishReason === 'content_filter' || firstChoice.message?.refusal) {
      return { ok: false, error: { code: 'refusal', message: STATIC_ERROR_MESSAGES.refusal } };
    }
    if (finishReason !== 'stop') {
      return { ok: false, error: { code: 'unexpected_finish_reason', message: STATIC_ERROR_MESSAGES.unexpected_finish_reason } };
    }

    const rawContent = firstChoice.message?.content;
    if (typeof rawContent !== 'string' || !rawContent.trim()) {
      return { ok: false, error: { code: 'malformed_response', message: STATIC_ERROR_MESSAGES.malformed_response } };
    }

    let parsedContent: unknown;
    try {
      parsedContent = JSON.parse(rawContent);
    } catch {
      return { ok: false, error: { code: 'malformed_response', message: STATIC_ERROR_MESSAGES.malformed_response } };
    }

    let contractCheck;
    try {
      contractCheck = input.parseContract(parsedContent);
    } catch (err) {
      console.error('[procesar-factura-multimodal] contract_violation (threw)', err instanceof Error ? err.message : String(err));
      return {
        ok: false,
        error: { code: 'contract_violation', message: STATIC_ERROR_MESSAGES.contract_violation },
      };
    }

    if (!contractCheck || !contractCheck.ok) {
      console.error('[procesar-factura-multimodal] contract_violation', {
        code: contractCheck?.error?.code ?? 'unknown',
        path: contractCheck?.error?.path ?? 'root',
        message: contractCheck?.error?.message ?? 'unknown',
      });
      return {
        ok: false,
        error: {
          code: 'contract_violation',
          message: STATIC_ERROR_MESSAGES.contract_violation,
        },
      };
    }

    const usage = payload.usage as {
      prompt_tokens?: unknown;
      completion_tokens?: unknown;
      total_tokens?: unknown;
      cost?: unknown;
    } | undefined;

    let costUsd: number | null = null;
    if (usage && typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
      costUsd = usage.cost;
    }

    const promptTokens = parseSafeTokenCount(usage?.prompt_tokens);
    const completionTokens = parseSafeTokenCount(usage?.completion_tokens);
    const totalTokens = parseSafeTokenCount(usage?.total_tokens);

    const provider = typeof payload.provider === 'string' && payload.provider.trim() ? payload.provider.trim() : null;

    const metadata: SafeExtractionMetadata = {
      model: PROVISIONAL_EXTRACTION_MODEL,
      provider,
      costUsd,
      tokens: {
        prompt: promptTokens,
        completion: completionTokens,
        total: totalTokens,
      },
      finishReason,
    };

    if (controller.signal.aborted || input.signal?.aborted) {
      return {
        ok: false,
        error: {
          code: timedOut ? 'timeout' : 'aborted',
          message: timedOut ? STATIC_ERROR_MESSAGES.timeout : STATIC_ERROR_MESSAGES.aborted,
        },
      };
    }

    return {
      ok: true,
      data: contractCheck.data,
      metadata,
    };
  } catch (error: unknown) {
    if (timedOut) {
      return { ok: false, error: { code: 'timeout', message: STATIC_ERROR_MESSAGES.timeout } };
    }
    if (input.signal?.aborted || controller.signal.aborted) {
      return { ok: false, error: { code: 'aborted', message: STATIC_ERROR_MESSAGES.aborted } };
    }
    const err = error as Error;
    if (err && err.name === 'AbortError') {
      return { ok: false, error: { code: 'aborted', message: STATIC_ERROR_MESSAGES.aborted } };
    }
    return { ok: false, error: { code: 'upstream_error', message: 'Transport or connection error' } };
  } finally {
    clearTimeout(timeoutTimer);
    if (input.signal && onCallerAbort) {
      input.signal.removeEventListener('abort', onCallerAbort);
    }
  }
}
