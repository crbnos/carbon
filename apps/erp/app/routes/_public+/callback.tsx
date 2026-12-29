// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  assertIsPost,
  callbackValidator,
  carbonClient,
  error,
  getCarbon
} from "@carbon/auth";
import { refreshAccessToken } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { getCompanyId, setCompanyId } from "@carbon/auth/company.server";
import { userHasVerifiedTotpFactor } from "@carbon/auth/mfa.server";
import {
  isPlatformSignupDisabled,
  isSelfSignupBlockedForEmail,
  PLATFORM_SIGNUP_DISABLED_MESSAGE,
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
  isSsoRequiredForEmail,
  linkSsoIdentityToUser,
  migrateUserToSso
} from "@carbon/ee/sso.server";
import { validator } from "@carbon/form";
import { AccountLockout, redis, SIGN_IN_CODE_LOCKOUT_PREFIX } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  CarbonPulse,
  VStack
} from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { LuTriangleAlert } from "react-icons/lu";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data, useFetcher, useLocation, useSearchParams } from "react-router";
import {
  getCompanies,
  getEmployeeCompanies
} from "~/modules/settings/settings.service";
import { acceptInvite } from "~/modules/users/users.service";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

const logger = getLogger("erp", "callback");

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

  // Pre-session: no user-authed client yet, so query memberships with the
  // service role. Prefer an employee company as the active one; fall back to
  // any membership so auth/RLS can deny a pure portal user later.
  const employeeLookup = await getEmployeeCompanies(serviceRole, userId);
  const employeeCompanies = employeeLookup.data ?? [];
  const companyLookup = employeeCompanies.length
    ? null
    : await getCompanies(serviceRole, userId);
  const pickable = employeeCompanies.length
    ? employeeCompanies
    : (companyLookup?.data ?? []);
  // A failed read is not "no company": nothing is accepted on its say-so.
  const membershipKnown = !employeeLookup.error && !companyLookup?.error;
  if (!membershipKnown) {
    logger.error("Failed to read memberships on sign-in", {
      error: employeeLookup.error ?? companyLookup?.error,
      userId
    });
  }

  const cookieCompanyId = getCompanyId(request);
  const match =
    pickable.find((c) => c.companyId === cookieCompanyId) ?? pickable[0];
  const companyId = match?.companyId ?? undefined;
  const companyGroupId = match?.companyGroupId ?? "";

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

  // `userId` is caller-supplied; the refresh token is the only proof of
  // identity. Everything above (the company pick) and below (SSO
  // classification, JIT cleanup) keys on `userId`, so refuse a form whose
  // `userId` is not the token's own user.
  if (authSession.userId !== userId) {
    logger.error("Callback userId does not match the refresh token's user", {
      userId,
      tokenUserId: authSession.userId
    });
    return redirect(
      path.to.root,
      await flash(request, error(null, "Invalid refresh token"))
    );
  }

  // ── SSO branch ─────────────────────────────────────────────────────────
  // A SAML session is company-bound by its provider. Enforce the
  // provider → company binding and the asserted email's registered domain
  // BEFORE anything is attached — GoTrue's own checks are not trusted here —
  // then run the invite-first migration on a first login. Every non-SSO
  // session falls through to the unchanged path below. Outside Enterprise the
  // classification (and its admin API call) is skipped entirely.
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
        logger.error("Failed to read the SAML SSO connection on sign-in", {
          error: connection.error,
          userId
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

    const memberships =
      (
        await serviceRole
          .from("userToCompany")
          .select("companyId")
          .eq("userId", userId)
      ).data ?? [];

    const emailDomain = authSession.email.split("@")[1]?.toLowerCase() ?? "";
    if (!connection.data.domains.includes(emailDomain)) {
      // The IdP asserted an email outside its registered domains. Never
      // attach it; remove the JIT-created orphan — auth user AND the
      // trigger-created profile rows — so a retry (or a later invite for
      // this email) starts clean.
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

    // Link-instead-of-archive: when an ACTIVE account already owns this
    // email, move the SAML identity onto it and continue as that account —
    // nothing is deactivated, and magic link keeps working. Safe because the
    // domain check above bound this assertion to the connection's registered
    // domains. The duplicate auth user GoTrue just created is deleted; its
    // tokens die with it, so a fresh session is minted server-side.
    const existingUser = (
      await serviceRole
        .from("user")
        .select("id")
        .eq("email", authSession.email.toLowerCase())
        .neq("id", userId)
        .eq("active", true)
        .maybeSingle()
    ).data;

    if (existingUser) {
      const linked = await linkSsoIdentityToUser(getDatabaseClient(), {
        fromUserId: userId,
        toUserId: existingUser.id
      });
      if (linked.error) {
        logger.error("Failed to link the SAML SSO identity on sign-in", {
          error: linked.error,
          userId
        });
        return redirect(
          path.to.root,
          await flash(
            request,
            error(
              null,
              "SAML SSO sign-in failed while linking your account. Contact your administrator."
            )
          )
        );
      }
      await serviceRole.auth.admin.deleteUser(userId);

      // Server-side magic-link redemption for the linked account — the
      // token hash never leaves this request and no email is sent.
      const link = await serviceRole.auth.admin.generateLink({
        type: "magiclink",
        email: authSession.email
      });
      const tokenHash = link.data?.properties?.hashed_token;
      const verified = tokenHash
        ? await getCarbon().auth.verifyOtp({
            type: "magiclink",
            token_hash: tokenHash
          })
        : null;
      const linkedSession = verified?.data?.session?.refresh_token
        ? await refreshAccessToken(
            verified.data.session.refresh_token,
            ssoCompanyId,
            ""
          )
        : null;
      if (!linkedSession) {
        // The identity IS linked — the next SSO attempt resolves directly
        // to the existing account, so this is self-healing.
        if (link.error ?? verified?.error) {
          logger.error("Failed to mint a session for the linked SSO account", {
            error: link.error ?? verified?.error,
            userId
          });
        }
        return redirect(
          path.to.root,
          await flash(
            request,
            error(
              null,
              "Your single sign-on identity was linked. Sign in with your work email again to continue."
            )
          )
        );
      }
      Object.assign(authSession, linkedSession);
      const linkedMemberships =
        (
          await serviceRole
            .from("userToCompany")
            .select("companyId")
            .eq("userId", authSession.userId)
        ).data ?? [];
      memberships.length = 0;
      memberships.push(...linkedMemberships);
    }

    const isMember = memberships.some((m) => m.companyId === ssoCompanyId);

    if (!isMember) {
      // ilike for the case fold only (invite emails are stored as typed, the
      // asserted email is lowercased) — escape LIKE metacharacters so %/_ in
      // an address can never act as wildcards and match someone else's invite.
      const inviteEmailPattern = authSession.email.replace(
        /[\\%_]/g,
        (match) => `\\${match}`
      );
      const invite = await serviceRole
        .from("invite")
        .select("id, companyId, role, permissions")
        .ilike("email", inviteEmailPattern)
        .eq("companyId", ssoCompanyId)
        .is("acceptedAt", null)
        .is("revokedAt", null)
        .maybeSingle();

      if (!invite.data) {
        // Only ever delete the throwaway duplicate — never a linked account.
        // The whole throwaway goes: auth user plus its trigger-created
        // profile rows, or the leftover profile makes the email un-invitable.
        if (memberships.length === 0 && authSession.userId === userId) {
          await deleteJitSsoUser(serviceRole, getDatabaseClient(), {
            userId,
            accessToken: authSession.accessToken
          });
        }
        if (invite.error) {
          logger.error("Failed to look up the SAML SSO invite on sign-in", {
            error: invite.error,
            userId
          });
        }
        return redirect(
          path.to.root,
          await flash(
            request,
            error(
              null,
              `SAML SSO sign-in succeeded but no invite exists for ${authSession.email}. Contact your administrator.`
            )
          )
        );
      }

      const migration = await migrateUserToSso(
        getDatabaseClient(),
        serviceRole,
        {
          newUserId: authSession.userId,
          email: authSession.email,
          companyId: ssoCompanyId,
          invite: invite.data
        }
      );

      if (migration.error) {
        logger.error("Failed to activate the SAML SSO account on sign-in", {
          error: migration.error,
          userId
        });
        return redirect(
          path.to.root,
          await flash(
            request,
            error(
              null,
              "SAML SSO sign-in failed while activating your account. Contact your administrator."
            )
          )
        );
      }
    }

    // Bind the session to the connection's company (a first login just
    // created the membership, so the pre-session company resolution above
    // could not have seen it).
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
    // Self-signup blocklist (Cloud only). The email/password path refuses a
    // free/disposable domain in login.tsx and verify.tsx BEFORE the account is
    // created; OAuth (Google/Azure) has no such seam — GoTrue creates the auth
    // user and the `create_public_user` trigger fires before this action runs —
    // so the callback is where we refuse it. Only a GENUINE self-signup is
    // refused: a user who already belongs to a company (`pickable`), or who is
    // holding a pending invite, is never a self-signup, so an existing gmail
    // employee or an invited gmail contractor is unaffected. We simply decline
    // to mint a session and leave the account: with no company it can access
    // nothing, and a later legitimate invite reuses the same row
    // (createEmployeeAccount), so there is nothing to tear down.
    // The platform toggle closes this same OAuth seam: GoTrue exempts
    // nothing here (the auth user already exists by the time this action
    // runs), so a no-company, no-invite arrival is a self-signup however
    // it authenticated.
    //
    // Except the first arrival on an empty instance. The seed creates the
    // instance admin (ADMIN_EMAIL) with no company on purpose — onboarding
    // is where they make the first one — so refusing a company-less user
    // here locked every fresh self-hosted install out of its own front
    // door. It is safe to let through: with sign-ups disabled, GoTrue only
    // holds accounts made server-side, and before any company exists the
    // seed's is the only one.
    const platformClosed =
      pickable.length === 0 &&
      (await isPlatformSignupDisabled()) &&
      (await instanceHasCompany(serviceRole));
    if (
      platformClosed ||
      (pickable.length === 0 && isSelfSignupBlockedForEmail(authSession.email))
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
          await flash(
            request,
            error(
              null,
              platformClosed
                ? PLATFORM_SIGNUP_DISABLED_MESSAGE
                : SELF_SIGNUP_BLOCKED_MESSAGE
            )
          )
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

    // An invitee who signs in from the sign-in page, not the invite's Accept
    // button, arrives with no company and the invite still open, and the
    // shell sends a company-less user to onboarding. Signing in proved the
    // invited address, so accept the invite here, as the SSO path does.
    if (pickable.length === 0 && membershipKnown) {
      const pendingInvite = await serviceRole
        .from("invite")
        .select("code")
        .ilike(
          "email",
          authSession.email.replace(/[\\%_]/g, (match) => `\\${match}`)
        )
        .is("acceptedAt", null)
        .is("revokedAt", null)
        .order("createdAt", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (pendingInvite.error) {
        logger.error("Failed to look up a pending invite on sign-in", {
          error: pendingInvite.error,
          userId: authSession.userId
        });
      }

      if (pendingInvite.data) {
        const accept = await acceptInvite(
          serviceRole,
          getDatabaseClient(),
          pendingInvite.data.code,
          authSession.email,
          request
        ).catch((err: unknown) => ({
          data: null,
          error: { message: String(err) }
        }));

        if (accept.data) {
          const company = await serviceRole
            .from("company")
            .select("companyGroupId")
            .eq("id", accept.data.companyId)
            .maybeSingle();
          authSession.companyId = accept.data.companyId;
          authSession.companyGroupId = company.data?.companyGroupId ?? "";
        } else {
          logger.error("Failed to accept a pending invite on sign-in", {
            error: accept.error,
            userId: authSession.userId
          });
        }
      }
    }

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
    const headers: [string, string][] = [["Set-Cookie", sessionCookie]];

    // Only finalize the active company for single-company (and portal-only)
    // users. Multi-company users must actively choose: we leave the companyId
    // cookie unset and let x+/_layout bounce them to the picker — its presence
    // is the "has chosen this session" marker. This keeps all picker/enforcement
    // logic in one place instead of duplicating the redirect here.
    if (employeeCompanies.length <= 1) {
      headers.push(["Set-Cookie", setCompanyId(authSession.companyId)]);
    }

    return redirect(redirectTo || path.to.authenticatedRoot, {
      headers
    });
  } else {
    if (user.error) {
      logger.error("Failed to look up the user on sign-in", {
        error: user.error,
        userId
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
                  <Trans>Something went wrong. Please try again.</Trans>
                </p>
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

/** Whether any company exists yet — false only before the first onboarding. */
async function instanceHasCompany(
  client: ReturnType<typeof getCarbonServiceRole>
): Promise<boolean> {
  const { count, error } = await client
    .from("company")
    .select("id", { count: "exact", head: true });
  // Unanswerable reads as "has one": the gate stays shut rather than
  // opening on a database hiccup.
  return Boolean(error) || (count ?? 0) > 0;
}
