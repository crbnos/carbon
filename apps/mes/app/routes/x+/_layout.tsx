// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { AccountSettings } from "@carbon/account/ui";
import { postingGate } from "@carbon/api/postings";
import {
  CarbonEdition,
  CarbonProvider,
  CONTROLLED_ENVIRONMENT,
  getCompanies,
  getUser,
  ITAR_RIDER_PDF_PATH,
  isAuthProviderEnabled,
  isConsoleUnpinned,
  SESSION_HEARTBEAT_MS,
  SESSION_IDLE_LOCK_MS
} from "@carbon/auth";
import {
  getCarbonForRequest,
  getCarbonServiceRole
} from "@carbon/auth/client.server";
import { consolePinIdleMs } from "@carbon/auth/console-pin.server";
import { userHasVerifiedTotpFactor } from "@carbon/auth/mfa.server";
import {
  consoleDeviceCompany,
  destroyAuthSession,
  requireAuthSession
} from "@carbon/auth/session.server";
import { holdsGate } from "@carbon/database/access";
import {
  isConsoleModeEnabledForCompany,
  verifyEmployeePin
} from "@carbon/ee/console.server";
import { getLogger } from "@carbon/logger";
import type { PrintingSettings } from "@carbon/printing";
import { getPrinterChoices } from "@carbon/printing";
import { PrintingProvider } from "@carbon/printing/ui";
import { RouteRealtime, useLoaderQuery } from "@carbon/query";
import { RefreshRate, setClientCompanyId } from "@carbon/query/cache";
import {
  AnnouncementBar,
  Button,
  cn,
  Heading,
  ItarEntityPendingBlock,
  ItarUserCertification,
  SidebarProvider,
  ThemeStyleProvider,
  TooltipProvider,
  toast,
  useKeyboardWedge,
  useMode,
  useNProgress,
  useRouteData,
  useScanPending,
  useThemeStyle,
  VStack
} from "@carbon/react";
import { RootErrorBoundary } from "@carbon/react/ErrorBoundary";
import { getStripeCustomerByCompanyId } from "@carbon/stripe/stripe.server";
import { requiresItarEntityCertification } from "@carbon/utils/const";
import { formatDate } from "@carbon/utils/date";
import { redirect, redirectExternal } from "@carbon/utils/redirect";
import {
  deferRootActionPost,
  SHELL_MAX_AGE_MS
} from "@carbon/utils/revalidate";
import { Edition } from "@carbon/utils/types";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import posthog from "posthog-js";
import type { ComponentProps, ReactNode } from "react";
import { Suspense, useEffect, useState } from "react";
import type {
  LoaderFunctionArgs,
  MiddlewareFunction,
  ShouldRevalidateFunction,
  ShouldRevalidateFunctionArgs
} from "react-router";
import {
  Await,
  data,
  Form,
  Outlet,
  useLoaderData,
  useLocation,
  useNavigate,
  useRouteError
} from "react-router";
import { AppSidebar } from "#/components";
import { ConsolePill } from "#/components/ConsolePill";
import { IdleTimerCheck } from "#/components/IdleTimerCheck";
import { isTabBarPath, MesTabBar } from "#/components/MesTabBar";
import { PinInOverlay } from "#/components/PinInOverlay";
import RealtimeDataProvider from "#/components/RealtimeDataProvider";
import { ScanPendingOverlay } from "#/components/ScanPendingOverlay";
import SessionLockOverlay from "#/components/SessionLockOverlay";
import ShortcutHelp from "#/components/ShortcutHelp";
import { TimeCardWarning } from "#/components/TimeCardWarning";
import { userContext } from "#/context";
import { useIdle } from "#/hooks";
import { useRevalidateWhen } from "#/hooks/useRevalidateWhen";
import { shellLoadedAt, useShellLoadedAt } from "#/hooks/useShellLoadedAt";
import { userMiddleware } from "#/middleware/user";
import type { loader as systemStatusLoader } from "#/routes/api+/system-status";
import { browserSession } from "#/services/console-pin.server";
import {
  consoleTogglePermission,
  enterConsoleRefusal,
  leaveConsoleRefusal
} from "#/services/console-toggle";
import { getDatabaseClient } from "#/services/database.server";
import { getItarCertificationStatus } from "#/services/itar.service";
import { getActiveMaintenanceEventsCount } from "#/services/maintenance.service";
import { getOpenMaterialRequestCount } from "#/services/material-request.service";
import {
  getLocationsByCompany,
  getOpenEventSummary
} from "#/services/operations.service";
import { getOpenClockEntry } from "#/services/people.service";
import { getOpenServiceJobsCount } from "#/services/service.service";
import {
  CONSOLE_PIN_CHANNEL,
  CONSOLE_PIN_PAUSE_EVENTS,
  CONSOLE_PIN_SOURCE_ID,
  consolePinChangedSince
} from "#/utils/console-pin-activity";
import { parseItemCode } from "#/utils/itemScan";
import { kanbanScanPath } from "#/utils/kanban";
import { ERP_URL, MES_URL, path } from "#/utils/path";
import { allowedQueues } from "#/utils/queues";
import { parseTravelerCode } from "#/utils/traveler";
import { postTravelerScan } from "#/utils/travelerScan";

const log = getLogger("mes", "auth");
const CONSOLE_PIN_PEER_TIMEOUT_MS = 30_000;

export const shouldRevalidate: ShouldRevalidateFunction = deferRootActionPost(
  ({
    currentUrl,
    formMethod,
    formAction,
    defaultShouldRevalidate
  }: ShouldRevalidateFunctionArgs) => {
    // The refreshed session reaches the client through this loader.
    if (formAction === path.to.refreshSession) return true;

    if (
      currentUrl.pathname.startsWith("/refresh-session") ||
      currentUrl.pathname.startsWith("/switch-company") ||
      currentUrl.pathname.startsWith("/x/acknowledge")
    ) {
      return true;
    }

    // Console mode + pin-in/out live in this shell loader (via userMiddleware).
    // Those actions set cookies, so the shell MUST re-run for the change to show —
    // without this, the overlay/console state only updated on a full page refresh.
    if (
      formAction === path.to.consolePinIn ||
      formAction === path.to.consolePinOut ||
      formAction === path.to.consoleToggle
    ) {
      return true;
    }

    // Only a mutation can change what the shell returns, so a GET re-runs it
    // only once the data has aged out — that covers out-of-band changes.
    if (!formMethod || formMethod === "GET") {
      return (
        Date.now() - shellLoadedAt() > SHELL_MAX_AGE_MS ||
        consolePinChangedSince(shellLoadedAt())
      );
    }

    return defaultShouldRevalidate;
  }
);

export const middleware: MiddlewareFunction[] = [userMiddleware];

export async function loader({ request, context }: LoaderFunctionArgs) {
  const authSession = await requireAuthSession(request, { verify: true });
  const { accessToken, companyId, userId } = authSession;

  const client = getCarbonForRequest(accessToken, request);

  // Get the location and console state from middleware context
  const ctx = context.get(userContext);
  const locationId = ctx?.locationId;
  const consoleMode = ctx?.consoleMode ?? false;
  const pinnedInUser = ctx?.pinnedInUser ?? null;
  const effectiveUserId = ctx?.effectiveUserId ?? userId;

  const serviceRole = getCarbonServiceRole();

  let [
    companies,
    user,
    activeMaintenanceCount,
    companyPlan,
    locations,
    activeEvents,
    companySettings,
    openClockEntry,
    locationEmployees,
    printerRoutes,
    openServiceJobCount,
    openMaterialRequestCount,
    stationHasPin
  ] = await Promise.all([
    getCompanies(client, userId),
    getUser(client, userId),
    getActiveMaintenanceEventsCount(client, locationId),
    getStripeCustomerByCompanyId(companyId, userId),
    getLocationsByCompany(client, companyId),
    getOpenEventSummary(client, {
      employeeId: effectiveUserId,
      companyId
    }),
    client
      .from("companySettings")
      .select(
        "timeCardEnabled, consoleEnabled, printing, useMetric, requireMfa, operationIdleTimeoutMinutes, autoStartOperationTimer"
      )
      .eq("id", companyId)
      .single(),
    // The terminal's own client cannot read a pinned-in operator's time cards
    // (Timecards is read on its own page): read their own open entry as the system.
    getOpenClockEntry(serviceRole, effectiveUserId, companyId),
    // Get employees at current location for console mode pin-in filtering
    consoleMode && locationId
      ? serviceRole
          .from("employeeJob")
          .select("id")
          .eq("locationId", locationId)
          .eq("companyId", companyId)
      : Promise.resolve({ data: [] as { id: string }[] }),
    getPrinterChoices(serviceRole, companyId),
    getOpenServiceJobsCount(client, companyId, locationId),
    locationId
      ? getOpenMaterialRequestCount(client, { companyId, locationId })
      : Promise.resolve({ count: 0 }),
    // The picker offers "Exit console mode" only when the station account has a
    // PIN to leave by. A hint: console.toggle checks the PIN itself, so a failed
    // read shows the button rather than leave the sign-out as the only way out.
    consoleMode
      ? verifyEmployeePin(getDatabaseClient(), {
          employeeId: userId,
          companyId
        }).then(
          (check) => check.hasPin,
          (error: unknown) => {
            log.warning("Failed to read the station's console PIN", {
              companyId,
              error
            });
            return true;
          }
        )
      : Promise.resolve(false)
  ]);

  // A failed read is the database or the API being briefly away — a deploy
  // restarts them — so it is an error to retry, not a sign-out. Only a
  // missing user row ends the session.
  if (user.error) {
    log.warning("App shell read failed", {
      userId,
      companyId,
      error: user.error
    });
    throw data("Carbon could not load your account. Try again in a moment.", {
      status: 503
    });
  }
  if (!user.data) {
    throw await destroyAuthSession(request);
  }

  const company = companies.data?.find((c) => c.companyId === companyId);
  if (!company) {
    // A company-less authenticated user (e.g. an enterprise first-run user who
    // hasn't onboarded) has no MES to enter — MES doesn't host onboarding.
    // Send them to a terminal screen that links to ERP onboarding, not into
    // the ERP's /x routes (which would themselves bounce a no-company user,
    // i.e. a redirect loop).
    throw redirect(path.to.setupRequired);
  }

  // Shown as nothing open, and the idle check skips this screen; the idle
  // sweep still ends abandoned time on the server.
  if (activeEvents.error) {
    log.error("Failed to read the operator's open events", {
      companyId,
      error: activeEvents.error
    });
  }

  const locationEmployeeIds =
    locationEmployees.data?.map((e: { id: string }) => e.id) ?? [];
  const timeCardEnabled = companySettings.data?.timeCardEnabled ?? false;
  // Console mode as the gate sees it (flag AND entitlement), never the raw
  // flag. A console session was already checked by `userMiddleware`, which
  // kept it through a settings read error (`null`); otherwise the flag this
  // loader read is passed in, so the entitlement check adds no second read.
  const consoleEnabled = consoleMode
    ? ctx?.consoleEnabled !== false
    : (await isConsoleModeEnabledForCompany(client, companyId, {
        consoleEnabled: companySettings.data?.consoleEnabled ?? false
      })) === true;
  // The switch shows only when console.toggle could allow it.
  const canToggleConsoleMode =
    consoleEnabled &&
    !!ctx &&
    holdsGate(ctx.permissions, consoleTogglePermission, ctx.companyId) &&
    (consoleMode
      ? leaveConsoleRefusal({
          consoleMode,
          sessionUserId: ctx.sessionUserId,
          actingUserId: ctx.pinnedInUser?.userId ?? null
        })
      : enterConsoleRefusal({
          companyId: ctx.companyId,
          terminalOf: await consoleDeviceCompany(request)
        })) === null;
  // The menu follows the acting person: on a console, the pinned operator,
  // whose claims `authorize` already read into the context.
  const actingPermissions = ctx?.permissions;
  const queues = allowedQueues(actingPermissions, companyId);
  const canAdjustInventory = holdsGate(
    actingPermissions,
    postingGate("post-inventory-adjustment"),
    companyId
  );

  // Org-enforced MFA, mirroring the ERP shell. Enrollment itself lives only in
  // the ERP (MES has no account settings), so the gate here points there.
  // Console terminals are exempt: the operators pinning in are not the session
  // user, and a shared kiosk cannot complete a personal enrollment.
  const mfaRequired =
    !consoleMode &&
    (CONTROLLED_ENVIRONMENT || companySettings.data?.requireMfa === true);
  // SSO sessions trust the IdP for MFA in all environments, including
  // controlled — user decision, mirroring the ERP shell.
  const ssoMfaExempt = Boolean(authSession.ssoProviderId);
  const mfaEnrollmentRequired =
    mfaRequired && !ssoMfaExempt
      ? !(await userHasVerifiedTotpFactor(userId))
      : false;

  // ITAR gate — only queried in controlled environments. `entityRequired` is
  // false for Carbon staff: the Rider binds the customer's own organization, so
  // it is not ours to accept and the pending block would strand us behind a
  // signature we can never provide. Decided server-side from the account's
  // email, and defaults to required when the email is unknown.
  const itarCertification = CONTROLLED_ENVIRONMENT
    ? {
        ...(await getItarCertificationStatus(client, companyId, userId)),
        entityRequired: requiresItarEntityCertification(user.data?.email)
      }
    : { entityCertified: true, userCertified: true, entityRequired: false };

  if (!companyPlan && CarbonEdition === Edition.Cloud) {
    // Onboarding lives in the ERP: another origin.
    throw redirectExternal(path.to.onboarding);
  }

  if (!locations.data || locations.data.length === 0) {
    throw new Error(`No locations found for ${company.name}`);
  }

  return data({
    session: await browserSession(authSession, {
      consoleMode,
      pinnedUserId: pinnedInUser?.userId ?? null
    }),
    activeEvents: activeEvents.data?.activeJobs ?? 0,
    activeMaintenanceCount: activeMaintenanceCount.count ?? 0,
    openServiceJobCount: openServiceJobCount.count ?? 0,
    openMaterialRequestCount: openMaterialRequestCount.count ?? 0,
    queues,
    canAdjustInventory,
    company,
    companies: companies.data ?? [],
    canToggleConsoleMode,
    consoleMode: consoleEnabled && consoleMode,
    stationHasPin,
    // A hint for `useAutoStartTimer`; the auto-start route decides. Without
    // the Start gate the route refuses, so the screen never asks.
    autoStartOperationTimer:
      consoleEnabled &&
      consoleMode &&
      !!pinnedInUser &&
      !!ctx &&
      holdsGate(
        ctx.permissions,
        postingGate("operation-timer", "Start"),
        ctx.companyId
      ) &&
      companySettings.data?.autoStartOperationTimer === true,
    location: locationId,
    locationEmployeeIds,
    locations: locations.data ?? [],
    openClockEntry: openClockEntry?.data
      ? Promise.resolve(openClockEntry)
      : null,
    effectiveUserId,
    pinnedInUser,
    plan: companyPlan?.planId,
    printing:
      (companySettings.data?.printing as PrintingSettings | null) ?? null,
    printerRoutes: printerRoutes.data ?? [],
    timeCardEnabled,
    useMetric: companySettings.data?.useMetric ?? false,
    // The idle check (`IdleTimerCheck`): minutes without input before the
    // screen asks whether the operator is still working; null when it is off.
    idleCheck: {
      timeoutMinutes: companySettings.data?.operationIdleTimeoutMinutes ?? null,
      running: activeEvents.data?.ownTimerRunning ?? false
    },
    user: user.data,
    itarCertification,
    // Server-decided, never client-inferred — same reason as the ITAR gate.
    mfaEnrollmentRequired,
    // Session lock (NIST 3.1.10) — client idle UX config. Console DEVICE
    // sessions are exempt (their lock is the operator pin-in; a shared kiosk
    // must not be force-logged-out mid-shift). Server enforcement lives in
    // requireAuthSession, which also skips console sessions.
    sessionTimeout: {
      enabled: CONTROLLED_ENVIRONMENT && !(consoleEnabled && consoleMode),
      idleMs: SESSION_IDLE_LOCK_MS,
      consoleIdleMs: consolePinIdleMs(),
      serverNow: Date.now(),
      heartbeatMs: SESSION_HEARTBEAT_MS,
      // Offer passkey re-auth on the lock overlay when the provider is enabled;
      // the /unlock action gates the actual credential, TOTP stays available.
      hasPasskeyAuth: isAuthProviderEnabled("passkey")
    }
  });
}

type ShellData = ReturnType<typeof useLoaderData<typeof loader>>;

/** A console terminal refused by a child page because nobody is pinned in: show the shell and its PIN pad, not the error page. */
export function ErrorBoundary() {
  const error = useRouteError();
  const shell = useRouteData<ShellData>(path.to.authenticatedRoot);
  const unpinned = shell !== undefined && isConsoleUnpinned(error);
  // React Router keeps a boundary's error until a navigation or a revalidate(),
  // never after a fetcher's reload. Once the shell's own data says the refusal
  // no longer holds (someone pinned in, or console mode is off), revalidate:
  // the page loads for a terminal that may act, or the shell learns nobody is
  // pinned in and shows the PIN pad.
  useRevalidateWhen(
    unpinned && (!shell.consoleMode || shell.pinnedInUser !== null)
  );
  if (unpinned) return <AppShell loaderData={shell} page={null} />;
  return <RootErrorBoundary error={error} logoutAction={path.to.logout} />;
}

export default function AuthenticatedRoute() {
  const loaderData = useLoaderData<typeof loader>();
  useShellLoadedAt(loaderData);
  // Keyed by company: a form kept after a switch would save the previous company's values.
  return (
    <AppShell
      loaderData={loaderData}
      page={<Outlet key={loaderData.company?.companyId} />}
    />
  );
}

function AppShell({
  loaderData,
  page
}: {
  loaderData: ShellData;
  page: ReactNode;
}) {
  const {
    session,
    activeEvents,
    activeMaintenanceCount,
    openServiceJobCount,
    openMaterialRequestCount,
    company,
    companies,
    canToggleConsoleMode,
    consoleMode,
    stationHasPin,
    location,
    locationEmployeeIds,
    locations,
    openClockEntry,
    pinnedInUser,
    printing,
    printerRoutes,
    timeCardEnabled,
    useMetric,
    user,
    itarCertification,
    mfaEnrollmentRequired,
    sessionTimeout,
    idleCheck
  } = loaderData;
  // During render, not in an effect: the first child reads it.
  setClientCompanyId(company?.id ?? null, user?.id ?? null);

  const { pathname } = useLocation();
  const showTabBar = isTabBarPath(pathname);
  const [moreOpen, setMoreOpen] = useState(false);

  // Session lock (NIST 3.1.10) — client idle UX only; server enforces in
  // requireAuthSession. Inert unless CONTROLLED_ENVIRONMENT and non-console.
  const { isIdle, resume } = useIdle({
    enabled: sessionTimeout.enabled,
    idleMs: sessionTimeout.idleMs,
    heartbeatMs: sessionTimeout.heartbeatMs,
    heartbeatUrl: "/api/session/heartbeat"
  });

  // Console activity renews the operator pin-in on this screen. Once idle,
  // reload so the server's expired pin-in surfaces the PinInOverlay.
  useIdle({
    enabled: consoleMode && !!pinnedInUser,
    idleMs: sessionTimeout.consoleIdleMs,
    startedAt: pinnedInUser?.pinnedAt,
    serverNow: sessionTimeout.serverNow,
    heartbeatMs: sessionTimeout.heartbeatMs,
    heartbeatUrl: "/api/session/heartbeat",
    pauseEvents: CONSOLE_PIN_PAUSE_EVENTS,
    onIdle: () => window.location.reload()
  });
  useEffect(() => {
    if (!consoleMode || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CONSOLE_PIN_CHANNEL);
    let reloadTimer: number | undefined;
    channel.onmessage = (
      event: MessageEvent<{ type: "start" | "end"; sourceId: string }>
    ) => {
      if (event.data.sourceId === CONSOLE_PIN_SOURCE_ID) return;
      if (event.data.type === "start") {
        window.dispatchEvent(new Event(CONSOLE_PIN_PAUSE_EVENTS.start));
        reloadTimer ??= window.setTimeout(
          () => window.location.reload(),
          CONSOLE_PIN_PEER_TIMEOUT_MS
        );
      } else if (event.data.type === "end") {
        window.clearTimeout(reloadTimer);
        // Another tab changed the operator cookie; load its current identity.
        window.location.reload();
      }
    };
    return () => {
      window.clearTimeout(reloadTimer);
      channel.close();
    };
  }, [consoleMode]);
  useNProgress();
  const themeStyle = useThemeStyle();
  const mode = useMode();

  const userId = user?.id;
  const { t } = useLingui();
  const navigate = useNavigate();
  const onOperationPage =
    pathname.startsWith("/x/operation/") || pathname.startsWith("/x/assembly/");
  const onPickingList = /^\/x\/picking\/[^/]+\/?$/.test(pathname);
  // A traveler label goes to the scan endpoint, from any origin and also from
  // a focused text field. The operation and assembly pages take it themselves.
  const sendScan = async (code: string) => {
    const result = await postTravelerScan({ code });
    if (result.href) {
      if (result.message) toast.success(result.message);
      return navigate(result.href);
    }
    toast.error(
      !parseTravelerCode(code) && result.status === 404
        ? t`Nothing on this page uses that barcode`
        : (result.message ?? t`Could not look up this label. Try again.`)
    );
  };
  useKeyboardWedge({
    test: (input) => !!parseTravelerCode(input),
    callback: sendScan,
    inTextFields: true,
    active: !onOperationPage
  });
  // A kanban Create, Start or Link label opens on this deployment's ERP,
  // whatever origin it was printed from.
  useKeyboardWedge({
    test: (input) => !!kanbanScanPath(input),
    callback: (input) => {
      window.location.assign(`${ERP_URL}${kanbanScanPath(input)}`);
      // The page unloads when the ERP answers; until then the scan is pending.
      return new Promise<void>((resolve) => {
        window.addEventListener("pageshow", () => resolve(), { once: true });
      });
    },
    inTextFields: true
  });
  useKeyboardWedge({
    test: (input) =>
      (input.startsWith(MES_URL) || input.startsWith(ERP_URL)) &&
      !kanbanScanPath(input) &&
      !input.includes("/kanban/complete/") && // we handle this more gracefully in JobOperation
      !parseTravelerCode(input) &&
      // Both pages take a scanned item sticker themselves: the operator
      // stays on the job. An open picking list picks it.
      !((onOperationPage || onPickingList) && parseItemCode(input)),
    inTextFields: true,
    onUnrecognized: (input) => {
      const travelerId = parseTravelerCode(input);
      // An operation page whose own scan is off (a batched operation): show
      // the label's traveler page, which only reads.
      if (travelerId) return navigate(path.to.traveler(travelerId));
      // A raw id from an old label: the server decides.
      return sendScan(input);
    }
  });
  const scanPending = useScanPending();
  // Not data a save or a realtime change touches, so it refreshes on its own.
  const systemStatus = useLoaderQuery<typeof systemStatusLoader>(
    path.to.api.systemStatus,
    { invalidate: false, refetchInterval: RefreshRate.Low }
  );
  const userEmail = user?.email;
  const userFullName = user ? `${user.firstName} ${user.lastName}` : undefined;
  const companyId = company?.companyId;
  const companyName = company?.name;

  // Keyed on the identity rather than run once on mount: switching company
  // redirects back into x+/_layout without unmounting it, so a mount-only
  // effect would leave the previous company attached to every later event.
  // The deps are primitives because `user`/`company` get fresh object
  // identities on every revalidation, and group() re-sends $groupidentify
  // each time it is called.
  useEffect(() => {
    if (!userId) return;

    posthog.identify(userId, { email: userEmail, name: userFullName });

    if (!companyId) return;

    // Adoption is measured per customer, and a user can belong to more than one
    // company — so the company rides on the events rather than on the person.
    // register() puts companyId on every event including autocapture; group()
    // is what lets PostHog aggregate by customer.
    posthog.register({ companyId });
    posthog.group("company", companyId, { name: companyName });
  }, [userId, userEmail, userFullName, companyId, companyName]);

  // Scroll stays unlocked until lg, where the controls dock beside the content
  // instead of stacking below it.
  // ITAR gate. Entity Rider acceptance is an admin action performed in the ERP,
  // so shop-floor MES users never see Screen 1 — they wait on the pending block
  // until an admin accepts, then attest their own U.S.-Person status.
  //
  // Carbon staff are exempt from the entity gate entirely (the Rider binds the
  // customer's organization, not ours), so they skip the pending block too and
  // go straight to their own attestation.
  // Enforced-MFA gate. Enrollment is an ERP-only flow, so this screen sends
  // them there rather than trying to run a QR ceremony on the shop floor.
  const mfaScreen: ReactNode = mfaEnrollmentRequired ? (
    <div className="flex flex-col items-center justify-center h-full w-full p-8">
      <div className="rounded-lg bg-card border border-border shadow-lg p-8 w-[420px] max-w-full">
        <VStack spacing={4} className="items-center">
          <Heading size="h3" className="text-center">
            <Trans>Two-factor authentication required</Trans>
          </Heading>
          <p className="text-muted-foreground tracking-tight text-sm text-center">
            <Trans>
              Your organization requires an authenticator app. Set it up in
              Carbon, then come back here.
            </Trans>
          </p>
          <Button size="lg" className="w-full" asChild>
            <a href={path.to.erpAccountSecurity}>
              <Trans>Set up in Carbon</Trans>
            </a>
          </Button>
          <Form method="post" action={path.to.logout} className="w-full">
            <Button
              type="submit"
              variant="link"
              size="sm"
              className="w-full text-muted-foreground"
            >
              <Trans>Sign out</Trans>
            </Button>
          </Form>
        </VStack>
      </div>
    </div>
  ) : null;

  let itarScreen: ReactNode = null;
  const entityBlocking =
    itarCertification.entityRequired && !itarCertification.entityCertified;
  if (
    CONTROLLED_ENVIRONMENT &&
    (entityBlocking || !itarCertification.userCertified)
  ) {
    itarScreen = entityBlocking ? (
      <ItarEntityPendingBlock logoutAction={path.to.logout} />
    ) : (
      <ItarUserCertification
        riderPdfPath={ITAR_RIDER_PDF_PATH}
        acknowledgeAction={path.to.acknowledge}
        logoutAction={path.to.logout}
      />
    );
  }

  return (
    <div className="h-dvh w-full overflow-y-auto lg:overflow-hidden">
      {/* Idle lock conceals the app (3.1.10). Not over the ITAR/MFA gates. */}
      {isIdle && !itarScreen && !mfaScreen && (
        <SessionLockOverlay
          onUnlocked={resume}
          hasPasskeyAuth={sessionTimeout.hasPasskeyAuth}
        />
      )}
      {(itarScreen ?? mfaScreen) ? (
        (itarScreen ?? mfaScreen)
      ) : (
        <CarbonProvider session={session}>
          <PrintingProvider
            value={{
              printing,
              printerRoutes,
              useMetric,
              printPath: path.to.manualPrint,
              settingsPath: path.to.printingSettings,
              settingsExternal: true
            }}
          >
            <RealtimeDataProvider>
              {company?.id && <RouteRealtime companyId={company.id} />}
              <ThemeStyleProvider value={themeStyle}>
                <SidebarProvider
                  defaultOpen={false}
                  style={themeStyle?.frame[mode]}
                >
                  <TooltipProvider>
                    <AppSidebar
                      activeEvents={activeEvents}
                      activeMaintenanceCount={activeMaintenanceCount}
                      openServiceJobCount={openServiceJobCount}
                      openMaterialRequestCount={openMaterialRequestCount}
                      company={company}
                      companies={companies}
                      canToggleConsoleMode={canToggleConsoleMode}
                      consoleMode={consoleMode}
                      location={location}
                      locations={locations}
                      openClockEntry={openClockEntry}
                      pinnedInUser={pinnedInUser}
                      timeCardEnabled={timeCardEnabled}
                      moreOpen={moreOpen}
                      onMoreOpenChange={setMoreOpen}
                    />
                    {/* From lg the shell does not scroll, so the page area stops at the
                        screen and each page's own scroller takes the overflow. It is the
                        one <main> landmark: pages render no <main> of their own. */}
                    <main
                      data-app-card
                      className={cn(
                        "flex flex-1 flex-col min-w-0 overflow-hidden bg-card md:mt-2 md:mr-2 md:mb-2 md:rounded-2xl md:border md:border-border lg:max-h-[calc(100dvh-1rem)]",
                        showTabBar && "max-md:pb-[var(--mes-tab-bar-h)]"
                      )}
                    >
                      <ShellAnnouncement
                        moveDate={systemStatus.data?.accountMoveDate}
                        announcement={systemStatus.data?.announcement}
                        // The pinned-in operator on a console, so one
                        // operator's dismissal is not everyone's.
                        userId={loaderData.effectiveUserId ?? user?.id ?? ""}
                      />
                      {page}
                    </main>
                    <MesTabBar
                      activeEvents={activeEvents}
                      activeMaintenanceCount={activeMaintenanceCount}
                      openServiceJobCount={openServiceJobCount}
                      moreOpen={moreOpen}
                      onMoreOpenChange={setMoreOpen}
                    />
                    <ShortcutHelp />
                    {user && company?.id && (
                      <AccountSettings
                        api={path.to.erpApi}
                        user={user}
                        companyId={company.id}
                        themePresets
                      />
                    )}
                    {timeCardEnabled && (
                      <Suspense fallback={null}>
                        <Await resolve={openClockEntry}>
                          {(resolved) => (
                            <TimeCardWarning
                              openClockEntry={
                                resolved?.data
                                  ? {
                                      id: resolved.data.id,
                                      clockIn: resolved.data.clockIn
                                    }
                                  : null
                              }
                            />
                          )}
                        </Await>
                      </Suspense>
                    )}
                    {scanPending && <ScanPendingOverlay />}
                    <IdleTimerCheck {...idleCheck} />
                    {consoleMode && !pinnedInUser && (
                      <PinInOverlay
                        companyId={company.companyId!}
                        locationEmployeeIds={locationEmployeeIds}
                        sessionUserId={user?.id ?? ""}
                        stationHasPin={stationHasPin}
                        hasPinnedUser={false}
                      />
                    )}
                    {consoleMode && pinnedInUser && (
                      <ConsolePill
                        user={pinnedInUser}
                        companyId={company.companyId!}
                        locationEmployeeIds={locationEmployeeIds}
                        sessionUserId={user?.id ?? ""}
                        stationHasPin={stationHasPin}
                      />
                    )}
                  </TooltipProvider>
                </SidebarProvider>
              </ThemeStyleProvider>
            </RealtimeDataProvider>
          </PrintingProvider>
        </CarbonProvider>
      )}
    </div>
  );
}

// Its own component, not part of the layout: react-aria's useLocale reads
// useIsSSR, which re-renders synchronously right after hydration. In the layout
// that re-render reached the deferred <Await> boundaries still hydrating below
// it and threw "This Suspense boundary received an update before it finished
// hydrating" (React #421) on every page load.
function ShellAnnouncement({
  moveDate,
  announcement,
  userId
}: {
  moveDate: string | null | undefined;
  announcement: ComponentProps<typeof AnnouncementBar>["announcement"];
  userId: string;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  // The account move outranks the deployment-wide announcement, and cannot
  // be dismissed: it stays until the date is cleared on the company.
  const shown = moveDate
    ? {
        id: `account-move:${moveDate}`,
        severity: "warning" as const,
        message: t`🚨 Heads up: on ${formatDate(moveDate, { dateStyle: "long" }, locale)} your account will be moved to erp.try.carbon.ms`,
        dismissible: false
      }
    : announcement;
  return (
    <AnnouncementBar
      announcement={shown}
      userId={userId}
      dismissLabel={t`Dismiss`}
      defaultLinkLabel={t`Learn more`}
    />
  );
}
