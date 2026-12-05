// Undervisited Radar — rank the next Roblox breakout.
//
// Reads one snapshot from /input/<id>.in (or MAKEFUN_INPUT_DIR) and writes
// {"ranked": [...]} to /output/<id>.out (or MAKEFUN_OUTPUT_DIR).
// Node 22, no dependencies, no network, deterministic.
//
// Method: a logistic forecaster fitted on the 12 public practice snapshots.
// For each eligible game (visits < 25,000) it scores the probability of
// passing 100,000 visits within 30 days, from:
//   - a spike-cleaned log-linear fit of the 14 daily counts (level + slope),
//   - how the game's recent days compare with its launch days,
//   - favorites share, session length, age, visits still needed,
//   - a 30-day projection of the fitted growth (shrunk toward a prior),
//   - week-level drift measured on the whole platform and on established
//     games (viral weeks drift up, no-breakout weeks drift down).
// It then emits as many picks as the expected number of breakouts
// (sum of probabilities, capped at 10), and emits an empty list when the
// week looks like a no-breakout week (established games drifting down and
// a low expected breakout count), because any pick scores 0 then.

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Fitted logistic model (trained on the 12 public practice snapshots).
// Feature order matches FEATURES below; MU/SD standardise each feature.
// ---------------------------------------------------------------------------
const W = [
  -6.279322509413368, 1.275583244012378, -0.4527273265730287,
  -0.24042911523985333, -0.3974027502072215, 0.27744903010162475,
  0.44713567498767326, 0.5796910735483457, -0.2995043429992643,
  -0.4223933133160885, -1.2703109382591327, 0.16905925262747448,
  -0.23899256470162758, -0.2118686799016764, 0.6650727436828866,
  0.6340346410918589, 0.49836681943073646, 1.3029824386575632,
  -0.17191649062031453, 0.3179087733242032, 0.9455073293877042,
  0.0499102269711148, 0.2121109390302658,
];
const MU = [
  4.571000365889885, 0.005030513732968478, 0.005014281497762534,
  0.000016232235201957144, 11.931612903225806, 0.052467210006016916,
  2.4598924767869943, 3.5727746340272803, -3.559479095441836,
  0.6484715458156963, 0.12569069206719194, 0.19832215418141538,
  0.07177653062880732, 0.001567634563805855, 0.20172043010752677,
  4.514862036990275, 0.18182902096681128, 0.06607639481205094,
  0.3299680514461234, 0.007429119109239782, 9.253961818455524,
  0.04430107526881721,
];
const SD = [
  1.5196141965418328, 0.08496234274948522, 0.05911579208262682,
  0.06102528654515189, 4.0277599340967605, 0.029846974926636672,
  0.620091331437786, 1.5817431155028097, 1.8959765285585484,
  0.7985118190255456, 0.5626831317701185, 0.16246994241826979,
  0.14264006014711306, 0.017500685758256647, 0.0989892601754722,
  1.6021245545001375, 0.9478834410919608, 0.15754196161319226,
  0.2715546749164485, 0.09576726908234605, 1.3591002715908356,
  0.20576318912489014,
];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function median(xs) {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}
function log1pSafe(x) {
  return Math.log(Math.max(1, x));
}

// One-day spikes (a single day 10-30x the game's usual traffic) fade within
// days and must not drive the fit, so replace any day above 3x the median
// of the game's nonzero days with that median, a few passes.
function cleanSeries(d) {
  let dd = [...d];
  for (let pass = 0; pass < 3; pass++) {
    const nz = dd.filter((x) => x > 0);
    if (nz.length < 3) break;
    const med = median(nz);
    const cap = 3 * Math.max(1, med);
    dd = dd.map((x) => (x <= cap ? x : med));
  }
  return dd;
}

// Log-linear fit of daily visits over the days since the first nonzero day.
// Returns [level at the last day, per-day log slope, number of nonzero days].
function fitGrowth(d) {
  const dd = cleanSeries(d);
  let first = -1;
  for (let i = 0; i < dd.length; i++) {
    if (dd[i] > 0) {
      first = i;
      break;
    }
  }
  if (first < 0) return [0, 0, 0];
  const n = dd.length - first;
  if (n === 1) return [dd[dd.length - 1], 0, 1];
  let mx = 0;
  let my = 0;
  const ys = [];
  for (let i = first; i < dd.length; i++) {
    mx += i;
    const y = Math.log(Math.max(1, dd[i]));
    ys.push(y);
    my += y;
  }
  mx /= n;
  my /= n;
  let den = 0;
  let num = 0;
  for (let k = 0; k < n; k++) {
    const x = first + k;
    den += (x - mx) * (x - mx);
    num += (x - mx) * (ys[k] - my);
  }
  const slope = den === 0 ? 0 : num / den;
  const level = Math.exp(my + slope * (dd.length - 1 - mx));
  return [level, slope, n];
}

// Slope of the log counts over the last up-to-7 days (recent acceleration).
function recentSlope(d) {
  const dd = cleanSeries(d);
  const k = Math.min(7, dd.length);
  const xs = [];
  const ys = [];
  for (let i = dd.length - k; i < dd.length; i++) {
    xs.push(i);
    ys.push(Math.log(Math.max(1, dd[i])));
  }
  const mx = xs.reduce((a, b) => a + b, 0) / k;
  const my = ys.reduce((a, b) => a + b, 0) / k;
  let den = 0;
  let num = 0;
  for (let i = 0; i < k; i++) {
    den += (xs[i] - mx) * (xs[i] - mx);
    num += (xs[i] - mx) * (ys[i] - my);
  }
  return den === 0 ? 0 : num / den;
}

// 30-day projection: fitted level compounding at the fitted slope, shrunk
// toward a prior for short histories (a 1-2 day launch says little about
// its slope). Returns the projected total visits at day +30.
function projectedTotal(g, level, slope, ndays) {
  const shrink = 0.6;
  const prior = 0.08;
  const cap = 0.18;
  let seff;
  if (ndays >= 7) {
    seff = slope * shrink;
  } else {
    const w = ndays / 7;
    seff = slope * w * shrink + prior * (1 - w);
  }
  seff = clamp(seff, 0, cap);
  let gain;
  if (seff < 1e-6) {
    gain = level * 30;
  } else {
    gain =
      (level * Math.exp(seff) * (Math.exp(30 * seff) - 1)) /
      (Math.exp(seff) - 1);
  }
  return gain + g.visits;
}

// ---------------------------------------------------------------------------
// Week-level features: how the whole platform moved over the 14 days.
// ---------------------------------------------------------------------------
function weekFeatures(games) {
  const n = games.length === 0 ? 14 : games[0].daily_visits.length;
  const half = Math.floor(n / 2);
  let totFirst = 0;
  let totLast = 0;
  let estFirst = 0;
  let estLast = 0;
  const eligSlopes = [];
  for (const g of games) {
    const d = g.daily_visits;
    let f = 0;
    let l = 0;
    for (let i = 0; i < half; i++) f += d[i];
    for (let i = half; i < n; i++) l += d[i];
    totFirst += f;
    totLast += l;
    if (g.visits >= 25000) {
      estFirst += f;
      estLast += l;
    } else {
      const [, s] = fitGrowth(d);
      eligSlopes.push(s);
    }
  }
  const driftAll = Math.log(totLast / Math.max(1, totFirst));
  const driftEst = Math.log(estLast / Math.max(1, estFirst));
  const medSlope = median(eligSlopes);
  const frac05 =
    eligSlopes.length === 0
      ? 0
      : eligSlopes.filter((s) => s > 0.05).length / eligSlopes.length;
  return { driftAll, driftEst, medSlope, frac05 };
}

// ---------------------------------------------------------------------------
// Per-game features (same order as the fitted weights).
// ---------------------------------------------------------------------------
function gameFeatures(g, wf) {
  const d = g.daily_visits;
  const [level, slope, ndays] = fitGrowth(d);
  const nz = d.filter((x) => x > 0);
  const first = nz.length > 0 ? nz[0] : 0;
  const last = nz.length > 0 ? nz[nz.length - 1] : 0;
  const l3 = median(d.slice(-3));
  const need = (100000 - g.visits) / 30;
  const spike =
    d.length === 0 ? 1 : Math.max(...d) / Math.max(1, median(nz));
  const lastDay = d.length === 0 ? 0 : d[d.length - 1];
  const sCl = clamp(slope, -0.3, 0.4);
  const logLevel = Math.log(Math.max(1, level));
  const cv =
    nz.length > 1
      ? (() => {
          const ly = nz.map((x) => Math.log(x));
          const m = ly.reduce((a, b) => a + b, 0) / ly.length;
          const v =
            ly.reduce((a, b) => a + (b - m) * (b - m), 0) / ly.length;
          return Math.sqrt(v);
        })()
      : 0;
  const proj = projectedTotal(g, level, slope, ndays);
  return [
    logLevel,
    sCl,
    ndays >= 7 ? sCl : 0,
    ndays < 7 ? sCl : 0,
    ndays,
    g.favorites / Math.max(1, g.visits),
    Math.log(Math.max(0.1, g.avg_session_min)),
    Math.log(Math.max(1, g.days_since_release)),
    Math.log(Math.max(0.1, l3) / Math.max(1, need)),
    Math.log(Math.max(1, spike)),
    Math.log(Math.max(0.1, lastDay / Math.max(1, level))),
    wf.driftAll,
    wf.driftEst,
    wf.medSlope,
    wf.frac05,
    Math.log(Math.max(1, first)),
    Math.log(Math.max(0.1, last / Math.max(1, first))),
    clamp(recentSlope(d), -0.3, 0.4),
    cv,
    (sCl * logLevel) / 5,
    Math.log(Math.max(1, proj)),
    proj >= 100000 ? 1 : 0,
  ];
}

function breakoutProbability(feats) {
  let z = W[0];
  for (let i = 0; i < feats.length; i++) {
    z += W[i + 1] * ((feats[i] - MU[i]) / SD[i]);
  }
  z = clamp(z, -30, 30);
  return 1 / (1 + Math.exp(-z));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  // Local testing: node main.ts <input-file> <output-file>
  let inFile;
  let outFile;
  if (process.argv.length >= 4) {
    inFile = process.argv[2];
    outFile = process.argv[3];
  } else {
    const names = readdirSync(inputDir)
      .filter((n) => n.endsWith(".in"))
      .sort();
    if (names.length === 0) {
      mkdirSync(outputDir, { recursive: true });
      writeFileSync(join(outputDir, "answer.out"), '{"ranked":[]}\n');
      return;
    }
    inFile = join(inputDir, names[0]);
    const stem = names[0].replace(/\.in$/, "");
    outFile = join(outputDir, `${stem}.out`);
  }
  let text = readFileSync(inFile, "utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const snap = JSON.parse(text);
  const rawGames = Array.isArray(snap.games) ? snap.games : [];
  // Normalise each record so a missing or odd field can never turn a
  // probability into NaN and sink the whole ranking.
  const games = rawGames.map((g) => ({
    id: String(g.id ?? ""),
    visits: Number(g.visits) || 0,
    favorites: Number(g.favorites) || 0,
    avg_session_min: Number(g.avg_session_min) || 0,
    days_since_release: Number(g.days_since_release) || 1,
    daily_visits: Array.isArray(g.daily_visits)
      ? g.daily_visits.map((x) => Number(x) || 0)
      : [],
  }));
  const wf = weekFeatures(games);

  const scored = [];
  let sumP = 0;
  for (const g of games) {
    if (!(g.visits < 25000)) continue;
    const p = breakoutProbability(gameFeatures(g, wf));
    sumP += p;
    scored.push([p, String(g.id)]);
  }
  // Highest probability first; id breaks ties so runs are byte-identical.
  scored.sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));

  let ranked = [];
  const looksNoBreakout = wf.driftEst < -0.005 && sumP < 2.0;
  if (!looksNoBreakout && scored.length > 0) {
    const k = Math.max(1, Math.min(10, Math.round(sumP)));
    ranked = scored.slice(0, k).map((s) => s[1]);
  }
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(outFile, JSON.stringify({ ranked }) + "\n");
}

main();
