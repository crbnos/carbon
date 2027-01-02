// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The test stack of `crbn test`: its own containers, started from a snapshot
// image of the migrated database, on ports of its own. Nothing here reads a
// checkout's env files or a dev stack.

import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { execa } from "execa";
import { join } from "pathe";
import {
  GenericContainer,
  Network,
  type StartedNetwork,
  type StartedTestContainer,
  Wait
} from "testcontainers";
import type { DbTarget } from "../stack.js";
import { generateJwtCreds, type JwtCreds } from "../worktree.js";
import { ensureConfigRow, waitForApi, waitForPostgres } from "./migrations.js";
import {
  ensureSnapshot,
  snapshotChain,
  TEST_USER_EMAIL
} from "./test-snapshot.js";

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
  appPorts?: { erp: number; mes: number };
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
    mailPort
  ] = await freePorts(8);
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
    // GoTrue's own mail (magic links) goes to the run's mailbox server; the
    // isolated compose file names it local-inbucket.
    GOTRUE_SMTP_HOST: "local-inbucket",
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

  const images = {
    postgres: postgres.image,
    gotrue: gotrue.image,
    storage: service(dev, "storage").image,
    realtime: service(dev, "realtime").image
  };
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
    if (!fresh) container = container.withEntrypoint(COPY_DATA_UP);
    const c = await container.start();
    started.push(c);
    await waitForPostgres(db);
    return c;
  };
  const snapshot = await ensureSnapshot(snapshotChain(root, images), images, {
    root,
    db,
    startPostgres,
    startService: async (name) => {
      let container = containerOf(name, service(dev, name), where);
      if (name === "gotrue") container = container.withExposedPorts(9999);
      const c = await container.start();
      started.push(c);
      return c;
    },
    release: (container) => {
      const at = started.indexOf(container);
      if (at >= 0) started.splice(at, 1);
    },
    serviceKey: jwt.serviceKey,
    log
  });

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
          .withEntrypoint(COPY_DATA_UP)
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
    ...(browser ? { appPorts: { erp, mes } } : {}),
    stop
  };
}

/**
 * Starts Postgres after copying every data file out of the image's layers.
 * Postgres opens each data file read-write, and the first such open copies
 * the file into the container's own layer; a second process opening it
 * meanwhile waits for that copy, and a signal (Postgres sends many) ends the
 * wait: "could not open file base/5/…: Interrupted system call" (a browser
 * test's backup, on CI). Opened for append before Postgres starts, every
 * file is copied whole, so no open waits. Each copy is flushed to disk, so
 * one process per core copies 64 of the 5,800 files at a time.
 */
const COPY_DATA_UP = [
  "bash",
  "-c",
  [
    // The data directory of supabase/postgres.
    `find /var/lib/postgresql/data -type f -print0 | xargs -0 -P "$(nproc)" -n 64 sh -c 'for f; do : >> "$f"; done' _`,
    'exec docker-entrypoint.sh "$@"'
  ].join("\n"),
  "postgres"
];

/** An RSA key as GoTrue reads `GOTRUE_SAML_PRIVATE_KEY`: PKCS#1 DER, base64. */
function samlKey(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return privateKey.export({ type: "pkcs1", format: "der" }).toString("base64");
}
