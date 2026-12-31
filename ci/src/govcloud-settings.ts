// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

export type TaskEnvironment = Record<string, string>;

/** Set by sst.config.ts or SST itself, so never passed back in. */
const DERIVED = new Set([
  "CARBON_COMMIT_SHA",
  "NODE_ENV",
  "SST_RESOURCE_App",
  "TZ",
  "VERCEL_ENV",
  "VERCEL_URL"
]);

const SECRET_NAME = /KEY|SECRET|PASSWORD|TOKEN|SMTP_USER|REDIS_URL|DB_URL/;

/**
 * What sst.config.ts reads, recovered from the environment of the running ERP
 * and MES, and the values that must never be printed. Throws when the two apps
 * disagree on a setting, because one deploy gives both the same value.
 */
export function appSettings(
  erp: TaskEnvironment,
  mes: TaskEnvironment
): { settings: TaskEnvironment; secrets: string[] } {
  const settings: TaskEnvironment = {};
  for (const [name, value] of [...Object.entries(erp), ...Object.entries(mes)]) {
    if (DERIVED.has(name)) continue;
    if (settings[name] !== undefined && settings[name] !== value) {
      throw new Error(`ERP and MES have different values for ${name}`);
    }
    settings[name] = value;
  }
  if (!settings.ERP_URL || !settings.MES_URL) {
    throw new Error("The running apps have no ERP_URL or MES_URL");
  }
  settings.URL_ERP = new URL(settings.ERP_URL).host;
  settings.URL_MES = new URL(settings.MES_URL).host;
  const secrets = Object.entries(settings)
    .filter(([name]) => SECRET_NAME.test(name))
    .flatMap(([, value]) => {
      // A tool can print the password of a URL without the URL.
      const password = URL.parse(value)?.password;
      return password ? [value, password, decodeURIComponent(password)] : value;
    });
  return { settings, secrets };
}

/** The variables an sst.config.ts reads. */
export function configInputs(source: string): string[] {
  const names = source.matchAll(/process\.env\.([A-Z0-9_]+)/g);
  return [...new Set([...names].map(([, name]) => name!))].sort();
}

/** The pooler URL of the running apps, as reached through a local tunnel. */
export function loopbackDbUrl(url: string, port: number): string {
  const local = new URL(url);
  local.hostname = "127.0.0.1";
  local.port = String(port);
  return local.href;
}

/** Removes known secrets, and the password of any URL, from printed output. */
export function redact(output: string, secrets: string[]): string {
  return secrets
    .filter((secret) => secret.length > 3)
    .sort((a, b) => b.length - a.length)
    .reduce((text, secret) => text.replaceAll(secret, "[redacted]"), output)
    .replace(/(\w+:\/\/[^\s:/@]*:)[^\s@]+@/g, "$1[redacted]@");
}
