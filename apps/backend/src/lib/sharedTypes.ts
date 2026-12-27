// Item 27 (shared types): backend-only scope, so no new workspace package
// is created here. This module is the single export surface for types a
// future shared package (or Beta's client types) should consume: DB row
// shapes, the error envelope/code catalogue, and limit breaches. When a
// packages/shared-types workspace is approved, move these re-exports there
// and keep this file as a shim during migration.
export type {
  AdminRow,
  DrawRow,
  ItemRow,
  KycSubmissionRow,
  NotificationPreferencesRow,
  NotificationRow,
  PlatformSettingsRow,
  TicketRow,
  UserRow,
  WalletTopupRequestRow,
  WalletTransactionRow,
  WalletTransactionType,
  WatchlistItemRow,
  WithdrawalRequestRow,
} from "@/lib/db/types";
export type { DbClient } from "@/lib/db/client";
export type { ErrorCode, ErrorEnvelope } from "@/lib/errors";
export { ERROR_CODES, ERROR_MESSAGES } from "@/lib/errors";
export type { LimitBreach } from "@/lib/limits";
export type { DrawQueueMessage, Env } from "@/lib/env";
