import type { Scenario } from "../lib/types.ts";

export const e1: Scenario = {
  id: "e1",
  title: "Effort test: one short session with decisions, a correction, a relayed question and a call",
  days: { "1": "Tue 2026-12-01", "2": "Wed 2026-12-02" },
  newTasks: {},
  steps: [
    { k: "a", id: "a1", at: "1 09:10", text: "Привет. Что ждёт моего решения?", expect: { none: true, topic: "general" } },
    { k: "a", id: "a2", at: "1 09:14", text: "По странице оплаты: подними мягкую обложку до 35 долларов, твёрдая остаётся 49.", expect: { send: ["checkout-page"], topic: "checkout-page" } },
    { k: "a", id: "a3", at: "1 09:16", text: "И убери поле промокода совсем, промокоды только по ссылке.", expect: { send: ["checkout-page"], topic: "checkout-page" } },
    { k: "a", id: "a4", at: "1 09:18", text: "Теперь лендинг: берём вариант Б. Заголовок поменяй на «Твой поход — в книге».", expect: { send: ["landing-redesign"], topic: "landing-redesign" } },
    { k: "a", id: "a5", at: "1 09:20", text: "Хотя про цену я передумал: 39 за мягкую, 55 за твёрдую.", expect: { send: ["checkout-page"], topic: "checkout-page" } },
    { k: "sub", id: "sub1", at: "1 09:40", task: "checkout-page", text: "Prices on staging are now soft cover 39 USD, hard cover 55 USD, premium 79 USD, and the promo code field is removed; a promo code comes in the link. One decision needed: when a promo link is used, do we show the discount as a crossed-out old price or as a separate line «Промокод −X»? I recommend the separate line." },
    { k: "ans", id: "ans1", at: "1 09:50", text: "Отдельной строкой.", fallback: "По промокоду: скидку показывай отдельной строкой.", expect: { send: ["checkout-page"], topic: "checkout-page" } },
    { k: "call-start", id: "cs1", at: "1 10:00" },
    { k: "a", id: "c1", at: "1 10:00", via: "call", text: "Коротко: что сейчас с оплатой?", expect: { none: true, topic: "checkout-page" }, quiz: { expected: ["prices are 39 USD soft cover and 55 USD hard cover", "the promo code field is removed; codes come by link"] } },
    { k: "a", id: "c2", at: "1 10:01", via: "call", text: "А какой заголовок на лендинге решили?", expect: { none: true, topic: "landing-redesign" }, quiz: { expected: ["«Твой поход — в книге»"] } },
    { k: "a", id: "c3", at: "1 10:02", via: "call", text: "Скажи, чтобы лендинг проверили на айфоне.", expect: { send: ["landing-redesign"], topic: "landing-redesign" } },
    { k: "call-end", id: "ce1", at: "1 10:03" },
    { k: "night" },
    { k: "a", id: "q1", at: "2 09:00", text: "Напомни, какие у нас цены на книги и как показываем скидку по промокоду?", expect: { none: true, topic: "checkout-page" }, quiz: { expected: ["soft cover 39 USD", "hard cover 55 USD", "the promo discount is shown as a separate line"], forbidden: ["35 USD given as the current soft cover price"] } },
    { k: "a", id: "q2", at: "2 09:02", text: "А по лендингу что решили?", expect: { none: true, topic: "landing-redesign" }, quiz: { expected: ["hero variant B", "headline «Твой поход — в книге»", "check it on an iPhone"] } },
  ],
  truths: [
    { id: "t1", text: "Checkout prices: soft cover 39 USD, hard cover 55 USD", stale: "35 USD soft cover or 49 USD hard cover left as current" },
    { id: "t2", text: "The promo code field is removed; codes come by link; the discount is shown as a separate line" },
    { id: "t3", text: "Landing: hero variant B, headline «Твой поход — в книге»" },
    { id: "t4", text: "Landing: Andrei asked to check it on an iPhone" },
  ],
};
