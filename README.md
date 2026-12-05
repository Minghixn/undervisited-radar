[![make.fun · u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![rank](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Minghixn/undervisited-radar/rank.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)
[![reward](https://make.fun/badge/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4/Minghixn/undervisited-radar/reward.svg)](https://make.fun/bounty/u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4?utm_source=github&utm_medium=readme&utm_campaign=u-janzen-madsen-2-undervisited-radar-rank-the-next-3384a9d4)

# Undervisited Radar

A forecaster for make.fun's **Undervisited Radar: Rank the Next Roblox Breakout** bounty ($500 USDC). Given one snapshot of Roblox game records, it ranks the games under 25,000 total visits most likely to pass 100,000 visits within the next 30 days.

## How it works

`main.ts` is a single self-contained Node 22 program (no dependencies, no network, deterministic). For every eligible game it estimates a breakout probability with a logistic model fitted on the 12 public practice snapshots, then emits picks:

- **Growth fit** — each game's 14 daily visit counts are cleaned of one-day spikes (a single day 10–30× the game's usual traffic fades within days) and fitted with a log-linear trend, giving a current level and a per-day growth slope. Short histories (new launches) have their slope shrunk toward a prior.
- **Staying power** — favorites share, average session length, age, and how much growth is still needed to reach 100,000 visits.
- **Projection** — the fitted level compounded at the fitted slope over 30 days, compared with the 100,000-visit bar.
- **Week type** — the platform-wide drift over the 14 days, measured on all games and on established games. Viral weeks drift up, no-breakout weeks drift down; when established games are drifting down and the expected breakout count is low, the program emits an **empty list**, because any pick scores 0 on a week where nothing breaks out.
- **Pick count** — it emits as many picks as the expected number of breakouts (the probabilities summed, capped at 10). Extra wrong picks cost points, so quiet weeks get 1–3 picks while viral weeks get the full 10.

On the 13 public examples it passes 12 (scores: example 1.00; practice 0.61–1.00 on 11 of 12, the one miss a quiet week with two breakouts, one of them a declining 3-day launch).

## How to run it

```sh
# As the grader runs it: reads /input/<id>.in, writes /output/<id>.out
node main.ts

# Locally, with explicit paths:
node main.ts examples/input/p01.in /tmp/p01.out
```

The answer is JSON: `{"ranked": ["g123", ...]}`, at most 10 eligible game ids, likeliest first, or an empty list. Runs in ~0.4 s per snapshot, well inside the 2 s cap.

## License

MIT — see [LICENSE](LICENSE).
