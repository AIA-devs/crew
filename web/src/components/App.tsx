import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { calls } from "../callSession.ts";
import { client } from "../client.ts";
import { chime, closeNotification, notify } from "../notify.ts";
import { announceCall, anyTabAttentive, isLeader, onCallOwner, setPresence, viewedElsewhere } from "../tabs.ts";
import { toast } from "../toast.ts";
import { useToasts } from "../toast.ts";
import type { Message } from "../types.ts";
import { useNow } from "../useNow.ts";
import { attentionOf, cls, plainText, splitBanner, t3Link, truncate } from "../util.ts";
import { CallOverlay, IncomingCall } from "./CallOverlay.tsx";
import { ChatPane } from "./ChatPane.tsx";
import { AlertIcon, CloseIcon } from "./icons.tsx";
import { Sidebar } from "./Sidebar.tsx";

const EMPTY: Message[] = [];

function readHash(): string | null {
  const raw = location.hash.replace(/^#\/?/, "");
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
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

function useRoute(narrow: boolean): [string | null, (id: string | null) => void, () => void] {
  const [id, setId] = useState<string | null>(readHash);
  useEffect(() => {
    const f = () => setId(readHash());
    window.addEventListener("hashchange", f);
    window.addEventListener("popstate", f);
    return () => {
      window.removeEventListener("hashchange", f);
      window.removeEventListener("popstate", f);
    };
  }, []);
  const select = useCallback(
    (next: string | null) => {
      const url = next ? `#/${encodeURIComponent(next)}` : location.pathname + location.search;
      if (next && narrow && !readHash()) history.pushState({ crew: true }, "", url);
      else history.replaceState(history.state, "", url);
      setId(next);
    },
    [narrow]
  );
  const back = useCallback(() => {
    if ((history.state as { crew?: boolean } | null)?.crew) history.back();
    else select(null);
  }, [select]);
  return [id, select, back];
}

function Toasts() {
  const toasts = useToasts();
  if (toasts.length === 0) return null;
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
      {level === "error" && <AlertIcon size={18} />}
      <span className="banner-text">{text}</span>
      <button type="button" className="icon-btn" onClick={() => setHidden(text)} aria-label="Скрыть">
        <CloseIcon size={16} />
      </button>
    </div>
  );
}

export function App() {
  const state = useSyncExternalStore(client.subscribe, client.getState);
  const session = useSyncExternalStore(calls.subscribe, calls.getState);
  const narrow = useMedia("(max-width: 760px)");
  const attention = useAttention();
  const now = useNow(30000);
  const [routeId, select, back] = useRoute(narrow);
  const [declined, setDeclined] = useState<Set<string>>(() => new Set());
  const [scrollRequest, setScrollRequest] = useState(0);
  const bump = () => setScrollRequest((n) => n + 1);

  const known = routeId !== null && state.agents.some((a) => a.id === routeId);
  const selectedId = known ? routeId : narrow ? null : (state.agents[0]?.id ?? null);
  const selected = state.agents.find((a) => a.id === selectedId) ?? null;
  const view: "list" | "chat" | "both" = narrow ? (selected ? "chat" : "list") : "both";

  useEffect(() => {
    if (!state.ready || narrow) return;
    if (routeId !== selectedId) select(selectedId);
  }, [state.ready, narrow, routeId, selectedId, select]);

  const viewRef = useRef({ id: selectedId, view, attention });
  viewRef.current = { id: selectedId, view, attention };

  useEffect(() => {
    setPresence({ attention, agentId: view !== "list" ? selectedId : null });
  }, [attention, view, selectedId]);

  useEffect(() => {
    if (!selected || selected.unread <= 0 || !attention || state.conn !== "open") return;
    client.markRead(selected.id);
  }, [selected?.id, selected?.unread, attention, state.conn, view]);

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
    const viewing = (agentId: string) => {
      const v = viewRef.current;
      return (v.attention && v.id === agentId && v.view !== "list") || viewedElsewhere(agentId);
    };
    const offMsg = client.on("message", (m, isNew) => {
      if (isNew && t3Link(m) !== null) {
        if (viewing(m.agentId) || !isLeader()) return;
        chime();
        notify({ title: `${nameOf(m.agentId)} · нужен T3`, body: truncate(String(m.body?.text ?? ""), 200), tag: `crew-${m.agentId}`, onClick: () => select(m.agentId) });
        return;
      }
      if (!isNew || m.role !== "agent") return;
      if (m.kind !== "text" && m.kind !== "question") return;
      if (m.kind === "text" && m.body?.via === "call") return;
      if (viewing(m.agentId) || !isLeader()) return;
      const name = nameOf(m.agentId);
      const title = m.kind === "question" ? `${name} · ${m.body?.urgent ? "срочный вопрос" : "вопрос"}` : name;
      const body = m.kind === "question" ? `${m.body?.task ?? ""}: ${m.body?.question ?? ""}` : plainText(String(m.body?.text ?? ""));
      chime();
      notify({ title, body: truncate(body, 200), tag: `crew-${m.agentId}`, onClick: () => select(m.agentId) });
    });
    const offMissed = client.on("missedQuestions", (questions) => {
      const fresh = questions.filter((q) => !viewing(q.agentId));
      if (!fresh.length || !isLeader()) return;
      const title = fresh.length === 1 ? `${nameOf(fresh[0].agentId)} · вопрос` : `Новых вопросов: ${fresh.length}`;
      const body = fresh.map((q) => `${nameOf(q.agentId)}: ${q.body?.task ?? ""}`).join("\n");
      chime();
      notify({ title, body: truncate(body, 200), tag: "crew-missed", onClick: () => select(fresh[0].agentId) });
    });
    const offCall = client.on("call", (c, prev) => {
      if (prev?.status === "ringing" && c.status !== "ringing") closeNotification(`crew-call-${c.agentId}`);
      if (c.status !== "ringing" || c.direction !== "out" || prev?.status === "ringing") return;
      if (anyTabAttentive() || !isLeader()) return;
      notify({
        title: `${nameOf(c.agentId)} звонит`,
        body: c.reason || "Входящий звонок",
        tag: `crew-call-${c.agentId}`,
        requireInteraction: true,
        onClick: () => select(c.agentId)
      });
    });
    const offOwner = onCallOwner((_agentId, callId) => {
      const s = calls.getState();
      if (!s) return;
      if (s.callId && callId && s.callId === callId) {
        calls.release(callId);
        toast("Звонок продолжен в соседней вкладке");
        return;
      }
      calls.hangUp();
      toast("Звонок завершён: начат другой звонок в соседней вкладке");
    });
    return () => {
      offMsg();
      offMissed();
      offCall();
      offOwner();
    };
  }, [select]);

  useEffect(() => {
    if (session) announceCall(session.agentId, session.callId);
  }, [session?.agentId, session?.callId]);

  const lastFocus = useRef<HTMLElement | null>(null);
  const overlayWasOpen = useRef(false);
  useEffect(() => {
    const f = (e: FocusEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && !t.closest(".call-overlay")) lastFocus.current = t;
    };
    document.addEventListener("focusin", f);
    return () => document.removeEventListener("focusin", f);
  }, []);

  const sessionAgent = session ? (state.agents.find((a) => a.id === session.agentId) ?? null) : null;
  const sessionCall = session?.callId ? (state.calls[session.callId] ?? null) : null;
  const incoming = !session ? ringing[0] : undefined;
  const otherRingCall = session ? (ringing.find((c) => c.agentId !== session.agentId) ?? null) : null;
  const otherRing = otherRingCall ? { call: otherRingCall, agentName: state.agents.find((a) => a.id === otherRingCall.agentId)?.name ?? otherRingCall.agentId } : null;
  const liveCall = selected
    ? (Object.values(state.calls).find((c) => c.agentId === selected.id && (c.status === "active" || c.status === "ringing")) ?? null)
    : null;
  const callAgentId = session?.agentId ?? null;
  const overlayOpen = !!session || !!incoming;
  const bannerParts = state.banner ? splitBanner(state.banner.text) : { call: [], other: [] };
  const topBanner = state.banner && bannerParts.other.length ? { level: state.banner.level, text: bannerParts.other.join(" · ") } : null;

  useEffect(() => {
    const wasOpen = overlayWasOpen.current;
    overlayWasOpen.current = overlayOpen;
    const el = lastFocus.current;
    if (!wasOpen || overlayOpen || !el) return;
    let tries = 0;
    const attempt = () => {
      const active = document.activeElement;
      if (active && active !== document.body && active !== el) return;
      if (!document.contains(el)) return;
      el.focus();
      if (document.activeElement !== el && ++tries < 30) timer = setTimeout(attempt, 100);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    attempt();
    return () => clearTimeout(timer);
  }, [overlayOpen]);

  return (
    <div className={cls("app", `view-${view}`)}>
      {topBanner && <Banner level={topBanner.level} text={topBanner.text} inert={overlayOpen} />}
      <div className="layout" inert={overlayOpen}>
        {view !== "chat" && (
          <Sidebar
            agents={state.agents}
            ready={state.ready}
            selectedId={narrow ? null : selectedId}
            callAgentId={callAgentId}
            conn={state.conn}
            onSelect={(id) => select(id)}
            now={now}
          />
        )}
        {view !== "list" &&
          (selected ? (
            <ChatPane
              agent={selected}
              messages={state.messages[selected.id] ?? EMPTY}
              outbox={state.outbox.filter((o) => o.agentId === selected.id)}
              calls={state.calls}
              session={session}
              liveCall={liveCall}
              narrow={narrow}
              conn={state.conn}
              now={now}
              onBack={back}
              onSend={(text) => {
                client.sendText(selected.id, text);
                bump();
              }}
              onVoice={(data, mime) => {
                client.sendVoice(selected.id, mime, data);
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
              onRetry={(clientId) => client.retry(clientId)}
              onCall={() => calls.start(selected.id)}
            />
          ) : (
            <section className="chat chat-placeholder">
              <p>{state.ready ? "Выбери агента слева" : "Подключаюсь к Crew…"}</p>
            </section>
          ))}
      </div>
      {session && (
        <CallOverlay
          session={session}
          agentId={session.agentId}
          agentName={sessionAgent?.name ?? session.agentId}
          call={sessionCall}
          phase={session.callId ? state.phases[session.callId] : undefined}
          offline={state.conn !== "open"}
          voiceWarning={bannerParts.call.join(" ")}
          otherRing={otherRing}
        />
      )}
      {incoming && (
        <IncomingCall
          call={incoming}
          agentName={state.agents.find((a) => a.id === incoming.agentId)?.name ?? incoming.agentId}
          onDecline={() => setDeclined((s) => new Set(s).add(incoming.id))}
        />
      )}
      <Toasts />
    </div>
  );
}
