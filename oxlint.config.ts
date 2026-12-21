// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineConfig } from "oxlint";

// The aliases for what a package does not export are the ERP tests' own
// (apps/erp/tsconfig.json). The app imports a package by its exports.
const packageAliases = ["@packages/**", "@mes/**", "@tests/**"];

// A dependency one package owns: the rest of the repo reaches it through that
// package. Each owner turns the rule back to `aliasesOnly` (overrides).
const ownedDependencies = [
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
const restrictImports = (owns?: string, extra: object[] = []) =>
  [
    "error",
    {
      paths: ownedDependencies.filter((d) => d.name !== owns),
      patterns: [
        ...packageAliases,
        ...ownedDependencyPatterns.filter(
          (p) => !p.group.some((g) => g === owns || g === `${owns}/*`)
        ),
        ...extra
      ]
    }
  ] as const;

export default defineConfig({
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
    reportUnusedDisableDirectives: "warn",
    // Suppress with oxlint-disable comments; eslint-disable ones are not read.
    respectEslintDisableDirectives: false
  },
  // Lints only the apps' app/ and test/ and ci/checks' and the packages' src/
  // TypeScript, the docs site, the Deno edge functions and the contrib examples. Everything else is ignored, even when
  // named on the command line.
  ignorePatterns: [
    "*",
    "!*/",
    "!apps/**/app/**/*.ts",
    "!apps/**/app/**/*.tsx",
    "!docs/**/*.mjs",
    "!docs/**/*.ts",
    "!docs/**/*.tsx",
    "!tests/**/*.ts",
    "!ci/checks/src/**/*.ts",
    "!packages/**/src/**/*.ts",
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
    "array-callback-return": ["warn", { "checkForEach": true }]
  },
  overrides: [
    // Each owner of a dependency in `ownedDependencies` may import that one.
    {
      files: ["packages/kv/**"],
      rules: { "no-restricted-imports": restrictImports("ioredis") }
    },
    {
      files: ["packages/env/**"],
      rules: { "no-restricted-imports": restrictImports("@openfeature/*") }
    },
    {
      files: ["packages/files/**"],
      rules: { "no-restricted-imports": restrictImports("pdfjs-dist") }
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
      // route-action-shape (ci/checks/oxlint-plugins). It warns, so the
      // editor shows it and oxlint still passes; @carbon/checks reads the same
      // diagnostics and fails on any that its baseline does not grandfather.
      files: ["**/erp/app/routes/**"],
      excludeFiles: ["**/*.test.ts", "**/*.test.tsx"],
      jsPlugins: ["./ci/checks/oxlint-plugins/carbon.mjs"],
      rules: { "carbon/route-action-shape": "warn" }
    },
    {
      // no-currency-string-in-jsx (ci/checks/oxlint-plugins): an amount
      // on screen renders with <Money>. It warns, like the rule above.
      files: ["apps/*/app/**/*.tsx", "packages/*/src/**/*.tsx"],
      excludeFiles: ["**/*.test.tsx", "**/*.spec.tsx"],
      jsPlugins: ["./ci/checks/oxlint-plugins/carbon.mjs"],
      rules: { "carbon/no-currency-string-in-jsx": "warn" }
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
        // A unit test may share the end-to-end tests' helpers.
        "no-restricted-imports": [
          "error",
          { patterns: ["@packages/**", "@mes/**"] }
        ]
      }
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
      // src/scripts, the example apps under contrib/, crbn, the seeds and
      // the datasets.
      files: [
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
