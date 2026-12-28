import { LANGUAGES } from "./i18n/languages";
// Shared daily-limit error copy (moved out of TopUpDetail so lazy screen
// chunks do not pull each other in for one helper -- item 19).
import type { LimitExceeded } from "@/lib/contracts";
import type { Language, Strings } from "@/lib/i18n";

export function limitExceededMessage(
  limit: LimitExceeded,
  strings: Strings,
  language: Language = "en",
): string {
  const base =
    limit.kind === "deposit"
      ? strings.wallet.depositLimitExceeded
      : strings.itemDetail.buyErrors.dailyLimitExceeded;
  const parts = [base];
  if (limit.remainingUsd != null) {
    parts.push(`${strings.wallet.limitRemainingWord}: $${limit.remainingUsd.toFixed(2)}`);
  }
  if (limit.resetsAt != null) {
    const ms =
      typeof limit.resetsAt === "number"
        ? limit.resetsAt < 1e11
          ? limit.resetsAt * 1000
          : limit.resetsAt
        : Date.parse(limit.resetsAt);
    if (Number.isFinite(ms)) {
      parts.push(`${strings.wallet.limitResetsWord}: ${new Date(ms).toLocaleString(LANGUAGES[language].locale)}`);
    }
  }
  return parts.join(" · ");
}
