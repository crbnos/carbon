// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  assertIsPost,
  callbackValidator,
  carbonClient,
  error
} from "@carbon/auth";
import { refreshAccessToken } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { setCompanyId } from "@carbon/auth/company.server";
import { userHasVerifiedTotpFactor } from "@carbon/auth/mfa.server";
import {
  isSelfSignupBlockedForEmail,
  SELF_SIGNUP_BLOCKED_MESSAGE
} from "@carbon/auth/self-signup.server";
import {
  destroyAuthSession,
  flash,
  getAuthSession,
  setAuthSession,
  setPendingMfaSession
} from "@carbon/auth/session.server";
import { getUserByEmail } from "@carbon/auth/users.server";
import {
  deleteJitSsoUser,
  getSsoConnectionByProviderId,
  getSsoProviderIdFromSession,
  isSsoEnabled,
  isSsoRequiredForEmail
} from "@carbon/ee/sso.server";
import { validator } from "@carbon/form";
import { AccountLockout, redis, SIGN_IN_CODE_LOCKOUT_PREFIX } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  CarbonPulse,
  VStack
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  data,
  Link,
  useFetcher,
  useLocation,
  useSearchParams
} from "react-router";
import { getDatabaseClient } from "#/services/database.server";
import { path } from "#/utils/path";

const logger = getLogger("mes", "callback");

export async function loader({ request }: LoaderFunctionArgs) {
  const authSession = await getAuthSession(request);

  if (authSession) await destroyAuthSession(request);

  return {};
}

export async function action({ request }: ActionFunctionArgs) {
  assertIsPost(request);

  const validation = await validator(callbackValidator).validate(
    await request.formData()
  );

  if (validation.error) {
    return data(error(validation.error, "Invalid callback form"), {
      status: 400
    });
  }

  const { refreshToken, userId, redirectTo } = validation.data;
  const serviceRole = getCarbonServiceRole();
  const companies = await serviceRole
    .from("userToCompany")
    .select("companyId, ...company(companyGroupId)")
    .eq("userId", userId);

  const firstCompany = companies.data?.[0] as
    | { companyId: string; companyGroupId: string | null }
    | undefined;
  const companyId = firstCompany?.companyId;
  const companyGroupId = firstCompany?.companyGroupId ?? "";

  const authSession = await refreshAccessToken(
    refreshToken,
    companyId,
    companyGroupId
  );

  if (!authSession) {
    return redirect(
      path.to.root,
      await flash(request, error(null, "Invalid refresh token"))
    );
  }

  // The form's `userId` is caller-supplied: the membership read above, the SSO
  // lookup and the self-signup gate below all key on it. Only the refresh
  // token proves identity, so a `userId` that is not the token's owner would
  // stamp another user's company onto this session — refuse it.
  if (authSession.userId !== userId) {
    logger.warning("Callback userId does not match the refresh token's user", {
      userId,
      sessionUserId: authSession.userId
    });
    return redirect(
      path.to.root,
      await flash(request, error(null, "Invalid refresh token"))
    );
  }

  // ── SSO branch ─────────────────────────────────────────────────────────
  // Mirrors the ERP callback's enforcement (provider → company binding +
  // registered email domain), but MES runs no invite migration: a first SSO
  // login must happen in the ERP, which owns the invite-accept transaction.
  // Outside Enterprise the classification (and its admin API call) is skipped.
  let ssoProviderId: string | null = null;
  if (isSsoEnabled()) {
    const authUser = await serviceRole.auth.admin.getUserById(userId);
    ssoProviderId = authUser.data?.user
      ? getSsoProviderIdFromSession(authSession.accessToken, authUser.data.user)
      : null;
  }

  if (ssoProviderId) {
    const connection = await getSsoConnectionByProviderId(
      serviceRole,
      ssoProviderId
    );
    if (!connection.data) {
      if (connection.error) {
        logger.error("Failed to read the SAML SSO connection", {
          ssoProviderId,
          error: connection.error
        });
      }
      return redirect(
        path.to.root,
        await flash(
          request,
          error(
            null,
            "SAML SSO connection is not active. Contact your administrator."
          )
        )
      );
    }

    const memberships = companies.data ?? [];

    const emailDomain = authSession.email.split("@")[1]?.toLowerCase() ?? "";
    if (!connection.data.domains.includes(emailDomain)) {
      // As in the ERP callback: remove the JIT-created user, or its profile
      // row makes the email un-invitable.
      if (memberships.length === 0) {
        await deleteJitSsoUser(serviceRole, getDatabaseClient(), {
          userId,
          accessToken: authSession.accessToken
        });
      }
      return redirect(
        path.to.root,
        await flash(
          request,
          error(
            null,
            "SAML SSO sign-in rejected: this email domain is not registered for your company's SAML SSO connection."
          )
        )
      );
    }

    const ssoCompanyId = connection.data.companyId;
    const isMember = memberships.some((c) => c.companyId === ssoCompanyId);
    if (!isMember) {
      // An invited user keeps the account the ERP sign-in will accept the
      // invite into; anyone else is a JIT user nothing will ever claim.
      if (memberships.length === 0) {
        const invite = await serviceRole
          .from("invite")
          .select("id")
          .ilike(
            "email",
            authSession.email.replace(/[\\%_]/g, (match) => `\\${match}`)
          )
          .eq("companyId", ssoCompanyId)
          .is("acceptedAt", null)
          .is("revokedAt", null)
          .limit(1);
        if (!invite.error && !invite.data?.length) {
          await deleteJitSsoUser(serviceRole, getDatabaseClient(), {
            userId,
            accessToken: authSession.accessToken
          });
        }
      }
      return redirect(
        path.to.root,
        await flash(
          request,
          error(
            null,
            "Complete your first SAML SSO sign-in in Carbon ERP, then return here."
          )
        )
      );
    }

    const ssoCompany = await serviceRole
      .from("company")
      .select("companyGroupId")
      .eq("id", ssoCompanyId)
      .maybeSingle();
    authSession.companyId = ssoCompanyId;
    authSession.companyGroupId = ssoCompany.data?.companyGroupId ?? "";
    // The IdP owns MFA in this company (`ssoOwnsMfa`), including controlled
    // environments (user decision — attestation shifts to the IdP policy).
    authSession.ssoProviderId = ssoProviderId;
    authSession.ssoCompanyId = ssoCompanyId;

    await new AccountLockout({ redis }).reset(authSession.email);
    await new AccountLockout({
      redis,
      prefix: SIGN_IN_CODE_LOCKOUT_PREFIX
    }).reset(authSession.email);

    const ssoSessionCookie = await setAuthSession(request, { authSession });
    return redirect(redirectTo || path.to.authenticatedRoot, {
      headers: [
        ["Set-Cookie", ssoSessionCookie],
        ["Set-Cookie", setCompanyId(ssoCompanyId)]
      ]
    });
  }

  const user = await getUserByEmail(authSession.email);

  if (user?.data) {
    // Self-signup blocklist (Cloud only). OAuth (Google/Azure) has no pre-create
    // seam — GoTrue creates the auth user and the `create_public_user` trigger
    // fires before this action runs — so the callback is where we refuse it,
    // mirroring the ERP callback. Only a GENUINE self-signup is refused: a user
    // who already belongs to a company, or who holds a pending invite, is never
    // a self-signup. We simply decline to mint a session and leave the inert,
    // membership-less account; there is nothing to tear down.
    const memberships = companies.data ?? [];
    if (
      memberships.length === 0 &&
      isSelfSignupBlockedForEmail(authSession.email)
    ) {
      // ilike for the case fold only — escape LIKE metacharacters so %/_ in an
      // address can never act as wildcards and match someone else's invite.
      const invitePattern = authSession.email.replace(
        /[\\%_]/g,
        (match) => `\\${match}`
      );
      const pendingInvite = await serviceRole
        .from("invite")
        .select("id")
        .ilike("email", invitePattern)
        .is("acceptedAt", null)
        .is("revokedAt", null)
        .limit(1);

      if (!pendingInvite.data?.length) {
        return redirect(
          path.to.root,
          await flash(request, error(null, SELF_SIGNUP_BLOCKED_MESSAGE))
        );
      }
    }

    // Require-SSO gate: this is the non-SSO path (magic link, Google/Azure
    // OAuth, magic links minted elsewhere) — a covered + enforced domain may
    // only authenticate via SSO, so refuse before any session state is minted.
    if (await isSsoRequiredForEmail(serviceRole, authSession.email)) {
      return redirect(
        path.to.root,
        await flash(
          request,
          error(
            null,
            "Your organization requires single sign-on. Sign in with your work email to continue."
          )
        )
      );
    }

    // Genuine login (magic-link / OAuth first factor verified) — clear any
    // accumulated per-account lockout state (NIST 3.1.8 reset-on-success). Runs
    // before the TOTP gate so an MFA-enrolled user's counter clears too.
    await new AccountLockout({ redis }).reset(authSession.email);
    await new AccountLockout({
      redis,
      prefix: SIGN_IN_CODE_LOCKOUT_PREFIX
    }).reset(authSession.email);

    // TOTP gate: park the tokens in the pending-MFA key and challenge before
    // any full session cookie exists. The /mfa action mints the real session.
    if (await userHasVerifiedTotpFactor(authSession.userId)) {
      const pendingCookie = await setPendingMfaSession(request, {
        authSession,
        redirectTo
      });
      return redirect(path.to.mfa, {
        headers: [["Set-Cookie", pendingCookie]]
      });
    }

    const sessionCookie = await setAuthSession(request, {
      authSession
    });
    const companyIdCookie = setCompanyId(authSession.companyId);
    return redirect(redirectTo || path.to.authenticatedRoot, {
      headers: [
        ["Set-Cookie", sessionCookie],
        ["Set-Cookie", companyIdCookie]
      ]
    });
  } else {
    if (user?.error) {
      logger.error("Failed to read the signed-in user", {
        userId: authSession.userId,
        error: user.error
      });
    }
    return redirect(
      path.to.root,
      await flash(request, error(null, "User not found"))
    );
  }
}

export default function AuthCallback() {
  const fetcher = useFetcher<{}>();
  const isAuthenticating = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const { hash } = useLocation();
  const [searchParams] = useSearchParams();
  const redirectTo = searchParams.get("redirectTo") ?? undefined;

  useEffect(() => {
    const hashParams = new URLSearchParams(hash.slice(1));
    const errorDescription = hashParams.get("error_description");
    if (errorDescription) {
      setError(decodeURIComponent(errorDescription.replace(/\+/g, " ")));
    }
  }, [hash]);

  useEffect(() => {
    const {
      data: { subscription }
    } = carbonClient.auth.onAuthStateChange((event, session) => {
      if (
        ["SIGNED_IN", "INITIAL_SESSION"].includes(event) &&
        !isAuthenticating.current
      ) {
        isAuthenticating.current = true;

        const refreshToken = session?.refresh_token;
        const userId = session?.user.id;

        if (!refreshToken || !userId) return;

        const formData = new FormData();
        formData.append("refreshToken", refreshToken);
        formData.append("userId", userId);
        if (redirectTo) formData.append("redirectTo", redirectTo);

        fetcher.submit(formData, { method: "post" });
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [fetcher, redirectTo]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background">
      {error ? (
        <div className="rounded-lg p-8 mt-8 w-[380px]">
          <VStack spacing={4}>
            <Alert variant="destructive">
              <LuTriangleAlert className="h-4 w-4" />
              <AlertTitle>
                <Trans>Error</Trans>
              </AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
            {error.includes("expired") && (
              <>
                <p className="text-sm text-muted-foreground">
                  <Trans>
                    But don't worry. You can use the forgot password flow to
                    request a new magic link.
                  </Trans>
                </p>
                <Button size="lg" asChild className="w-full">
                  <Link to={path.to.login}>
                    <Trans>Login</Trans>
                  </Link>
                </Button>
              </>
            )}
          </VStack>
        </div>
      ) : (
        <CarbonPulse />
      )}
    </div>
  );
}
