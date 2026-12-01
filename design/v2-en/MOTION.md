# Crew motion

Open `motion.html` in a browser to see every transition below; the bar at the top (or the keys in brackets) triggers them. The real buttons in the UI work too.

## Rules

- Motion explains a change of state; it never decorates. Every response to a click starts within one frame and ends within 420 ms.
- Animate opacity and transform; animate width or height only for the side panels and the collapsing question card.
- Things that appear decelerate (`enter`), things that leave accelerate (`exit`) and take about 70% of the time.
- With "Reduce motion" turned on in the system settings, movement becomes a 120 ms fade and loops stop.

## Tokens

| Token | Value | Used for |
|---|---|---|
| `ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | size and position changes: panels, card collapse |
| `ease-enter` | `cubic-bezier(0.05, 0.7, 0.1, 1)` | appearing: messages, call screen, toast, transcript lines |
| `ease-exit` | `cubic-bezier(0.3, 0, 0.8, 0.15)` | leaving: closing the call, dismissing the toast |
| `ease-pop` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | small confirmations with overshoot: badges, check mark, toast |
| `press` | 100 ms | press feedback, scale 0.94–0.97 |
| `fade` | 160 ms | crossfades of text, icons, labels |
| `message` | 240 ms | a message entering, the list making room |
| `panel` | 300 ms | side panels |
| `collapse` | 320 ms | the answered card shrinking |
| `stage` | 420 ms | the call screen opening |

## Transitions

| What | How it moves | Duration · easing |
|---|---|---|
| Left panel → rail | Width 320 → 76. Names and previews fade out first (100 ms), then the rail's badges fade in (160 ms, 140 ms delay). Avatars stay in place. | 300 ms · standard |
| Rail → left panel | Reverse; text fades in after the width is mostly open (120 ms delay). | 300 ms · standard |
| Hide / show left | Width → 0, content slides 24 px left and fades; a "show sidebar" button grows in the chat header. | 300 ms · standard |
| Hide / show right panel | Width 320 → 0, content slides 24 px right and fades (120 ms); on show it fades in after 80 ms. The chat re-centres with the width. | 300 ms · standard |
| New message | Rises 10 px, scales 0.98 → 1 and fades in; the list above slides up by the new height at the same time. | 240 ms · enter |
| Agent typing | Three dots bounce in a 1.2 s loop; the dots shrink away (120 ms) as the message arrives. | loop · standard |
| Unread badge appears / changes | Appears from scale 0.4; a changed count pops to 1.3 and back, the digit swaps mid-pop. | 300 / 280 ms · pop |
| Status dot changes colour | Colour crossfade, no movement. | 300 ms · standard |
| Start recording a voice message | The placeholder slides out 8 px (120 ms); cancel, red dot, timer, level and send slide in one after another, 40 ms apart. The call button dims to 40%. | 240 ms · enter |
| While recording | Red dot blinks (1 s). The level scrolls left, a new bar every 90 ms. | loop · linear |
| Send voice message | Bar contents fade out (120 ms), the voice bubble enters like a new message. | 240 ms · enter |
| Answer "Yes" | Button presses to 0.96 (100 ms), turns green, label fades, check mark pops in and draws itself (240 ms). After 0.4 s the card collapses to its answered height, old content fading out (120 ms), the answer line fading in (200 ms). The badge counts down; the sub-agent's dot turns from amber to green. | 320 ms · standard |
| Call screen opens | A circle grows from the call button to cover the chat column (420 ms, enter). Avatar scales 0.85 → 1, then name, phase and controls rise 10 px, 60 ms apart. | 420 ms · enter |
| Phase changes | The phase pill swaps: old moves up 6 px and fades (120 ms), new rises in (240 ms). Ring colour crossfades (300 ms). | 240 ms · enter |
| Connecting | The outer ring pings outwards every 1.4 s. | loop · enter |
| Listening | Rings follow the microphone level (in the app: the live level, smoothed over ~80 ms; in the demo: a scripted wobble). | live |
| Thinking | Amber arc turns once a second; rings rest. | loop · linear |
| Speaking | Rings breathe with the agent's voice level (demo: 0.9 s in and out). | live |
| Transcript | Each line rises 8 px and fades in; words appear one by one (160 ms fade each); earlier lines dim. | 260 ms · enter |
| Mute | Mute button turns white, icon swaps with a small pop; rings dim to 35%. | 160–200 ms · standard / pop |
| Microphone problem | Transcript fades out; the alert card scales 0.96 → 1 and fades in; the pill turns red. | 280 ms · enter |
| Minimize call | The call screen fades and scales to 0.97 (220 ms, exit); the green call bar drops in under the chat header (height 0 → 48). | 260 ms · standard |
| End call | Contents fade (120 ms), the circle shrinks back into the call button (300 ms, exit), then the call row enters the chat like a new message. | 300 ms · exit |
| Incoming call (desktop) | Toast drops 14 px from the top right with a slight overshoot; the halo behind the avatar pulses every 1.4 s; the agent's avatar in the list nudges. Decline slides it 28 px right and fades. Accept opens the call screen from the Accept button. | 380 ms · pop / 220 ms · exit |
| Light ↔ dark | All colours crossfade together. | 250 ms · standard |

## iPhone

Use the platform's own motion where it exists: navigation push, sheets (the question card), CallKit for incoming calls, the system notification actions. For Crew's own animations use SwiftUI springs instead of curves: `.spring(response: 0.35, dampingFraction: 0.86)` for sheets, panels and the card collapse; `.snappy` for badges and the check mark; `.smooth(duration: 0.24)` for messages and transcript lines. Phase rings and the recording level follow the same rules as above.
