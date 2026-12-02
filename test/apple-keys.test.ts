import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, type KeyObject, verify } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { repoRoot } from "../server/config.ts";
import { tempDir } from "./helpers.ts";

type Run = { code: number | null; stdout: string; stderr: string };

function script(name: string, args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", join(repoRoot, "scripts", name), ...args], { env: { PATH: process.env.PATH ?? "", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString()));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function ecKey(curve = "prime256v1"): { pem: string; publicKey: KeyObject; body: string; print: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: curve });
  const pem = String(privateKey.export({ type: "pkcs8", format: "pem" }));
  const body = pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  const print = `sha256:${createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16)}`;
  return { pem, publicKey, body, print };
}

describe("scripts/install-apple-key.ts", () => {
  let home = "";
  let secrets = "";
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(secrets, { recursive: true, force: true });
  });

  function setup(): void {
    home = tempDir("crew-home-");
    secrets = tempDir("crew-secret-");
  }

  function paste(name: string, text: string): string {
    const file = join(secrets, name);
    writeFileSync(file, text);
    return file;
  }

  const install = (args: string[]) => script("install-apple-key.ts", args, { HOME: home });

  test("a paste with collapsed newlines and spaces is re-wrapped, validated and written with modes 700 and 600; only the path and the fingerprint are printed", async () => {
    setup();
    const key = ecKey();
    const spaced = `${key.body.slice(0, 30)} \u00a0\t${key.body.slice(30)}`;
    const collapsed = paste("collapsed", `  -----BEGIN PRIVATE KEY----- ${spaced} -----END PRIVATE KEY-----\r\n`);
    const run = await install(["apns", "abc123defg", collapsed]);
    assert.equal(run.code, 0, run.stderr);
    const target = join(home, ".config", "crew", "keys", "apns-AuthKey_ABC123DEFG.p8");
    assert.equal(run.stdout, `installed: ${target}\npublic key ${key.print}\n`);
    assert.equal(run.stdout.includes(key.body.slice(10, 30)), false);
    assert.equal(readFileSync(target, "utf8"), key.pem);
    assert.equal(statSync(target).mode & 0o777, 0o600);
    assert.equal(statSync(join(home, ".config", "crew", "keys")).mode & 0o777, 0o700);
    const glued = paste("glued", `-----BEGIN PRIVATE KEY-----${key.body}-----END PRIVATE KEY-----`);
    const again = await install(["apns", "ABC123DEFG", glued]);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(again.stdout, `already installed: ${target}\npublic key ${key.print}\n`);
    const bodyOnly = paste("body", key.body.match(/.{1,50}/g)!.join("\n"));
    const asc = await install(["asc", "ZYX987WVUT", bodyOnly]);
    assert.equal(asc.code, 0, asc.stderr);
    assert.equal(readFileSync(join(home, ".config", "crew", "keys", "asc-AuthKey_ZYX987WVUT.p8"), "utf8"), key.pem);
  });

  test("a different key is not overwritten without --force", async () => {
    setup();
    const first = ecKey();
    const second = ecKey();
    const target = join(home, ".config", "crew", "keys", "asc-AuthKey_KEY1234567.p8");
    assert.equal((await install(["asc", "KEY1234567", paste("first", first.pem)])).code, 0);
    const refused = await install(["asc", "KEY1234567", paste("second", second.pem)]);
    assert.deepEqual([refused.code, refused.stdout], [1, ""]);
    assert.equal(refused.stderr, `install-apple-key: ${target} already holds a different key (public key ${first.print}); add --force to replace it\n`);
    assert.equal(readFileSync(target, "utf8"), first.pem);
    const forced = await install(["asc", "KEY1234567", join(secrets, "second"), "--force"]);
    assert.equal(forced.code, 0, forced.stderr);
    assert.equal(forced.stdout, `installed: ${target}\npublic key ${second.print}\n`);
    assert.equal(readFileSync(target, "utf8"), second.pem);
    assert.equal(statSync(target).mode & 0o777, 0o600);
  });

  test("wrong keys, wrong ids and wrong arguments are one-line errors that never echo the key", async () => {
    setup();
    const p384 = ecKey("secp384r1");
    const rsa = String(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }));
    const cases: [string[], string][] = [
      [["apns", "ABC123DEFG", paste("p384", p384.pem)], "the key is not an EC P-256 private key"],
      [["apns", "ABC123DEFG", paste("rsa", rsa)], "the key is not an EC P-256 private key"],
      [["apns", "ABC123DEFG", paste("junk", "-----BEGIN PRIVATE KEY-----\nnot a key at all!\n-----END PRIVATE KEY-----\n")], "the key is not base64 between BEGIN and END lines"],
      [["apns", "ABC123DEFG", paste("cut", p384.body.slice(0, 40))], "the key cannot be parsed as a PKCS#8 private key"],
      [["apns", "ABC123DEFG", paste("empty", "\n")], "the file holds no key"],
      [["apns", "ABC123DEFG", join(secrets, "absent")], `cannot read ${join(secrets, "absent")}`],
      [["apns", "SHORT", paste("ok", ecKey().pem)], "the key id must be 10 letters and digits, not SHORT"],
      [["voip", "ABC123DEFG", join(secrets, "ok")], "the kind must be apns or asc, not voip"],
      [["apns", "ABC123DEFG"], "usage: node --no-warnings scripts/install-apple-key.ts <apns|asc> <keyId> <secretFile> [--force]"],
    ];
    for (const [args, error] of cases) {
      const run = await install(args);
      assert.deepEqual([run.code, run.stdout, run.stderr], [1, "", `install-apple-key: ${error}\n`], args.join(" "));
      assert.equal(run.stderr.includes(p384.body.slice(10, 30)), false);
    }
    assert.equal(existsSync(join(home, ".config", "crew", "keys", "apns-AuthKey_ABC123DEFG.p8")), false);
  });
});

type Seen = { method: string; path: string; query: URLSearchParams; authorization: string; body: unknown };

describe("scripts/asc.ts", () => {
  let server: Server;
  let host = "";
  let home = "";
  let key: ReturnType<typeof ecKey>;
  let keyFile = "";
  const seen: Seen[] = [];
  let respond: (request: Seen) => { status: number; body: unknown } = () => ({ status: 404, body: {} });

  before(async () => {
    home = tempDir("crew-asc-");
    key = ecKey();
    keyFile = join(home, "AuthKey_ASC1234567.p8");
    writeFileSync(keyFile, key.pem);
    server = createServer((req: IncomingMessage, res) => {
      const url = new URL(req.url ?? "/", "http://asc.local");
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        const request = { method: req.method ?? "", path: url.pathname, query: url.searchParams, authorization: String(req.headers.authorization ?? ""), body: text ? (JSON.parse(text) as unknown) : null };
        seen.push(request);
        const answer = respond(request);
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  });

  afterEach(() => {
    seen.splice(0);
  });

  const env = (extra: Record<string, string> = {}) => ({ HOME: home, CREW_ASC_KEY_FILE: keyFile, CREW_ASC_KEY_ID: "ASC1234567", CREW_ASC_ISSUER_ID: "69a6de70-03db-47e3-e053-5b8c7c11a4d1", CREW_ASC_HOST: host, ...extra });

  function jwt(request: Seen): { header: any; claims: any } {
    assert.match(request.authorization, /^Bearer /);
    const [header, claims, signature] = request.authorization.slice(7).split(".");
    assert.ok(header && claims && signature);
    assert.equal(verify("sha256", Buffer.from(`${header}.${claims}`), { key: key.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")), true, "the JWT verifies with the public key");
    return { header: JSON.parse(Buffer.from(header, "base64url").toString()), claims: JSON.parse(Buffer.from(claims, "base64url").toString()) };
  }

  const APPS = {
    data: [
      { type: "apps", id: "6700000001", attributes: { bundleId: "dev.aiadevs.crew", name: "AIA Crew", sku: "crew" } },
      { type: "apps", id: "6700000002", attributes: { bundleId: "dev.aiadevs.other", name: "Other", sku: "other" } },
    ],
  };

  const BUILDS = {
    data: [
      { type: "builds", id: "b2", attributes: { version: "14", uploadedDate: "2026-12-01T09:30:00.000-08:00", processingState: "VALID", expired: false }, relationships: { preReleaseVersion: { data: { type: "preReleaseVersions", id: "p1" } }, buildBetaDetail: { data: { type: "buildBetaDetails", id: "d2" } } } },
      { type: "builds", id: "b1", attributes: { version: "13", uploadedDate: "2026-11-30T08:00:00.000+00:00", processingState: "PROCESSING", expired: true }, relationships: { preReleaseVersion: { data: { type: "preReleaseVersions", id: "p1" } }, buildBetaDetail: { data: null } } },
    ],
    included: [
      { type: "preReleaseVersions", id: "p1", attributes: { version: "0.2", platform: "IOS" } },
      { type: "buildBetaDetails", id: "d2", attributes: { internalBuildState: "IN_BETA_TESTING", externalBuildState: "READY_FOR_BETA_SUBMISSION" } },
    ],
  };

  test("builds signs an ES256 JWT for App Store Connect, finds the app by bundle id and prints the latest builds", async () => {
    respond = (request) => {
      if (request.path === "/v1/apps") return { status: 200, body: { data: APPS.data.filter((app) => app.attributes.bundleId === request.query.get("filter[bundleId]")) } };
      if (request.path === "/v1/builds") return { status: 200, body: BUILDS };
      return { status: 404, body: {} };
    };
    const started = Math.floor(Date.now() / 1000);
    const run = await script("asc.ts", ["builds", "--limit", "5"], env());
    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      run.stdout,
      [
        "AIA Crew (dev.aiadevs.crew, app 6700000001)",
        "0.2 (14) · VALID · uploaded 2026-12-01 17:30 UTC · TestFlight internal IN_BETA_TESTING",
        "0.2 (13) · PROCESSING · uploaded 2026-11-30 08:00 UTC · TestFlight internal unknown · expired",
        "",
      ].join("\n"),
    );
    assert.deepEqual(seen.map((request) => `${request.method} ${request.path}`), ["GET /v1/apps", "GET /v1/builds"]);
    assert.equal(seen[0]!.query.get("filter[bundleId]"), "dev.aiadevs.crew");
    const builds = seen[1]!.query;
    assert.equal(builds.get("filter[app]"), "6700000001");
    assert.equal(builds.get("sort"), "-uploadedDate");
    assert.equal(builds.get("limit"), "5");
    assert.deepEqual(builds.get("include")!.split(",").sort(), ["buildBetaDetail", "preReleaseVersion"]);
    assert.ok(builds.get("fields[buildBetaDetails]")!.includes("internalBuildState"));
    const { header, claims } = jwt(seen[0]!);
    assert.deepEqual(header, { alg: "ES256", kid: "ASC1234567", typ: "JWT" });
    assert.equal(claims.iss, "69a6de70-03db-47e3-e053-5b8c7c11a4d1");
    assert.equal(claims.aud, "appstoreconnect-v1");
    assert.ok(Math.abs(claims.iat - started) <= 5, "iat is now");
    assert.ok(claims.exp > claims.iat && claims.exp - claims.iat <= 20 * 60, "exp is at most 20 minutes after iat");
    assert.deepEqual(Object.keys(claims).sort(), ["aud", "exp", "iat", "iss"]);
  });

  test("runs prints the Xcode Cloud build runs and, for a failed one, its actions and issues", async () => {
    respond = (request) => {
      if (request.path === "/v1/apps") return { status: 200, body: { data: APPS.data.filter((app) => app.attributes.bundleId === request.query.get("filter[bundleId]")) } };
      if (request.path === "/v1/apps/6700000001/ciProduct") return { status: 200, body: { data: { type: "ciProducts", id: "cp1", attributes: { name: "Crew" } } } };
      if (request.path === "/v1/ciProducts/cp1/buildRuns")
        return {
          status: 200,
          body: {
            data: [
              { type: "ciBuildRuns", id: "r2", attributes: { number: 2, startedDate: "2026-12-01T23:43:00Z", finishedDate: "2026-12-01T23:51:00Z", executionProgress: "COMPLETE", completionStatus: "FAILED", issueCounts: { errors: 1, warnings: 0 } } },
              { type: "ciBuildRuns", id: "r1", attributes: { number: 1, startedDate: "2026-12-01T22:00:00Z", finishedDate: null, executionProgress: "RUNNING", completionStatus: null } },
            ],
          },
        };
      if (request.path === "/v1/ciBuildRuns/r2/actions") return { status: 200, body: { data: [{ type: "ciBuildActions", id: "a1", attributes: { name: "Archive - iOS", actionType: "ARCHIVE", completionStatus: "FAILED", issueCounts: { errors: 1 } } }] } };
      if (request.path === "/v1/ciBuildActions/a1/issues") return { status: 200, body: { data: [{ type: "ciIssues", id: "i1", attributes: { issueType: "ERROR", message: "Provisioning profile  doesn't include\n the aps-environment entitlement." } }] } };
      return { status: 404, body: {} };
    };
    const run = await script("asc.ts", ["runs", "--limit", "2"], env());
    assert.equal(run.code, 0, run.stderr);
    assert.equal(
      run.stdout,
      [
        "AIA Crew · Xcode Cloud",
        "#2 · COMPLETE · FAILED · started 2026-12-01 23:43 UTC · finished 2026-12-01 23:51 UTC · errors 1",
        "  Archive - iOS · FAILED · errors 1",
        "    ERROR: Provisioning profile doesn't include the aps-environment entitlement.",
        "#1 · RUNNING · - · started 2026-12-01 22:00 UTC · finished -",
        "",
      ].join("\n"),
    );
    assert.equal(seen.find((request) => request.path === "/v1/ciProducts/cp1/buildRuns")!.query.get("sort"), "-number");
  });

  test("start runs the only enabled workflow on refs/heads/<branch> (release by default) and prints the run number", async () => {
    respond = (request) => {
      if (request.path === "/v1/apps") return { status: 200, body: { data: APPS.data.filter((app) => app.attributes.bundleId === request.query.get("filter[bundleId]")) } };
      if (request.path === "/v1/apps/6700000001/ciProduct") return { status: 200, body: { data: { type: "ciProducts", id: "cp1", attributes: { name: "Crew" } } } };
      if (request.path === "/v1/ciProducts/cp1/workflows") return { status: 200, body: { data: [{ type: "ciWorkflows", id: "wf1", attributes: { name: "Internal TestFlight Build", isEnabled: true } }, { type: "ciWorkflows", id: "wf0", attributes: { name: "Old", isEnabled: false } }] } };
      if (request.path === "/v1/ciProducts/cp1/primaryRepositories") return { status: 200, body: { data: [{ type: "scmRepositories", id: "repo1", attributes: { repositoryName: "crew" } }] } };
      if (request.path === "/v1/scmRepositories/repo1/gitReferences") return { status: 200, body: { data: [{ type: "scmGitReferences", id: "ref-main", attributes: { canonicalName: "refs/heads/main", isDeleted: false } }, { type: "scmGitReferences", id: "ref-release", attributes: { canonicalName: "refs/heads/release", isDeleted: false } }] } };
      if (request.path === "/v1/ciBuildRuns" && request.method === "POST") return { status: 201, body: { data: { type: "ciBuildRuns", id: "run7", attributes: { number: 7, executionProgress: "PENDING" } } } };
      return { status: 404, body: {} };
    };
    const run = await script("asc.ts", ["start"], env());
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, "#7 started: Internal TestFlight Build on release\n");
    const post = seen.find((request) => request.method === "POST")!;
    assert.deepEqual(post.body, { data: { type: "ciBuildRuns", relationships: { workflow: { data: { type: "ciWorkflows", id: "wf1" } }, sourceBranchOrTag: { data: { type: "scmGitReferences", id: "ref-release" } } } } });
    const missing = await script("asc.ts", ["start", "nope"], env());
    assert.deepEqual([missing.code, missing.stderr], [1, "asc: no branch nope in the repository Xcode Cloud reads\n"]);
  });

  test("apps lists the team's apps; an unknown bundle id and Apple's errors are one-line errors", async () => {
    respond = () => ({ status: 200, body: APPS });
    const run = await script("asc.ts", ["apps"], env());
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, "6700000001 · dev.aiadevs.crew · AIA Crew\n6700000002 · dev.aiadevs.other · Other\n");
    respond = () => ({ status: 200, body: { data: [] } });
    const missing = await script("asc.ts", ["builds"], env({ CREW_IOS_BUNDLE_ID: "dev.aiadevs.nope" }));
    assert.deepEqual([missing.code, missing.stderr], [1, "asc: no app with bundle id dev.aiadevs.nope in App Store Connect (scripts/asc.ts apps lists them)\n"]);
    respond = () => ({ status: 401, body: { errors: [{ status: "401", code: "NOT_AUTHORIZED", title: "Authentication credentials are missing or invalid.", detail: "Provide a properly configured and signed bearer token, and make sure that it has not expired." }] } });
    const denied = await script("asc.ts", ["apps"], env());
    assert.deepEqual(
      [denied.code, denied.stdout, denied.stderr],
      [1, "", "asc: 401 NOT_AUTHORIZED: Authentication credentials are missing or invalid. (Provide a properly configured and signed bearer token, and make sure that it has not expired.)\n"],
    );
  });

  test("settings: missing ids are named, the key file defaults to the installed asc key, and an unusable key stops before any request", async () => {
    const none = await script("asc.ts", ["builds"], { HOME: home, CREW_ASC_HOST: host });
    assert.deepEqual([none.code, none.stderr], [1, "asc: missing CREW_ASC_KEY_ID, CREW_ASC_ISSUER_ID\n"]);
    const defaultFile = join(home, ".config", "crew", "keys", "asc-AuthKey_ASC1234567.p8");
    const absent = await script("asc.ts", ["apps"], env({ CREW_ASC_KEY_FILE: "" }));
    assert.deepEqual([absent.code, absent.stderr], [1, `asc: the key file ${defaultFile} cannot be read\n`]);
    const installed = await script("install-apple-key.ts", ["asc", "ASC1234567", keyFile], { HOME: home });
    assert.equal(installed.code, 0, installed.stderr);
    respond = () => ({ status: 200, body: APPS });
    const viaDefault = await script("asc.ts", ["apps"], env({ CREW_ASC_KEY_FILE: "" }));
    assert.equal(viaDefault.code, 0, viaDefault.stderr);
    jwt(seen.at(-1)!);
    const count = seen.length;
    const rsaFile = join(home, "rsa.p8");
    writeFileSync(rsaFile, generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }));
    const rsa = await script("asc.ts", ["apps"], env({ CREW_ASC_KEY_FILE: rsaFile }));
    assert.deepEqual([rsa.code, rsa.stderr], [1, `asc: the key file ${rsaFile} is not usable: the key is not an EC P-256 private key\n`]);
    assert.equal(seen.length, count);
    const usage = await script("asc.ts", ["builds", "--limit", "0"], env());
    assert.deepEqual([usage.code, usage.stderr], [1, "asc: --limit must be a whole number from 1 to 200\n"]);
    const unknown = await script("asc.ts", ["testers"], env());
    assert.deepEqual([unknown.code, unknown.stderr], [1, "asc: unknown command testers (scripts/asc.ts --help)\n"]);
  });
});
