import js from "@eslint/js";
import tseslint from "typescript-eslint";
import eslintPluginAstro from "eslint-plugin-astro";
import globals from "globals";

const sharedConfig = [
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },
  {
    ignores: ["dist/**/*", ".astro/**/*", "node_modules/**/*"],
  },
];

export const parserConfig = [
  tseslint.configs.base,
  {
    files: ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts"],
  },
  ...eslintPluginAstro.configs.base,
  ...sharedConfig,
  {
    // Base JS/TS/Astro rules run in eslint.config.js, so their disable directives appear unused in plugin-only passes.
    linterOptions: {
      reportUnusedDisableDirectives: "off",
    },
  },
];

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...eslintPluginAstro.configs.recommended,
  ...sharedConfig,
];
