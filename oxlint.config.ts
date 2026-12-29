// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineConfig, type OxlintConfig } from "oxlint";

type Rules = NonNullable<OxlintConfig["rules"]>;

// The aliases for what a package does not export are the ERP tests' own
// (apps/erp/tsconfig.json). The app imports a package by its exports.
const packageAliases = ["@packages/**", "@mes/**", "@tests/**"];

// Names with a home in the repo. `replaced` paths are wrong everywhere; a
// dependency in `ownedDependencies` is right in the one package that owns it,
// which turns the rule back for itself (overrides).
const replacedImports = [
  {
    name: "react-router",
    importNames: ["redirect", "redirectDocument", "replace"],
    message:
      "It goes wherever it is told, so a destination read from a query string can send the browser off-site. Use redirect from @carbon/utils/redirect, or redirectExternal to leave this origin."
  },
  {
    name: "react-router",
    importNames: ["useRevalidator"],
    message:
      "Use useRevalidator from @carbon/query: React Router's can drop a save's redirect or restart the navigation that follows it."
  },
  {
    name: "@lingui/core/macro",
    importNames: ["t"],
    message:
      "It calls the global i18n instance, which is never activated, and throws. Use useLingui().t from @lingui/react/macro."
  },
  { name: "framer-motion", message: "Import from motion/react." }
];
const ownedDependencies: {
  name: string;
  importNames?: string[];
  message: string;
}[] = [
  {
    name: "@lingui/core",
    importNames: ["setupI18n"],
    message:
      "Use createI18n from @carbon/locale: it registers the message compiler, without which production shows `Delete {name}?` for a string missing from the catalog."
  },
  {
    name: "ioredis",
    message:
      "Use the shared client from @carbon/kv: a second Redis client opens its own connections."
  },
  {
    name: "@ai-sdk/anthropic",
    message:
      "Only agent.service.ts builds the model, so one place sets its id and options."
  }
];
const ownedDependencyPatterns = [
  {
    group: ["@openfeature/*"],
    message: "Read flags through @carbon/env, which evaluates them locally."
  },
  {
    group: ["pdfjs-dist", "pdfjs-dist/*"],
    message:
      "Use @carbon/files/pdf: it registers the worker once (registerReactPdfWorker)."
  }
];
// The editor: an app uses it through @carbon/react and @carbon/tiptap, which
// pin one tiptap version; it imports tiptap itself only for types.
const tiptapInApps = {
  group: ["@tiptap/*"],
  allowTypeImports: true,
  message:
    "Import the editor from @carbon/react or @carbon/tiptap; import tiptap itself only for types."
};

/** The import rule with every owned dependency restricted but `owns`. */
const restrictImports = (
  owns?: string,
  extra: (typeof tiptapInApps)[] = []
): Rules["no-restricted-imports"] => [
  "error",
  {
    paths: [
      ...replacedImports,
      ...ownedDependencies.filter((d) => d.name !== owns)
    ],
    patterns: [
      ...packageAliases,
      ...ownedDependencyPatterns.filter(
        (p) => !p.group.some((g) => g === owns || g === `${owns}/*`)
      ),
      ...extra
    ]
  }
];

// React Router reports a failed submit or navigation on the route itself, and
// node:test the failure of a test.
const noFloatingPromises: Rules["typescript/no-floating-promises"] = [
  "error",
  {
    allowForKnownSafeCalls: [
      {
        from: "package",
        package: "react-router",
        name: ["SubmitFunction", "FetcherSubmitFunction", "NavigateFunction"]
      },
      { from: "package", package: "node:test", name: ["test"] }
    ]
  }
];

const testFiles = ["**/*.test.ts", "**/*.test.tsx"];
// A shared fixture is test code too.
const testCode = [
  ...testFiles,
  "**/*-test-fixture.ts",
  "**/*-test-fixture.tsx"
];

export default defineConfig({
  // The repo's own rules, one file each: ci/checks/src/oxlint/rules/. A rule's
  // comment says why it exists; where it applies is in the overrides below.
  jsPlugins: ["./ci/checks/src/oxlint/plugin.ts"],
  // Every rule is listed below; nothing is on by default.
  plugins: ["eslint", "typescript", "react", "jsx-a11y"],
  env: { builtin: true, es2026: true, browser: true, node: true },
  categories: {
    correctness: "off",
    nursery: "off",
    pedantic: "off",
    perf: "off",
    restriction: "off",
    style: "off",
    suspicious: "off"
  },
  options: {
    // The rules that need types ("Type-aware" below). tsrs reads them.
    typeAware: true,
    reportUnusedDisableDirectives: "warn",
    // Suppress with oxlint-disable comments; eslint-disable ones are not read.
    respectEslintDisableDirectives: false
  },
  // Lints only the apps' app/ and test/ and ci's and the packages' src/
  // TypeScript, the docs site, the Deno edge functions and the contrib
  // examples. Everything else is ignored, even when named on the command line.
  ignorePatterns: [
    "*",
    "!*/",
    "!apps/**/app/**/*.ts",
    "!apps/**/app/**/*.tsx",
    "!docs/**/*.mjs",
    "!docs/**/*.ts",
    "!docs/**/*.tsx",
    "!tests/**/*.ts",
    "!ci/**/src/**/*.ts",
    "!packages/**/src/**/*.ts",
    "!packages/config/*.test.ts",
    "!packages/**/src/**/*.tsx",
    "!packages/database/supabase/functions/**/*.ts",
    "!contrib/building/examples/**/*.js",
    "!contrib/building/examples/**/*.mjs",
    "!contrib/building/examples/**/*.ts",
    "!contrib/building/examples/**/*.tsx",
    "docs/lib/*.generated.ts",
    "docs/.source/",
    "packages/database/src/types.ts",
    "packages/database/src/constants.ts",
    "packages/database/src/swagger-docs-schema.ts",
    "**/mcp*/lib/tools/",
    "**/mcp*/lib/server.ts"
  ],
  rules: {
    // Accessibility
    "jsx-a11y/no-access-key": "warn",
    "jsx-a11y/aria-unsupported-elements": "warn",
    "jsx-a11y/img-redundant-alt": "warn",
    "jsx-a11y/no-redundant-roles": "warn",
    "jsx-a11y/alt-text": "warn",
    "jsx-a11y/anchor-has-content": "warn",
    "jsx-a11y/aria-activedescendant-has-tabindex": "warn",
    "jsx-a11y/role-has-required-aria-props": "warn",
    "jsx-a11y/role-supports-aria-props": "warn",
    "jsx-a11y/iframe-has-title": "warn",
    "jsx-a11y/anchor-is-valid": "warn",
    "jsx-a11y/aria-props": "warn",
    "jsx-a11y/aria-role": ["warn", { "ignoreNonDOM": true }],
    "jsx-a11y/aria-proptypes": "warn",
    "jsx-a11y/lang": "warn",
    "jsx-a11y/click-events-have-key-events": "warn",
    "jsx-a11y/no-static-element-interactions": "warn",
    "react/button-has-type": "warn",

    // Complexity
    "no-sequences": "warn",
    "no-extra-boolean-cast": "warn",
    "no-useless-constructor": "warn",
    "no-useless-escape": "warn",
    "no-extra-label": "warn",
    "no-lone-blocks": "warn",
    "no-useless-rename": "warn",
    "no-useless-concat": "warn",
    "no-useless-computed-key": "warn",

    // Correctness
    "no-const-assign": "error",
    "no-empty-character-class": "warn",
    "no-empty-pattern": "warn",
    "no-use-before-define": [
      "warn",
      {
        functions: false,
        classes: false,
        variables: false,
        allowNamedExports: true,
        ignoreTypeReferences: true
      }
    ],
    "no-self-assign": "warn",
    "no-undef": "error",
    "no-unreachable": "warn",
    "no-this-before-super": "warn",
    "no-unused-labels": "warn",
    "no-unused-vars": [
      "error",
      {
        args: "none",
        ignoreRestSiblings: true,
        varsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
        // --fix removes an unused import; renaming an unused variable is left
        // to the author.
        fix: { "imports": "safe-fix", "variables": "off" }
      }
    ],
    "react/exhaustive-deps": "warn",
    // Meant as an error, but oxlint also reads a call to any function named
    // `use` as React's use() hook (3 sites); warn until those are settled.
    "react/rules-of-hooks": "error",
    "use-isnan": "warn",
    "react/jsx-key": "warn",
    "valid-typeof": "warn",
    "require-yield": "warn",

    // Security
    "react/no-danger-with-children": "warn",
    "no-eval": "error",

    // Style
    "no-array-constructor": "warn",
    "typescript/consistent-type-imports": [
      "error",
      {
        prefer: "type-imports",
        fixStyle: "separate-type-imports",
        disallowTypeAnnotations: false
      }
    ],

    // Suspicious
    "no-ex-assign": "warn",
    "react/jsx-no-comment-textnodes": "warn",
    "no-restricted-imports": restrictImports(),
    // Use @carbon/logger (getLogger), never console.*: a console.error with an
    // Error prints a multi-line stack, and the log collector stores each line
    // as its own entry with no level. The logger writes one JSON record per
    // line, error and stack inside. Terminal tools are exempt (overrides).
    "no-console": "error",
    "no-control-regex": "warn",
    "no-duplicate-case": "warn",
    "no-dupe-class-members": "warn",
    "no-dupe-keys": "warn",
    "no-empty": "warn",
    "no-empty-function": "warn",
    "no-empty-static-block": "warn",
    "no-func-assign": "error",
    "no-global-assign": "error",
    "no-label-var": "warn",
    // Meant as an error, but oxlint also reports a type and a value that
    // share a name (3 sites); warn until those are settled.
    "no-redeclare": "warn",
    "no-self-compare": "warn",
    "no-sparse-arrays": "warn",
    "no-template-curly-in-string": "warn",
    "no-unsafe-negation": "warn",
    "getter-return": "warn",
    "array-callback-return": ["warn", { "checkForEach": true }],

    // Type-aware
    // A promise nobody awaits: its failure reaches no caller, and the work can
    // be cut off when the request ends. `void` marks one left on purpose.
    "typescript/no-floating-promises": noFloatingPromises,
    // A promise used as a condition (always true), or an async function given
    // to a caller that does not await it (`forEach`).
    "typescript/no-misused-promises": [
      "error",
      {
        checksVoidReturn: {
          arguments: true,
          attributes: false,
          inheritedMethods: false,
          properties: false,
          returns: false,
          variables: false
        }
      }
    ],
    // `return save()` inside `try` leaves before save() fails, so the `catch`
    // never runs. `return await save()` does not.
    "typescript/return-await": ["error", "error-handling-correctness-only"],
    "typescript/no-array-delete": "error",
    "typescript/no-for-in-array": "error",
    // `[10, 9].sort()` compares as text and gives [10, 9].
    "typescript/require-array-sort-compare": [
      "error",
      { ignoreStringArrays: true }
    ]
  },
  overrides: [
    {
      // A component or hook starts work in an event or an effect, where nothing
      // can await it. A route file stays checked: it holds the loader and the
      // action too.
      files: ["**/*.tsx", "**/hooks/**", "**/ui/**", "**/components/**"],
      excludeFiles: ["**/app/routes/**"],
      rules: {
        "typescript/no-floating-promises": "off",
        "typescript/no-misused-promises": "off"
      }
    },
    // Each owner of a dependency in `ownedDependencies` may import that one.
    {
      files: ["packages/kv/**"],
      rules: { "no-restricted-imports": restrictImports("ioredis") }
    },
    {
      // ci/src reads the flags document once, at deploy time.
      files: ["packages/env/**", "ci/src/**"],
      rules: { "no-restricted-imports": restrictImports("@openfeature/*") }
    },
    {
      files: ["packages/files/**"],
      rules: { "no-restricted-imports": restrictImports("pdfjs-dist") }
    },
    {
      // packages/form's test harness renders with no catalog, never in production.
      files: ["packages/locale/**", "packages/form/src/behavior/**"],
      rules: { "no-restricted-imports": restrictImports("@lingui/core") }
    },
    {
      files: ["apps/**"],
      rules: {
        "no-restricted-imports": restrictImports(undefined, [tiptapInApps])
      }
    },
    {
      files: ["apps/erp/app/modules/agent/agent.service.ts"],
      rules: {
        "no-restricted-imports": restrictImports("@ai-sdk/anthropic", [
          tiptapInApps
        ])
      }
    },
    {
      files: ["apps/**", "packages/**"],
      // packages/dev is the developer's command line, not the app.
      excludeFiles: [...testCode, "packages/dev/**"],
      rules: {
        "carbon/banned-classes": "error",
        "carbon/export-comment-tsdoc": "error",
        "carbon/lingui-macro-misuse": "error",
        "carbon/no-currency-string-in-jsx": "error",
        "carbon/no-default-on-effects": "error",
        "carbon/no-inline-sensor-options": "error",
        "carbon/no-inline-sqlstate": "error",
        "carbon/no-interpolated-error-log": "error",
        "carbon/no-literal-test-id": "error",
        "carbon/no-noop-open-change": "error",
        "carbon/no-postgres-changes": "error",
        "carbon/no-raw-forwarded-headers": "error",
        "carbon/no-raw-or-search": "error",
        "carbon/no-server-fn-error": "error",
        "carbon/no-unrounded-tracked-quantity": "error",
        "carbon/no-zero-concurrency": "error",
        "carbon/outbound-mail-through-gate": "error",
        "carbon/sandbox-read-through-helper": "error",
        "carbon/storage-key-file-name": "error",
        "carbon/transaction-result-used": "error"
      }
    },
    {
      files: ["**/*.service.ts"],
      rules: { "carbon/no-db-client-in-service": "error" }
    },
    {
      // The module's own server file: modules/sales/sales.server.ts.
      files: ["apps/erp/app/modules/*/*.server.ts"],
      rules: {
        "carbon/no-try-catch-in-operation": "error",
        "carbon/service-fn-file": "error"
      }
    },
    {
      files: ["apps/*/app/routes/**"],
      excludeFiles: testCode,
      rules: {
        // createInvalidationMiddleware in the app root marks every cached
        // loader stale after any action, so no route clears a cache itself.
        "no-restricted-exports": [
          "error",
          { restrictedNamedExports: ["clientAction"] }
        ]
      }
    },
    {
      files: ["apps/*/app/routes/**/*_index.tsx"],
      rules: { "carbon/index-redirect-before-loaders": "error" }
    },
    {
      files: ["apps/erp/app/routes/**"],
      excludeFiles: testCode,
      rules: { "carbon/route-action-shape": "error" }
    },
    // The one file that does what each of these rules sends the rest to.
    {
      files: ["packages/database/src/database-error.ts"],
      rules: { "carbon/no-inline-sqlstate": "off" }
    },
    {
      files: ["packages/utils/src/headers.ts"],
      rules: { "carbon/no-raw-forwarded-headers": "off" }
    },
    {
      files: [
        "packages/database/src/sandbox.ts",
        // The operation that writes the flag.
        "apps/erp/app/modules/settings/settings.server.ts"
      ],
      rules: { "carbon/sandbox-read-through-helper": "off" }
    },
    {
      files: [
        "packages/database/src/precision.ts",
        "packages/utils/src/batch-split.ts",
        "packages/utils/src/batch-merge.ts",
        "packages/utils/src/entity-drain.ts"
      ],
      rules: { "carbon/no-unrounded-tracked-quantity": "off" }
    },
    {
      files: testFiles,
      rules: {
        "carbon/no-silent-test-pass": "error",
        "carbon/test-weak-assertion": "error"
      }
    },
    {
      files: testFiles,
      excludeFiles: ["tests/**"],
      rules: { "carbon/database-tests-home": "error" }
    },
    {
      files: ["apps/*/app/**", "packages/*/src/**"].flatMap((folder) =>
        testCode.map((file) => folder + file.slice(2))
      ),
      rules: { "carbon/unit-test-no-database": "error" }
    },
    {
      files: [
        "**/*.spec.ts",
        "**/*.test.ts",
        "**/tests/**/*.ts",
        "**/__tests__/**/*.ts"
      ],
      rules: {
        "no-console": "off",
        // A test sorts to compare two lists: any fixed order does.
        "typescript/require-array-sort-compare": "off",
        // A unit test may share the end-to-end tests' helpers.
        "no-restricted-imports": [
          "error",
          { patterns: ["@packages/**", "@mes/**"] }
        ]
      }
    },
    {
      files: ["tests/e2e/**"],
      rules: { "carbon/no-wait-for-response": "error" }
    },
    {
      files: ["docs/scripts/**"],
      rules: { "no-console": "off" }
    },
    {
      files: ["tests/**"],
      rules: {
        "no-console": "off",
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                regex: "^(\\.\\./)+helpers/",
                message: "Import a helper as @tests/helpers/…"
              }
            ]
          }
        ]
      }
    },
    {
      // Terminal tools, whose output IS the console: every package's
      // src/scripts, the deploy scripts, the example apps under contrib/,
      // crbn, the seeds and the datasets.
      files: [
        "ci/src/**",
        "**/src/scripts/**",
        "contrib/**",
        "packages/dev/**",
        "packages/database/src/seed*.ts",
        "packages/database/src/check-datasets.ts",
        "packages/database/src/datasets/**",
        "packages/database/src/authz/cli.ts"
      ],
      rules: { "no-console": "off" }
    },
    {
      // Supabase edge functions run on Deno, not Node: they use their own
      // import style and cannot import @carbon/logger.
      files: ["packages/database/supabase/functions/**/*.ts"],
      rules: {
        "no-undef": "off",
        "no-unused-vars": "off",
        "typescript/consistent-type-imports": "off",
        "no-console": "off"
      }
    }
  ]
});
