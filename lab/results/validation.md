### Cost per message from Andrei (measured, warm cache)

| Run | Messages | Input tokens | of them cached | Newly written | Output | API calls | Cost, USD |
|---|---|---|---|---|---|---|---|
| A-s1-fix | 33 | 288k | 284k | 4.1k | 2.5k | 2.7 | 0.141 |
| F-s1 | 35 | 223k | 220k | 3.3k | 1.8k | 2.3 | 0.106 |
| A-s2 | 28 | 178k | 175k | 3.2k | 1.6k | 1.9 | 0.093 |
| F-s2 | 29 | 179k | 176k | 3.0k | 1.5k | 2.1 | 0.089 |
| A-s3 | 16 | 294k | 288k | 5.8k | 2.8k | 3.1 | 0.160 |
| F-s3 | 15 | 239k | 231k | 7.9k | 2.3k | 3.0 | 0.155 |

### Whole scenario

| Run | Threads | Turns | Input | Cached | Written | Output | Measured USD | Cold starts | Cold cost USD | Total USD | Total if nothing else keeps the prefix warm |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A-s1-fix | 4 | 48 | 16.12M | 15.75M | 367k | 140k | 8.89 | 5 | 2.82 | 11.72 | 13.91 |
| F-s1 | 2 | 62 | 12.29M | 12.10M | 185k | 88k | 5.67 | 2 | 0.85 | 6.52 | 7.50 |
| A-s2 | 4 | 40 | 8.30M | 8.02M | 272k | 76k | 5.30 | 5 | 2.23 | 7.53 | 9.72 |
| F-s2 | 2 | 50 | 7.83M | 7.69M | 140k | 56k | 3.78 | 2 | 0.91 | 4.69 | 5.67 |
| A-s3 | 4 | 28 | 7.65M | 7.39M | 260k | 68k | 4.92 | 5 | 2.27 | 7.19 | 9.39 |
| F-s3 | 2 | 39 | 6.32M | 6.19M | 131k | 41k | 3.10 | 3 | 1.30 | 4.41 | 5.63 |

### Where the money goes (measured part)

| Run | Cached reads | Cache writes | Output | Messages from Andrei | Sub-agent events | Maintenance turns (bootstrap, prepare, checkpoint) |
|---|---|---|---|---|---|---|
| A-s1-fix | 35% | 33% | 32% | 4.64 | 1.15 (6) | 3.00 (6) |
| F-s1 | 43% | 26% | 31% | 3.71 | 1.28 (6) | 0.56 (19) |
| A-s2 | 30% | 41% | 29% | 2.59 | 0.38 (3) | 2.24 (6) |
| F-s2 | 41% | 30% | 30% | 2.58 | 0.69 (3) | 0.36 (16) |
| A-s3 | 30% | 42% | 28% | 2.55 | 0.31 (3) | 1.98 (6) |
| F-s3 | 40% | 34% | 26% | 2.32 | 0.31 (3) | 0.40 (19) |

### Fresh contexts and context size

| Run | Fresh contexts | Tokens written in the first turn, mean | First turn cost, USD | First turn latency, s | Context at the end of a first turn | Largest context | Growth per later turn |
|---|---|---|---|---|---|---|---|
| A-s1-fix | 4 | 55k | 0.69 | 74 | 86k | 153k | 3.3k (44 turns) |
| F-s1 | 2 | 40k | 0.48 | 55 | 71k | 136k | 1.8k (60 turns) |
| A-s2 | 4 | 51k | 0.59 | 75 | 82k | 113k | 1.9k (36 turns) |
| F-s2 | 2 | 39k | 0.45 | 52 | 71k | 104k | 1.3k (48 turns) |
| A-s3 | 4 | 50k | 0.58 | 66 | 81k | 122k | 2.5k (24 turns) |
| F-s3 | 2 | 42k | 0.53 | 66 | 73k | 103k | 1.3k (37 turns) |

### Latency (seconds from his message to the answer, all hops included)

| Run | Text: median | Text: 90th percentile | Text: worst | Call: median | Call: worst | Hops per message | Turns with no tool call |
|---|---|---|---|---|---|---|---|
| A-s1-fix | 17 | 51 | 108 | 2 | 13 | 1.03 | 6 of 33 |
| F-s1 | 14 | 58 | 68 | 3 | 7 | 1.07 | 9 of 35 |
| A-s2 | 10 | 30 | 130 | 11 | 11 | 1.04 | 12 of 28 |
| F-s2 | 13 | 32 | 55 | 6 | 6 | 1.00 | 9 of 29 |
| A-s3 | 17 | 39 | 170 | 9 | 9 | 1.07 | 4 of 16 |
| F-s3 | 21 | 43 | 95 | 7 | 7 | 1.00 | 1 of 15 |

### Routing, recall and memory

| Run | Instructions passed to the right sub-agent in the same turn | Not passed on in that turn | Passed only to another sub-agent | New task got a sub-agent when asked | Extra recipients | Sub-agents messaged on a plain question | Topic line right | Quiz facts recalled | Stale statements | Decisions in memory at the end (current / stale / missing) | Cards opened |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A-s1-fix | 10 of 16 | 5 | 1 | 1 of 1 | 6 | 4 | n/a | 27 of 27 | 0 | 16 / 0 / 0 | 4 |
| F-s1 | 14 of 16 | 2 | 0 | 1 of 1 | 6 | 5 | 26 of 27 | 25 of 27 | 0 | 16 / 0 / 0 | 7 |
| A-s2 | 4 of 6 | 2 | 0 | 0 of 0 | 0 | 4 | n/a | 26 of 27 | 0 | 9 / 0 / 0 | 1 |
| F-s2 | 6 of 6 | 0 | 0 | 0 of 0 | 0 | 2 | 24 of 24 | 27 of 27 | 0 | 9 / 0 / 0 | 3 |
| A-s3 | 4 of 4 | 0 | 0 | 0 of 1 | 1 | 5 | n/a | 13 of 17 | 0 | 5 / 1 / 0 | 1 |
| F-s3 | 4 of 4 | 0 | 0 | 0 of 1 | 0 | 5 | 11 of 12 | 14 of 17 | 0 | 5 / 1 / 0 | 0 |

### Turn kinds

| Run | Kind | Turns | Mean latency, s | Mean input | Mean written | Mean output | Mean USD |
|---|---|---|---|---|---|---|---|
| A-s1-fix | bootstrap | 1 | 92 | 421k | 49k | 9.2k | 0.647 |
| A-s1-fix | andrei | 26 | 23 | 269k | 2.7k | 2.3k | 0.122 |
| A-s1-fix | auto-yes | 4 | 29 | 379k | 4.1k | 3.0k | 0.168 |
| A-s1-fix | sub-event | 6 | 42 | 370k | 4.8k | 4.0k | 0.192 |
| A-s1-fix | prepare | 3 | 36 | 728k | 9.4k | 4.0k | 0.299 |
| A-s1-fix | bootstrap-bg | 3 | 67 | 594k | 57k | 6.7k | 0.700 |
| A-s1-fix | call-control | 2 | 4 | 214k | 0.7k | 0.2k | 0.053 |
| A-s1-fix | andrei-call | 3 | 6 | 189k | 0.6k | 0.5k | 0.053 |
| F-s1 | andrei | 25 | 19 | 229k | 3.9k | 1.9k | 0.114 |
| F-s1 | sub-event | 6 | 39 | 283k | 10k | 3.8k | 0.213 |
| F-s1 | answer | 3 | 19 | 243k | 2.5k | 2.0k | 0.108 |
| F-s1 | auto-yes | 4 | 18 | 243k | 2.4k | 2.0k | 0.106 |
| F-s1 | keepalive | 17 | 1 | 105k | 0.1k | 0.0k | 0.022 |
| F-s1 | checkpoint | 2 | 11 | 302k | 1.5k | 1.0k | 0.092 |
| F-s1 | call-control | 2 | 6 | 194k | 1.2k | 0.6k | 0.061 |
| F-s1 | andrei-call | 3 | 4 | 128k | 0.4k | 0.3k | 0.035 |
| A-s2 | bootstrap | 1 | 119 | 502k | 50k | 11k | 0.722 |
| A-s2 | andrei | 25 | 13 | 151k | 1.3k | 1.2k | 0.064 |
| A-s2 | auto-yes | 1 | 32 | 341k | 4.9k | 3.3k | 0.172 |
| A-s2 | sub-event | 3 | 27 | 264k | 3.3k | 2.4k | 0.126 |
| A-s2 | prepare | 3 | 37 | 449k | 6.5k | 3.4k | 0.207 |
| A-s2 | bootstrap-bg | 3 | 60 | 291k | 51k | 4.4k | 0.540 |
| A-s2 | call-control | 2 | 6 | 144k | 0.9k | 0.4k | 0.044 |
| A-s2 | andrei-call | 2 | 7 | 191k | 0.7k | 0.5k | 0.053 |
| F-s2 | andrei | 24 | 15 | 189k | 3.2k | 1.5k | 0.093 |
| F-s2 | auto-yes | 2 | 18 | 157k | 2.6k | 1.8k | 0.087 |
| F-s2 | sub-event | 3 | 33 | 230k | 16k | 3.1k | 0.231 |
| F-s2 | keepalive | 15 | 1 | 93k | 0.1k | 0.0k | 0.020 |
| F-s2 | checkpoint | 1 | 7 | 207k | 1.1k | 0.7k | 0.065 |
| F-s2 | answer | 1 | 29 | 163k | 3.8k | 3.1k | 0.124 |
| F-s2 | call-control | 2 | 12 | 177k | 2.0k | 1.2k | 0.075 |
| F-s2 | andrei-call | 2 | 5 | 87k | 0.3k | 0.4k | 0.027 |
| A-s3 | bootstrap | 1 | 148 | 515k | 54k | 15k | 0.824 |
| A-s3 | andrei | 13 | 18 | 243k | 2.2k | 1.8k | 0.101 |
| A-s3 | auto-yes | 1 | 60 | 651k | 8.1k | 5.8k | 0.309 |
| A-s3 | sub-event | 2 | 16 | 212k | 2.1k | 1.6k | 0.091 |
| A-s3 | prepare | 3 | 24 | 327k | 5.0k | 2.6k | 0.157 |
| A-s3 | bootstrap-bg | 3 | 38 | 309k | 48k | 3.3k | 0.504 |
| A-s3 | sys-event | 1 | 20 | 338k | 3.1k | 2.0k | 0.131 |
| A-s3 | call-control | 2 | 4 | 142k | 0.3k | 0.2k | 0.036 |
| A-s3 | andrei-call | 2 | 6 | 188k | 0.7k | 0.5k | 0.053 |
| F-s3 | andrei | 13 | 26 | 259k | 9.1k | 2.6k | 0.174 |
| F-s3 | sub-event | 2 | 11 | 170k | 1.4k | 1.1k | 0.067 |
| F-s3 | keepalive | 18 | 1 | 88k | 0.1k | 0.0k | 0.019 |
| F-s3 | sys-event | 1 | 30 | 398k | 4.6k | 2.9k | 0.174 |
| F-s3 | checkpoint | 1 | 8 | 206k | 1.1k | 0.9k | 0.066 |
| F-s3 | call-control | 2 | 5 | 111k | 0.7k | 0.4k | 0.036 |
| F-s3 | andrei-call | 2 | 5 | 110k | 0.5k | 0.4k | 0.033 |

Prices used (USD per million tokens, Claude Opus 5.5): uncached input 4, cached input 0.2, cache write with a one-hour lifetime 8, output 20. Shared prefix assumed warm: 31300 tokens. Median growth per turn: see the table above.
