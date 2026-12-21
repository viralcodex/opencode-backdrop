import js from "@eslint/js"
import comments from "@eslint-community/eslint-plugin-eslint-comments/configs"
import stylistic from "@stylistic/eslint-plugin"
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript"
import importX from "eslint-plugin-import-x"
import tseslint from "typescript-eslint"

const tsFiles = ["index.ts", "src/**/*.ts", "script/**/*.ts", "rune/*.ts"]
const noDefiniteAssignment = [
  { selector: "VariableDeclarator[definite=true]",
    message: "Initialize the value or narrow undefined instead of using a definite-assignment assertion." },
  { selector: "PropertyDefinition[definite=true]",
    message: "Initialize class fields or allow undefined instead of using a definite-assignment assertion." },
]

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "showcase/**"] },
  {
    files: ["rune/*.js"], ...js.configs.recommended,
    languageOptions: { globals: {
      require: "readonly", module: "readonly", task: "readonly", setTimeout: "readonly", clearTimeout: "readonly",
      __WALLPAPER_HELPER_BASE64__: "readonly",
    } },
  },
  {
    files: ["eslint.config.mjs", ".github/scripts/**/*.cjs"], ...js.configs.recommended,
    languageOptions: { globals: {
      console: "readonly", module: "readonly", process: "readonly", require: "readonly",
    } },
  },
  ...tseslint.configs.strictTypeChecked.map((config) => ({ ...config, files: tsFiles })),
  {
    files: tsFiles, ...comments.recommended,
    linterOptions: { reportUnusedDisableDirectives: "error" },
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { ...comments.recommended.plugins, "@stylistic": stylistic, "import-x": importX },
    settings: { "import-x/resolver-next": [createTypeScriptImportResolver({ project: "./tsconfig.json" })] },
    rules: {
      ...js.configs.recommended.rules,
      ...comments.recommended.rules,
      "no-undef": "off", "no-unused-vars": "off", "no-redeclare": "off",
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/no-use-before-define": ["error", { functions: false, classes: true, variables: true }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true, allowBoolean: true }],
      "@stylistic/max-statements-per-line": ["error", { max: 1 }],
      "@stylistic/max-len": ["error", {
        code: 120, ignoreStrings: true, ignoreTemplateLiterals: true, ignoreUrls: true, ignoreRegExpLiterals: true,
      }],
      "@stylistic/semi": ["error", "never"],
      "@stylistic/quotes": ["error", "double", { avoidEscape: true }],
      "@stylistic/comma-dangle": ["error", "always-multiline"],
      "@stylistic/eol-last": ["error", "always"], "@stylistic/no-trailing-spaces": "error",
      "no-nested-ternary": "error",
      curly: ["error", "all"],
      "no-sequences": "error", "no-unused-expressions": "error", "no-param-reassign": "error",
      "no-eval": "error", "no-implied-eval": "error", "no-new-func": "error",
      complexity: ["error", 10], "max-depth": ["error", 3], "max-params": ["error", 4],
      "max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
      eqeqeq: ["error", "always"],
      "no-restricted-syntax": ["error", ...noDefiniteAssignment],
      "@eslint-community/eslint-comments/require-description": "error",
      "@eslint-community/eslint-comments/no-unused-disable": "error",
      "import-x/no-cycle": "error",
      "import-x/no-restricted-paths": ["error", { zones: [{
        target: "./src/shared", from: "./src/main",
        message: "Shared modules must stay independent of process-specific modules.",
      }] }],
    },
  },
  {
    files: ["src/**/*.ts"], ignores: ["src/**/*.test.ts", "src/test-utils.ts"],
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/ban-ts-comment": ["error", {
        "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true, "ts-check": false,
      }],
      "no-restricted-syntax": ["error", ...noDefiniteAssignment,
        { selector: "NewExpression[callee.name='Error']",
          message: "Throw a typed WallpaperError instead of raw Error in production source files." },
        { selector: "CallExpression[callee.name='Error']",
          message: "Throw a typed WallpaperError instead of raw Error in production source files." },
      ],
    },
  },
  {
    files: ["src/shared/**/*.ts"], ignores: ["src/**/*.test.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [{
      group: ["node:*"], message: "Shared modules must not depend on Node built-ins.",
    }] }] },
  },
  {
    files: ["src/**/*.test.ts", "src/test-utils.ts", "script/**/*.ts"],
    rules: {
      "max-lines-per-function": ["error", { max: 140, skipBlankLines: true, skipComments: true }],
      complexity: ["error", 15],
    },
  },
)
