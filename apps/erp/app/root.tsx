// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import "./zod.client";
import { CONTROLLED_ENVIRONMENT, error, getBrowserEnv } from "@carbon/auth";
import { flashClientMiddleware } from "@carbon/auth/middleware/flash.client";
import {
  flashHeadersContext,
  flashMiddleware,
  flashResultContext
} from "@carbon/auth/middleware/flash.server";
import { formBodyMiddleware } from "@carbon/auth/middleware/form-body.server";
import { maintenanceMiddleware } from "@carbon/auth/middleware/maintenance.server";
import { securityMiddleware } from "@carbon/auth/middleware/security.server";
import { QUERY_DEVTOOLS as showQueryDevtools } from "@carbon/env";
import { validator } from "@carbon/form";
import { LocaleProvider, resolveLanguage } from "@carbon/locale";
import { requestMiddleware } from "@carbon/logger/middleware.server";
import { timedMiddleware } from "@carbon/logger/tracing.server";
import { createInvalidationMiddleware } from "@carbon/query/cache";
import {
  OperatingSystemContextProvider,
  Toaster,
  TooltipProvider,
  useMode,
  useThemeContent,
  useUiScale,
  ViewportProvider
} from "@carbon/react";
import { AppState } from "@carbon/react/AppState";
import { DocumentHiddenMotion } from "@carbon/react/DocumentHidden";
import { RootErrorBoundary } from "@carbon/react/ErrorBoundary";
import { RouteAnnouncer } from "@carbon/react/RouteAnnouncer";
import { faviconLinks } from "@carbon/utils/favicon";
import { getPreferenceHeaders } from "@carbon/utils/headers";
import { colorSchemeHintScript } from "@carbon/utils/mode";
import { prefetchCacheMiddleware } from "@carbon/utils/prefetch";
import { rootShouldRevalidate } from "@carbon/utils/revalidate";
import { themeByName } from "@carbon/utils/themes";
import { modeValidator, themeColorValidator } from "@carbon/utils/types";
import type { UiScale } from "@carbon/utils/ui-scale";
import {
  DENSITY_COOKIE,
  densityValidator,
  TEXT_SIZE_COOKIE,
  textSizeValidator,
  uiScaleStyle
} from "@carbon/utils/ui-scale";
import { getViewportHint } from "@carbon/utils/viewport";
import { I18nProvider } from "@react-aria/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { Analytics } from "@vercel/analytics/react";
import { MotionConfig } from "motion/react";
import type React from "react";
import { useContext, useEffect, useState } from "react";
import type {
  ActionFunctionArgs,
  LinksFunction,
  LoaderFunctionArgs,
  MetaFunction,
  ShouldRevalidateFunction
} from "react-router";
import {
  data,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  UNSAFE_FrameworkContext,
  useLoaderData,
  useLocation,
  useMatches
} from "react-router";
import SonnerStyle from "sonner/dist/styles.css?url";
import { preloadCatalog, useCatalog } from "~/services/lingui";
import {
  getMode,
  getUiScale,
  setMode,
  setUiScale
} from "~/services/mode.server";
import Background from "~/styles/background.css?url";
import NProgress from "~/styles/nprogress.css?url";
import Tailwind from "~/styles/tailwind.css?url";
import type { Handle } from "~/utils/handle";
import "@carbon/lib/shims";
import { path } from "~/utils/path";
import type { Route } from "./+types/root";
import { getTheme, setTheme } from "./services/theme.server";

export const middleware = timedMiddleware({
  // First: the request scope (context, request id, access log).
  request: requestMiddleware,
  security: securityMiddleware,
  // After security, so the 503 still carries the nonce and security headers.
  maintenance: maintenanceMiddleware,
  formBody: formBodyMiddleware,
  flash: flashMiddleware,
  prefetchCache: prefetchCacheMiddleware
});
export const clientMiddleware = [
  flashClientMiddleware,
  createInvalidationMiddleware({
    getCache: () => window.clientCache,
    // The root action only writes appearance cookies: no cached data changed.
    skipPaths: [path.to.refreshSession, path.to.root]
  })
];

export const links: LinksFunction = () => {
  return [
    { href: Tailwind, rel: "stylesheet" },
    { href: Background, rel: "stylesheet" },
    { href: NProgress, rel: "stylesheet" },
    { href: SonnerStyle, rel: "stylesheet" },
    ...faviconLinks
  ];
};

export const meta: MetaFunction = ({ error }) => {
  return [
    {
      title: error ? "Carbon | Error" : "Carbon"
    }
  ];
};

/**
 * Root data is cookies + env + the flash result. A same-pathname GET (table
 * filter, sort, page, useRevalidator from realtime hooks) can change none of
 * it; actions still revalidate so the flash toast is surfaced.
 */
export const shouldRevalidate: ShouldRevalidateFunction = rootShouldRevalidate;

export async function loader({ request, context }: LoaderFunctionArgs) {
  const {
    AUTH_PROVIDERS,
    CARBON_EDITION,
    CARBON_API_URL,
    CARBON_SLACK_ENABLED,
    CONTROLLED_ENVIRONMENT,
    ERP_URL,
    GOOGLE_PLACES_API_KEY,
    JIRA_CLIENT_ID,
    LOG_LEVEL,
    MES_URL,
    NODE_ENV,
    ONSHAPE_CLIENT_ID,
    GOOGLE_CLIENT_ID,
    ONSHAPE_V2_CLIENT_ID,
    POSTHOG_API_HOST,
    POSTHOG_PROJECT_PUBLIC_KEY,
    QUERY_DEVTOOLS,
    QUICKBOOKS_CLIENT_ID,
    RAMP_CLIENT_ID,
    STRIPE_CONNECT_ENABLED,
    SUPABASE_ANON_KEY,
    SUPABASE_URL,
    TENANT_TYPE,
    DEFAULT_LANGUAGE,
    VERCEL_ENV,
    VERCEL_URL,
    XERO_CLIENT_ID
  } = getBrowserEnv();

  const preferences = getPreferenceHeaders(request);
  const appLanguage = resolveLanguage(preferences.locale);
  await preloadCatalog(appLanguage);

  return data(
    {
      env: {
        AUTH_PROVIDERS,
        CARBON_API_URL,
        CARBON_EDITION,
        CARBON_SLACK_ENABLED,
        CONTROLLED_ENVIRONMENT,
        DEFAULT_LANGUAGE,
        ERP_URL,
        GOOGLE_CLIENT_ID,
        GOOGLE_PLACES_API_KEY,
        JIRA_CLIENT_ID,
        LOG_LEVEL,
        MES_URL,
        NODE_ENV,
        ONSHAPE_CLIENT_ID,
        ONSHAPE_V2_CLIENT_ID,
        POSTHOG_API_HOST,
        POSTHOG_PROJECT_PUBLIC_KEY,
        QUERY_DEVTOOLS,
        QUICKBOOKS_CLIENT_ID,
        RAMP_CLIENT_ID,
        STRIPE_CONNECT_ENABLED,
        SUPABASE_ANON_KEY,
        SUPABASE_URL,
        TENANT_TYPE,
        VERCEL_ENV,
        VERCEL_URL,
        XERO_CLIENT_ID
      },
      ...getMode(request),
      ...getUiScale(request),
      viewport: getViewportHint(request),
      preferences: getPreferenceHeaders(request),
      result: context.get(flashResultContext),
      theme: getTheme(request)
    },
    {
      headers: context.get(flashHeadersContext) ?? undefined
    }
  );
}

export async function action({ request }: ActionFunctionArgs) {
  const contentType = request.headers.get("content-type") ?? "";
  if (
    !contentType.includes("multipart/form-data") &&
    !contentType.includes("application/x-www-form-urlencoded")
  ) {
    return data({ error: "Invalid content type" }, { status: 400 });
  }

  const formData = await request.formData();

  // The account settings Appearance pane posts its theme color here too.
  if (formData.has("theme")) {
    const themeValidation =
      await validator(themeColorValidator).validate(formData);
    if (themeValidation.error) {
      return data(error(themeValidation.error, "Invalid theme"), {
        status: 400
      });
    }
    return data(
      {},
      {
        headers: setTheme(themeValidation.data.theme, { inApp: true })
      }
    );
  }

  // The Appearance pane posts its text size and density here too.
  if (formData.has("textSize")) {
    const textSizeValidation =
      await validator(textSizeValidator).validate(formData);
    if (textSizeValidation.error) {
      return data(error(textSizeValidation.error, "Invalid text size"), {
        status: 400
      });
    }
    return data(
      {},
      {
        headers: {
          "Set-Cookie": setUiScale(
            TEXT_SIZE_COOKIE,
            textSizeValidation.data.textSize
          )
        }
      }
    );
  }

  if (formData.has("density")) {
    const densityValidation =
      await validator(densityValidator).validate(formData);
    if (densityValidation.error) {
      return data(error(densityValidation.error, "Invalid density"), {
        status: 400
      });
    }
    return data(
      {},
      {
        headers: {
          "Set-Cookie": setUiScale(
            DENSITY_COOKIE,
            densityValidation.data.density
          )
        }
      }
    );
  }

  const validation = await validator(modeValidator).validate(formData);

  if (validation.error) {
    return data(error(validation.error, "Invalid mode"), {
      status: 400
    });
  }

  return data(
    {},
    {
      headers: { "Set-Cookie": setMode(validation.data.mode) }
    }
  );
}

export function Document({
  children,
  lang = "en",
  mode = "light",
  theme = "zinc",
  uiScale,
  themeContent,
  env
}: {
  children: React.ReactNode;
  lang?: string;
  mode?: "light" | "dark";
  theme?: string;
  uiScale?: UiScale;
  themeContent?: Record<string, string>;
  env?: Record<string, unknown>;
}) {
  const nonce = useContext(UNSAFE_FrameworkContext)?.nonce;
  const selectedTheme = themeByName(theme);

  // Create style objects for both light and dark modes
  const lightVars: Record<string, string> = {};
  const darkVars: Record<string, string> = {};

  Object.entries(selectedTheme.cssVars.light).forEach(([key, value]) => {
    lightVars[`--${key}`] = `${value}`;
  });
  Object.entries(selectedTheme.cssVars.dark).forEach(([key, value]) => {
    darkVars[`--${key}`] = `${value}`;
  });

  // Combine the styles with proper selectors
  const themeStyle = {
    ...(mode === "light" ? lightVars : darkVars),
    ...themeContent,
    "--radius": "0.4375rem",
    ...(uiScale ? uiScaleStyle(uiScale) : {})
  } as React.CSSProperties;

  return (
    <html
      lang={lang}
      className={`${mode} h-full overflow-x-hidden`}
      style={themeStyle}
    >
      <head>
        <meta charSet="utf-8" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover"
        />
        {/* Before any paint: records the OS color scheme for a `system` user
            and reloads once if the server rendered the wrong mode. */}
        <script
          nonce={nonce}
          suppressHydrationWarning
          dangerouslySetInnerHTML={{ __html: colorSchemeHintScript }}
        />
        <Meta />
        <Links />
      </head>
      <body className="h-full bg-background antialiased selection:bg-primary/10 selection:text-primary">
        {children}
        {/* Injected before <Scripts /> so `window.env` is populated before the
            client entry module loads. Rendered here (not in <App />) so error
            pages get it too — the client Supabase client reads SUPABASE_URL from
            window.env at module load and otherwise crashes hydration. */}
        {env ? (
          <script
            // Server render only: on the client the nonce is undefined (and browsers hide it).
            nonce={nonce}
            suppressHydrationWarning
            dangerouslySetInnerHTML={{
              __html: `window.env = ${JSON.stringify(env)};`
            }}
          />
        ) : null}
        <Toaster position="bottom-right" visibleToasts={5} />
        <ScrollRestoration />
        <Scripts />
        {!CONTROLLED_ENVIRONMENT &&
          import.meta.env.PROD &&
          import.meta.env.VITE_VERCEL_ENV && <Analytics />}
      </body>
    </html>
  );
}

/**
 * The query devtools button floats over form controls, so a browser driven by
 * automation (`navigator.webdriver`) does not get it. Developers still do,
 * unless `QUERY_DEVTOOLS=false` is set in `.env`.
 */
function QueryDevtools() {
  const [automated, setAutomated] = useState(true);
  useEffect(() => {
    setAutomated(navigator.webdriver === true);
  }, []);
  if (automated || !showQueryDevtools) return null;
  return <ReactQueryDevtools buttonPosition="bottom-right" />;
}

export default function App() {
  const loaderData = useLoaderData<typeof loader>();
  const env = loaderData?.env ?? {};
  const theme = loaderData?.theme ?? "zinc";
  const prefs = loaderData?.preferences;
  const appLanguage = resolveLanguage(prefs.locale);
  const catalog = useCatalog(appLanguage);
  const userMode = useMode();
  const uiScale = useUiScale();
  const { search } = useLocation();
  const hostMode = useMatches()
    .map((match) => (match.handle as Handle | undefined)?.hostMode)
    .find((value) => value !== undefined);
  const mode = hostMode ? hostMode(new URLSearchParams(search)) : userMode;
  const themeContent = useThemeContent(mode);

  // One client for both consumers: the imperative `window.clientCache`
  // read-through convention (clientLoader/cachedApiQuery) and hook-based
  // useQuery (e.g. the viewer's useOptimizedModel) via the provider below.
  // Created in a state initializer (not useMount) so the provider has it on
  // first render; per-query options override the infinite defaults.
  const [queryClient] = useState(() => {
    if (typeof window !== "undefined" && window.clientCache) {
      return window.clientCache;
    }
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          gcTime: Infinity,
          refetchOnWindowFocus: false,
          staleTime: Infinity
        }
      }
    });
    if (typeof window !== "undefined") {
      window.clientCache = client;
    }
    return client;
  });

  return (
    <QueryClientProvider client={queryClient}>
      <OperatingSystemContextProvider platform={prefs.platform}>
        <ViewportProvider initialViewport={loaderData?.viewport ?? "desktop"}>
          <LocaleProvider locale={appLanguage} catalog={catalog}>
            <I18nProvider locale={prefs.locale}>
              <TooltipProvider>
                <MotionConfig reducedMotion="user">
                  <Document
                    mode={mode}
                    theme={theme}
                    uiScale={uiScale}
                    themeContent={themeContent}
                    lang={appLanguage}
                    env={env}
                  >
                    <Outlet />
                    {/* Tells end-to-end tests when the page is hydrated. */}
                    <AppState />
                    {/* Says which page opened and moves focus to it on navigation. */}
                    <RouteAnnouncer />
                    {/* Closed menus and dialogs unmount at once in a hidden tab. */}
                    <DocumentHiddenMotion />
                    {/* Renders nothing outside development or in an automated browser. */}
                    <QueryDevtools />
                  </Document>
                </MotionConfig>
              </TooltipProvider>
            </I18nProvider>
          </LocaleProvider>
        </ViewportProvider>
      </OperatingSystemContextProvider>
    </QueryClientProvider>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  // The ErrorBoundary renders in place of <App />, so it needs its own
  // <Document> shell (html/head/scripts + theme vars). The VOID//SYS screen is
  // dark by design, so force dark mode regardless of the user's preference.
  // Inject `window.env` so the client can hydrate: the Supabase client reads
  // SUPABASE_URL from window.env at module load and otherwise throws
  // "supabaseUrl is required", aborting hydration (leaving this screen static).
  // Use getBrowserEnv() rather than root loader data — the latter is undefined
  // in a no-match (404) boundary.
  return (
    <Document mode="dark" env={getBrowserEnv()}>
      <RootErrorBoundary error={error} />
      {/* A test reads the page as idle once it shows the router's location. */}
      <AppState />
    </Document>
  );
}
