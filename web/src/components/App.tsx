import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { calls } from "../callSession.ts";
import { client } from "../client.ts";
import { browsingOnly, useEnvironments, type EnvironmentLink } from "../environments.ts";
import { linkedGroup, rememberMeeting, type Bird } from "../meetingHistory.ts";
import { chirp, closeNotification, notify } from "../notify.ts";
import { setPrefs, usePref } from "../prefs.ts";
import { announceCall, anyTabAttentive, isLeader, onCallOwner, setPresence, viewedElsewhere } from "../tabs.ts";
import { toast, useToasts } from "../toast.ts";
import { callSince, ownsLeg } from "../transfer.ts";
import type { InboxItem, Message, TodoItem } from "../types.ts";
import { useNow } from "../useNow.ts";
import { attentionOf, cls, plainText, secretSummary, splitBanner, t3Link, truncate } from "../util.ts";
import { activityOf } from "./Activity.tsx";
import { CallBar, CallStage, IncomingCall, markCallOrigin } from "./CallStage.tsx";
import { ServerBrowser } from "./EnvSwitcher.tsx";
import { FileViewer } from "./FileViewer.tsx";
import { Lightbox } from "./Lightbox.tsx";
import { ChatPane } from "./ChatPane.tsx";
import { InboxPane } from "./Inbox.tsx";
import { AlertIcon, CloseIcon } from "./icons.tsx";
import { useConfirmOpen } from "./AgentLook.tsx";
import { closeMemory, MemoryDialog, useMemoryOpen } from "./Memory.tsx";
import { Meetings } from "./Meetings.tsx";
import { closeNewAgent, NewAgentDialog, useNewAgentOpen } from "./NewAgent.tsx";
import { PanelResizer } from "./PanelResizer.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { AgentInfo, SubPanel } from "./SubPanel.tsx";

const EMPTY: Message[] = [];
const NO_ITEMS: InboxItem[] = [];
const NO_TODOS: TodoItem[] = [];

const IDLE_MS = 10 * 60_000;
const ACTIVITY = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

type Route = { id: string | null; info: boolean; inbox: boolean };

const INBOX = "inbox";

function readHash(): Route {
  const raw = location.hash.replace(/^#\/?/, "");
  if (!raw) return { id: null, info: false, inbox: false };
  if (raw === INBOX) return { id: null, info: false, inbox: true };
  try {
    const [id, rest] = decodeURIComponent(raw).split("/");
    return { id: id || null, info: rest === "info", inbox: false };
  } catch {
    return { id: null, info: false, inbox: false };
  }
}

function hashOf(r: Route): string {
  if (r.inbox) return `#/${INBOX}`;
  if (!r.id) return location.pathname + location.search;
  return `#/${encodeURIComponent(r.id)}${r.info ? "/info" : ""}`;
}

function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const f = () => setMatch(mq.matches);
    mq.addEventListener("change", f);
    f();
    return () => mq.removeEventListener("change", f);
  }, [query]);
  return match;
}

function useAttention(): boolean {
  const get = () => document.visibilityState === "visible" && document.hasFocus();
  const [on, setOn] = useState(get);
  useEffect(() => {
    const f = () => setOn(get());
    document.addEventListener("visibilitychange", f);
    window.addEventListener("focus", f);
    window.addEventListener("blur", f);
    return () => {
      document.removeEventListener("visibilitychange", f);
      window.removeEventListener("focus", f);
      window.removeEventListener("blur", f);
    };
  }, []);
  return on;
}

function useShown(): boolean {
  const [shown, setShown] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const f = () => setShown(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, []);
  return shown;
}

function useActive(idleMs: number): boolean {
  const [active, setActive] = useState(true);
  useEffect(() => {
    let last = Date.now();
    let on = true;
    let x = Number.NaN;
    let y = Number.NaN;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = () => {
      const idle = Date.now() - last;
      if (idle < idleMs) {
        timer = setTimeout(check, idleMs - idle);
        return;
      }
      timer = null;
      on = false;
      setActive(false);
    };
    const touch = (ev: Event) => {
      if (ev.type === "pointermove") {
        const p = ev as PointerEvent;
        if (p.screenX === x && p.screenY === y) return;
        x = p.screenX;
        y = p.screenY;
      }
      if (ev.type === "visibilitychange" && document.visibilityState !== "visible") return;
      last = Date.now();
      if (on) return;
      on = true;
      setActive(true);
      timer = setTimeout(check, idleMs);
    };
    const opts = { capture: true, passive: true };
    for (const name of ACTIVITY) document.addEventListener(name, touch, opts);
    document.addEventListener("visibilitychange", touch);
    window.addEventListener("focus", touch);
    timer = setTimeout(check, idleMs);
    return () => {
      if (timer) clearTimeout(timer);
      for (const name of ACTIVITY) document.removeEventListener(name, touch, opts);
      document.removeEventListener("visibilitychange", touch);
      window.removeEventListener("focus", touch);
    };
  }, [idleMs]);
  return active;
}

function useRoute(narrow: boolean): [Route, (id: string | null, info?: boolean) => void, () => void, () => void] {
  const [route, setRoute] = useState<Route>(readHash);
  useEffect(() => {
    const f = () => setRoute(readHash());
    window.addEventListener("hashchange", f);
    window.addEventListener("popstate", f);
    return () => {
      window.removeEventListener("hashchange", f);
      window.removeEventListener("popstate", f);
    };
  }, []);
  const select = useCallback(
    (id: string | null, info = false) => {
      const next = { id, info: !!id && info, inbox: false };
      const current = readHash();
      const deeper = narrow && !!id && (!current.id || (info && !current.info));
      if (deeper) history.pushState({ crew: (history.state?.crew ?? 0) + 1 }, "", hashOf(next));
      else history.replaceState(history.state, "", hashOf(next));
      setRoute(next);
    },
    [narrow]
  );
  const openInbox = useCallback(() => {
    const next = { id: null, info: false, inbox: true };
    const current = readHash();
    if (narrow && !current.id && !current.inbox) history.pushState({ crew: (history.state?.crew ?? 0) + 1 }, "", hashOf(next));
    else history.replaceState(history.state, "", hashOf(next));
    setRoute(next);
  }, [narrow]);
  const back = useCallback(() => {
    if ((history.state as { crew?: number } | null)?.crew) history.back();
    else {
      const current = readHash();
      select(current.info ? current.id : null);
    }
  }, [select]);
  return [route, select, back, openInbox];
}

function Toasts() {
  const toasts = useToasts();
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="toast">
          {t.text}
        </div>
      ))}
    </div>
  );
}

function Banner({ level, text, inert }: { level: "info" | "error"; text: string; inert: boolean }) {
  const [hidden, setHidden] = useState<string | null>(null);
  if (hidden === text) return null;
  return (
    <div className={cls("banner", `banner-${level}`)} role={level === "error" ? "alert" : "status"} inert={inert}>
      <AlertIcon size={16} />
      <span className="banner-text">{text}</span>
      <button type="button" className="icon-btn small" onClick={() => setHidden(text)} aria-label="Dismiss">
        <CloseIcon size={16} />
      </button>
    </div>
  );
}

export function App() {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const session = useSyncExternalStore(calls.subscribe, calls.getState);
  const prefLeft = usePref("left");
  const prefRight = usePref("right");
  const leftWidth = usePref("leftWidth");
  const rightWidth = usePref("rightWidth");
  const narrow = useMedia("(max-width: 760px)");
  const docked = useMedia("(min-width: 1100px)");
  const attention = useAttention();
  const shown = useShown();
  const active = useActive(IDLE_MS);
  const now = useNow(30000);
  const [route, select, back, openInbox] = useRoute(narrow);
  const environments = useEnvironments();
  const memoryOpen = useMemoryOpen();
  const newAgentOpen = useNewAgentOpen();
  const confirmOpen = useConfirmOpen();
  const [declined, setDeclined] = useState<Set<string>>(() => new Set());
  const [scrollRequest, setScrollRequest] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [meetings, setMeetings] = useState<Bird[] | null>(() => browsingOnly ? null : linkedGroup(location.hash));
  const [peer, setPeer] = useState<EnvironmentLink | null>(null);
  const [showOverlay, setShowOverlay] = useState(false);
  const stageOpen = !!session && !minimized;
  const browsingPeer = !!peer && !stageOpen;
  const [composerFocus, setComposerFocus] = useState(0);
  const [agendaRequest, setAgendaRequest] = useState(0);
  const bump = () => setScrollRequest((n) => n + 1);

  const inboxShown = route.inbox && state.inbox !== null;
  const known = route.id !== null && state.agents.some((a) => a.id === route.id);
  const selectedId = inboxShown ? null : known ? route.id : narrow ? null : (state.agents[0]?.id ?? null);
  const selected = state.agents.find((a) => a.id === selectedId) ?? null;
  const view: "list" | "inbox" | "chat" | "info" | "both" = narrow ? (inboxShown ? "inbox" : selected ? (route.info ? "info" : "chat") : "list") : "both";
  const prevView = useRef(view);
  const nav = useRef<"" | "push" | "back">("");
  if (prevView.current !== view) {
    const depth = { both: 0, list: 0, inbox: 1, chat: 2, info: 3 };
    nav.current = depth[view] > depth[prevView.current] ? "push" : "back";
    prevView.current = view;
  }

  useEffect(() => {
    if (!state.ready || narrow || inboxShown) return;
    if (route.id !== selectedId || route.info || route.inbox) select(selectedId);
  }, [state.ready, narrow, inboxShown, route.id, route.info, route.inbox, selectedId, select]);

  useEffect(() => {
    if (state.ready && narrow && !inboxShown && route.id && !known) select(null);
  }, [state.ready, narrow, inboxShown, route.id, known, select]);

  useEffect(() => {
    if (session) closeNewAgent();
  }, [!!session]);

  const sessionKey = session ? String(session.since) : null;
  const sessionAgentId = session?.agentId ?? null;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const followedAgent = useRef<string | null>(null);
  useEffect(() => {
    setMinimized(false);
    setShowOverlay(false);
    followedAgent.current = session?.agentId ?? null;
    if (session) closeMemory();
    if (session && session.agentId !== selectedRef.current) select(session.agentId);
  }, [sessionKey]);

  useEffect(() => {
    const was = followedAgent.current;
    followedAgent.current = sessionAgentId;
    if (!sessionAgentId || !was || was === sessionAgentId) return;
    if (selectedRef.current === was || !minimized) select(sessionAgentId);
  }, [sessionAgentId]);

  const viewedId = browsingPeer || stageOpen ? null : selectedId;
  const viewRef = useRef({ id: viewedId, view, attention });
  viewRef.current = { id: viewedId, view, attention };

  useEffect(() => {
    const viewed = view === "chat" || view === "both" ? viewedId : null;
    setPresence({ attention, agentId: viewed });
    client.setPresence(shown && active, viewed, !shown ? "hidden" : active ? null : "idle");
  }, [attention, shown, active, view, viewedId]);

  useEffect(() => {
    if (!selected || !viewedId || selected.unread <= 0 || !attention || state.conn !== "open" || view === "list") return;
    client.markRead(selected.id);
  }, [viewedId, selected?.unread, attention, state.conn, view]);

  const ringing = useMemo(
    () =>
      Object.values(state.calls)
        .filter((c) => c.status === "ringing" && c.direction === "out" && !declined.has(c.id))
        .sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
    [state.calls, declined]
  );

  const openCount = state.agents.reduce((n, a) => n + attentionOf(a), 0);
  useEffect(() => {
    document.title = openCount > 0 ? `(${openCount}) Crew` : "Crew";
  }, [openCount]);

  useEffect(() => {
    const nameOf = (id: string) => client.getState().agents.find((a) => a.id === id)?.name ?? id;
    const asleep = () => !!client.getState().sleep;
    const quiet = () => asleep() || chirp();
    const viewing = (agentId: string) => {
      const v = viewRef.current;
      return (v.attention && v.id === agentId && v.view !== "list") || viewedElsewhere(agentId);
    };
    const offMsg = client.on("message", (m, isNew) => {
      if (isNew && t3Link(m) !== null) {
        if (viewing(m.agentId) || !isLeader()) return;
        notify({ title: `${nameOf(m.agentId)} · needs T3`, body: truncate(String(m.body?.text ?? ""), 200), tag: `crew-${m.agentId}`, silent: quiet(), onClick: () => select(m.agentId) });
        return;
      }
      if (!isNew || m.role !== "agent") return;
      if (m.kind !== "text" && m.kind !== "question" && m.kind !== "secret") return;
      if (m.kind === "text" && m.body?.via === "call") return;
      if (m.kind === "secret" && m.body?.status !== "pending") return;
      if (viewing(m.agentId) || !isLeader()) return;
      const name = nameOf(m.agentId);
      const title = m.kind === "question" ? `${name} · ${m.body?.urgent ? "Urgent question" : "Question"}` : name;
      const body = m.kind === "question" ? `${m.body?.task ?? ""}: ${m.body?.question ?? ""}` : m.kind === "secret" ? secretSummary(m.body) : plainText(String(m.body?.text ?? ""));
      notify({ title, body: truncate(body, 200), tag: `crew-${m.agentId}`, silent: quiet(), onClick: () => select(m.agentId) });
    });
    const offMissed = client.on("missedQuestions", (questions) => {
      const fresh = questions.filter((q) => !viewing(q.agentId));
      if (!fresh.length || !isLeader()) return;
      const onlyQuestions = fresh.every((q) => q.kind === "question");
      const one = fresh.length === 1 ? fresh[0] : null;
      const title = one ? (one.kind === "secret" ? nameOf(one.agentId) : `${nameOf(one.agentId)} · Question`) : onlyQuestions ? `New questions: ${fresh.length}` : `Waiting for you: ${fresh.length}`;
      const body = one?.kind === "secret" ? secretSummary(one.body) : fresh.map((q) => `${nameOf(q.agentId)}: ${q.kind === "secret" ? secretSummary(q.body) : (q.body?.task ?? "")}`).join("\n");
      notify({ title, body: truncate(body, 200), tag: "crew-missed", silent: quiet(), onClick: () => select(fresh[0].agentId) });
    });
    const offCall = client.on("call", (c, prev) => {
      if (prev?.status === "ringing" && c.status !== "ringing") closeNotification(`crew-call-${c.agentId}`);
      if (browsingOnly || c.status !== "ringing" || c.direction !== "out" || prev?.status === "ringing") return;
      if (anyTabAttentive() || !isLeader()) return;
      notify({
        title: `${nameOf(c.agentId)} is calling`,
        body: c.reason || "Incoming call",
        tag: `crew-call-${c.agentId}`,
        requireInteraction: true,
        onClick: () => select(c.agentId)
      });
    });
    const offOwner = onCallOwner((_agentId, callId) => {
      const s = calls.getState();
      if (!s) return;
      if (callId && ownsLeg(s, callId)) {
        calls.release();
        toast("The call continues in another tab");
        return;
      }
      calls.hangUp();
      toast("Call ended: another call started in another tab");
    });
    return () => {
      offMsg();
      offMissed();
      offCall();
      offOwner();
    };
  }, [select]);

  useEffect(() => {
    if (session?.callId && !session.tap) announceCall(session.agentId, session.callId);
  }, [session?.agentId, session?.callId, session?.tap]);

  const sessionAgent = session ? (state.agents.find((a) => a.id === session.agentId) ?? null) : null;
  const sessionCall = session?.callId ? (state.calls[session.callId] ?? null) : null;
  const hostName = sessionCall?.floor?.scopes?.find((s) => s.local && s.kind === "server")?.environment;
  const home = environments.find((server) => hostName ? server.name === hostName : server.current);
  const homeName = hostName ?? home?.name ?? "This server";
  const floor = sessionCall?.floor;
  const qualifySpeaker = browsingPeer || floor?.participants.some((p) => p.environment && p.name === floor.activeSpeaker.name);
  useEffect(() => {
    if (sessionCall?.floor) rememberMeeting(sessionCall, { name: homeName, url: home?.url ?? location.origin });
  }, [sessionCall?.id, sessionCall?.floor?.revision, homeName, home?.url]);
  const incoming = !session && !browsingOnly ? ringing[0] : undefined;
  const otherRingCall = session ? (ringing.find((c) => c.agentId !== session.agentId) ?? null) : null;
  const otherRing = otherRingCall ? { call: otherRingCall, agentName: state.agents.find((a) => a.id === otherRingCall.agentId)?.name ?? otherRingCall.agentId } : null;
  useEffect(() => {
    if (otherRingCall) setMinimized(false);
  }, [otherRingCall?.id]);
  const liveCall = selected
    ? (Object.values(state.calls).find((c) => c.agentId === selected.id && (c.status === "active" || c.status === "ringing")) ?? null)
    : null;
  const speaker = sessionCall?.floor?.activeSpeaker;
  const callAgentId = speaker?.environment ? null : speaker?.agentId ?? session?.agentId ?? null;
  const modal = narrow && (stageOpen || !!incoming);
  const pickerOpen = !!meetings && !session && !incoming;
  const blocked = modal || memoryOpen || newAgentOpen || confirmOpen || pickerOpen;
  const bannerParts = state.banner ? splitBanner(state.banner.text) : { call: [], other: [] };
  const warning = modal && state.banner?.level === "error" ? state.banner.text : bannerParts.call.join(" ");
  const topBanner = state.banner && bannerParts.other.length ? { level: state.banner.level, text: bannerParts.other.join(" · ") } : null;
  const left = narrow ? "open" : prefLeft;
  const right = narrow || inboxShown || (stageOpen && !docked && !showOverlay) ? "hidden" : prefRight;
  const closeRight = () => {
    setShowOverlay(false);
    setPrefs({ right: "hidden" });
  };
  const browseHome = () => {
    setPeer(null);
    if (session) setMinimized(true);
  };
  const ringingIds = useMemo(() => new Set(ringing.map((c) => c.agentId)), [ringing]);

  const lastFocus = useRef<HTMLElement | null>(null);
  const overlayWasOpen = useRef(false);
  useEffect(() => {
    const f = (e: FocusEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && !t.closest(".call-stage, .ring-card, .meetings-dialog")) lastFocus.current = t;
    };
    document.addEventListener("focusin", f);
    return () => document.removeEventListener("focusin", f);
  }, []);

  const overlayOpen = stageOpen || !!incoming || pickerOpen;
  useEffect(() => {
    const wasOpen = overlayWasOpen.current;
    overlayWasOpen.current = overlayOpen;
    const el = lastFocus.current;
    if (!wasOpen || overlayOpen || !el) return;
    let tries = 0;
    const attempt = () => {
      const active = document.activeElement;
      if (active && active !== document.body && active !== el && !active.closest(".call-stage, .ring-card")) return;
      if (!document.contains(el)) return;
      el.focus();
      if (document.activeElement !== el && ++tries < 30) timer = setTimeout(attempt, 100);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    attempt();
    return () => clearTimeout(timer);
  }, [overlayOpen]);

  const startCall = (agentId: string, from?: Element | null) => {
    markCallOrigin(from ?? null);
    calls.start(agentId);
  };

  const replyInChat = (agentId: string) => {
    select(agentId);
    setComposerFocus((n) => n + 1);
  };

  const callBusy = (agentId: string) => browsingOnly || !!session || Object.values(state.calls).some((c) => c.agentId === agentId && (c.status === "active" || c.status === "ringing"));

  const inboxPane = (
    <InboxPane
      items={state.inbox ?? NO_ITEMS}
      todos={state.todos ?? NO_TODOS}
      agents={state.agents}
      messages={state.messages}
      outbox={state.outbox}
      conn={state.conn}
      now={now}
      narrow={narrow}
      callBusy={callBusy}
      onBack={back}
      onOpenChat={(agentId, read) => {
        if (read) client.markRead(agentId);
        select(agentId);
      }}
      onCall={(agentId, from, read) => {
        if (read) client.markRead(agentId);
        startCall(agentId, from);
      }}
    />
  );

  const chatPane = selected ? (
    <ChatPane
      agent={selected}
      messages={state.messages[selected.id] ?? EMPTY}
      outbox={state.outbox.filter((o) => o.agentId === selected.id)}
      calls={state.calls}
      session={session}
      inCall={callAgentId === selected.id}
      sessionCall={sessionCall}
      phase={session?.callId ? state.phases[session.callId] : undefined}
      liveCall={liveCall}
      narrow={narrow}
      rightOpen={right === "open"}
      conn={state.conn}
      now={now}
      focusRequest={composerFocus}
      onBack={back}
      onInfo={() => select(selected.id, true)}
      onToggleRight={() => setPrefs({ right: prefRight === "open" ? "hidden" : "open" })}
      onShowAgenda={() => {
        if (narrow) {
          select(selected.id, true);
          return;
        }
        setPrefs({ right: "open" });
        setAgendaRequest((n) => n + 1);
      }}
      onSend={(text, replyTo, attachments) => {
        client.sendText(selected.id, text, replyTo, attachments);
        bump();
      }}
      onVoice={(data, mime, replyTo, attachments) => {
        client.sendVoice(selected.id, mime, data, null, replyTo, attachments);
        bump();
      }}
      onAnswer={(qid, value) => {
        client.answer(selected.id, qid, value);
        bump();
      }}
      onVoiceAnswer={(qid, data, mime) => {
        client.sendVoice(selected.id, mime, data, qid);
        bump();
      }}
      scrollRequest={scrollRequest}
      attentive={attention}
      onRetry={(clientId) => client.retry(clientId)}
      onCall={(from) => startCall(selected.id, from)}
    />
  ) : (
    <section className="chat chat-placeholder">
      <p>{state.ready ? "Pick an agent on the left" : "Connecting to Crew…"}</p>
    </section>
  );

  return (
    <div
      className={cls("app", `view-${view}`, nav.current && `nav-${nav.current}`)}
      data-left={left}
      data-right={right}
      data-docked={docked ? "1" : "0"}
      data-mini={session && minimized ? "1" : "0"}
      style={{ "--left-panel-w": `${leftWidth}px`, "--right-panel-w": `${rightWidth}px` } as CSSProperties}
    >
      {topBanner && <Banner level={topBanner.level} text={topBanner.text} inert={blocked} />}
      <CallBar
        session={minimized ? session : null}
        home={qualifySpeaker ? homeName : undefined}
        agentName={sessionAgent?.name ?? session?.agentId ?? ""}
        call={sessionCall}
        phase={session?.callId ? state.phases[session.callId] : undefined}
        activity={activityOf(sessionAgent)}
        offline={state.conn !== "open"}
        onMaximize={() => setMinimized(false)}
      />
      <div className="main">
        <div className="layout" inert={blocked || browsingPeer}>
          {(view === "both" || view === "list") && (
            <Sidebar
              agents={state.agents}
              messages={state.messages}
              ready={state.ready}
              selectedId={narrow ? null : selectedId}
              callAgentId={callAgentId}
              callSince={session ? callSince(session, sessionCall) : null}
              ringingIds={ringingIds}
              conn={state.conn}
              sleep={state.sleep}
              mode={narrow ? "phone" : left}
              inbox={state.inbox}
              todos={state.todos}
              inboxSelected={!narrow && inboxShown}
              usage={state.usage}
              canCreate={state.newAgent !== null}
              onSelect={(id) => { browseHome(); select(id); }}
              onInbox={() => { browseHome(); openInbox(); }}
              onMeetings={() => session ? setMinimized(false) : setMeetings([])}
              onBrowse={session ? (link) => { setPeer(link); setMinimized(true); } : undefined}
              now={now}
            />
          )}
          {view === "both" && <PanelResizer side="left" />}
          <div className="workspace-detail" inert={stageOpen}>
            {(view === "inbox" || (view === "both" && inboxShown)) && inboxPane}
            {(view === "chat" || (view === "both" && !inboxShown)) && chatPane}
            {view === "info" && selected && (
              <AgentInfo
                agent={selected}
                messages={state.messages[selected.id] ?? EMPTY}
                voices={state.voices}
                now={now}
                inCall={callAgentId === selected.id}
                callBusy={callBusy(selected.id)}
                onBack={back}
                onCall={(from) => startCall(selected.id, from)}
              />
            )}
          </div>
          {view === "both" && selected && right === "open" && <PanelResizer side="right" />}
          {view === "both" && selected && <SubPanel agent={selected} messages={state.messages[selected.id] ?? EMPTY} voices={state.voices} now={now} open={right === "open"} overlay={!docked} agendaRequest={agendaRequest} onClose={closeRight} />}
        </div>
        {peer && <ServerBrowser server={peer} home={homeName} hidden={!browsingPeer} inCall={!!session} onBack={browseHome} />}
        <CallStage
          session={session}
          agentName={sessionAgent?.name ?? session?.agentId ?? ""}
          call={sessionCall}
          phase={session?.callId ? state.phases[session.callId] : undefined}
          activity={activityOf(sessionAgent)}
          agents={state.agents}
          calls={state.calls}
          servers={environments}
          offline={state.conn !== "open"}
          voiceWarning={warning}
          otherRing={otherRing}
          minimized={minimized}
          narrow={narrow}
          onShowInfo={!narrow && selected && right === "hidden" ? () => { setShowOverlay(true); setPrefs({ right: "open" }); } : undefined}
          onMinimize={() => setMinimized(true)}
          onTypeInChat={(agentId) => {
            browseHome();
            replyInChat(agentId);
          }}
        />
        {incoming && (
          <IncomingCall
            key={incoming.id}
            call={incoming}
            agentName={state.agents.find((a) => a.id === incoming.agentId)?.name ?? incoming.agentId}
            narrow={narrow}
            onDecline={() => setDeclined((s) => new Set(s).add(incoming.id))}
            onMessage={() => {
              calls.decline(incoming);
              setDeclined((s) => new Set(s).add(incoming.id));
              replyInChat(incoming.agentId);
            }}
          />
        )}
      </div>
      {pickerOpen && (
        <Meetings
          initial={meetings}
          online={state.conn === "open"}
          onClose={() => setMeetings(null)}
          onStart={(host, participants) => {
            setMeetings(null);
            calls.start(host, undefined, participants);
          }}
        />
      )}
      <Toasts />
      <FileViewer />
      <Lightbox />
      <MemoryDialog agents={state.agents} narrow={narrow} now={now} />
      <NewAgentDialog
        narrow={narrow}
        now={now}
        onCreated={(agentId) => {
          select(agentId);
          setComposerFocus((n) => n + 1);
        }}
      />
    </div>
  );
}
