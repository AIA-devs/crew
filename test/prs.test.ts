import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { loadConfig } from "../server/config.ts";
import { DEFAULT_PR_QUERY, githubRepo, parsePullRequests, prGraphql, prSearches, PullRequests, remoteRepos, type Runner } from "../server/prs.ts";
import { boot, makeApp, type TestApp, waitFor } from "./helpers.ts";

function node(number: number, repo: string, createdAt: string, extra: Record<string, unknown> = {}) {
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    isDraft: false,
    createdAt,
    updatedAt: createdAt,
    reviewDecision: null,
    mergeable: "MERGEABLE",
    repository: { nameWithOwner: repo },
    commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
    ...extra,
  };
}

function answer(nodes: unknown[]): string {
  return JSON.stringify({ data: { search: { nodes } } });
}

describe("pull requests: parsing", () => {
  test("review, checks and conflicts are mapped, drafts and other nodes are skipped, the oldest comes first", () => {
    const prs = parsePullRequests(
      JSON.parse(
        answer([
          node(7, "Org/web", "2026-12-02T10:00:00Z", { reviewDecision: "APPROVED", commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] } }),
          node(3, "Org/api", "2026-12-01T09:00:00Z", { reviewDecision: "CHANGES_REQUESTED", mergeable: "CONFLICTING", commits: { nodes: [{ commit: { statusCheckRollup: { state: "ERROR" } } }] } }),
          node(9, "Org/api", "2026-12-02T11:00:00Z", { isDraft: true }),
          node(4, "Org/app", "2026-12-01T12:00:00Z", { reviewDecision: "REVIEW_REQUIRED", commits: { nodes: [{ commit: { statusCheckRollup: { state: "PENDING" } } }] } }),
          {},
        ]),
      ),
    );
    assert.deepEqual(
      prs.map((pr) => [pr.repo, pr.number, pr.review, pr.checks, pr.conflicts]),
      [
        ["Org/api", 3, "changes_requested", "failing", true],
        ["Org/app", 4, "review_required", "running", false],
        ["Org/web", 7, "approved", "passing", false],
      ],
    );
    assert.deepEqual(prs[2], { repo: "Org/web", number: 7, title: "PR 7", url: "https://github.com/Org/web/pull/7", createdAt: "2026-12-02T10:00:00Z", updatedAt: "2026-12-02T10:00:00Z", review: "approved", checks: "passing", conflicts: false, author: null });
    assert.throws(() => parsePullRequests({ errors: [{ message: "bad" }] }), /unexpected GitHub answer/);
  });

  test("in the agents' repositories only his own and bots' pull requests count, not colleagues' or dependabot's; his own and review requests count anywhere; the author shows when it is not him", () => {
    const by = (login: string, type = "User") => ({ author: { login, __typename: type } });
    const prs = parsePullRequests({
      data: {
        viewer: { login: "owner-login" },
        mine: { nodes: [node(1, "Else/where", "2026-12-01T01:00:00Z", by("owner-login"))] },
        review: { nodes: [node(2, "Else/team", "2026-12-01T02:00:00Z", by("colleague"))] },
        repo0: {
          nodes: [
            node(3, "Org/app", "2026-12-01T03:00:00Z", by("pipeline-bot", "Bot")),
            node(4, "Org/app", "2026-12-01T04:00:00Z", by("colleague")),
            node(5, "Org/app", "2026-12-01T05:00:00Z", by("dependabot", "Bot")),
            node(6, "Org/app", "2026-12-01T06:00:00Z", by("owner-login")),
            node(1, "Else/where", "2026-12-01T01:00:00Z", by("owner-login")),
          ],
        },
      },
    });
    assert.deepEqual(prs.map((pr) => [pr.repo, pr.number, pr.author]), [
      ["Else/where", 1, null],
      ["Else/team", 2, "colleague"],
      ["Org/app", 3, "pipeline-bot"],
      ["Org/app", 6, null],
    ]);
    const searches = prSearches("is:pr is:open author:@me", ["org/app", "org/web"]);
    assert.deepEqual(searches.map((s) => s.alias), ["mine", "review", "repo0", "repo1"]);
    assert.equal(searches[2]!.query, "is:pr is:open draft:false archived:false repo:org/app");
    assert.match(prGraphql(searches), /^query \{ viewer \{ login \} mine: search\(query: "is:pr is:open author:@me", type: ISSUE, first: 50\) \{ nodes \{ \.\.\.P \} \} review: search\(query: "is:pr is:open draft:false archived:false review-requested:@me"/);
    assert.deepEqual(prSearches(null, ["org/app"]), []);
  });

  test("GitHub remotes in every form give owner/name; other hosts give nothing", () => {
    assert.equal(githubRepo("https://github.com/AIA-devs/crew.git"), "aia-devs/crew");
    assert.equal(githubRepo("https://token@github.com/AIA-devs/crew"), "aia-devs/crew");
    assert.equal(githubRepo("git@github.com:Org/Repo.git"), "org/repo");
    assert.equal(githubRepo("ssh://git@github.com/Org/repo"), "org/repo");
    assert.equal(githubRepo("https://gitlab.com/org/repo.git"), null);
    assert.deepEqual(remoteRepos("origin\thttps://github.com/Org/A.git (fetch)\norigin\thttps://github.com/Org/A.git (push)\nup\tgit@github.com:Org/B.git (fetch)\n"), ["org/a", "org/b"]);
  });

  test("the query defaults to the server user's open pull requests, is off with CREW_PR_QUERY=off and in fake mode unless set", () => {
    assert.equal(loadConfig({ CREW_T3: "real" }).prQuery, DEFAULT_PR_QUERY);
    assert.equal(loadConfig({ CREW_T3: "real", CREW_PR_QUERY: "off" }).prQuery, null);
    assert.equal(loadConfig({ CREW_T3: "fake" }).prQuery, null);
    assert.equal(loadConfig({ CREW_T3: "fake", CREW_PR_QUERY: "is:pr is:open review-requested:@me" }).prQuery, "is:pr is:open review-requested:@me");
    assert.equal(loadConfig({ CREW_PR_POLL_MS: "1000" }).prPollMs, 60_000);
  });
});

describe("pull requests: checks", () => {
  type Call = { cmd: string; args: string[] };

  function runner(state: { calls: Call[]; gh: () => string; remotes: Record<string, string> }): Runner {
    return async (cmd, args) => {
      state.calls.push({ cmd, args });
      if (cmd === "git") {
        const out = state.remotes[args[1]!];
        if (out === undefined) throw new Error("not a git repository");
        return out;
      }
      return state.gh();
    };
  }

  test("a check maps repositories to agents by their remotes, reports a change once, keeps the last list on an error and logs it once", async () => {
    const changes: number[] = [];
    const events: [string, unknown][] = [];
    let now = 0;
    const state = {
      calls: [] as Call[],
      gh: () => answer([node(1, "Org/A", "2026-12-01T10:00:00Z"), node(2, "Other/x", "2026-12-01T11:00:00Z")]),
      remotes: { "/p/alpha": "origin\thttps://github.com/org/a.git (fetch)\n", "/p/beta": "origin\tgit@github.com:Org/A.git (fetch)\n", "/p/ws/tool": "origin\thttps://github.com/Other/x.git (fetch)\n" } as Record<string, string>,
    };
    const prs = new PullRequests({
      query: "is:pr is:open author:@me",
      pollMs: 300_000,
      agents: () => [
        { id: "alpha", projectRoot: "/p/alpha" },
        { id: "beta", projectRoot: "/p/beta" },
        { id: "gamma", projectRoot: "/p/none" },
        { id: "delta", projectRoot: "/p/ws" },
      ],
      subdirs: async (root) => (root === "/p/ws" ? ["/p/ws/docs", "/p/ws/tool"] : []),
      onChange: () => changes.push(now),
      log: (kind, detail) => events.push([kind, detail]),
      run: runner(state),
      now: () => now,
    });
    await prs.check();
    assert.deepEqual(prs.list().map((item) => [item.agentId, item.pr.repo, item.pr.number]), [["alpha", "Org/A", 1], ["delta", "Other/x", 2]], "a folder that is no repository is searched one level down");
    assert.equal(changes.length, 1);
    const gh = state.calls.find((call) => call.cmd === "gh")!;
    assert.deepEqual(gh.args.slice(0, 3), ["api", "graphql", "-f"]);
    assert.ok(gh.args[3]!.includes('mine: search(query: "is:pr is:open author:@me"'));
    assert.ok(gh.args[3]!.includes('repo0: search(query: "is:pr is:open draft:false archived:false repo:org/a"'));
    assert.ok(gh.args[3]!.includes('repo1: search(query: "is:pr is:open draft:false archived:false repo:other/x"'));
    await prs.check();
    assert.equal(changes.length, 1, "an unchanged list is not reported again");
    state.gh = () => {
      throw new Error("gh: To get started with GitHub CLI, please run: gh auth login");
    };
    await prs.check();
    await prs.check();
    assert.equal(prs.list().length, 2, "an error keeps the last list");
    assert.deepEqual(events, [["prs-error", { error: "gh: To get started with GitHub CLI, please run: gh auth login" }]]);
    state.gh = () => answer([node(9, "Nobody/z", "2026-12-01T12:00:00Z")]);
    await prs.check();
    assert.deepEqual(prs.list().map((item) => item.agentId), [null]);
    state.gh = () => answer([]);
    await prs.check();
    assert.deepEqual(prs.list(), []);
    assert.equal(changes.length, 3);
    assert.deepEqual(events[1], ["prs-ok", { count: 1 }]);
  });

  test("refresh runs at most every 30 s; with no query nothing ever runs", async () => {
    let now = 0;
    const state = { calls: [] as Call[], gh: () => answer([]), remotes: {} };
    const prs = new PullRequests({ query: "q", pollMs: 300_000, agents: () => [], onChange: () => {}, log: () => {}, run: runner(state), now: () => now });
    await prs.refresh();
    assert.equal(prs.refresh(), null);
    now += 30_001;
    await prs.refresh();
    assert.equal(state.calls.length, 2);
    const off = new PullRequests({ query: null, pollMs: 300_000, agents: () => [], onChange: () => {}, log: () => {}, run: runner(state), now: () => now });
    off.start();
    assert.equal(off.refresh(), null);
    await off.check();
    off.stop();
    assert.equal(state.calls.length, 2);
  });
});

describe("pull requests: in the waiting-for-you list", () => {
  let app: TestApp;
  let socket: WebSocket | null = null;
  afterEach(async () => {
    socket?.close();
    socket = null;
    await app?.cleanup();
  });

  test("pull requests come after missed calls and before the lists to discuss, in the snapshot and the inbox frame; inbox.refresh asks GitHub again", async () => {
    let ghCalls = 0;
    let nodes = [node(5, "Org/alpha-repo", "2026-11-30T10:00:00Z", { reviewDecision: "APPROVED" })];
    const prRunner: Runner = async (cmd, args) => {
      if (cmd === "git") return args[1]!.endsWith("/alpha") ? "origin\thttps://github.com/Org/alpha-repo.git (fetch)\n" : "";
      ghCalls += 1;
      return answer(nodes);
    };
    app = makeApp({ env: { CREW_PR_QUERY: "is:pr is:open author:@me" }, overrides: { prRunner } });
    await boot(app);
    app.agents.addAgenda("beta", "Budget", null);
    const missed = app.store.addMessage("beta", "agent", "call", { callId: "cm", direction: "out", status: "missed", reason: "r", startedAt: "", transcript: [] });
    await app.pullRequests.check();
    assert.deepEqual(
      app.supervisor.inbox().map((item) => [item.id, item.agentId, item.kind]),
      [
        [`c${missed.id}`, "beta", "missed-call"],
        ["pr:Org/alpha-repo#5", "alpha", "pr"],
        [app.supervisor.inbox().at(-1)!.id, "beta", "agenda"],
      ],
    );
    assert.equal(app.supervisor.inbox()[1]!.pr!.review, "approved");
    const port = await app.listen();
    const frames: { t: string; [key: string]: any }[] = [];
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") frames.push(JSON.parse(event.data));
    });
    await new Promise<void>((resolve) => socket!.addEventListener("open", () => resolve()));
    const snapshot = await waitFor(() => frames.find((f) => f.t === "snapshot"));
    assert.ok(snapshot.inbox.some((item: { kind: string; agentId: string | null }) => item.kind === "pr" && item.agentId === "alpha"));
    const before = ghCalls;
    nodes = [...nodes, node(6, "Elsewhere/tool", "2026-12-01T10:00:00Z")];
    socket.send(JSON.stringify({ t: "inbox.refresh" }));
    await waitFor(() => ghCalls === before);
    app.clock.advance(31_000);
    socket.send(JSON.stringify({ t: "inbox.refresh" }));
    const updated = await waitFor(() => frames.find((f) => f.t === "inbox" && f.items.some((item: { id: string }) => item.id === "pr:Elsewhere/tool#6")));
    assert.equal(ghCalls, before + 1);
    assert.equal(updated.items.find((item: { id: string }) => item.id === "pr:Elsewhere/tool#6").agentId, null);
  });
});
