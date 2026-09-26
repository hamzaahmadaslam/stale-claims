// Reproduces the README example without a TypeSafe key: runs stale-claims on examples/docs as of 2026-09-26 and
// answers every question from the hand-written probabilities in fixture-answers.json. Nothing leaves the machine.
//   node examples/run.mjs              the report (examples/report.txt)
//   node examples/run.mjs --json       the JSON (examples/report.json)
//   node examples/run.mjs --dry-run    the dry run (examples/dry-run.txt)
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { main } from "../src/cli.mjs";
import { fixtureFetch } from "../src/jev.mjs";
import { loadInput } from "../src/load.mjs";
import { estimateTokens } from "../src/text.mjs";

export const DOCS = fileURLToPath(new URL("./docs", import.meta.url));
export const TODAY = "2026-09-26";
const FIXTURE = JSON.parse(readFileSync(new URL("./fixture-answers.json", import.meta.url), "utf8"));

/** Confidence from a distribution, with the approximation on TypeSafe's confidence page: (k * peak - 1) / (k - 1). */
function confidence(values) {
  const k = values.length;
  return Math.round(Math.min(1, Math.max(0, (k * Math.max(...values) - 1) / (k - 1))) * 100) / 100;
}

function check(total, what) {
  if (Math.abs(total - 1) > 0.001) throw new Error(`Fixture probabilities for ${what} add up to ${total}.`);
}

/** A choice answer shaped like TypeSafe's. */
function choiceAnswer(probabilities, options) {
  const offered = Object.fromEntries(options.map((option) => [option, probabilities[option] ?? 0]));
  check(Object.values(offered).reduce((sum, value) => sum + value, 0), options.join(", "));
  const choice = options.reduce((best, option) => (offered[option] > offered[best] ? option : best));
  return { type: "choice", choice, probabilities: offered, confidence: confidence(Object.values(offered)) };
}

/** A score answer shaped like TypeSafe's: the probability-weighted level, the legend and the confidence. */
function scoreAnswer(levels, legend) {
  check(
    levels.reduce((sum, value) => sum + value, 0),
    "a score",
  );
  return {
    type: "score",
    score: Math.round(levels.reduce((sum, p, level) => sum + p * level, 0) * 100) / 100,
    legend: Object.fromEntries(legend.map((text, level) => [String(level), text])),
    probabilities: Object.fromEntries(levels.map((p, level) => [String(level), p])),
    confidence: confidence(levels),
  };
}

/** A fetch stand-in that answers from fixture-answers.json. The number in each question id picks the claim. */
export function exampleFetch() {
  const claims = loadInput(DOCS).documents.flatMap((document) => document.claims.map((claim) => `${claim.file}:${claim.line}`));
  return fixtureFetch((body) => {
    const answers = {};
    for (const [key, question] of Object.entries(body.questions)) {
      const [, number, kind] = /^c(\d+)_(changes|kind|asof|outdated|steer)$/.exec(key);
      const fixture = FIXTURE.answers[claims[Number(number)]];
      if (!fixture) throw new Error(`No fixture answer for ${claims[Number(number)]}.`);
      answers[key] =
        kind === "kind"
          ? choiceAnswer(fixture.kind, Object.keys(question.criteria))
          : kind === "outdated"
            ? scoreAnswer(fixture.outdated, question.criteria)
            : { type: "noul", noul: fixture[kind] };
    }
    return { model: FIXTURE.model, answers, usage: { input_tokens: estimateTokens(JSON.stringify(body)), output_tokens: 0 } };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flags = process.argv.slice(2).filter((flag) => flag === "--json" || flag === "--dry-run");
  process.exitCode = await main([DOCS, "--today", TODAY, ...flags], {
    env: { TYPESAFE_API_KEY: "fixture" },
    fetchImpl: exampleFetch().fetchImpl,
  });
}
