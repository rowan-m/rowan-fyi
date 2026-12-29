import js from "@eslint/js";
import tseslint from "typescript-eslint";
import eslintPluginAstro from "eslint-plugin-astro";
import sonarjs from "eslint-plugin-sonarjs";
import pluginSecurity from "eslint-plugin-security";
import pluginNoUnsanitized from "eslint-plugin-no-unsanitized";
import globals from "globals";

export default [
  {
    ignores: ["dist/**/*", ".astro/**/*", "node_modules/**/*", "coverage/**/*"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...eslintPluginAstro.configs.recommended,
  sonarjs.configs.recommended,
  pluginSecurity.configs.recommended,
  pluginNoUnsanitized.configs.recommended,
  {
    linterOptions: {
      reportUnusedDisableDirectives: "warn",
    },
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      "sonarjs/cognitive-complexity": ["warn", 25],
      "sonarjs/no-duplicate-string": ["warn", { threshold: 5 }],
      "sonarjs/no-collapsible-if": "warn",
      "sonarjs/no-identical-functions": "warn",
      "sonarjs/pseudo-random": "off",
      "no-unsanitized/method": "error",
      "no-unsanitized/property": "error",
      "security/detect-non-literal-regexp": "error",
      "security/detect-object-injection": "off",
    },
  },
  {
    files: [
      "server.mjs",
      "src/middleware.ts",
      "src/pages/.well-known/**/*.ts",
      "src/pages/made/chromium-timeline/feature.json.ts",
      "src/pages/made/email-provider/**/*.ts",
      "src/pages/made/email-verification/**/*.ts",
      "scripts/**/*.ts",
    ],
    ignores: ["**/*.test.ts"],
    rules: {
      "security/detect-object-injection": "error",
    },
  },
  {
    files: ["scripts/**/*.ts", "**/*.test.ts"],
    rules: {
      "security/detect-non-literal-fs-filename": "off",
    },
  },
  {
    files: ["**/*.test.ts"],
    rules: {
      "sonarjs/no-duplicate-string": "off",
    },
  },
];
