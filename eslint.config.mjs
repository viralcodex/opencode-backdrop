import js from "@eslint/js"
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs"
import stylistic from "@stylistic/eslint-plugin"
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript"
import importX from "eslint-plugin-import-x"
import solid from "eslint-plugin-solid/configs/typescript"
import tseslint from "typescript-eslint"

const tsFiles = ["index.ts", "vite.config.ts", "src/**/*.ts", "src/**/*.tsx", "script/**/*.ts", "script/**/*.tsx"]

export default tseslint.config(
  {
    ignores: ["dist/**", "node_modules/**", "showcase/**"],
  },
  // Base JS linting for root config and GitHub workflow scripts
  {
    files: ["eslint.config.mjs", ".github/scripts/**/*.cjs"],
    ...js.configs.recommended,
    languageOptions: {
      globals: {
        console: "readonly",
        module: "readonly",
        process: "readonly",
        require: "readonly",
      },
    },
  },
  // Strict type-checked TypeScript configuration for all TS/TSX files
  ...tseslint.configs.strictTypeChecked.map((config) => ({
    ...config,
    files: tsFiles,
  })),
  {
    files: tsFiles,
    ...comments.recommended,
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      ...comments.recommended.plugins,
      "@stylistic": stylistic,
      "import-x": importX,
    },
    settings: {
      "import-x/resolver-next": [createTypeScriptImportResolver({ project: "./tsconfig.json" })],
    },
    rules: {
      ...js.configs.recommended.rules,
      ...comments.recommended.rules,
      // Disable base rules superseded by TypeScript-aware equivalents
      "no-undef": "off",
      "no-unused-vars": "off",
      "no-redeclare": "off",

      // Type-safety & anti-shortcut rules
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
      "@typescript-eslint/no-unnecessary-condition": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/only-throw-error": "error",
      "@typescript-eslint/prefer-promise-reject-errors": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/require-await": "error",
      "@typescript-eslint/no-use-before-define": ["error", { functions: false, classes: true, variables: true }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true, allowBoolean: true }],

      // Anti-code-golf, formatting, and readability guardrails
      "@stylistic/max-statements-per-line": ["error", { max: 1 }],
      "@stylistic/max-len": [
        "error",
        {
          code: 120,
          ignoreStrings: true,
          ignoreTemplateLiterals: true,
          ignoreUrls: true,
          ignoreRegExpLiterals: true,
        },
      ],
      "@stylistic/semi": ["error", "never"],
      "@stylistic/quotes": ["error", "double", { avoidEscape: true }],
      "@stylistic/comma-dangle": ["error", "always-multiline"],
      "@stylistic/eol-last": ["error", "always"],
      "@stylistic/no-trailing-spaces": "error",
      "no-nested-ternary": "error",
      curly: ["error", "all"],
      "no-empty": ["error", { allowEmptyCatch: false }],
      "no-sequences": "error",
      "no-unused-expressions": "error",
      "no-param-reassign": "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      complexity: ["error", 10],
      "max-depth": ["error", 3],
      "max-params": ["error", 4],
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      eqeqeq: ["error", "always"],
      "prefer-const": "error",

      // Ban definite-assignment assertions (`let x!: T` and `class { x!: T }`) everywhere
      "no-restricted-syntax": [
        "error",
        {
          selector: "VariableDeclarator[definite=true]",
          message: "Avoid definite-assignment assertions (!). Initialize the value or narrow undefined.",
        },
        {
          selector: "PropertyDefinition[definite=true]",
          message: "Avoid definite-assignment assertions (!) on class fields. Initialize in constructor or allow undefined.",
        },
      ],

      // Require clear justification for any lint suppression in tests/scripts
      "@eslint-community/eslint-comments/require-description": "error",
      "@eslint-community/eslint-comments/no-unlimited-disable": "error",
      "@eslint-community/eslint-comments/no-unused-disable": "error",
      "@eslint-community/eslint-comments/disable-enable-pair": "error",

      // Directory-based architecture & cycle enforcement (zero hand-maintained file lists)
      "import-x/no-cycle": "error",
      "import-x/no-restricted-paths": [
        "error",
        {
          zones: [
            {
              target: "./src/renderer",
              from: ["./src/main", "./src/gui.tsx"],
              message: "Renderer modules must not import main-process modules or src/gui.tsx.",
            },
            {
              target: "./src/main",
              from: ["./src/renderer", "./src/gui.tsx"],
              message: "Main-process modules must not import renderer modules or src/gui.tsx.",
            },
            {
              target: "./src/shared",
              from: ["./src/main", "./src/renderer", "./src/gui.tsx"],
              message: "Shared modules must stay independent of process-specific modules.",
            },
          ],
        },
      ],
    },
  },
  // SolidJS reactivity & renderer runtime boundaries for ALL renderer TS/TSX modules + TSX scripts
  {
    files: ["src/renderer/**/*.ts", "src/renderer/**/*.tsx", "script/**/*.tsx"],
    ignores: ["src/**/*.test.ts"],
    ...solid,
    rules: {
      ...solid.rules,
      "solid/reactivity": "error",
      "solid/no-destructure": "error",
      "solid/prefer-for": "error",
      "solid/jsx-no-duplicate-props": "error",
      "solid/components-return-once": "error",
      "solid/no-react-specific-props": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: [{ group: ["node:*"], message: "Renderer modules must not import Node built-ins." }],
        },
      ],
    },
  },
  // Production source hardening: NO inline ESLint config, NO @ts-expect-error/@ts-ignore, typed WallpaperError only
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    ignores: ["src/**/*.test.ts", "src/test-utils.ts"],
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-expect-error": true,
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-check": false,
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "VariableDeclarator[definite=true]",
          message: "Avoid definite-assignment assertions (!). Initialize the value or narrow undefined.",
        },
        {
          selector: "PropertyDefinition[definite=true]",
          message: "Avoid definite-assignment assertions (!) on class fields. Initialize in constructor or allow undefined.",
        },
        {
          selector: "NewExpression[callee.name='Error']",
          message: "Throw a typed WallpaperError instead of raw Error in production source files.",
        },
        {
          selector: "CallExpression[callee.name='Error']",
          message: "Throw a typed WallpaperError instead of raw Error in production source files.",
        },
      ],
    },
  },
  // Package-level runtime boundaries for main-process and shared modules
  {
    files: ["src/main/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [{ group: ["solid-js", "solid-js/*"], message: "Main-process modules must not import SolidJS." }],
        },
      ],
    },
  },
  {
    files: ["src/shared/**/*.ts"],
    ignores: ["src/**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*", "solid-js", "solid-js/*"],
              message: "Shared modules must not depend on Node built-ins or SolidJS.",
            },
          ],
        },
      ],
    },
  },
  // Bounded (not disabled) limits for tests and verification scripts
  {
    files: ["src/**/*.test.ts", "src/test-utils.ts", "script/**/*.ts", "script/**/*.tsx"],
    rules: {
      "max-lines-per-function": ["error", { max: 140, skipBlankLines: true, skipComments: true }],
      complexity: ["error", 15],
    },
  },
)
