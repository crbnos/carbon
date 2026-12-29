// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  SINGLE_TENANT,
  SMTP_FROM,
  SMTP_HOST,
  SMTP_PASSWORD,
  SMTP_PORT,
  SMTP_USER
} from "@carbon/env";
import { getLogger } from "@carbon/logger";
import { isConsoleOperatorEmail } from "@carbon/utils/const";
import type { Transporter } from "nodemailer";
import nodemailer from "nodemailer";
import addressparser from "nodemailer/lib/addressparser";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { connectOutbound, isCloud } from "./private-address.server";

const log = getLogger("lib", "email");

export type SendEmailPayload = {
  /** Defaults to DEFAULT_FROM (SMTP_FROM). An object's name is quoted for you. */
  from?: string | { name: string; address: string };
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
  attachments?: Array<
    { filename: string; content: string } | { filename: string; path: string }
  >;
};

export type SendEmailResult = {
  data: { id: string } | null;
  error: Error | null;
};

export const DEFAULT_FROM =
  SMTP_FROM ?? `Carbon <no-reply@${process.env.RESEND_DOMAIN ?? "carbon.ms"}>`;

/**
 * Whether companies can send their documents through this server's own mail
 * settings: only when the deployment is single-tenant (TENANT_TYPE=single)
 * and SMTP_HOST is set. On a multi-tenant one (Carbon Cloud) the server's
 * mail is Carbon's, shared by every customer, so a company there sends
 * documents only through an Email integration it set up itself. The legacy
 * RESEND_API_KEY fallback below still sends sign-in and system mail, but it
 * is a shared account, so it never carries a company's documents.
 */
export const SERVER_MAIL_CONFIGURED = SINGLE_TENANT && Boolean(SMTP_HOST);

/** Domain of the default from-address, e.g. "carbon.ms". */
export const EMAIL_DOMAIN =
  DEFAULT_FROM.match(/@([^>\s]+)/)?.[1] ?? "carbon.ms";

/**
 * Built on first send, not at import.
 *
 * The old Resend client was `new Resend(process.env.RESEND_API_KEY!)` at
 * module scope, and its constructor throws when the key is missing. Every
 * route bundle that imported `sendEmail` therefore evaluated it at boot, so
 * a deployment with no mail config did not lose email — it lost the whole
 * server, crash-looping before it served a request. Same rule applies to
 * the SMTP transport: an unconfigured install has opted out of email, and
 * inviting a user should not fail with a stack trace about mail servers.
 */
let transporter: Transporter | null | undefined;

const getTransporter = (): Transporter | null => {
  if (transporter !== undefined) return transporter;

  const settings = mailSettings({
    SMTP_HOST,
    SMTP_PASSWORD,
    SMTP_PORT,
    SMTP_USER,
    RESEND_API_KEY: process.env.RESEND_API_KEY
  });
  if (!settings) {
    log.info("SMTP not configured — email disabled");
  } else if (!SMTP_HOST) {
    log.info(
      "SMTP_* not set — falling back to RESEND_API_KEY via smtp.resend.com; migrate to SMTP_* vars"
    );
  }
  transporter = settings && nodemailer.createTransport(smtpOptions(settings));

  return transporter;
};

export type SmtpTransportConfig = {
  host: string;
  port: number;
  /** Implicit TLS (port 465). Off means STARTTLS. */
  secure: boolean;
  user?: string;
  pass?: string;
};

/** The server's own mail: its SMTP settings, else the legacy Resend account,
 *  else none. */
export function mailSettings(env: {
  SMTP_HOST?: string;
  SMTP_PASSWORD?: string;
  SMTP_PORT: number;
  SMTP_USER?: string;
  RESEND_API_KEY?: string;
}): SmtpTransportConfig | null {
  if (env.SMTP_HOST) {
    return {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      user: env.SMTP_USER,
      pass: env.SMTP_PASSWORD
    };
  }
  if (env.RESEND_API_KEY) {
    // Legacy fallback so existing deployments keep sending with zero config
    // change: Resend's SMTP interface accepts the API key as the password.
    return {
      host: "smtp.resend.com",
      port: 465,
      secure: true,
      user: "resend",
      pass: env.RESEND_API_KEY
    };
  }
  return null;
}

export function smtpOptions(config: SmtpTransportConfig) {
  const auth =
    config.user && config.pass
      ? { user: config.user, pass: config.pass }
      : undefined;
  return {
    host: config.host,
    port: config.port,
    secure: config.secure,
    // Never send credentials in plaintext if the relay skips STARTTLS.
    requireTLS: !config.secure && Boolean(auth),
    auth
  };
}

const CONNECT_TIMEOUT_MS = 30_000;

/**
 * The transport of a company's own account. On Cloud it connects only to public
 * addresses; a self-hosted install's mail server is often inside its network.
 */
export function createSmtpTransport(config: SmtpTransportConfig): Transporter {
  const options: SMTPTransport.Options = smtpOptions(config);
  if (isCloud) {
    options.getSocket = (_options, done) => {
      connectOutbound(config, CONNECT_TIMEOUT_MS).then(
        (connection) => done(null, { connection }),
        (error) => done(error, undefined)
      );
    };
  }
  return nodemailer.createTransport(options);
}

/** Never throws: a failure is the result's `error`. */
export const deliverEmail = async (
  transport: Transporter,
  payload: SendEmailPayload
): Promise<SendEmailResult> => {
  try {
    const info = await transport.sendMail({
      from: payload.from ?? DEFAULT_FROM,
      to: payload.to,
      cc: payload.cc,
      bcc: payload.bcc,
      replyTo: payload.replyTo,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      headers: payload.headers,
      attachments: payload.attachments?.map((attachment) =>
        "content" in attachment
          ? { ...attachment, encoding: "base64" as const }
          : attachment
      )
    });
    return { data: { id: info.messageId }, error: null };
  } catch (err) {
    log.error("Email send failed", {
      to: payload.to,
      subject: payload.subject,
      error: err
    });
    return { data: null, error: err as Error };
  }
};

type Recipients = Pick<SendEmailPayload, "to" | "cc" | "bcc">;

const recipientList = (value: string | string[] | undefined) =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

/**
 * The entry without Console Operator addresses (synthetic: no mail server
 * accepts them). The transports split an entry such as "a@x.co, Op <b@y.co>"
 * into the addresses inside it, so each is judged; an entry that loses one
 * is replaced by its other addresses, bare.
 */
const deliverableEntries = (entry: string): string[] => {
  const mailboxes = addressparser(entry, { flatten: true });
  const kept = mailboxes.filter(
    ({ address }) => !isConsoleOperatorEmail(address)
  );
  if (kept.length === mailboxes.length) return [entry];
  return kept.map(({ address }) => address).filter(Boolean);
};

/**
 * The payload without recipients that can never receive mail, or null when
 * none are left. Each one only bounces, and enough bounces get the sending
 * account suspended. If no `to` is left, the `cc` moves up, else a lone `bcc`.
 * Several bcc recipients stay in `bcc` with an empty `to`: moved up, each
 * would see the others.
 */
export function withDeliverableRecipients<T extends Recipients>(
  payload: T
): T | null {
  const deliverable = (value: string | string[] | undefined) =>
    recipientList(value).flatMap(deliverableEntries);
  const to = deliverable(payload.to);
  const cc = deliverable(payload.cc);
  const bcc = deliverable(payload.bcc);
  const orNone = (list: string[]) => (list.length > 0 ? list : undefined);
  if (to.length > 0) {
    return { ...payload, to, cc: orNone(cc), bcc: orNone(bcc) };
  }
  if (cc.length > 0) {
    return { ...payload, to: cc, cc: undefined, bcc: orNone(bcc) };
  }
  if (bcc.length === 0) return null;
  return bcc.length === 1
    ? { ...payload, to: bcc, cc: undefined, bcc: undefined }
    : { ...payload, to: [], cc: undefined, bcc };
}

export const sendEmail = async (
  message: SendEmailPayload
): Promise<SendEmailResult> => {
  const payload = withDeliverableRecipients(message);
  if (!payload) {
    log.info("Email send skipped (no deliverable recipient)", {
      subject: message.subject
    });
    return { data: null, error: null };
  }
  const transport = getTransporter();

  if (!transport) {
    // Log only non-sensitive metadata — the full payload carries recipient PII
    // and the rendered HTML body (which can include verification codes).
    log.debug("Email send skipped (SMTP not configured)", {
      to: payload.to,
      subject: payload.subject
    });
    return { data: null, error: null };
  }

  return deliverEmail(transport, payload);
};
