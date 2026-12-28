# Adding a notification language

1. Add the code to `Language` in `types.ts`.
2. Copy `en.ts` to `<code>.ts`, translate it and register it in `index.ts`.
3. Add a migration that widens `users_language_check` (see `migrations/0020_user_language.sql`).
4. Mini app: see `apps/miniapp/src/lib/i18n/README.md`.
