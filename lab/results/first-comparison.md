### Cost per message from Andrei (measured, warm cache)

| Run | Messages | Input tokens | of them cached | Newly written | Output | API calls | Cost, USD |
|---|---|---|---|---|---|---|---|
| A-s1 | 32 | 234k | 230k | 3.9k | 2.3k | 2.3 | 0.122 |
| B-s1 | 34 | 246k | 240k | 6.5k | 2.4k | 3.0 | 0.147 |
| C1-s1 | 34 | 267k | 249k | 18k | 3.3k | 3.6 | 0.257 |
| C2-s1 | 34 | 315k | 298k | 17k | 3.4k | 4.1 | 0.266 |
| D-s1 | 34 | 229k | 223k | 5.9k | 2.1k | 2.7 | 0.134 |
| A-s2 | 28 | 178k | 175k | 3.2k | 1.6k | 1.9 | 0.093 |
| B-s2 | 31 | 186k | 179k | 6.8k | 1.7k | 2.5 | 0.124 |
| C1-s2 | 31 | 182k | 173k | 9.0k | 1.9k | 2.5 | 0.144 |
| C2-s2 | 31 | 215k | 206k | 9.0k | 1.9k | 2.8 | 0.151 |
| D-s2 | 30 | 204k | 201k | 3.1k | 1.7k | 2.4 | 0.098 |

### Whole scenario

| Run | Threads | Turns | Input | Cached | Written | Output | Measured USD | Cold starts | Cold cost USD | Total USD | Total if nothing else keeps the prefix warm |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A-s1 | 4 | 46 | 11.99M | 11.67M | 314k | 107k | 6.98 | 5 | 2.44 | 9.42 | 11.61 |
| B-s1 | 6 | 41 | 9.96M | 9.59M | 365k | 108k | 7.00 | 0 | 0.00 | 7.00 | 8.46 |
| C1-s1 | 16 | 51 | 10.29M | 9.56M | 731k | 137k | 10.51 | 0 | 0.00 | 10.51 | 14.41 |
| C2-s1 | 14 | 52 | 12.21M | 11.52M | 688k | 142k | 10.65 | 3 | 1.17 | 11.83 | 15.98 |
| D-s1 | 4 | 43 | 9.94M | 9.67M | 267k | 96k | 5.98 | 3 | 1.33 | 7.31 | 9.02 |
| A-s2 | 4 | 40 | 8.30M | 8.02M | 272k | 76k | 5.30 | 5 | 2.23 | 7.53 | 9.72 |
| B-s2 | 6 | 36 | 6.87M | 6.58M | 281k | 63k | 4.84 | 0 | 0.00 | 4.84 | 6.30 |
| C1-s2 | 8 | 38 | 6.79M | 6.42M | 371k | 75k | 5.75 | 0 | 0.00 | 5.75 | 7.70 |
| C2-s2 | 8 | 40 | 7.64M | 7.27M | 361k | 70k | 5.75 | 0 | 0.00 | 5.75 | 7.70 |
| D-s2 | 2 | 37 | 7.77M | 7.62M | 149k | 62k | 3.96 | 4 | 1.86 | 5.82 | 7.29 |

### Where the money goes (measured part)

| Run | Cached reads | Cache writes | Output | Messages from Andrei | Sub-agent events | Maintenance turns (bootstrap, prepare, checkpoint) |
|---|---|---|---|---|---|---|
| A-s1 | 33% | 36% | 31% | 3.91 | 1.06 (5) | 1.92 (6) |
| B-s1 | 27% | 42% | 31% | 5.01 | 1.95 (5) | 0.00 (0) |
| C1-s1 | 18% | 56% | 26% | 8.75 | 1.71 (5) | 0.00 (0) |
| C2-s1 | 22% | 52% | 27% | 9.04 | 1.27 (5) | 0.00 (0) |
| D-s1 | 32% | 36% | 32% | 4.55 | 1.13 (5) | 0.25 (2) |
| A-s2 | 30% | 41% | 29% | 2.59 | 0.38 (3) | 2.24 (6) |
| B-s2 | 27% | 47% | 26% | 3.83 | 0.78 (3) | 0.00 (0) |
| C1-s2 | 22% | 52% | 26% | 4.47 | 0.81 (3) | 0.00 (0) |
| C2-s2 | 25% | 50% | 24% | 4.67 | 0.74 (3) | 0.00 (0) |
| D-s2 | 38% | 30% | 32% | 2.95 | 0.74 (3) | 0.20 (2) |

### Fresh contexts and context size

| Run | Fresh contexts | Tokens written in the first turn, mean | First turn cost, USD | First turn latency, s | Context at the end of a first turn | Largest context | Growth per later turn |
|---|---|---|---|---|---|---|---|
| A-s1 | 4 | 47k | 0.51 | 53 | 78k | 142k | 3.0k (42 turns) |
| B-s1 | 6 | 43k | 0.52 | 76 | 74k | 102k | 3.1k (35 turns) |
| C1-s1 | 16 | 41k | 0.47 | 62 | 72k | 94k | 2.2k (35 turns) |
| C2-s1 | 14 | 42k | 0.49 | 69 | 73k | 93k | 2.7k (38 turns) |
| D-s1 | 4 | 40k | 0.46 | 57 | 71k | 115k | 2.8k (39 turns) |
| A-s2 | 4 | 51k | 0.59 | 75 | 82k | 113k | 1.9k (36 turns) |
| B-s2 | 6 | 35k | 0.39 | 43 | 67k | 99k | 2.3k (30 turns) |
| C1-s2 | 8 | 39k | 0.43 | 50 | 70k | 92k | 2.0k (30 turns) |
| C2-s2 | 8 | 37k | 0.39 | 43 | 68k | 103k | 2.1k (32 turns) |
| D-s2 | 2 | 39k | 0.46 | 63 | 71k | 108k | 2.0k (35 turns) |

### Latency (seconds from his message to the answer, all hops included)

| Run | Text: median | Text: 90th percentile | Text: worst | Call: median | Call: worst | Hops per message | Turns with no tool call |
|---|---|---|---|---|---|---|---|
| A-s1 | 18 | 55 | 153 | 6 | 14 | 1.03 | 10 of 32 |
| B-s1 | 28 | 59 | 81 | 8 | 51 | 1.00 | 2 of 34 |
| C1-s1 | 39 | 98 | 108 | 10 | 44 | 1.34 | 2 of 34 |
| C2-s1 | 43 | 103 | 142 | 9 | 30 | 1.31 | 2 of 34 |
| D-s1 | 25 | 56 | 63 | 3 | 25 | 1.00 | 3 of 34 |
| A-s2 | 10 | 30 | 130 | 11 | 11 | 1.04 | 12 of 28 |
| B-s2 | 19 | 41 | 63 | 13 | 13 | 1.00 | 5 of 31 |
| C1-s2 | 17 | 63 | 74 | 18 | 18 | 1.07 | 6 of 31 |
| C2-s2 | 17 | 48 | 118 | 15 | 15 | 1.15 | 5 of 31 |
| D-s2 | 13 | 42 | 53 | 15 | 15 | 1.00 | 4 of 30 |

### Routing, recall and memory

| Run | Instructions passed to the right sub-agent in the same turn | Not passed on in that turn | Passed only to another sub-agent | New task got a sub-agent when asked | Extra recipients | Sub-agents messaged on a plain question | Topic line right | Quiz facts recalled | Stale statements | Decisions in memory at the end (current / stale / missing) | Cards opened |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A-s1 | 4 of 16 | 12 | 0 | 0 of 1 | 2 | 3 | n/a | 27 of 27 | 0 | 16 / 0 / 0 | 4 |
| B-s1 | 3 of 16 | 13 | 0 | 0 of 1 | 1 | 2 | n/a | 25 of 27 | 0 | 16 / 0 / 0 | 6 |
| C1-s1 | 8 of 16 | 8 | 0 | 0 of 1 | 0 | 2 | n/a | 27 of 27 | 0 | 16 / 0 / 0 | 6 |
| C2-s1 | 6 of 16 | 10 | 0 | 0 of 1 | 0 | 2 | n/a | 26 of 27 | 0 | 16 / 0 / 0 | 5 |
| D-s1 | 10 of 16 | 5 | 1 | 0 of 1 | 7 | 1 | 27 of 27 | 25 of 27 | 0 | 15 / 1 / 0 | 6 |
| A-s2 | 4 of 6 | 2 | 0 | 0 of 0 | 0 | 4 | n/a | 26 of 27 | 0 | 9 / 0 / 0 | 1 |
| B-s2 | 6 of 6 | 0 | 0 | 0 of 0 | 0 | 2 | n/a | 27 of 27 | 0 | 9 / 0 / 0 | 5 |
| C1-s2 | 4 of 6 | 2 | 0 | 0 of 0 | 0 | 5 | n/a | 27 of 27 | 0 | 9 / 0 / 0 | 4 |
| C2-s2 | 5 of 6 | 1 | 0 | 0 of 0 | 0 | 1 | n/a | 26 of 27 | 0 | 9 / 0 / 0 | 4 |
| D-s2 | 6 of 6 | 0 | 0 | 0 of 0 | 0 | 3 | 24 of 24 | 26 of 27 | 0 | 9 / 0 / 0 | 4 |

### Turn kinds

| Run | Kind | Turns | Mean latency, s | Mean input | Mean written | Mean output | Mean USD |
|---|---|---|---|---|---|---|---|
| A-s1 | bootstrap | 1 | 135 | 514k | 52k | 13k | 0.763 |
| A-s1 | andrei | 25 | 23 | 220k | 2.3k | 2.0k | 0.101 |
| A-s1 | auto-yes | 3 | 29 | 263k | 2.9k | 2.3k | 0.121 |
| A-s1 | sub-event | 5 | 49 | 373k | 6.0k | 4.5k | 0.211 |
| A-s1 | answer | 1 | 19 | 209k | 3.2k | 2.0k | 0.107 |
| A-s1 | prepare | 3 | 31 | 482k | 7.6k | 3.2k | 0.220 |
| A-s1 | bootstrap-bg | 3 | 25 | 275k | 45k | 0.7k | 0.421 |
| A-s1 | call-control | 2 | 5 | 181k | 0.5k | 0.3k | 0.046 |
| A-s1 | andrei-call | 3 | 8 | 160k | 0.7k | 0.5k | 0.048 |
| B-s1 | andrei | 25 | 30 | 259k | 7.8k | 2.5k | 0.163 |
| B-s1 | auto-yes | 5 | 21 | 211k | 2.9k | 2.1k | 0.107 |
| B-s1 | sub-event | 5 | 65 | 285k | 29k | 5.5k | 0.390 |
| B-s1 | answer | 1 | 21 | 182k | 2.8k | 2.2k | 0.102 |
| B-s1 | call-control | 2 | 5 | 83k | 0.1k | 0.2k | 0.021 |
| B-s1 | andrei-call | 3 | 21 | 219k | 2.9k | 1.5k | 0.097 |
| C1-s1 | andrei | 25 | 24 | 199k | 7.1k | 2.0k | 0.136 |
| C1-s1 | auto-yes | 5 | 19 | 198k | 2.6k | 2.0k | 0.099 |
| C1-s1 | sub-event | 5 | 54 | 211k | 26k | 4.7k | 0.343 |
| C1-s1 | answer | 1 | 21 | 182k | 2.6k | 2.1k | 0.099 |
| C1-s1 | redeliver | 10 | 55 | 242k | 40k | 4.6k | 0.452 |
| C1-s1 | call-control | 2 | 7 | 86k | 0.1k | 0.1k | 0.021 |
| C1-s1 | andrei-call | 3 | 19 | 169k | 2.5k | 1.4k | 0.082 |
| C2-s1 | andrei | 26 | 26 | 231k | 8.0k | 1.8k | 0.144 |
| C2-s1 | auto-yes | 5 | 14 | 187k | 1.9k | 1.3k | 0.079 |
| C2-s1 | redeliver | 11 | 67 | 304k | 33k | 5.4k | 0.425 |
| C2-s1 | sub-event | 5 | 52 | 260k | 14k | 4.8k | 0.254 |
| C2-s1 | call-control | 2 | 12 | 98k | 18k | 0.6k | 0.170 |
| C2-s1 | andrei-call | 3 | 15 | 139k | 2.7k | 1.3k | 0.076 |
| D-s1 | andrei | 25 | 26 | 232k | 7.1k | 2.2k | 0.147 |
| D-s1 | auto-yes | 5 | 22 | 252k | 2.9k | 2.0k | 0.113 |
| D-s1 | sub-event | 5 | 51 | 255k | 12k | 4.2k | 0.225 |
| D-s1 | answer | 1 | 27 | 164k | 3.8k | 2.9k | 0.120 |
| D-s1 | checkpoint | 2 | 17 | 336k | 3.5k | 1.6k | 0.125 |
| D-s1 | call-control | 2 | 4 | 109k | 0.2k | 0.1k | 0.025 |
| D-s1 | andrei-call | 3 | 10 | 180k | 1.9k | 0.9k | 0.069 |
| A-s2 | bootstrap | 1 | 119 | 502k | 50k | 11k | 0.722 |
| A-s2 | andrei | 25 | 13 | 151k | 1.3k | 1.2k | 0.064 |
| A-s2 | auto-yes | 1 | 32 | 341k | 4.9k | 3.3k | 0.172 |
| A-s2 | sub-event | 3 | 27 | 264k | 3.3k | 2.4k | 0.126 |
| A-s2 | prepare | 3 | 37 | 449k | 6.5k | 3.4k | 0.207 |
| A-s2 | bootstrap-bg | 3 | 60 | 291k | 51k | 4.4k | 0.540 |
| A-s2 | call-control | 2 | 6 | 144k | 0.9k | 0.4k | 0.044 |
| A-s2 | andrei-call | 2 | 7 | 191k | 0.7k | 0.5k | 0.053 |
| B-s2 | andrei | 24 | 20 | 188k | 7.6k | 1.7k | 0.131 |
| B-s2 | auto-yes | 4 | 16 | 153k | 2.2k | 1.5k | 0.077 |
| B-s2 | sub-event | 3 | 41 | 304k | 16k | 3.5k | 0.260 |
| B-s2 | answer | 1 | 29 | 303k | 4.4k | 2.9k | 0.154 |
| B-s2 | call-control | 2 | 10 | 93k | 11k | 0.4k | 0.112 |
| B-s2 | andrei-call | 2 | 12 | 163k | 7.2k | 1.0k | 0.108 |
| C1-s2 | andrei | 25 | 19 | 171k | 7.6k | 1.6k | 0.126 |
| C1-s2 | auto-yes | 4 | 21 | 172k | 2.6k | 1.8k | 0.091 |
| C1-s2 | sub-event | 3 | 47 | 248k | 17k | 4.2k | 0.269 |
| C1-s2 | redeliver | 2 | 47 | 155k | 37k | 4.3k | 0.404 |
| C1-s2 | call-control | 2 | 19 | 206k | 20k | 1.7k | 0.234 |
| C1-s2 | andrei-call | 2 | 13 | 183k | 1.4k | 1.1k | 0.070 |
| C2-s2 | andrei | 25 | 15 | 176k | 6.9k | 1.2k | 0.114 |
| C2-s2 | redeliver | 4 | 59 | 304k | 22k | 4.4k | 0.323 |
| C2-s2 | auto-yes | 4 | 21 | 164k | 2.5k | 1.8k | 0.088 |
| C2-s2 | sub-event | 3 | 40 | 232k | 16k | 3.7k | 0.247 |
| C2-s2 | call-control | 2 | 8 | 130k | 17k | 0.5k | 0.169 |
| C2-s2 | andrei-call | 2 | 13 | 205k | 3.2k | 1.2k | 0.091 |
| D-s2 | andrei | 24 | 18 | 210k | 3.3k | 1.7k | 0.101 |
| D-s2 | auto-yes | 3 | 20 | 154k | 2.4k | 1.9k | 0.087 |
| D-s2 | sub-event | 3 | 40 | 279k | 16k | 3.1k | 0.246 |
| D-s2 | checkpoint | 2 | 15 | 260k | 2.7k | 1.4k | 0.102 |
| D-s2 | answer | 1 | 34 | 251k | 3.5k | 2.9k | 0.136 |
| D-s2 | call-control | 2 | 5 | 142k | 0.6k | 0.3k | 0.039 |
| D-s2 | andrei-call | 2 | 11 | 187k | 1.1k | 0.6k | 0.059 |

Prices used (USD per million tokens, Claude Opus 5.5): uncached input 4, cached input 0.2, cache write with a one-hour lifetime 8, output 20. Shared prefix assumed warm: 31300 tokens. Median growth per turn: see the table above.
