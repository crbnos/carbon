// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { once } from "node:events";
import { existsSync } from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { $ } from "execa";

import {
  appSettings,
  configInputs,
  loopbackDbUrl,
  redact,
  type TaskEnvironment
} from "./govcloud-settings";
import { type LedgerDatabase, selectPendingScripts } from "./one-off-scripts";
import { withRetry } from "./retry";

// Deploys the checked-out commit to GovCloud from a person's own machine, with
// their own AWS login. CI does the same for every other workspace; this one is
// paused there (`vars.GOVCLOUD_DEPLOYS`).
//
//   AWS_PROFILE=<govcloud> pnpm --filter ci ci:govcloud            previews
//   AWS_PROFILE=<govcloud> pnpm --filter ci ci:govcloud --apply    deploys
//
// Needs the AWS CLI with its Session Manager plugin, and `pnpm install`.
//
// Settings come from the running apps, never from the `workspaces` table, so
// whoever runs this needs GovCloud access and nothing else. To add or change
// one, export it and name it, in the preview and in the deploy:
//
//   export NEW_KEY=...; pnpm --filter ci ci:govcloud --set NEW_KEY [--apply]
//
// Every step is safe to run again. If SST was killed and left its lock:
//   AWS_REGION=us-gov-east-1 npx sst@3.17.24 unlock --stage prod

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
// Fixed here: a person's AWS profile can default to the other GovCloud region.
const REGION = "us-gov-east-1";
const SST = "sst@3.17.24"; // as in deploy.ts
const FUNCTIONS = "packages/database/supabase/functions";

const { values: options } = parseArgs({
  options: {
    apply: { type: "boolean", default: false },
    set: { type: "string", multiple: true, default: [] }
  }
});
const { apply } = options;
/** Never printed. Filled once the settings are read. */
let secrets: string[] = [];
const run = $({ cwd: ROOT, env: { AWS_REGION: REGION } });

async function aws<T>(...args: string[]): Promise<T> {
  const { stdout } = await run`aws ${args} --output json`;
  return JSON.parse(stdout) as T;
}

function stop(message: string): never {
  throw new Error(message);
}

/** The commit to deploy: checked out, unmodified and already on main. */
async function checkedOutCommit(): Promise<string> {
  await run`git fetch --quiet origin main`;
  // SST writes its type files into the checkout, the preview included.
  const { stdout: changes } =
    await run`git status --porcelain -- . ${":(exclude,glob)**/sst-env.d.ts"}`;
  if (changes) stop("The checkout has local changes. Deploy a clean one.");
  const { stdout: commit } = await run`git rev-parse HEAD`;
  if (!(await isAncestor(commit, "origin/main"))) {
    stop(`${commit} is not on main. Check out a commit that is.`);
  }
  return commit;
}

async function isAncestor(older: string, newer: string): Promise<boolean> {
  const result = await run({
    reject: false
  })`git merge-base --is-ancestor ${older} ${newer}`;
  return result.exitCode === 0;
}

async function samePath(
  path: string,
  from: string,
  to: string
): Promise<boolean> {
  const { exitCode, stderr } = await run({
    reject: false
  })`git diff --quiet ${from} ${to} -- ${path}`;
  if (exitCode !== 0 && exitCode !== 1) stop(stderr);
  return exitCode === 0;
}

type Service = { name: string; environment: TaskEnvironment; image: string };

async function runningServices(): Promise<{
  cluster: string;
  erp: Service;
  mes: Service;
}> {
  const { clusterArns } = await aws<{ clusterArns: string[] }>(
    "ecs",
    "list-clusters"
  );
  const clusters = clusterArns.filter((arn) =>
    arn.includes("/carbon-prod-CarbonCluster")
  );
  if (clusters.length !== 1) stop(`Found ${clusters.length} Carbon clusters.`);
  const read = async (name: string): Promise<Service> => {
    const { services } = await aws<{ services: { taskDefinition: string }[] }>(
      "ecs", "describe-services", "--cluster", clusters[0]!, "--services", name
    );
    const { taskDefinition } = await aws<{
      taskDefinition: {
        containerDefinitions: {
          image: string;
          environment: { name: string; value: string }[];
        }[];
      };
    }>(
      "ecs", "describe-task-definition",
      "--task-definition", services[0]?.taskDefinition ?? stop(`No ${name}.`)
    );
    const container = taskDefinition.containerDefinitions[0]!;
    return {
      name,
      image: container.image,
      environment: Object.fromEntries(
        container.environment.map(({ name, value }) => [name, value])
      )
    };
  };
  return {
    cluster: clusters[0]!,
    erp: await read("CarbonERPService"),
    mes: await read("CarbonMESService")
  };
}

/** The certificate on the HTTPS listener of the load balancer behind `host`. */
async function certificateFor(service: string): Promise<string> {
  const { LoadBalancers } = await aws<{
    LoadBalancers: { LoadBalancerArn: string; LoadBalancerName: string }[];
  }>("elbv2", "describe-load-balancers");
  // Names are cut to 32 characters: `CarbonERPServic-<suffix>`.
  const matches = LoadBalancers.filter((lb) =>
    lb.LoadBalancerName.startsWith(`${service.slice(0, 15)}-`)
  );
  if (matches.length !== 1) stop(`${matches.length} balancers for ${service}.`);
  const { Listeners } = await aws<{
    Listeners: { Port: number; Certificates?: { CertificateArn: string }[] }[];
  }>(
    "elbv2", "describe-listeners",
    "--load-balancer-arn", matches[0]!.LoadBalancerArn
  );
  return (
    Listeners.find((l) => l.Port === 443)?.Certificates?.[0]?.CertificateArn ??
    stop(`${service} has no HTTPS certificate.`)
  );
}

/** Both apps' images exist for the commit, so its build passed that far. */
async function assertImages(registry: string, commit: string): Promise<void> {
  const [host, ...namespace] = registry.split("/");
  const { token } = (await (
    await fetch(`https://${host}/token/`)
  ).json()) as { token: string };
  for (const app of ["erp", "mes"]) {
    const response = await fetch(
      `https://${host}/v2/${[...namespace, "carbon", app].join("/")}/manifests/${commit}`,
      { method: "HEAD", headers: { Authorization: `Bearer ${token}` } }
    );
    if (!response.ok) {
      stop(`No ${app} image for ${commit} (${response.status}). Did it build?`);
    }
  }
}

/** The EC2 instance that serves the workspace's Supabase. */
async function databaseInstance(supabaseUrl: string): Promise<string> {
  const { Reservations } = await aws<{
    Reservations: { Instances: { InstanceId: string }[] }[];
  }>(
    "ec2", "describe-instances", "--filters",
    `Name=dns-name,Values=${await publicName(new URL(supabaseUrl).hostname)}`,
    "Name=instance-state-name,Values=running"
  );
  const ids = Reservations.flatMap((r) => r.Instances.map((i) => i.InstanceId));
  return ids.length === 1 ? ids[0]! : stop(`${ids.length} database servers.`);
}

async function publicName(host: string): Promise<string> {
  const { resolveCname } = await import("node:dns/promises");
  return (await resolveCname(host))[0] ?? stop(`${host} has no CNAME.`);
}

/** A port nothing uses: a fixed one could reach a local database instead. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

function answers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    const done = (answered: boolean) => {
      socket.destroy();
      resolve(answered);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Gives `work` a local port that reaches the server's Postgres until it ends. */
async function withDatabase<T>(
  instance: string,
  work: (port: number) => Promise<T>
): Promise<T> {
  const port = await freePort();
  const session = run({
    reject: false,
    stdin: "ignore",
    // Its own process group, so stopping it also stops the plugin it starts.
    detached: true
  })`aws ssm start-session --target ${instance} --document-name AWS-StartPortForwardingSession --parameters ${`portNumber=5432,localPortNumber=${port}`}`;
  const close = () => {
    try {
      if (session.pid) process.kill(-session.pid, "SIGINT");
    } catch {
      // Already gone.
    }
  };
  // Ctrl-C ends the process without running "exit" handlers unless asked to.
  const interrupt = () => process.exit(130);
  process.once("exit", close);
  process.once("SIGINT", interrupt);
  let ended: string | undefined;
  void session.then(({ stderr, stdout }) => {
    ended = stderr || stdout || "no output";
  });
  try {
    for (let second = 0; !(await answers(port)); second++) {
      if (ended !== undefined) stop(`The database tunnel failed: ${ended}`);
      if (second === 30) stop("The database tunnel did not open in 30 s.");
      await sleep(1_000);
    }
    return await work(port);
  } finally {
    close();
    await session;
    process.off("exit", close);
    process.off("SIGINT", interrupt);
  }
}

/** Runs one command on the server and returns its output. */
async function onServer(instance: string, command: string): Promise<string> {
  const { Command } = await aws<{ Command: { CommandId: string } }>(
    "ssm", "send-command", "--instance-ids", instance,
    "--document-name", "AWS-RunShellScript",
    "--parameters", JSON.stringify({ commands: [command] })
  );
  for (let attempt = 0; attempt < 120; attempt++) {
    await sleep(2_500);
    const result = await aws<{
      Status: string;
      StandardOutputContent: string;
      StandardErrorContent: string;
    }>(
      "ssm", "get-command-invocation",
      "--command-id", Command.CommandId, "--instance-id", instance
    );
    if (result.Status === "Success") return result.StandardOutputContent;
    if (!["Pending", "InProgress", "Delayed"].includes(result.Status)) {
      stop(`${result.Status} on the server: ${result.StandardErrorContent}`);
    }
  }
  return stop("The server did not finish in 5 minutes.");
}

/**
 * SST fills what sst.config.ts reads from the shell and from these files, so a
 * developer's own keys would go live unless the run stops here.
 */
function assertNoLocalSettings(
  inputs: string[],
  env: Record<string, string>
): void {
  for (const file of [".env", ".env.prod"]) {
    if (existsSync(`${ROOT}/${file}`)) {
      stop(`Move ${file} away: SST would deploy its values.`);
    }
  }
  const local = inputs.filter(
    (name) => env[name] === undefined && process.env[name] !== undefined
  );
  if (local.length > 0) {
    stop(
      `Your shell sets ${local.join(", ")}, which GovCloud does not have. Unset it, or add it with --set.`
    );
  }
}

/** Updates the edge functions as CI does, and checks what the server has. */
async function syncFunctions(instance: string): Promise<string> {
  // Through ubuntu's sudo: git refuses ubuntu's checkout to plain root.
  await onServer(
    instance,
    "cd /home/ubuntu && runuser -u ubuntu -- sudo -n bash /home/ubuntu/supabase/sync-carbon-functions.sh"
  );
  const state = await onServer(
    instance,
    "docker inspect -f '{{.State.Running}}' supabase-edge-functions"
  );
  if (state.trim() !== "true") stop("The edge functions are not running.");
  return serverCommit(instance);
}

async function serverCommit(instance: string): Promise<string> {
  const head = await onServer(
    instance,
    "runuser -u ubuntu -- git -C /home/ubuntu/carbon rev-parse HEAD"
  );
  return head.trim();
}

/** Waits for ECS to finish replacing the tasks, or to roll them back. */
async function assertRolledOut(commit: string): Promise<void> {
  const { cluster } = await runningServices();
  const wait = () =>
    run({
      reject: false
    })`aws ecs wait services-stable --cluster ${cluster} --services CarbonERPService CarbonMESService`;
  // One wait gives up after 10 minutes, and draining old tasks can take 5.
  let waited = await wait();
  if (waited.exitCode !== 0) waited = await wait();
  if (waited.exitCode !== 0) {
    stop(
      `ECS is still replacing the apps after 20 minutes. The old ones keep serving. ${waited.stderr}`
    );
  }
  const live = await runningServices();
  for (const { name, environment } of [live.erp, live.mes]) {
    if (environment.CARBON_COMMIT_SHA !== commit) {
      stop(
        `${name} went back to ${environment.CARBON_COMMIT_SHA}: the new version did not start, now or in an earlier run. Read its stopped task's log, then deploy a newer commit. The database is already migrated.`
      );
    }
  }
}

async function deploy(): Promise<void> {
  console.log(apply ? "🚀 Deploying GovCloud" : "🔎 Preview: deploys nothing");

  const identity = await aws<{ Account: string; Arn: string }>(
    "sts",
    "get-caller-identity"
  );
  if (!identity.Arn.startsWith("arn:aws-us-gov:")) {
    stop("This AWS login is not GovCloud. Set AWS_PROFILE.");
  }
  console.log(`✅ Signed in as ${identity.Arn.split("/").pop()}`);

  const commit = await checkedOutCommit();
  const { erp, mes } = await runningServices();
  const running = erp.environment.CARBON_COMMIT_SHA ?? stop("No live commit.");
  if (!(await isAncestor(running, commit))) {
    // Migrations only go forward: older code would meet a newer schema.
    stop(`${commit} is older than the running ${running}.`);
  }
  const { stdout: count } =
    await run`git rev-list --count ${`${running}..${commit}`}`;
  console.log(
    `✅ Running ${running.slice(0, 10)}, deploying ${commit.slice(0, 10)} (${count} commits ahead)`
  );

  const registry = erp.image.split("/carbon/erp:")[0]!;
  await assertImages(registry, commit);
  console.log("✅ Both app images exist");

  const inputs = configInputs(
    (await run`git show ${`${commit}:sst.config.ts`}`).stdout
  );
  const changed: Record<string, string> = {};
  for (const name of options.set) {
    if (!inputs.includes(name)) stop(`sst.config.ts does not read ${name}.`);
    changed[name] = process.env[name] || stop(`--set ${name}: export it first.`);
  }
  // Changed before they are compared: a rollback of one app leaves the two with
  // different values, and --set is how to repair that.
  const { settings, ...recovered } = appSettings(
    { ...erp.environment, ...changed },
    { ...mes.environment, ...changed }
  );
  Object.assign(settings, changed);
  secrets = [...recovered.secrets, ...Object.values(changed)];
  const env: Record<string, string> = {
    ...settings,
    AWS_ACCOUNT_ID: identity.Account,
    AWS_REGION: REGION,
    CERT_ARN_ERP: await certificateFor(erp.name),
    CERT_ARN_MES: await certificateFor(mes.name),
    IMAGE_REGISTRY: registry,
    IMAGE_TAG: commit
  };
  assertNoLocalSettings(inputs, env);
  if (options.set.length > 0) {
    console.log(`✅ Changing settings: ${options.set.join(", ")}`);
  }
  const before = configInputs(
    (await run`git show ${`${running}:sst.config.ts`}`).stdout
  );
  const unset = inputs.filter((n) => !before.includes(n) && !env[n]);
  if (unset.length > 0) {
    console.log(`⚠️  New in this version and not set: ${unset.join(", ")}`);
  }
  if (settings.CARBON_FLAGS_ENDPOINT) {
    console.log("⚠️  Feature flags stay as they are; CI would refresh them");
  }
  if (
    !(await samePath("apps/assembler", running, commit)) ||
    !(await samePath("crates", running, commit))
  ) {
    console.log("⚠️  The assembler changed. This command does not deploy it");
  }

  const supabaseUrl = settings.SUPABASE_URL ?? stop("No SUPABASE_URL.");
  const instance = await databaseInstance(supabaseUrl);

  const pending = await selectPendingScripts(
    createClient<LedgerDatabase>(
      supabaseUrl,
      settings.SUPABASE_SERVICE_ROLE_KEY ?? stop("No service role key."),
      { auth: { autoRefreshToken: false, persistSession: false } }
    )
  );
  if (pending.length > 0) {
    stop(
      `One-off scripts have not run here, and this command does not run them: ${pending.map((s) => s.name).join(", ")}`
    );
  }

  // The server pulls main, so main must hold the same functions as the commit.
  if (!(await samePath(FUNCTIONS, commit, "origin/main"))) {
    stop("main has newer edge functions than this commit. Deploy a newer one.");
  }
  const server = await serverCommit(instance);
  const functionsChanged = !(await samePath(FUNCTIONS, server, commit));

  const migrate = (...flags: string[]) =>
    withDatabase(
      instance,
      (port) =>
        run({
          env: { PGSSLMODE: "disable" }, // Session Manager encrypts the tunnel.
          all: true
        })`supabase db push --workdir packages/database --include-all --yes ${flags} --db-url ${loopbackDbUrl(settings.SUPABASE_DB_URL ?? stop("No database URL."), port)}`
    );
  const show = (output: string | undefined) =>
    console.log(
      redact(output ?? "", secrets)
        .split("\n")
        // Whole task definitions are one line of the diff.
        .map((line) => `   ${line.slice(0, 160)}`)
        .join("\n")
    );

  console.log("🔎 Database migrations");
  show((await migrate("--dry-run")).all);
  console.log(`🔎 Edge functions: ${functionsChanged ? "changed" : "same"}`);

  if (!apply) {
    console.log("🔎 Apps");
    const diff = await run({
      env,
      all: true
    })`npx --yes ${SST} diff --stage prod --print-logs=false`;
    show(diff.all);
    console.log("✅ Preview finished. Nothing was deployed.");
    return;
  }

  console.log("🚀 Migrating the database");
  show((await migrate()).all);
  console.log("🚀 Updating the edge functions");
  // Always: an earlier run can have pulled the code and failed after that.
  const synced = await syncFunctions(instance);
  // The server pulled main, which can be newer than the last fetch here.
  await run`git fetch --quiet origin main`;
  if (!(await samePath(FUNCTIONS, synced, commit))) {
    stop(
      `main moved: the server has the edge functions of ${synced}. The apps are not deployed. Check out main and run this again.`
    );
  }
  await run({ env, stdio: "inherit" })`npx --yes ${SST} deploy --stage prod`;
  console.log("🚀 Waiting for ECS to replace the apps");
  await assertRolledOut(commit);
  await withRetry(
    () =>
      run`curl --fail --silent --show-error -X PUT ${settings.ERP_URL}/api/inngest`
  );
  for (const url of [settings.ERP_URL, settings.MES_URL]) {
    await withRetry(() => run`curl --fail --silent ${url}/health`);
  }
  console.log(`✅ GovCloud runs ${commit}`);
}

deploy().catch((error) => {
  // execa puts the command line, connection string included, in its message,
  // and the reason a command failed comes last in its output.
  const message = error instanceof Error ? error.message : String(error);
  console.error(`🔴 ${redact(message, secrets).slice(-4_000)}`);
  process.exit(1);
});
