// Items 20 + 27: the ONE error type, error-code catalogue and response
// envelope for the backend (previously RouteError was duplicated in
// tickets.ts and wallet.ts, and most errors were bare { error: code }).
//
// Envelope contract (back-compatible — Beta reads `error` as the code and
// several top-level extras, so BOTH are preserved verbatim):
//   { error: <code>, message: <human text>, requestId: <id>,
//     details?: { ...extras mirrored }, ...extras }
// Extras a route already sent top-level (retryAfterSeconds, limitUsd,
// status, balanceUsd, attributed, ...) stay top-level AND are mirrored
// under `details`. New code should put extras in `details` only via
// errorBody()/RouteError details; the middleware below normalises every
// JSON error response (routes, auth, body-limit, 404, onError) so no call
// site can forget message/requestId.
import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "@/lib/appEnv";
import type { LimitBreach } from "@/lib/limits";

/** Every error code the API can return. Add new codes here first. */
export const ERROR_CODES = [
  "account_suspended",
  "agent_scope_denied",
  "agent_token_not_found",
  "admin_already_exists",
  "admin_disabled_or_deleted",
  "already_attributed",
  "amount_mismatch",
  "amount_rial_out_of_bounds",
  "amount_rial_required",
  "amount_rial_toman_mismatch",
  "bad_signature",
  "broadcast_rate_limited",
  "campaign_locked",
  "campaign_not_editable",
  "campaign_not_found",
  "cannot_delete_item_with_sales",
  "cannot_pause_non_open_item",
  "cannot_resume_non_open_item",
  "channel_already_claimed",
  "channel_move_blocked",
  "channel_not_owner",
  "channel_proof_required",
  "conflict",
  "age_confirmation_required",
  "daily_deposit_limit_exceeded",
  "daily_ticket_spend_limit_exceeded",
  "destination_required",
  "duplicate_receipt_reference",
  "economics_frozen",
  "ends_at_cannot_shorten",
  "escrow_already_locked",
  "escrow_not_awaiting",
  "escrow_receipt_required",
  "failed_to_create_topup",
  "failed_to_create_withdrawal",
  "forbidden",
  "future_auth_date",
  "id_type_required",
  "idempotency_key_required",
  "idempotency_key_reused_with_different_request",
  "insufficient_balance",
  "internal_error",
  "invalid_amount",
  "invalid_amount_correction",
  "invalid_amount_rial",
  "invalid_amount_toman",
  "invalid_banned",
  "invalid_body",
  "invalid_campaign_status",
  "invalid_category",
  "invalid_channel",
  "invalid_credentials",
  "invalid_currency",
  "invalid_cursor",
  "invalid_date_of_birth",
  "invalid_days",
  "invalid_deposit_limit",
  "invalid_description",
  "invalid_direction",
  "invalid_document_data_url",
  "invalid_document_file_name",
  "invalid_document_reference",
  "invalid_document_url",
  "invalid_duration",
  "invalid_email",
  "invalid_ends_at",
  "invalid_export_kind",
  "invalid_featured",
  "invalid_from",
  "invalid_full_name",
  "invalid_agent_token_expiry",
  "invalid_agent_token_name",
  "invalid_agent_token_scopes",
  "invalid_id",
  "invalid_idempotency_key",
  "invalid_image_url",
  "invalid_init_data",
  "invalid_is_featured",
  "invalid_json",
  "invalid_kyc_status",
  "invalid_limits",
  "invalid_manual_method",
  "invalid_margin",
  "invalid_method",
  "invalid_note",
  "invalid_or_expired_session",
  "invalid_or_expired_token",
  "invalid_outbox_id",
  "invalid_pagination",
  "invalid_password",
  "invalid_payment_config",
  "invalid_payment_instructions",
  "invalid_payment_method",
  "invalid_preferences",
  "invalid_prize_value",
  "invalid_quantity",
  "invalid_query",
  "invalid_rate",
  "invalid_reason",
  "invalid_receipt_url",
  "invalid_referral_bonus",
  "invalid_referral_code",
  "invalid_rial_request",
  "invalid_sort",
  "invalid_sponsor_economics",
  "invalid_stars_amount",
  "invalid_stars_rate",
  "invalid_starts_at",
  "invalid_state",
  "invalid_status",
  "invalid_support_url",
  "invalid_support_username",
  "invalid_tag",
  "invalid_tags",
  "invalid_terms_url",
  "invalid_ticket_count",
  "invalid_ticket_price",
  "invalid_free_ticket",
  "no_free_ticket",
  "invalid_ticket_spend_limit",
  "invalid_title",
  "invalid_to",
  "invalid_type",
  "invalid_username",
  "invalid_value",
  "invoice_creation_failed",
  "item_ended",
  "item_not_created",
  "item_not_found",
  "item_not_open",
  "item_not_started",
  "item_paused",
  "kyc_already_pending",
  "malformed_user",
  "missing_authorization",
  "missing_hash",
  "missing_init_data",
  "missing_user",
  "no_outcome",
  "not_eligible",
  "not_enough_tickets_remaining",
  "not_found",
  "not_new_user",
  "not_pending",
  "outbox_not_failed",
  "outbox_not_found",
  "payer_mismatch",
  "payload_too_large",
  "quoted_amount_too_small",
  "deposit_below_minimum",
  "invalid_min_deposit",
  "invalid_min_deposit_toman",
  "rate_limited",
  "reference_required",
  "referrer_not_found",
  "request_not_pending",
  "rial_amount_correction_required",
  "self_buy_blocked",
  "self_referral",
  "settings_not_seeded",
  "settlement_not_held",
  "sponsor_already_applied",
  "sponsor_banned",
  "sponsor_not_found",
  "sponsor_not_verified",
  "sponsor_prize_cap_exceeded",
  "sponsor_reverify_required",
  "sponsor_weekly_cap_reached",
  "stale",
  "stars_topups_confirm_via_telegram",
  "starts_at_frozen",
  "ticket_count_below_sold",
  "unauthorized",
  "under_18",
  "user_not_found",
  "validation_failed",
  "watchlist_full",
  "webhook_secret_not_configured",
  "wrong_currency",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Human messages for codes clients may surface; others are humanised. */
export const ERROR_MESSAGES: Partial<Record<ErrorCode, string>> = {
  internal_error: "Something went wrong. Please try again.",
  not_found: "Not found.",
  invalid_json: "Request body must be valid JSON.",
  payload_too_large: "Request body is too large.",
  rate_limited: "Too many requests. Please retry later.",
  broadcast_rate_limited: "Broadcast rate limit reached. Please retry later.",
  missing_authorization: "Authorization is required.",
  invalid_or_expired_token: "Session is invalid or expired.",
  invalid_or_expired_session: "Session is invalid or expired.",
  insufficient_balance: "Insufficient balance.",
  account_suspended: "This account is suspended.",
  agent_scope_denied: "This agent token does not have the required scope.",
  agent_token_not_found: "Agent token not found.",
  item_not_found: "Item not found.",
  item_not_open: "This item is not open for ticket purchases.",
  item_paused: "This item is paused.",
  item_ended: "This item has ended.",
  not_enough_tickets_remaining: "Not enough tickets remaining.",
  idempotency_key_required: "An idempotency key is required.",
  idempotency_key_reused_with_different_request:
    "This idempotency key was already used for a different request.",
  age_confirmation_required: "Confirm you are 18 or older first.",
  daily_deposit_limit_exceeded: "Daily deposit limit exceeded.",
  daily_ticket_spend_limit_exceeded: "Daily ticket spend limit exceeded.",
  under_18: "You must be 18 or older.",
  webhook_secret_not_configured: "Webhook is not configured.",
  settings_not_seeded: "Platform settings are not configured.",
};

export function errorMessage(code: string): string {
  const known = (ERROR_MESSAGES as Record<string, string>)[code];
  if (known) return known;
  const words = code.replace(/_/g, " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
}

export interface ErrorEnvelope {
  error: string;
  message: string;
  requestId: string;
  details?: Record<string, unknown>;
  [extra: string]: unknown;
}

/**
 * Build the envelope body. `extras` are kept top-level (back-compat) and
 * mirrored under `details`. An explicit message in extras wins over the
 * catalogue message.
 */
export function errorBody(
  code: string,
  requestId: string,
  extras: Record<string, unknown> = {},
): ErrorEnvelope {
  const { message, details, ...rest } = extras as {
    message?: unknown;
    details?: unknown;
    [k: string]: unknown;
  };
  const mergedDetails: Record<string, unknown> = {
    ...(details && typeof details === "object" && !Array.isArray(details)
      ? (details as Record<string, unknown>)
      : {}),
    ...rest,
  };
  return {
    ...rest,
    error: code,
    message: typeof message === "string" && message ? message : errorMessage(code),
    requestId,
    ...(Object.keys(mergedDetails).length > 0 ? { details: mergedDetails } : {}),
  };
}

/** The single route error type (item 27 dedupe). Throw inside a transaction
 * to roll back, catch at the route edge and render with routeErrorResponse. */
export class RouteError extends Error {
  constructor(
    public status: 400 | 401 | 402 | 403 | 404 | 409 | 500,
    public code: string,
    public limit?: LimitBreach,
    public details?: Record<string, unknown>,
  ) {
    super(code);
    this.name = "RouteError";
  }
}

/** Extras for a RouteError: limit fields stay top-level for Beta. */
export function routeErrorExtras(err: RouteError): Record<string, unknown> {
  return {
    ...(err.limit
      ? {
          limitUsd: err.limit.limitUsd,
          usedTodayUsd: err.limit.usedTodayUsd,
          remainingUsd: err.limit.remainingUsd,
          resetsAt: err.limit.resetsAt,
        }
      : {}),
    ...(err.details ?? {}),
  };
}

export function routeErrorResponse(c: Context<AppEnv>, err: RouteError): Response {
  return c.json(
    errorBody(err.limit?.error ?? err.code, requestIdOf(c), routeErrorExtras(err)),
    err.status,
  );
}

export function requestIdOf(c: Context<AppEnv>): string {
  return (c.var as { requestId?: string }).requestId ?? "unknown";
}

/**
 * Normalise every JSON error response into the envelope. Runs inside
 * requestLogger (which sets requestId). Non-JSON and non-error responses
 * pass through untouched; a body without a string `error` (e.g. readiness
 * {status:"degraded"}) is left as-is.
 */
export function errorEnvelope(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    const res = c.res;
    if (res.status < 400) return;
    if (!(res.headers.get("content-type") ?? "").includes("application/json")) return;
    let body: unknown;
    try {
      body = await res.clone().json();
    } catch {
      return;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return;
    const record = body as Record<string, unknown>;
    if (typeof record.error !== "string") return;
    const { error, ...extras } = record;
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    headers.set("X-Request-Id", requestIdOf(c));
    c.res = new Response(JSON.stringify(errorBody(error, requestIdOf(c), extras)), {
      status: res.status,
      headers,
    });
  };
}
