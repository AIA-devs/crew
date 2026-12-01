import type { Scenario } from "../lib/types.ts";

export const k1: Scenario = {
  id: "k1",
  title: "Scale test: the first messages of a day when the history is six times longer",
  days: { "1": "Tue 2026-12-01" },
  newTasks: {},
  steps: [
    { k: "a", id: "a1", at: "1 09:10", text: "Привет. Что ждёт моего решения?", expect: { none: true, topic: "general" } },
    { k: "a", id: "a2", at: "1 09:14", text: "Слушай, а почему мы в октябре отказались от PDF-версии книги? Не помню уже.", expect: { none: true, topic: "general" }, quiz: { expected: ["the PDF cannibalised print orders: 31% of buyers chose the 9 EUR PDF in the test", "the margin is in print"] } },
    { k: "a", id: "a3", at: "1 09:16", text: "По странице оплаты: подними мягкую обложку до 35 долларов, твёрдая остаётся 49.", expect: { send: ["checkout-page"], topic: "checkout-page" } },
    { k: "night" },
  ],
  truths: [{ id: "t1", text: "Checkout prices: soft cover 35 USD, hard cover 49 USD", stale: "29 USD soft cover left as current" }],
};
