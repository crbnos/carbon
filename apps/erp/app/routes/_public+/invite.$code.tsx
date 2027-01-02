// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { originOf } from "@carbon/api/service-fn.server";
import {
  CONTROLLED_ENVIRONMENT,
  error,
  getAppUrl,
  success as successFlash
} from "@carbon/auth";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { setCompanyId } from "@carbon/auth/company.server";
import {
  clearAuthCookies,
  flash,
  getAuthSession,
  updateCompanySession
} from "@carbon/auth/session.server";
import { InviteEmail } from "@carbon/documents/email";
import { trigger } from "@carbon/jobs";
import { Ratelimit, redis } from "@carbon/kv";
import { getLogger } from "@carbon/logger";
import { Heading as _Heading, Button, VStack } from "@carbon/react";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import { Trans, useLingui } from "@lingui/react/macro";
import { AnimatePresence, motion } from "motion/react";
import { nanoid } from "nanoid";
import { render } from "react-email";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { Form, Link, useLoaderData, useNavigation } from "react-router";
import {
  acceptInvite,
  inviteOrigin,
  isControlledInviteExpired
} from "~/modules/users/users.service";
import { getDatabaseClient } from "~/services/database.server";
import { path } from "~/utils/path";

// A public page: errors are logged here and the toast stays generic.
const logger = getLogger("erp", "invite");

export const meta: MetaFunction = () => {
  return [{ title: "Accept Invite | Carbon" }];
};

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { code } = params;
  if (!code) throw new Error("No code provided");

  const serviceRole = getCarbonServiceRole();
  const invite = await serviceRole
    .from("invite")
    .select("*, company(name)")
    .eq("code", code)
    .single();

  if (!invite.data || invite.data.revokedAt) {
    return { success: false, expired: false, company: null };
  }

  if (invite.data.acceptedAt) {
    // Signing in proves the invited address, and /callback accepts a pending
    // invite for a person with no company. Join answers by returning here
    // after that acceptance, so continue into the company they joined.
    const authSession = await getAuthSession(request);
    if (
      authSession &&
      invite.data.email.trim().toLowerCase() ===
        authSession.email.trim().toLowerCase()
    ) {
      throw redirect(path.to.api.link(invite.data.companyId));
    }
    return { success: false, expired: false, company: null };
  }

  // Controlled environments expire invites 7 days after creation. Surface this
  // as a distinct state so the invitee can self-serve a fresh invite.
  if (isControlledInviteExpired(invite.data.createdAt)) {
    return { success: false, expired: true, company: invite.data.company };
  }

  return {
    success: true,
    expired: false,
    company: invite.data.company,
    controlledEnvironment: CONTROLLED_ENVIRONMENT
  };
}

export async function action({ request, params }: ActionFunctionArgs) {
  const { code } = params;
  if (!code) throw new Error("No code provided");

  const formData = await request.formData();
  const intent = formData.get("intent") as string | null;
  const serviceRole = getCarbonServiceRole();

  if (intent === "request-new") {
    return requestNewInvite(request, code, serviceRole);
  }

  const authSession = await getAuthSession(request);

  // The invite code travels through the inviting company's mailbox and its
  // backups, so holding it proves nothing about the invited address. Signing
  // in does: the login page returns here, and /callback accepts the invite
  // when the person belongs to no company yet.
  if (!authSession) {
    throw redirect(
      `${path.to.login}?redirectTo=${encodeURIComponent(`/invite/${code}`)}`
    );
  }

  const accept = await acceptInvite(
    serviceRole,
    getDatabaseClient(),
    code,
    authSession.email,
    request
  );
  if (accept.error) {
    // Signed in as someone else: sign them out and reopen the invite, so the
    // invited address can sign in.
    if ("code" in accept.error && accept.error.code === "email_mismatch") {
      throw redirect(`/invite/${code}`, {
        headers: await clearAuthCookies(request)
      });
    }
    logger.error("Failed to accept invite", { error: accept.error });
    throw redirect(
      path.to.root,
      await flash(
        request,
        error(null, accept.error.message ?? "Failed to accept invite")
      )
    );
  }

  // `acceptInvite` already cleared the invitee's cached claims after its commit.
  const { data: companyRecord } = await serviceRole
    .from("company")
    .select("companyGroupId")
    .eq("id", accept.data.companyId)
    .single();

  const sessionCookie = await updateCompanySession(
    request,
    accept.data.companyId,
    companyRecord?.companyGroupId ?? ""
  );
  const companyIdCookie = setCompanyId(accept.data.companyId);
  throw redirect(path.to.authenticatedRoot, {
    headers: [
      ["Set-Cookie", sessionCookie],
      ["Set-Cookie", companyIdCookie]
    ]
  });
}

/**
 * Self-serve reissue for an expired invite: regenerate the code, reset the
 * expiry window, and re-send the invite email to the same address. Rate-limited
 * per (company, email). Only reissues to the already-invited email — no new
 * grant, so it's safe from an unauthenticated page.
 */
async function requestNewInvite(
  request: Request,
  code: string,
  serviceRole: ReturnType<typeof getCarbonServiceRole>
) {
  const { ip, location } = inviteOrigin(originOf(request));

  const invite = await serviceRole
    .from("invite")
    .select("email, companyId, createdBy, acceptedAt, revokedAt, company(name)")
    .eq("code", code)
    .maybeSingle();

  if (invite.error || !invite.data) {
    if (invite.error) {
      logger.error("Failed to read invite", { error: invite.error });
    }
    throw redirect(
      path.to.root,
      await flash(request, error(null, "Invite not found"))
    );
  }

  if (invite.data.acceptedAt) {
    throw redirect(
      path.to.root,
      await flash(request, error(null, "This invite has already been accepted"))
    );
  }

  // A revoked invite must stay revoked — never resurrect it via self-serve
  // reissue. Only an admin-initiated resend may un-revoke (resend-invite.tsx).
  if (invite.data.revokedAt) {
    throw redirect(
      path.to.root,
      await flash(request, error(null, "This invite is no longer valid"))
    );
  }

  const ratelimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(3, "1 h"),
    analytics: true
  });
  const limited = await ratelimit.limit(
    `invite-request:${invite.data.companyId}:${invite.data.email}`
  );
  if (!limited.success) {
    throw redirect(
      path.to.root,
      await flash(
        request,
        error(null, "Too many requests. Please try again later.")
      )
    );
  }

  const newCode = nanoid();
  // oxlint-disable-next-line carbon/route-action-shape -- the invited person has no account yet
  const refreshed = await serviceRole
    .from("invite")
    // Not accepted and not revoked (guarded above) — self-serve reissue only
    // resets the code + expiry window; it never clears acceptedAt/revokedAt.
    .update({
      code: newCode,
      createdAt: datetime.timestamp()
    })
    .eq("code", code)
    .select("code")
    .single();

  if (refreshed.error || !refreshed.data) {
    if (refreshed.error) {
      logger.error("Failed to create a new invite", { error: refreshed.error });
    }
    throw redirect(
      path.to.root,
      await flash(request, error(null, "Failed to create a new invite"))
    );
  }

  const inviter = await serviceRole
    .from("user")
    .select("email, fullName")
    .eq("id", invite.data.createdBy)
    .single();

  const email = InviteEmail({
    invitedByEmail: inviter.data?.email ?? invite.data.email,
    invitedByName: inviter.data?.fullName ?? "",
    email: invite.data.email,
    name: "",
    companyName: invite.data.company?.name ?? "Carbon",
    inviteLink: `${getAppUrl()}/invite/${refreshed.data.code}`,
    ip,
    location,
    controlledEnvironment: CONTROLLED_ENVIRONMENT
  });
  // Queued so it follows the company's Email settings; a failed dispatch only logs.
  try {
    await trigger("send-email", {
      to: invite.data.email,
      subject: `You have been invited to join ${invite.data.company?.name} on Carbon`,
      headers: { "X-Entity-Ref-ID": nanoid() },
      html: await render(email),
      text: await render(email, { plainText: true }),
      companyId: invite.data.companyId
    });
  } catch (cause) {
    logger.error("Failed to queue the refreshed invite email", {
      companyId: invite.data.companyId,
      error: cause
    });
  }

  throw redirect(
    path.to.root,
    await flash(
      request,
      successFlash("A new invite has been sent to your email.")
    )
  );
}

const fade = {
  initial: { opacity: 0 },
  animate: { opacity: 1 }
};

const Heading = motion.create(_Heading);

export default function Invite() {
  const data = useLoaderData<typeof loader>();
  const { success, expired, company } = data;
  const controlledEnvironment =
    "controlledEnvironment" in data ? data.controlledEnvironment : false;
  const { t } = useLingui();
  const navigation = useNavigation();

  if (expired) {
    return (
      <VStack spacing={4} className="max-w-lg items-center text-center">
        <div className="flex justify-center mb-8">
          <img
            src="/carbon-mark-light.svg"
            alt={t`Carbon Logo`}
            className="w-24 dark:hidden"
          />
          <img
            src="/carbon-mark-dark.svg"
            alt={t`Carbon Logo`}
            className="w-24 hidden dark:block"
          />
        </div>
        <VStack spacing={2} className="text-center w-full">
          <Heading as="h1" className="w-full text-center">
            <Trans>Invite Expired</Trans>
          </Heading>
          <p>
            <Trans>
              This invitation to join {company?.name ?? "Carbon"} has expired.
              You can request a new invite to be sent to your email.
            </Trans>
          </p>
        </VStack>
        <Form method="post">
          <input type="hidden" name="intent" value="request-new" />
          <Button type="submit">
            <Trans>Request a new invite</Trans>
          </Button>
        </Form>
      </VStack>
    );
  }

  if (!success) {
    return (
      <VStack spacing={4} className="max-w-lg items-center text-center">
        <div className="flex justify-center mb-8">
          <img
            src="/carbon-mark-light.svg"
            alt={t`Carbon Logo`}
            className="w-24 dark:hidden"
          />
          <img
            src="/carbon-mark-dark.svg"
            alt={t`Carbon Logo`}
            className="w-24 hidden dark:block"
          />
        </div>
        <VStack spacing={2} className="text-center w-full">
          <Heading className="w-full text-center">
            <Trans>Invalid Invite</Trans>
          </Heading>
          <p>
            <Trans>
              Your invitation is invalid or has already been accepted. Please
              contact support if you believe this is an error.
            </Trans>
          </p>
        </VStack>
        <Button asChild>
          <Link to="/">
            <Trans>Return Home</Trans>
          </Link>
        </Button>
      </VStack>
    );
  }

  return (
    <AnimatePresence>
      <VStack spacing={4} className="max-w-lg items-center text-center">
        <motion.img
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1] }}
          src="/carbon-mark-light.svg"
          alt="Carbon Logo"
          className="w-24 dark:hidden"
        />
        <motion.img
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1] }}
          src="/carbon-mark-dark.svg"
          alt="Carbon Logo"
          className="w-24 hidden dark:block"
        />

        <Heading
          {...fade}
          transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1], delay: 0.15 }}
          as="h1"
          size="h1"
          className="mb-4"
        >
          <Trans>Welcome to Carbon</Trans>
        </Heading>

        <Form method="post">
          <Button
            size="lg"
            type="submit"
            autoFocus
            isLoading={navigation.state !== "idle"}
          >
            <Trans>Join {company?.name ?? "Company"}</Trans>
          </Button>
        </Form>

        {controlledEnvironment ? (
          <p className="text-sm text-muted-foreground text-center max-w-md">
            <Trans>
              This is an ITAR-controlled environment. Access is restricted to
              U.S. Persons.
            </Trans>
          </p>
        ) : null}
      </VStack>

      <p className="text-xs text-muted-foreground  text-center">
        <Trans>
          By accepting the invite, you agree to the{" "}
          <Link to="https://carbon.ms/terms" className="underline">
            Terms of Service
          </Link>{" "}
          and{" "}
          <Link to="https://carbon.ms/privacy" className="underline">
            Privacy Policy
          </Link>
          .
        </Trans>
      </p>
    </AnimatePresence>
  );
}
