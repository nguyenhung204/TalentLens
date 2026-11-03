import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import fs from "node:fs";
import path from "node:path";

// Architecture guardrail (job 001). Existing violations are exempted per-file via
// scripts/arch/allowlist.json -> eslint.frontend["ui-no-direct-fetch"] (ratchet: only shrinks).
let archAllow = {};
try {
  archAllow =
    JSON.parse(
      fs.readFileSync(
        path.join(import.meta.dirname, "..", "scripts", "arch", "allowlist.json"),
        "utf8",
      ),
    ).eslint?.frontend ?? {};
} catch {
  /* allowlist optional */
}
const TEST_FILES = ["**/*.test.{ts,tsx}", "**/*.spec.{ts,tsx}", "**/__tests__/**"];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  {
    rules: {
      // Allow setState in effects for legitimate one-time initialization patterns
      // (e.g., auth guards, feature detection on mount)
      "react-hooks/set-state-in-effect": "warn",
    },
  },
  {
    // Pages/components are UI only: data access goes through features/**/api.ts, hooks/** or lib/**.
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}"],
    ignores: [...TEST_FILES, ...(archAllow["ui-no-direct-fetch"] ?? [])],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/lib/api-client",
              importNames: ["apiFetch", "apiRequest", "apiJson"],
              message:
                "UI (app/**, components/**) must not call the API directly; use features/<x>/api.ts or a hook.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='fetch']",
          message: "No fetch() in app/** or components/**; use features/<x>/api.ts or a hook.",
        },
        {
          selector: "CallExpression[callee.name='apiFetch']",
          message: "No apiFetch() in app/** or components/**; use features/<x>/api.ts or a hook.",
        },
        {
          selector:
            "CallExpression[callee.type='MemberExpression'][callee.property.name='fetch'][callee.object.name=/^(window|globalThis|self)$/]",
          message: "No window.fetch() in app/** or components/**.",
        },
      ],
    },
  },
  {
    // File length: warn in baseline (job 001), error after P16.
    files: ["**/*.{ts,tsx}"],
    ignores: [...TEST_FILES, ".next/**", "**/generated/**", "lib/i18n/**"],
    rules: {
      "max-lines": ["error", { max: 500 }],
    },
  },
]);

export default eslintConfig;
