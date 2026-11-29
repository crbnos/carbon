// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import nodemailer from "nodemailer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deliverEmail, mailSettings, smtpOptions } from "./email.server";

type MailEnv = Parameters<typeof mailSettings>[0];

describe("mailSettings", () => {
  const base = (overrides: Partial<MailEnv> = {}): MailEnv => ({
    SMTP_PORT: 587,
    ...overrides
  });
  const ownServer = {
    SMTP_HOST: "mail.example.com",
    SMTP_USER: "user",
    SMTP_PASSWORD: "pass"
  };

  it.each([
    [587, false],
    [25, false],
    [465, true]
  ])("sends through the server's SMTP on port %i", (port, secure) => {
    expect(mailSettings(base({ ...ownServer, SMTP_PORT: port }))).toEqual({
      host: "mail.example.com",
      port,
      secure,
      user: "user",
      pass: "pass"
    });
  });

  it("falls back to Resend's SMTP when only RESEND_API_KEY is set", () => {
    expect(mailSettings(base({ RESEND_API_KEY: "re_123" }))).toEqual({
      host: "smtp.resend.com",
      port: 465,
      secure: true,
      user: "resend",
      pass: "re_123"
    });
  });

  it("prefers the server's SMTP over Resend when both are set", () => {
    const settings = mailSettings(
      base({ ...ownServer, RESEND_API_KEY: "re_123" })
    );
    expect(settings?.host).toBe("mail.example.com");
  });

  it("sends nothing when neither is set", () => {
    expect(mailSettings(base({ SMTP_USER: "user" }))).toBeNull();
  });
});

describe("smtpOptions", () => {
  const server = { host: "mail.example.com", port: 587 };
  const login = { user: "user", pass: "pass" };
  it.each([
    [
      "requires STARTTLS before it sends a password",
      { ...server, secure: false, ...login },
      { ...server, secure: false, requireTLS: true, auth: login }
    ],
    [
      "needs no STARTTLS under implicit TLS",
      { host: "mail.example.com", port: 465, secure: true, ...login },
      {
        host: "mail.example.com",
        port: 465,
        secure: true,
        requireTLS: false,
        auth: login
      }
    ],
    [
      "allows plaintext to a relay that takes no password",
      { ...server, secure: false, user: "user" },
      { ...server, secure: false, requireTLS: false, auth: undefined }
    ]
  ])("%s", (_, config, expected) => {
    expect(smtpOptions(config)).toEqual(expected);
  });
});

describe("deliverEmail", () => {
  it("hands over the whole message, attachments as base64, and answers its id", async () => {
    const sent: unknown[] = [];
    const transport = nodemailer.createTransport({ streamTransport: true });
    transport.use("compile", (mail, done) => {
      sent.push(mail.data);
      done();
    });
    const result = await deliverEmail(transport, {
      from: "Acme <mail@acme.com>",
      to: "a@b.com",
      cc: ["c@b.com"],
      bcc: "d@b.com",
      replyTo: "sales@acme.com",
      subject: "hi",
      html: "<p/>",
      headers: { "X-Carbon": "1" },
      attachments: [{ filename: "q.pdf", content: "cGRm" }]
    });
    expect(result).toEqual({
      data: { id: expect.stringContaining("@acme.com") },
      error: null
    });
    expect(sent).toEqual([
      expect.objectContaining({
        from: "Acme <mail@acme.com>",
        to: "a@b.com",
        cc: ["c@b.com"],
        bcc: "d@b.com",
        replyTo: "sales@acme.com",
        subject: "hi",
        html: "<p/>",
        headers: { "X-Carbon": "1" },
        attachments: [
          { filename: "q.pdf", content: "cGRm", encoding: "base64" }
        ]
      })
    ]);
  });

  it("returns the error instead of throwing when the server cannot be reached", async () => {
    const transport = nodemailer.createTransport({
      host: "127.0.0.1",
      port: 1
    });
    const result = await deliverEmail(transport, {
      to: "a@b.com",
      subject: ""
    });
    expect(result.data).toBeNull();
    expect(result.error?.message).toContain("ECONNREFUSED");
  });
});

describe("the server's mail settings", () => {
  // Read once, at import.
  async function load(env: Record<string, string>) {
    const unset = {
      SMTP_HOST: "",
      SMTP_FROM: undefined,
      RESEND_API_KEY: "",
      RESEND_DOMAIN: undefined,
      TENANT_TYPE: ""
    };
    for (const [name, value] of Object.entries({ ...unset, ...env })) {
      vi.stubEnv(name, value);
    }
    vi.resetModules();
    return import("./email.server");
  }

  afterEach(() => vi.unstubAllEnvs());

  // On a multi-tenant deployment (Carbon Cloud, and the default) the server's
  // mail is Carbon's, shared by every customer; so is the legacy Resend account.
  it.each([
    [true, { TENANT_TYPE: "single", SMTP_HOST: "mail.example.com" }],
    [false, { TENANT_TYPE: "multi", SMTP_HOST: "mail.example.com" }],
    [false, { SMTP_HOST: "mail.example.com" }],
    [false, { TENANT_TYPE: "single" }],
    [false, { TENANT_TYPE: "single", RESEND_API_KEY: "re_123" }]
  ])("SERVER_MAIL_CONFIGURED is %s with %o", async (configured, env) => {
    expect((await load(env)).SERVER_MAIL_CONFIGURED).toBe(configured);
  });

  it.each([
    ["Acme <mail@acme.com>", "acme.com", { SMTP_FROM: "Acme <mail@acme.com>" }],
    [
      "Carbon <no-reply@legacy.dev>",
      "legacy.dev",
      { RESEND_DOMAIN: "legacy.dev" }
    ],
    ["Carbon <no-reply@carbon.ms>", "carbon.ms", {}]
  ])("sends from %s", async (from, domain, env) => {
    const mail = await load(env);
    expect(mail.DEFAULT_FROM).toBe(from);
    expect(mail.EMAIL_DOMAIN).toBe(domain);
  });

  it("skips the send, without an error, when nothing is configured", async () => {
    const { sendEmail } = await load({});
    expect(
      await sendEmail({ to: "a@b.com", subject: "hi", text: "x" })
    ).toEqual({ data: null, error: null });
  });
});
