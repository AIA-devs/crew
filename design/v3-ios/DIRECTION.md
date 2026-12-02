# Crew for iPhone: native direction (v3)

Today the iPhone app is the web page at phone width. This direction makes it a real iOS 26 app: Apple's navigation, glass controls, sheets, menus, swipes, system calls and notifications, with Crew's birds, colours and cards inside. Screens: `out/overview-light.png`, `out/overview-dark.png`, and each screen in `out/light-*.png` / `out/dark-*.png` (iPhone 17 Pro, 402×874 pt, @3x).

## Principles

1. **Apple's skeleton, Crew's content.** One navigation stack: list → chat → agent page, back by the edge swipe. Large titles on the list and Settings that shrink on scroll. Liquid Glass only on the control layer (top buttons, the floating search field, composer, sheets, menus, call buttons); bubbles, cards and lists stay solid. Content fades under the bars (iOS 26 scroll edge effect).
2. **One thumb.** Search sits at the bottom (iOS 26 style); the composer is a glass `+`, a field and a mic; the chat header is a glass capsule with the agent's avatar, name and live status (tap it for the agent page) and a call button.
3. **Native gestures.** List rows: swipe right to mark read, swipe left for Mute and Pin, long press for Pin / Mute / Call. Bubbles: swipe left to reply, long press for a menu over a blurred chat (Reply, Copy, Select Text, Share; Retry on his own failed message). Haptics on send, on swipe thresholds, on an answered card (success), on "not delivered" (warning) and on call connect and end.
4. **Cards: one tap for the usual answer.** The card in the chat shows the question, the recommendation and Yes. "Other answer…" opens a sheet (medium and large detents) with the recommendation as the big primary button, the options as a list (tap sends), a field "Answer in your words" and a mic.
5. **Lists that look like iOS.** The agent page is an inset grouped list like a contact card: avatar, status, tiles Call / Pin / Mute / Open T3, To discuss, Sub-agents with their state and what they are doing, Voice and model. Settings: inset grouped with coloured icon tiles, sleep mode first.
6. **System text and behaviour.** SF Pro with Dynamic Type: all text follows the iPhone's text size. The system keyboard (interactive dismiss, the composer rides on it), the system share sheet, the native text selection and paste menu. Reduce Motion and Reduce Transparency are respected (glass turns solid).
7. **Calls like calls.** A call an agent rings while the phone is locked or Crew is in the background comes through CallKit: the system screen ("RVN · Crew Audio", slide to answer), in the phone's Recents (M2; the VoIP push already exists). After answering, and for calls he starts, our own screen: the agent's Flock figure moving with the phase, a phase pill (Listening / Thinking · what it is doing / Speaking), a live caption, Speaker / Mute / Message / End. The chevron minimises the call into the Dynamic Island (a Live Activity with timer and level).
8. **Notifications you can act on.** Each agent's alerts show its avatar with a small Crew icon (iOS communication notifications) and are grouped per agent. A message offers Reply right on the lock screen; a card offers "Yes · <recommendation>", "Answer…" and "Open in Crew"; a missed call shows its reason. Sleep mode already sends them silently.

## What stays Crew

- **Flock:** the logo is the list's large title, the app icon, every agent's bird avatar with its status dot (list, chat header, notifications, agent page), the call figures.
- **Colours** from `web/src/styles.css`: accent `#5b5bd6` (dark `#7b7bef`) for tint, Yes buttons, read ticks and unread badges; status: needs you `#d98200`, working `#1e9e57`, idle `#a3a3ab`, refreshing `#8b8bf0`, urgent `#e5484d` (and their dark variants). Orange badge = needs you, accent badge = unread.
- **Warm canvas** `#f2f2ef` / `#0e0e10`, his bubbles soft lavender `#e4e4fa`, the agents' white: not iMessage blue.
- **The card anatomy** from v2: tag, task, question, context, Recommended + Yes, "If no answer by …".

## Deliberately different from the web

- No "2 open questions" banner: the count is the subtitle under the large title and the badge on the agent; a filter button gives All / Needs you / Unread.
- Pinned agents are big avatars at the top of the list (as Messages pins), not rows.
- The card shows only Yes inline; options, words and voice move to a sheet.
- Ticks instead of the text "sending… / delivered".
- No avatars beside bubbles (every chat is one agent), a tail on the last bubble of a group, time inside the bubble.
- Moon (sleep mode) and gear (Settings) are glass buttons at the top right instead of the sliders icon.
- The agent page is a pushed page, not a side panel; a minimised call lives in the Dynamic Island, not in a bar.

## Ticks

| Mark | Means | Exists today? |
|---|---|---|
| clock | On the phone, Crew has not accepted it yet (offline, sending). After 45 s: red "Not delivered · Retry", as now. | yes |
| ✓ grey | Crew accepted it (the `ack` of section 13.1). | yes |
| ✓✓ grey | It is in the agent's thread: the send to T3 succeeded. If the agent is busy it waits behind the running turn. | no |
| ✓✓ accent | The agent has read it: the turn that carries it has started (its T3 run is `running`). | no |

The same marks follow "You answered …" on a card and a voice message (with "recognising…" between ✓ and ✓✓). Words said in a call get none. The agent's messages get none; his own reading is the unread divider.

What the server needs (small, one migration):
1. Tie Andrei's message to its delivery: when his text, voice transcript or card answer is queued, put the message id on the outbox row.
2. In `afterDelivery` (the send to T3, or the bootstrap that carries it, returned a run id) mark it delivered and remember the run; when the run poll sees that run `running` or finished, mark it read.
3. Tell the clients with two watermarks per agent, stored on `agents` and sent in `AgentView`: `deliveredUpTo` and `readUpTo` (the id of his newest message that reached the thread / the agent's turn). The outbox delivers in order, so a watermark is exact; the client compares ids. No new frame type, nothing for push. The web can show the same ticks later.

Also new: **Mute** (swipe and agent page) is a per-agent flag the server keeps and the push policy honours (badge only, no alert). Optional: a `subtitle` in question pushes with "Question · <task>" (as in the lock screen mockups).

## Coming soon (placed in the mockups to agree where they go)

- **Photos.** The composer `+` opens Photos / Camera / Files, and pasting an image into the field attaches it; the photo shows in his bubble with the caption. Needs the server to accept an image (like voice bytes) and pass it to the agent's T3 thread.
- **Unread divider.** Opening a chat lands on "Unread messages" above the first unread one; scrolled up, a ↓ button with the count jumps back. The server has Andrei's read mark (`agents.read_message_id`); sending it in `AgentView` makes the divider exact.

## Open questions

1. His bubbles: keep the soft lavender of the web, or solid accent with white text like iMessage? Recommendation: lavender; it is Crew's look and keeps grey → accent ticks readable.
2. Pinned agents: big avatars on top (Messages) or rows with a pin? Recommendation: big avatars for up to three pins.
3. The card in the chat: Yes only, the rest in a sheet, or all options inline as on the web? Recommendation: Yes + sheet.
4. Accent ticks: "the agent started on it" or "the agent answered"? Recommendation: started on it; the answer is visible anyway.

## About the mockups

HTML/CSS rendered with Playwright Chromium. SF Pro and SF Symbols cannot be used on Linux, so the mockups use Inter and hand-drawn icons; the app will use SF Pro and SF Symbols. The CallKit and lock screens are drawn as iOS shows them; only the names, avatars and actions there are ours. Rebuild: `node design/v3-ios/build.mjs && node design/v3-ios/render.cjs`.
