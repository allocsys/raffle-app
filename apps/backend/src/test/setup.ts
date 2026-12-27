// Item 17: integration tests must never skip silently in CI. The CI
// integration job sets REQUIRE_INTEGRATION=1 + TEST_DATABASE_URL; if the
// URL is missing/miswired this throws and the run fails instead of
// reporting green with every money-path test skipped.
if (process.env.REQUIRE_INTEGRATION === "1" && !process.env.TEST_DATABASE_URL) {
  throw new Error(
    "REQUIRE_INTEGRATION=1 but TEST_DATABASE_URL is unset: integration tests would skip silently",
  );
}
