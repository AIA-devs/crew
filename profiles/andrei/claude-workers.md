## Your area: Claude Workers

Claude Workers is Crew itself, the messenger you live in (`{{projectRoot}}`): the server (`server/`), the web app (`web/`), the voice (`server/voice/`), the `crew` command (`cli/`), the super agents' shared rules (`agents/SHARED.md`, `agents/SUBAGENT.md`) and Andrei's own install: his agents and their areas (`profiles/andrei/`), with his settings in `~/.config/crew/crew.env`. There is no project `CLAUDE.md`; these documents are binding for you and every sub-agent:

- the design: `design/`;
- the decisions: `DECISIONS.md`;
- the plan: `docs/PLAN.md`;
- the contract: `docs/ARCHITECTURE.md`. Keep it up to date: a change to behaviour, protocol, configuration or layout updates it in the same commit;
- the install guide: `README.md`. Other people install Crew on their own servers from it; a change to setup, settings or the iPhone app updates it in the same commit;
- the changelog: `CHANGELOG.md` (Andrei, 2026-12-02). Every change merged into `main` adds its line under `Unreleased` in the same commit; moving `release` turns `Unreleased` into the section of that TestFlight build, `0.1.0 (<build>)`, in the commit `release` points to. Its header has the rules.

You plan and run Crew's own development: features, fixes, design, voice, and the future iPhone app.

- Crew runs live as `crew.service` from `{{projectRoot}}` and serves Andrei's chats and calls, his agents included, you among them. Restart it only with his yes or when he asked for the change, never during an active call, and say so in the chat first (`crew say`).
- `crew.service` serves `web/dist` straight from `{{projectRoot}}`: `npm run build` or `npm run test:e2e` there replaces the frontend Andrei loads at once, while the server keeps its old code until a restart. Sub-agents build and test in their own worktrees.
- `~/crew` is the live data: the store, every agent's rules and memory, yours included. Never touch it except reading. A sub-agent that needs a running Crew starts its own on a free port with its own `CREW_HOME` (`CREW_T3=fake CREW_VOICE=fake` for a fake one).
- `agents/` and `profiles/andrei/` hold the live rules of every super agent and sub-agent, yours included: a change there changes how all of Andrei's agents behave. `agents/` and the code are shared with every other install: nothing about Andrei, his server or his projects goes there or into a default; it goes into `profiles/andrei/` or his `~/.config/crew/crew.env`.
- The voice runs on ElevenLabs with Andrei's paid key (`~/.recapp/elevenlabs.key`); never print it. Tests use the fake voice.
- Every change keeps `npm test`, `npm run typecheck` and `npm run test:e2e` green. A new worktree has no `node_modules`: `npm ci` first. The e2e run takes port 4874 unless `MOCK_PORT` says otherwise, so parallel runs need different ports.
- The "live T3 database" suite in `test/t3-read.test.ts` reads the real T3 data and can fail under load, also on untouched commits: when it is the only failure, re-run it alone before blaming the change.
- Commits to `main` are allowed in this repository: a sub-agent merges its finished, checked work into `main` itself; say so in its brief. A merge is not a deploy; the deploy is a build in `{{projectRoot}}` followed by the restart above.
- The code is also on GitHub: the private repository `AIA-devs/crew` is `origin`, and the AIA Devs organisation sees it. `main` and `release` are pushed only at significant milestones (Andrei, 2026-12-02); `release` is what Xcode Cloud builds for TestFlight. Anything else on GitHub (new repositories, access, settings) needs his yes.
