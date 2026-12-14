// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The test stack of `crbn test`: its own containers, started from a snapshot
// image of the migrated database, on ports of its own. Nothing here reads a
// checkout's env files or a dev stack.

import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { execa } from "execa";
import { join, relative } from "pathe";
import {
  GenericContainer,
  Network,
  type StartedNetwork,
  type StartedTestContainer,
  Wait
} from "testcontainers";
import type { DbTarget } from "../stack.js";
import { generateJwtCreds, type JwtCreds } from "../worktree.js";
import {
  applyMigrations,
  ensureConfigRow,
  syncAuthz,
  waitForApi,
  waitForPostgres,
  waitForServiceSchemas
} from "./migrations.js";
import { waitForServiceMigrations, withAdmin } from "./service-schemas.js";

/** The repository of the snapshot images on this machine. */
export const SNAPSHOT_REPO = "crbn-test-db";

/** The browser tests' user. Each worker signs up a plus alias of it, and
 *  another instance's run signs in as it. */
export const TEST_USER_EMAIL = "test@carbon.ms";

/** What the snapshot image is made from, from the repository root. A change to
 *  any of them makes a new snapshot image. This file is one: it holds the
 *  Postgres command and the test user. CI's cache key for the saved image
 *  hashes the same paths (`test-stack.test.ts` holds the workflows to it). */
export const SNAPSHOT_INPUTS = [
  "packages/database/supabase/migrations",
  "packages/database/src/authz",
  "packages/dev/docker/init.sql",
  "packages/dev/src/services/test-stack.ts"
];

function filesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => filesUnder(join(path, entry.name)));
}

/** The tag of the snapshot image for this checkout: a hash of every file the
 *  snapshot image is made from, and of the images that build its schemas. */
export function snapshotKey(
  root: string,
  images: {
    postgres: string;
    gotrue: string;
    storage: string;
    realtime: string;
  }
): string {
  const hash = createHash("sha256");
  for (const input of SNAPSHOT_INPUTS) {
    for (const file of filesUnder(join(root, input))) {
      hash.update(relative(root, file));
      hash.update("\0");
      hash.update(readFileSync(file));
      hash.update("\0");
    }
  }
  for (const image of Object.values(images).toSorted()) {
    hash.update(image);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/** Where a run's containers answer on this machine. */
export type StackAddresses = {
  dbPort: number;
  apiPort: number;
  redisPort: number;
  /** The run's Inngest; absent when the run started none. */
  inngestPort?: number;
  /** The run's mailbox server (Inbucket): its SMTP port and its web API's.
   *  Absent when the run started none. */
  smtpPort?: number;
  mailPort?: number;
};

const localhost = (port: number) => `http://127.0.0.1:${port}`;

const dbUrl = (port: number, role = "postgres") =>
  `postgresql://${role}:postgres@127.0.0.1:${port}/postgres`;

/** What a test suite reads of the run: the database, the API and the keys.
 *  The empty pooler URL keeps a checkout's `.env.local` from sending the
 *  database client to a dev stack's PgBouncer. */
export function suiteEnv(
  stack: StackAddresses,
  jwt: JwtCreds
): Record<string, string> {
  const db = dbUrl(stack.dbPort);
  return {
    SUPABASE_DB_URL: db,
    DATABASE_URL: db,
    SUPABASE_DB_POOLER_URL: "",
    PORT_DB: String(stack.dbPort),
    SUPABASE_URL: localhost(stack.apiPort),
    PORT_API: String(stack.apiPort),
    SUPABASE_ANON_KEY: jwt.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: jwt.serviceKey,
    SUPABASE_JWT_SECRET: jwt.secret,
    REDIS_URL: `redis://127.0.0.1:${stack.redisPort}`,
    // The Supabase CLI asks for TLS whatever the URL says.
    PGSSLMODE: "disable",
    // A script run here reads no env file (`loadDotEnv`).
    CARBON_TEST_STACK: "1"
  };
}

/** What the built ERP and MES read: the suite's settings and the apps' own.
 *  The apps get this and nothing else, so no dev stack's value reaches them.
 *  Every address is this machine's: the test sign-in requires it
 *  (`allowsBypassSignIn`). */
export function appEnv(
  stack: StackAddresses,
  jwt: JwtCreds,
  ports: { erp: number; mes: number }
): Record<string, string> {
  const erpUrl = localhost(ports.erp);
  return {
    ...suiteEnv(stack, jwt),
    NODE_ENV: "production",
    ERP_URL: erpUrl,
    MES_URL: localhost(ports.mes),
    // No cookie domain: the session cookie is this host's alone.
    DOMAIN: "",
    BOT_PROTECTION: "none",
    // Every worker's browser signs in from this machine, one IP: the per-IP
    // sign-in limit (10 in 5 minutes) would refuse a machine's workers.
    RATE_LIMIT: "100000",
    // No mail leaves a run: it goes to the run's own mailbox server, where a
    // test reads it as a person reads their inbox.
    RESEND_API_KEY: "",
    ...(stack.smtpPort
      ? { SMTP_HOST: "127.0.0.1", SMTP_PORT: String(stack.smtpPort) }
      : { SMTP_HOST: "" }),
    ASSEMBLER_SERVICE_URL: "",
    DEV_BYPASS_EMAIL: TEST_USER_EMAIL,
    CARBON_TEST_SIGN_IN: "1",
    SESSION_SECRET: randomBytes(32).toString("hex"),
    CARBON_EDITION: "enterprise",
    // SAML single sign-on, as an Enterprise deployment offers it: the auth
    // service of a browser stack runs SAML (`startTestStack`).
    AUTH_PROVIDERS: "email,sso",
    // The dev server needs no keys.
    INNGEST_DEV: "1",
    ...(stack.inngestPort
      ? { INNGEST_BASE_URL: localhost(stack.inngestPort) }
      : {}),
    // Where Inngest calls the ERP's functions, as its container reaches the
    // host: the ERP registers this address, and 127.0.0.1 there is Inngest's own.
    INNGEST_SERVE_HOST: `http://host.docker.internal:${ports.erp}`
  };
}

/** The snapshot images to remove: all but the `keep` newest, and never the
 *  run's own. `tags` is Docker's list, newest first. */
export function snapshotsToRemove(
  tags: readonly string[],
  current: string,
  keep = 3
): string[] {
  const others = tags.filter((tag) => tag !== current);
  return others.slice(Math.max(0, keep - 1));
}

// ---------------------------------------------------------------------------
// The containers. Their images and settings come from the compose files of
// packages/dev/docker, resolved by `docker compose config`, so `crbn up` and
// `crbn test` start the same services.

type ComposeService = {
  image: string;
  environment?: Record<string, string | null> | null;
  command?: string[] | null;
  entrypoint?: string[] | null;
  volumes?: { type: string; source?: string; target: string }[] | null;
  networks?: Record<string, { aliases?: string[] | null } | null> | null;
  extra_hosts?: string[] | Record<string, string> | null;
};

/** The services of compose `files` as Docker Compose resolves them: with
 *  `extends`, overrides and the variables of `env`. */
async function resolveCompose(
  projectDir: string,
  files: string[],
  env: Record<string, string>
): Promise<Record<string, ComposeService>> {
  const { stdout } = await execa(
    "docker",
    [
      "compose",
      "--project-directory",
      projectDir,
      ...files.flatMap((file) => ["-f", file]),
      "config",
      "--format",
      "json"
    ],
    // Only these variables: a checkout's env files must not reach the stack.
    {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        ...env
      },
      extendEnv: false
    }
  );
  return (JSON.parse(stdout) as { services: Record<string, ComposeService> })
    .services;
}

/** Ports on this machine that nothing listens on now. */
async function freePorts(count: number): Promise<number[]> {
  const ports: number[] = [];
  while (ports.length < count) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.unref();
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() =>
          typeof address === "object" && address
            ? resolve(address.port)
            : reject(new Error("no free port"))
        );
      });
    });
    if (!ports.includes(port)) ports.push(port);
  }
  return ports;
}

/**
 * The name one run's containers and network share, by suite and process:
 * `<project>-<service>` names each container, and the compose project label
 * groups them, so `docker ps`, OrbStack and Docker Desktop show a run as one
 * project apart from any other.
 */
export function stackProject(services: StackServices, pid = process.pid) {
  return `crbn-test-${services}-${pid}`;
}

/** The network a run's containers share, and the project they belong to. */
type Run = { network: StartedNetwork; project: string };

/** A container for compose service `name`, on the run's network, known there
 *  by its service name and its compose aliases. A file it mounts is copied
 *  in; a named volume becomes the container's own disk. */
function containerOf(
  name: string,
  service: ComposeService,
  { network, project }: Run,
  image = service.image
): GenericContainer {
  const aliases = Object.values(service.networks ?? {}).flatMap(
    (net) => net?.aliases ?? []
  );
  const environment = Object.fromEntries(
    Object.entries(service.environment ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
  const files = (service.volumes ?? []).filter(
    (volume) =>
      volume.type === "bind" &&
      volume.source !== undefined &&
      existsSync(volume.source) &&
      statSync(volume.source).isFile()
  );
  const extraHosts = Array.isArray(service.extra_hosts)
    ? service.extra_hosts.map((entry) => {
        // Compose writes `host=ip`; a compose file may say `host:ip`.
        const [, host = "", ipAddress = ""] =
          /^([^=:]+)[=:](.+)$/.exec(entry) ?? [];
        return { host, ipAddress };
      })
    : Object.entries(service.extra_hosts ?? {}).map(([host, ipAddress]) => ({
        host,
        ipAddress
      }));
  let container = new GenericContainer(image)
    .withName(`${project}-${name}`)
    .withLabels({
      "com.docker.compose.project": project,
      "com.docker.compose.service": name
    })
    .withNetwork(network)
    .withNetworkAliases(name, ...aliases)
    .withEnvironment(environment)
    // Each caller checks the service itself; the image's health check runs
    // every few seconds and would set the start time.
    .withWaitStrategy(Wait.forLogMessage(/./));
  if (service.command?.length)
    container = container.withCommand(service.command);
  if (service.entrypoint?.length)
    container = container.withEntrypoint(service.entrypoint);
  if (files.length)
    container = container.withCopyFilesToContainer(
      files.map((file) => ({ source: file.source ?? "", target: file.target }))
    );
  if (extraHosts.length) container = container.withExtraHosts(extraHosts);
  return container;
}

/** The suites a test stack serves. */
export type StackServices = "integration" | "e2e";

export type TestStack = {
  addresses: StackAddresses;
  /** The SQL test files' own Postgres (`"integration"` only): its container,
   *  for `psql` in it, and its port on this machine. */
  sqlPostgres?: { container: string; port: number };
  jwt: JwtCreds;
  /** The ERP and MES ports the stack was set up for (`"e2e"` only). */
  appPorts?: { erp: number; mes: number; flagsOffErp: number };
  stop(): Promise<void>;
};

type Log = (message: string) => void;

const seconds = (start: number) =>
  `${((performance.now() - start) / 1000).toFixed(1)} s`;

/**
 * Starts the run's test stack. Postgres starts from the snapshot image of
 * this checkout's migrations, built first when it is missing. `"integration"`
 * adds PostgREST, Storage, imgproxy, the gateway and Redis; `"e2e"` also
 * GoTrue, Realtime and Inngest, which calls the ERP on `appPorts.erp`.
 */
export async function startTestStack({
  root,
  services,
  log
}: {
  root: string;
  services: StackServices;
  log: Log;
}): Promise<TestStack> {
  const started: StartedTestContainer[] = [];
  const project = stackProject(services);
  const network = await new Network({ nextUuid: () => project }).start();
  const removeContainers = async () => {
    await Promise.allSettled(
      started.splice(0).map((c) => c.stop({ timeout: 0 }))
    );
    // One created but never started (its port was taken) holds its name.
    const { stdout } = await execa("docker", [
      "ps",
      "--all",
      "--quiet",
      "--filter",
      `label=com.docker.compose.project=${project}`
    ]);
    const left = stdout.split("\n").filter(Boolean);
    if (left.length) await execa("docker", ["rm", "--force", ...left]);
  };
  const stop = async () => {
    await removeContainers();
    await network.stop().catch(() => undefined);
  };
  // The ports are chosen free before the containers that bind them start,
  // and another process (another run's stack) can take one in between: the
  // stack then starts again on new ones.
  for (let attempt = 1; ; attempt++) {
    try {
      return await startOn({ network, project }, started, stop, {
        root,
        services,
        log
      });
    } catch (error) {
      if (attempt < 3 && isPortTaken(error)) {
        log(`another process took one of the stack's ports; starting again`);
        await removeContainers();
        continue;
      }
      await stop();
      throw error;
    }
  }
}

/** Docker's answer when a container's host port is already bound. */
export function isPortTaken(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /address already in use|port is already allocated/i.test(message);
}

async function startOn(
  where: Run,
  started: StartedTestContainer[],
  stop: () => Promise<void>,
  { root, services, log }: { root: string; services: StackServices; log: Log }
): Promise<TestStack> {
  const browser = services === "e2e";
  const jwt = generateJwtCreds();
  const [
    dbPort,
    apiPort,
    redisPort,
    inngestPort,
    erp,
    mes,
    smtpPort,
    mailPort,
    flagsOffErp
  ] = await freePorts(browser ? 9 : 8);
  if (
    !dbPort ||
    !apiPort ||
    !redisPort ||
    !inngestPort ||
    !erp ||
    !mes ||
    !smtpPort ||
    !mailPort
  ) {
    throw new Error("no free ports");
  }
  if (browser && !flagsOffErp) throw new Error("no free ERP port");
  const env = {
    DB_HOST: "postgres",
    DB_NAME: "postgres",
    CARBON_WORKTREE: "crbn-test",
    DOMAIN: "crbn-test.localhost",
    INNGEST_TLS_HOST: "crbn-test-inngest.localhost",
    // As the containers see the ERP: the host, through host-gateway.
    ERP_URL: `http://host.docker.internal:${erp}`,
    MES_URL: `http://127.0.0.1:${mes}`,
    SUPABASE_URL: `http://127.0.0.1:${apiPort}`,
    SUPABASE_JWT_SECRET: jwt.secret,
    SUPABASE_ANON_KEY: jwt.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: jwt.serviceKey,
    PORT_API: String(apiPort),
    PORT_INNGEST: String(inngestPort),
    PORT_INBUCKET: String(mailPort),
    // The mailbox server is in the compose files' "mail" profile.
    COMPOSE_PROFILES: "mail",
    STORAGE_HOST: "local-storage",
    STORAGE_TENANT: "stub",
    STORAGE_PUBLIC_HOST: "127.0.0.1",
    STORAGE_PUBLIC_PROTO: "http",
    STORAGE_PUBLIC_PORT: String(apiPort),
    SMTP_HOST: "",
    // The browser tests set up SAML connections; the auth service signs its
    // requests to an identity provider with a key of the run's own.
    ...(browser ? { SAML_ENABLED: "true", SAML_PRIVATE_KEY: samlKey() } : {})
  };
  const docker = join(root, "packages/dev/docker");
  const [shared, dev] = await Promise.all([
    resolveCompose(docker, [join(docker, "docker-compose.shared.yml")], env),
    resolveCompose(
      root,
      [
        join(docker, "docker-compose.dev.yml"),
        join(docker, "docker-compose.isolated.yml")
      ],
      env
    )
  ]);
  const service = (from: Record<string, ComposeService>, name: string) => {
    const found = from[name];
    if (!found) throw new Error(`no service ${name} in packages/dev/docker`);
    return found;
  };
  const postgres = service(shared, "postgres");
  const gotrue = service(dev, "gotrue");
  const db: DbTarget = { port: dbPort, database: "postgres" };
  // The Supabase CLI asks for TLS whatever the URL says.
  process.env.PGSSLMODE = "disable";

  const key = snapshotKey(root, {
    postgres: postgres.image,
    gotrue: gotrue.image,
    storage: service(dev, "storage").image,
    realtime: service(dev, "realtime").image
  });
  const snapshot = `${SNAPSHOT_REPO}:${key}`;
  const startPostgres = async (image: string, fresh: boolean) => {
    let container = containerOf("postgres", postgres, where, image)
      .withNetworkAliases("postgres", "db")
      .withExposedPorts({ container: 5432, host: dbPort });
    // The data directory lives in the container, so a commit keeps it.
    container = container.withCopyContentToContainer(
      fresh
        ? [
            {
              content: readFileSync(join(docker, "init.sql"), "utf8"),
              target: "/docker-entrypoint-initdb.d/zz-carbon-roles.sql"
            }
          ]
        : []
    );
    const c = await container.start();
    started.push(c);
    await waitForPostgres(db);
    return c;
  };

  const hasSnapshot =
    (await execa("docker", ["image", "inspect", snapshot], { reject: false }))
      .exitCode === 0;
  if (!hasSnapshot) {
    const start = performance.now();
    log(`building the snapshot image ${snapshot}`);
    const building = await startPostgres(postgres.image, true);
    // GoTrue, Storage and Realtime build their schemas with their own
    // migrations, as on any stack. Carbon's migrations write into them.
    const builders = await Promise.all(
      ["gotrue", "storage", "realtime"].map(async (name) => {
        let container = containerOf(name, service(dev, name), where);
        if (name === "gotrue") container = container.withExposedPorts(9999);
        const c = await container.start();
        started.push(c);
        return c;
      })
    );
    await waitForServiceSchemas(db);
    await waitForServiceMigrations(db);
    await applyMigrations(root, db);
    await syncAuthz(root, db);
    const [auth] = builders;
    if (!auth) throw new Error("GoTrue did not start");
    const gotrueUrl = `http://127.0.0.1:${auth.getMappedPort(9999)}`;
    await waitUntilOk(`${gotrueUrl}/health`);
    const created = await fetch(`${gotrueUrl}/admin/users`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${jwt.serviceKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        email: TEST_USER_EMAIL,
        password: "password",
        email_confirm: true,
        app_metadata: {
          role: "employee",
          provider: "email",
          providers: ["email"]
        }
      })
    });
    if (!created.ok) {
      throw new Error(
        `GoTrue did not add the test user: ${created.status} ${await created.text()}`
      );
    }
    await withAdmin(db, (c) => c.query("ANALYZE"));
    for (const builder of builders) {
      await builder.stop({ timeout: 0 });
      started.splice(started.indexOf(builder), 1);
    }
    await building.stop({ remove: false, timeout: 60_000 });
    started.splice(started.indexOf(building), 1);
    await building.commit({
      repo: SNAPSHOT_REPO,
      tag: key,
      deleteOnExit: false
    });
    await execa("docker", ["rm", "-f", building.getId()], { reject: false });
    const { stdout: tags } = await execa("docker", [
      "images",
      SNAPSHOT_REPO,
      "--format",
      "{{.Tag}}"
    ]);
    for (const tag of snapshotsToRemove(
      tags.split("\n").filter(Boolean),
      key
    )) {
      await execa("docker", ["image", "rm", `${SNAPSHOT_REPO}:${tag}`], {
        reject: false
      });
    }
    log(`built the snapshot image in ${seconds(start)}`);
  }

  const start = performance.now();
  await startPostgres(snapshot, false);
  log(`Postgres started from the snapshot image in ${seconds(start)}`);

  // The SQL test files get a Postgres of their own, from the same snapshot:
  // they change what the migrations made inside transactions, and in the
  // tests' database those locks would hold up every test running beside them.
  // It takes none of the compose aliases, so "postgres" and "db" stay the
  // tests' database. psql runs in it from the checkout, read-only at /repo,
  // as some files read repository files.
  const sqlPostgres = browser
    ? undefined
    : (async () => {
        const alone = { ...postgres, networks: undefined };
        const c = await containerOf("sql-postgres", alone, where, snapshot)
          .withExposedPorts(5432)
          .withBindMounts([{ source: root, target: "/repo", mode: "ro" }])
          .start();
        started.push(c);
        const port = c.getMappedPort(5432);
        await waitForPostgres({ port, database: "postgres" });
        return { container: c.getId(), port };
      })();

  const run = async (
    name: string,
    from: Record<string, ComposeService>,
    ports: (number | { container: number; host: number })[] = []
  ) => {
    let container = containerOf(name, service(from, name), where);
    if (ports.length) container = container.withExposedPorts(...ports);
    const c = await container.start();
    started.push(c);
    return c;
  };
  // Every start settles before a failure is thrown, so the ones that started
  // are in `started` when the stack is stopped, not after.
  const starts = await Promise.allSettled([
    run("postgrest", dev),
    run("redis", shared, [{ container: 6379, host: redisPort }]),
    // Without Storage the gateway answers every storage read with a 503, and
    // the server's client retries a read 1.5 s before it fails.
    run("imgproxy", shared),
    run("storage", dev),
    ...(sqlPostgres ? [sqlPostgres] : []),
    ...(browser
      ? [
          run("gotrue", dev),
          run("realtime", dev),
          run("inngest", dev, [{ container: 8288, host: inngestPort }]),
          run("inbucket", dev, [
            { container: 2500, host: smtpPort },
            { container: 9000, host: mailPort }
          ])
        ]
      : [])
  ]);
  const failed = starts.find((start) => start.status === "rejected");
  if (failed) throw failed.reason;
  await run("api-gw", dev, [{ container: 8000, host: apiPort }]);
  await waitForApi(apiPort, jwt.serviceKey, { auth: browser, storage: true });
  if (browser) {
    await ensureConfigRow(db, jwt.anonKey, {
      api: "api-gw",
      inngest: "inngest"
    });
  }
  log(`the test stack answers on :${apiPort} (${seconds(start)})`);

  return {
    addresses: {
      dbPort,
      apiPort,
      redisPort,
      ...(browser ? { inngestPort, smtpPort, mailPort } : {})
    },
    jwt,
    ...(sqlPostgres ? { sqlPostgres: await sqlPostgres } : {}),
    ...(flagsOffErp ? { appPorts: { erp, mes, flagsOffErp } } : {}),
    stop
  };
}

async function waitUntilOk(url: string, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = await fetch(url, { signal: AbortSignal.timeout(2000) })
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${url} did not answer within ${timeoutMs} ms`);
}

/** An RSA key as GoTrue reads `GOTRUE_SAML_PRIVATE_KEY`: PKCS#1 DER, base64. */
function samlKey(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return privateKey.export({ type: "pkcs1", format: "der" }).toString("base64");
}
