import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { signEs256 } from "../server/push/apns.ts";
import { ecP256Key, keyFileProblem } from "../server/push/keys.ts";

const USAGE = `usage: node --no-warnings scripts/asc.ts <command>

  builds [--limit N]   the latest builds of the app (bundle id CREW_IOS_BUNDLE_ID, default dev.aiadevs.crew):
                       version (build number), processing state, upload date, TestFlight internal state
  runs [--limit N]     the latest Xcode Cloud build runs of the app (at most 5), with the actions and issues of a failed one
  start [branch]       starts every enabled Xcode Cloud workflow of the app (the iPhone and the Mac build) on a branch (default release); a push to release starts them by itself, so this only rebuilds without a push
  apps                 the team's apps: id, bundle id, name

env: CREW_ASC_KEY_ID, CREW_ASC_ISSUER_ID, CREW_ASC_KEY_FILE (default ~/.config/crew/keys/asc-AuthKey_<keyId>.p8),
     CREW_ASC_HOST (default https://api.appstoreconnect.apple.com)`;

const TOKEN_TTL_S = 15 * 60;

type Resource = { type: string; id: string; attributes?: Record<string, unknown>; relationships?: Record<string, { data?: { type: string; id: string } | null }> };
type Document = { data?: Resource[] | Resource; included?: Resource[]; errors?: { status?: string; code?: string; title?: string; detail?: string }[] };

class AscError extends Error {}

function expand(path: string): string {
  const expanded = path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  return isAbsolute(expanded) ? expanded : resolve(expanded);
}

function settings(env: NodeJS.ProcessEnv): { keyFile: string; keyId: string; issuerId: string; host: string; bundleId: string } {
  const keyId = env.CREW_ASC_KEY_ID?.trim() ?? "";
  const issuerId = env.CREW_ASC_ISSUER_ID?.trim() ?? "";
  const missing = [keyId ? null : "CREW_ASC_KEY_ID", issuerId ? null : "CREW_ASC_ISSUER_ID"].filter((name): name is string => name !== null);
  if (missing.length > 0) throw new AscError(`missing ${missing.join(", ")}`);
  const keyFile = expand(env.CREW_ASC_KEY_FILE?.trim() || join(homedir(), ".config", "crew", "keys", `asc-AuthKey_${keyId}.p8`));
  const host = (env.CREW_ASC_HOST?.trim() || "https://api.appstoreconnect.apple.com").replace(/\/+$/, "");
  const bundleId = env.CREW_IOS_BUNDLE_ID?.trim() || "dev.aiadevs.crew";
  return { keyFile, keyId, issuerId, host, bundleId };
}

function token(cfg: ReturnType<typeof settings>, nowMs: number): string {
  const problem = keyFileProblem(cfg.keyFile);
  if (problem) throw new AscError(problem);
  const key = ecP256Key(readFileSync(cfg.keyFile, "utf8"));
  const iat = Math.floor(nowMs / 1000);
  return signEs256(key, { alg: "ES256", kid: cfg.keyId, typ: "JWT" }, { iss: cfg.issuerId, iat, exp: iat + TOKEN_TTL_S, aud: "appstoreconnect-v1" });
}

async function get(host: string, jwt: string, path: string, params: Record<string, string>, post?: unknown): Promise<Document> {
  const url = new URL(`${host}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  let response: Response;
  try {
    const headers: Record<string, string> = { authorization: `Bearer ${jwt}`, accept: "application/json" };
    if (post !== undefined) headers["content-type"] = "application/json";
    response = await fetch(url, { method: post === undefined ? "GET" : "POST", headers, body: post === undefined ? undefined : JSON.stringify(post), signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    throw new AscError(`App Store Connect is not reachable at ${host}: ${(error as Error).message}`);
  }
  const text = await response.text();
  let body: Document = {};
  try {
    body = text ? (JSON.parse(text) as Document) : {};
  } catch {
    if (response.ok) throw new AscError(`App Store Connect answered ${response.status} without JSON`);
  }
  if (!response.ok) {
    const first = body.errors?.[0];
    const what = first ? `${first.code ?? first.status ?? ""}: ${first.title ?? ""}${first.detail ? ` (${first.detail})` : ""}` : text.slice(0, 200);
    throw new AscError(`${response.status} ${what}`.replace(/\s+/g, " ").trim());
  }
  return body;
}

function list(doc: Document): Resource[] {
  return Array.isArray(doc.data) ? doc.data : doc.data ? [doc.data] : [];
}

function attr(resource: Resource | undefined, name: string): string | null {
  const value = resource?.attributes?.[name];
  return value === undefined || value === null ? null : String(value);
}

function when(iso: string | null): string {
  if (!iso) return "-";
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC` : iso;
}

async function apps(cfg: ReturnType<typeof settings>, jwt: string): Promise<string> {
  const doc = await get(cfg.host, jwt, "/v1/apps", { "fields[apps]": "bundleId,name,sku", limit: "200" });
  const rows = list(doc).map((app) => `${app.id} · ${attr(app, "bundleId") ?? "-"} · ${attr(app, "name") ?? "-"}`);
  return rows.length > 0 ? rows.join("\n") : "no apps";
}

async function findApp(cfg: ReturnType<typeof settings>, jwt: string): Promise<Resource> {
  const found = await get(cfg.host, jwt, "/v1/apps", { "filter[bundleId]": cfg.bundleId, "fields[apps]": "bundleId,name", limit: "200" });
  const app = list(found).find((item) => attr(item, "bundleId") === cfg.bundleId);
  if (!app) throw new AscError(`no app with bundle id ${cfg.bundleId} in App Store Connect (scripts/asc.ts apps lists them)`);
  return app;
}

function counts(resource: Resource): string {
  const raw = resource.attributes?.issueCounts;
  if (!raw || typeof raw !== "object") return "";
  const parts = Object.entries(raw as Record<string, unknown>).filter(([, value]) => typeof value === "number" && value > 0).map(([name, value]) => `${name} ${value}`);
  return parts.length > 0 ? ` · ${parts.join(", ")}` : "";
}

async function runs(cfg: ReturnType<typeof settings>, jwt: string, limit: number): Promise<string> {
  const app = await findApp(cfg, jwt);
  const product = list(await get(cfg.host, jwt, `/v1/apps/${app.id}/ciProduct`, { "fields[ciProducts]": "name" }))[0];
  if (!product) return `${attr(app, "name") ?? cfg.bundleId}: no Xcode Cloud product yet`;
  const doc = await get(cfg.host, jwt, `/v1/ciProducts/${product.id}/buildRuns`, {
    sort: "-number",
    limit: String(limit),
    include: "workflow",
    "fields[ciBuildRuns]": "number,createdDate,startedDate,finishedDate,executionProgress,completionStatus,issueCounts,workflow",
    "fields[ciWorkflows]": "name",
  });
  const workflowNames = new Map((doc.included ?? []).filter((item) => item.type === "ciWorkflows").map((item) => [item.id, attr(item, "name")]));
  const lines: string[] = [`${attr(app, "name") ?? cfg.bundleId} · Xcode Cloud`];
  const found = list(doc);
  if (found.length === 0) lines.push("no build runs yet");
  for (const run of found) {
    const workflowId = run.relationships?.workflow?.data?.id;
    const workflowName = workflowId ? workflowNames.get(workflowId) : undefined;
    lines.push(`#${attr(run, "number") ?? "?"}${workflowName ? ` · ${workflowName}` : ""} · ${attr(run, "executionProgress") ?? "-"} · ${attr(run, "completionStatus") ?? "-"} · started ${when(attr(run, "startedDate"))} · finished ${when(attr(run, "finishedDate"))}${counts(run)}`);
    const status = attr(run, "completionStatus");
    if (status !== "FAILED" && status !== "ERRORED") continue;
    const actions = list(await get(cfg.host, jwt, `/v1/ciBuildRuns/${run.id}/actions`, { "fields[ciBuildActions]": "name,actionType,executionProgress,completionStatus,issueCounts" }));
    for (const action of actions) {
      lines.push(`  ${attr(action, "name") ?? attr(action, "actionType") ?? "action"} · ${attr(action, "completionStatus") ?? "-"}${counts(action)}`);
      const issues = list(await get(cfg.host, jwt, `/v1/ciBuildActions/${action.id}/issues`, { "fields[ciIssues]": "issueType,message", limit: "10" }));
      for (const issue of issues) lines.push(`    ${attr(issue, "issueType") ?? "-"}: ${(attr(issue, "message") ?? "").replace(/\s+/g, " ").slice(0, 400)}`);
    }
  }
  return lines.join("\n");
}

async function start(cfg: ReturnType<typeof settings>, jwt: string, branch: string): Promise<string> {
  const app = await findApp(cfg, jwt);
  const product = list(await get(cfg.host, jwt, `/v1/apps/${app.id}/ciProduct`, { "fields[ciProducts]": "name" }))[0];
  if (!product) throw new AscError(`${attr(app, "name") ?? cfg.bundleId} has no Xcode Cloud product yet`);
  const workflows = list(await get(cfg.host, jwt, `/v1/ciProducts/${product.id}/workflows`, { "fields[ciWorkflows]": "name,isEnabled", limit: "50" })).filter((w) => w.attributes?.isEnabled !== false);
  if (workflows.length === 0) throw new AscError("no enabled Xcode Cloud workflow");
  const repo = list(await get(cfg.host, jwt, `/v1/ciProducts/${product.id}/primaryRepositories`, { "fields[scmRepositories]": "repositoryName", limit: "10" }))[0];
  if (!repo) throw new AscError("the Xcode Cloud product has no repository");
  const refs = list(await get(cfg.host, jwt, `/v1/scmRepositories/${repo.id}/gitReferences`, { "fields[scmGitReferences]": "canonicalName,isDeleted", limit: "200" }));
  const ref = refs.find((r) => attr(r, "canonicalName") === `refs/heads/${branch}` && r.attributes?.isDeleted !== true);
  if (!ref) throw new AscError(`no branch ${branch} in the repository Xcode Cloud reads`);
  const lines: string[] = [];
  for (const workflow of workflows) {
    const run = list(
      await get(cfg.host, jwt, "/v1/ciBuildRuns", {}, {
        data: { type: "ciBuildRuns", relationships: { workflow: { data: { type: "ciWorkflows", id: workflow.id } }, sourceBranchOrTag: { data: { type: "scmGitReferences", id: ref.id } } } },
      }),
    )[0];
    lines.push(`#${attr(run, "number") ?? "?"} started: ${attr(workflow, "name") ?? "workflow"} on ${branch}`);
  }
  return lines.join("\n");
}

async function builds(cfg: ReturnType<typeof settings>, jwt: string, limit: number): Promise<string> {
  const app = await findApp(cfg, jwt);
  const doc = await get(cfg.host, jwt, "/v1/builds", {
    "filter[app]": app.id,
    sort: "-uploadedDate",
    limit: String(limit),
    include: "preReleaseVersion,buildBetaDetail",
    "fields[builds]": "version,uploadedDate,processingState,expired,preReleaseVersion,buildBetaDetail",
    "fields[preReleaseVersions]": "version,platform",
    "fields[buildBetaDetails]": "internalBuildState,externalBuildState",
  });
  const included = new Map((doc.included ?? []).map((item) => [`${item.type}/${item.id}`, item]));
  const related = (build: Resource, name: string): Resource | undefined => {
    const ref = build.relationships?.[name]?.data;
    return ref ? included.get(`${ref.type}/${ref.id}`) : undefined;
  };
  const head = `${attr(app, "name") ?? cfg.bundleId} (${cfg.bundleId}, app ${app.id})`;
  const rows = list(doc).map((build) => {
    const version = attr(related(build, "preReleaseVersion"), "version") ?? "?";
    const internal = attr(related(build, "buildBetaDetail"), "internalBuildState");
    const expired = build.attributes?.expired === true ? " · expired" : "";
    return `${version} (${attr(build, "version") ?? "?"}) · ${attr(build, "processingState") ?? "-"} · uploaded ${when(attr(build, "uploadedDate"))} · TestFlight internal ${internal ?? "unknown"}${expired}`;
  });
  return [head, ...(rows.length > 0 ? rows : ["no builds yet"])].join("\n");
}

async function main(argv: string[]): Promise<string> {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h" || command === "help") return USAGE;
  if (command !== "builds" && command !== "apps" && command !== "runs" && command !== "start") throw new AscError(`unknown command ${command} (scripts/asc.ts --help)`);
  let limit = 10;
  if (command === "start") {
    const branch = rest[0] ?? "release";
    if (rest.length > 1 || !/^[A-Za-z0-9._\/-]+$/.test(branch)) throw new AscError("usage: scripts/asc.ts start [branch]");
    const cfg = settings(process.env);
    return start(cfg, token(cfg, Date.now()), branch);
  }
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    const value = arg === "--limit" ? rest[(i += 1)] : arg.startsWith("--limit=") ? arg.slice(8) : null;
    if ((command !== "builds" && command !== "runs") || value === null) throw new AscError(`unexpected argument ${arg} (scripts/asc.ts --help)`);
    limit = Number(value);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new AscError("--limit must be a whole number from 1 to 200");
  }
  const cfg = settings(process.env);
  const jwt = token(cfg, Date.now());
  if (command === "apps") return apps(cfg, jwt);
  return command === "runs" ? runs(cfg, jwt, Math.min(limit, 5)) : builds(cfg, jwt, limit);
}

main(process.argv.slice(2)).then(
  (out) => process.stdout.write(`${out}\n`),
  (error: Error) => {
    process.stderr.write(`asc: ${error instanceof AscError ? error.message : error.message || String(error)}\n`);
    process.exitCode = 1;
  },
);
