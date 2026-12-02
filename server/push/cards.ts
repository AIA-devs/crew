import type { Message } from "../store.ts";
import { ALERT_SOUND, OPTION_MAX, OPTIONS_MAX, plainText, preview, RECOMMENDATION_MAX } from "./policy.ts";

export const CARD_ATTRIBUTES_TYPE = "CrewCardAttributes";
export const CARD_ATTRIBUTES = { kind: "questions" } as const;
export const CARD_SHOWN = 3;
export const CARD_OPTIONS = OPTIONS_MAX;
export const CARD_LIMITS = { agentName: 32, task: 60, question: 160, recommendation: RECOMMENDATION_MAX, option: OPTION_MAX } as const;
export const CARD_PAYLOAD_MAX = 3800;
export const CARD_BURST_MS = 15_000;
export const CARD_RESTART_MS = 7.5 * 60 * 60 * 1000;
export const CARD_BROADCAST_TTL_S = 8 * 60 * 60;
export const CARD_START_TTL_S = 60 * 60;

export type CardQuestion = {
  agentId: string;
  agentName: string;
  questionId: string;
  messageId: number;
  task: string;
  question: string;
  recommendation: string;
  options: string[];
  urgent: boolean;
  askedAt: number;
  test?: true;
};

export type CardDeck = { total: number; questions: CardQuestion[] };

export type CardAlert = { title: string; body: string; sound?: string };

export type CardAps = {
  timestamp: number;
  event: "start" | "update" | "end";
  "content-state": CardDeck;
  "attributes-type"?: typeof CARD_ATTRIBUTES_TYPE;
  attributes?: typeof CARD_ATTRIBUTES;
  alert?: CardAlert;
  "input-push-channel"?: string;
  "dismissal-date"?: number;
};

export type CardPayload = { aps: CardAps };

export type ActiveCard = { lastStartAt: number; content: unknown };

export type CardTrigger = "question" | "change" | "age";

export type CardDecision = { kind: "none" } | { kind: "start"; restart: boolean } | { kind: "update"; alert: boolean } | { kind: "end" };

export const EMPTY_DECK: CardDeck = { total: 0, questions: [] };

export function cardQuestion(message: Message, agentName: string): CardQuestion {
  const body = message.body ?? {};
  const options: unknown[] = Array.isArray(body.options) ? body.options : [];
  const askedAt = Math.floor(Date.parse(message.createdAt) / 1000);
  return {
    agentId: message.agentId,
    agentName: preview(agentName, CARD_LIMITS.agentName),
    questionId: String(body.questionId ?? ""),
    messageId: message.id,
    task: preview(plainText(String(body.task ?? "")), CARD_LIMITS.task),
    question: preview(plainText(String(body.question ?? "")), CARD_LIMITS.question),
    recommendation: preview(plainText(String(body.recommendation ?? "")), CARD_LIMITS.recommendation),
    options: options
      .map((option) => preview(plainText(String(option)), CARD_LIMITS.option))
      .filter(Boolean)
      .slice(0, CARD_OPTIONS),
    urgent: body.urgent === true,
    askedAt: Number.isFinite(askedAt) ? askedAt : 0,
  };
}

export function openCardQuestion(message: Message): boolean {
  return message.role === "agent" && message.kind === "question" && message.body?.status === "open";
}

export function cardDeck(messages: Message[], agentName: (agentId: string) => string): CardDeck {
  const open = messages.filter(openCardQuestion).sort((a, b) => Number(b.body?.urgent === true) - Number(a.body?.urgent === true) || a.id - b.id);
  return { total: open.length, questions: open.slice(0, CARD_SHOWN).map((message) => cardQuestion(message, agentName(message.agentId))) };
}

export function sameDeck(content: unknown, deck: CardDeck): boolean {
  return JSON.stringify(content ?? null) === JSON.stringify(deck);
}

export function nextTimestamp(nowMs: number, last: number): number {
  return Math.max(Math.floor(nowMs / 1000), last + 1);
}

export function fitPayload(deck: CardDeck, build: (deck: CardDeck) => CardPayload): CardPayload {
  let questions = deck.questions;
  let payload = build(deck);
  while (questions.length > 0 && Buffer.byteLength(JSON.stringify(payload)) > CARD_PAYLOAD_MAX) {
    questions = questions.slice(0, -1);
    payload = build({ total: deck.total, questions });
  }
  return payload;
}

export function startPayload(deck: CardDeck, alert: CardAlert, channelId: string, timestamp: number): CardPayload {
  return fitPayload(deck, (content) => ({
    aps: {
      timestamp,
      event: "start",
      "content-state": content,
      "attributes-type": CARD_ATTRIBUTES_TYPE,
      attributes: CARD_ATTRIBUTES,
      alert,
      "input-push-channel": channelId,
    },
  }));
}

export function updatePayload(deck: CardDeck, timestamp: number, alert: CardAlert | null): CardPayload {
  return fitPayload(deck, (content) => ({ aps: { timestamp, event: "update", "content-state": content, ...(alert ? { alert } : {}) } }));
}

export function endPayload(timestamp: number, nowMs: number): CardPayload {
  return { aps: { timestamp, event: "end", "content-state": EMPTY_DECK, "dismissal-date": Math.floor(nowMs / 1000) } };
}

export function cardAlert(title: string, body: string, sound: boolean): CardAlert {
  return sound ? { title, body, sound: ALERT_SOUND } : { title, body };
}

export function deckAlert(deck: CardDeck): CardAlert {
  const first = deck.questions[0];
  return cardAlert(first?.agentName ?? "Crew", preview(first?.question || first?.task || "") || "Open questions", false);
}

export function planCard(input: { active: ActiveCard | null; deck: CardDeck; now: number; trigger: CardTrigger }): CardDecision {
  const { active, deck, now, trigger } = input;
  if (deck.total === 0) return active ? { kind: "end" } : { kind: "none" };
  if (trigger === "question") {
    if (!active) return { kind: "start", restart: false };
    return now - active.lastStartAt >= CARD_BURST_MS ? { kind: "start", restart: true } : { kind: "update", alert: true };
  }
  if (!active) return { kind: "none" };
  if (trigger === "age" && now - active.lastStartAt >= CARD_RESTART_MS) return { kind: "start", restart: true };
  return sameDeck(active.content, deck) ? { kind: "none" } : { kind: "update", alert: false };
}
