// Item 17: flat ESLint config. Type-aware rules are intentionally off
// (tsc strict already gates types); this catches correctness smells tsc
// cannot: floating promises in money paths would need type info, so the
// load-bearing rules here are no-undef/no-unused via TS plugin + eqeqeq.
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "coverage/**", "node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts"],
    rules: {
      eqeqeq: ["error", "smart"],
      "no-console": "error", // structured logger only (item 15)
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    // Scripts are plain Node ESM: console is their UI.
    files: ["scripts/**/*.mjs", "*.config.ts", "eslint.config.mjs"],
    languageOptions: { globals: { console: "readonly", process: "readonly" } },
    rules: { "no-console": "off" },
  },
);
