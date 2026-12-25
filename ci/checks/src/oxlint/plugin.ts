// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bannedClasses } from "./rules/banned-classes.ts";
import { databaseTestsHome } from "./rules/database-tests-home.ts";
import { exportCommentTsdoc } from "./rules/export-comment-tsdoc.ts";
import { indexRedirectBeforeLoaders } from "./rules/index-redirect-before-loaders.ts";
import { linguiMacroMisuse } from "./rules/lingui-macro-misuse.ts";
import { noCurrencyStringInJsx } from "./rules/no-currency-string-in-jsx.ts";
import { noDbClientInService } from "./rules/no-db-client-in-service.ts";
import { noDefaultOnEffects } from "./rules/no-default-on-effects.ts";
import { noInlineSensorOptions } from "./rules/no-inline-sensor-options.ts";
import { noInlineSqlstate } from "./rules/no-inline-sqlstate.ts";
import { noInterpolatedErrorLog } from "./rules/no-interpolated-error-log.ts";
import { noLiteralTestId } from "./rules/no-literal-test-id.ts";
import { noNoopOpenChange } from "./rules/no-noop-open-change.ts";
import { noPostgresChanges } from "./rules/no-postgres-changes.ts";
import { noRawForwardedHeaders } from "./rules/no-raw-forwarded-headers.ts";
import { noRawOrSearch } from "./rules/no-raw-or-search.ts";
import { noServerFnError } from "./rules/no-server-fn-error.ts";
import { noSilentTestPass } from "./rules/no-silent-test-pass.ts";
import { noTryCatchInOperation } from "./rules/no-try-catch-in-operation.ts";
import { noUnroundedTrackedQuantity } from "./rules/no-unrounded-tracked-quantity.ts";
import { noWaitForResponse } from "./rules/no-wait-for-response.ts";
import { noZeroConcurrency } from "./rules/no-zero-concurrency.ts";
import { outboundMailThroughGate } from "./rules/outbound-mail-through-gate.ts";
import { routeActionShape } from "./rules/route-action-shape.ts";
import { sandboxReadThroughHelper } from "./rules/sandbox-read-through-helper.ts";
import { serviceFnFile } from "./rules/service-fn-file.ts";
import { storageKeyFileName } from "./rules/storage-key-file-name.ts";
import { testWeakAssertion } from "./rules/test-weak-assertion.ts";
import { transactionResultUsed } from "./rules/transaction-result-used.ts";
import { unitTestNoDatabase } from "./rules/unit-test-no-database.ts";

/**
 * The `carbon` oxlint plugin: the repository's own lint rules. The root
 * `oxlint.config.ts` says where each one applies.
 */
export default {
  meta: { name: "carbon" },
  rules: {
    "banned-classes": bannedClasses,
    "database-tests-home": databaseTestsHome,
    "export-comment-tsdoc": exportCommentTsdoc,
    "index-redirect-before-loaders": indexRedirectBeforeLoaders,
    "lingui-macro-misuse": linguiMacroMisuse,
    "no-currency-string-in-jsx": noCurrencyStringInJsx,
    "no-db-client-in-service": noDbClientInService,
    "no-default-on-effects": noDefaultOnEffects,
    "no-inline-sensor-options": noInlineSensorOptions,
    "no-inline-sqlstate": noInlineSqlstate,
    "no-interpolated-error-log": noInterpolatedErrorLog,
    "no-literal-test-id": noLiteralTestId,
    "no-noop-open-change": noNoopOpenChange,
    "no-postgres-changes": noPostgresChanges,
    "no-raw-forwarded-headers": noRawForwardedHeaders,
    "no-raw-or-search": noRawOrSearch,
    "no-server-fn-error": noServerFnError,
    "no-silent-test-pass": noSilentTestPass,
    "no-try-catch-in-operation": noTryCatchInOperation,
    "no-unrounded-tracked-quantity": noUnroundedTrackedQuantity,
    "no-wait-for-response": noWaitForResponse,
    "no-zero-concurrency": noZeroConcurrency,
    "outbound-mail-through-gate": outboundMailThroughGate,
    "route-action-shape": routeActionShape,
    "sandbox-read-through-helper": sandboxReadThroughHelper,
    "service-fn-file": serviceFnFile,
    "storage-key-file-name": storageKeyFileName,
    "test-weak-assertion": testWeakAssertion,
    "transaction-result-used": transactionResultUsed,
    "unit-test-no-database": unitTestNoDatabase
  }
};
