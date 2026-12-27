// Item 16: small per-route schema validation (no new dependency).
//
// Rules enforced here, uniformly on every write route:
//  - Malformed JSON is a 400, never a silent fallback to defaults. An
//    EMPTY body is distinct from malformed JSON: routes whose body is
//    entirely optional (approve/reject, pause/resume/end, clone, ...)
//    accept empty or `{}`; routes with required fields reject empty.
//  - No type coercion: a numeric field must arrive as a JSON number
//    (`"10"`, `"0x10"`, `true` are rejected, never Number()-coerced), a
//    boolean as a JSON boolean, a string as a JSON string, etc.
//    Deliberate exceptions, documented at their validators: rial/toman
//    amounts also accept digit/decimal strings (bigint-safe wire format,
//    lib/payments/rial.ts) — still never hex/boolean/float-string junk.
//  - Unknown fields are rejected. Allowlists match the current Beta
//    contracts including aliases (note/reason, idempotencyKey,
//    receiptReference/reference/referenceNote, amountToman, ...), so an
//    accepted payload shape stays accepted; only fields no client
//    contract uses now fail instead of being silently ignored.
//
// Bounds/enum/business validation stays in each route's existing
// validator (which keeps its historical error codes); this layer only
// pins the wire shape. Schema failures return the field's configured
// error code when one is given (preserving e.g. invalid_amount), else
// `validation_failed`, with the offending field name in `field`.

export type FieldType =
  "number" | "integer" | "string" | "boolean" | "array" | "object" | "rial" | "toman" | "any";

export interface FieldSpec {
  type: FieldType;
  /** Explicit JSON null is accepted (routes treat it as absent/clear). */
  nullable?: boolean;
  /** Error code for a type failure on this field. */
  error?: string;
}

export type Schema = Record<string, FieldType | FieldSpec>;

function specOf(raw: FieldType | FieldSpec): FieldSpec {
  return typeof raw === "string" ? { type: raw } : raw;
}

function typeMatches(type: FieldType, value: unknown): boolean {
  switch (type) {
    case "any":
      return true;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    case "rial":
      // Integer rial: safe-integer JSON number or digit string (bigint wire
      // format). "0x10", "1.5", true, 1.5 all fail.
      return (
        (typeof value === "number" && Number.isSafeInteger(value)) ||
        (typeof value === "string" && /^\d+$/.test(value.trim()))
      );
    case "toman":
      // Toman converts x10 to whole rial: number, or decimal string with at
      // most one fractional digit.
      return (
        (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && /^\d+(?:\.\d)?$/.test(value.trim()))
      );
  }
}

export type SchemaResult = { ok: true } | { ok: false; error: string; field: string };

/** Validate unknown fields + wire types of `body` against `schema`. */
export function validateSchema(body: Record<string, unknown>, schema: Schema): SchemaResult {
  for (const [field, value] of Object.entries(body)) {
    const raw = schema[field];
    if (raw === undefined) return { ok: false, error: "validation_failed", field };
    if (value === undefined) continue;
    const spec = specOf(raw);
    if (value === null) {
      if (spec.nullable) continue;
      return { ok: false, error: spec.error ?? "validation_failed", field };
    }
    if (!typeMatches(spec.type, value)) {
      return { ok: false, error: spec.error ?? "validation_failed", field };
    }
  }
  return { ok: true };
}

export interface BodyRequest {
  text: () => Promise<string>;
}

export type StrictBodyResult =
  | { ok: true; body: Record<string, unknown>; empty: boolean }
  | { ok: false; error: "invalid_json" };

/**
 * Parse a JSON object body strictly: malformed JSON, arrays and scalar
 * JSON are `invalid_json`; an empty/whitespace body is `{}` only when
 * `allowEmpty` (optional-body routes), otherwise `invalid_json`.
 */
export async function parseStrictJsonBody(
  req: BodyRequest,
  options: { allowEmpty?: boolean } = {},
): Promise<StrictBodyResult> {
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (text.trim() === "") {
    return options.allowEmpty
      ? { ok: true, body: {}, empty: true }
      : { ok: false, error: "invalid_json" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "invalid_json" };
  }
  return { ok: true, body: parsed as Record<string, unknown>, empty: false };
}

/**
 * Parse + schema-validate in one step. Returns the body, or the error
 * code/field the route should answer 400 with.
 */
export async function parseSchemaBody(
  req: BodyRequest,
  schema: Schema,
  options: { allowEmpty?: boolean } = {},
): Promise<
  { ok: true; body: Record<string, unknown> } | { ok: false; error: string; field?: string }
> {
  const parsed = await parseStrictJsonBody(req, options);
  if (!parsed.ok) return parsed;
  const checked = validateSchema(parsed.body, schema);
  if (!checked.ok) return checked;
  return { ok: true, body: parsed.body };
}

/** Schema for action routes with no meaningful body ({} / empty only,
 *  plus an optional admin note/reason some clients attach). */
export const EMPTY_BODY_SCHEMA: Schema = {
  note: { type: "string", nullable: true, error: "invalid_note" },
  reason: { type: "string", nullable: true, error: "invalid_reason" },
};

/** Strict query-string integer: decimal digits only ("0x10", "1.5",
 *  " 10", "+10" fail; leading zeros are fine). Null on invalid. */
export function parseStrictQueryInt(
  raw: string | undefined,
  options: { fallback?: number; min?: number; max?: number } = {},
): number | null {
  if (raw === undefined || raw === "") return options.fallback ?? null;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) return null;
  if (options.min !== undefined && n < options.min) return null;
  if (options.max !== undefined && n > options.max) return null;
  return n;
}
