# Reserve Runner v11

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Wanxt27/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c-entry/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Wanxt27/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c-entry/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

Entry for the [make.fun bounty](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c).

A deterministic paper-trading bot for the pump.fun replay harness
(`agent-fun/replay/v2`). It buys a mint only once its real SOL reserve reaches
50 SOL and its curve price is at least 1.15x the price ~120 slots earlier
(confirmed momentum on a liquid curve), sized at 95% of the harness order cap.
One position per mint, never re-enters a traded mint, and exits mechanically:
sell everything at +30% take-profit or -12% stop-loss versus the entry curve
price. No randomness, no clock reads — decisions depend only on batch contents.

Run with `node main.ts` (Node 22 strips the types; the vendored SDK in
`vendor/makefun-bot.ts` speaks the wire protocol on stdin/stdout).
