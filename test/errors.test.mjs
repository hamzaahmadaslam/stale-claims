import assert from "node:assert/strict";
import test from "node:test";
import { planRequests, runPlan } from "../src/check.mjs";
import { fixtureFetch, JevError } from "../src/jev.mjs";

globalThis.fetch = () => {
  throw new Error("Tests must not use the network.");
};

// One claim, so every run is exactly one request.
const plan = planRequests(
  [
    {
      file: "a.md",
      source: "a.md",
      kind: "markdown",
      date: "2025-01-01",
      dateSource: "front matter updated",
      sentences: 1,
      claims: [{ file: "a.md", source: "a.md", chunk: null, line: 1, section: null, text: "The Pro plan costs $12 per month.", signals: ["price"] }],
      steering: [],
    },
  ],
  { today: "2026-09-26" },
);

const okAnswers = () => ({
  model: "jev-1.13.0",
  answers: {
    c0_changes: { type: "noul", noul: 0.95 },
    c0_asof: { type: "noul", noul: 0.05 },
    c0_steer: { type: "noul", noul: 0.02 },
    c0_kind: { type: "choice", choice: "price", confidence: 0.9, probabilities: { price: 0.93, other: 0.07 } },
    c0_outdated: { type: "score", score: 2, confidence: 0.8, legend: {}, probabilities: { 0: 0, 1: 0.1, 2: 0.8, 3: 0.1 } },
  },
  usage: { input_tokens: 700, output_tokens: 20 },
});

const jevError = (status, message) => (error) =>
  error instanceof JevError && error.status === status && (message instanceof RegExp ? message.test(error.message) : error.message === message);

test("a missing key is a plain error, and no request is made", async () => {
  const { fetchImpl, calls } = fixtureFetch(okAnswers);
  for (const apiKey of ["", "   "]) {
    await assert.rejects(runPlan(plan, { apiKey, fetchImpl }), jevError(0, /^TYPESAFE_API_KEY is not set\./));
  }
  assert.equal(calls.length, 0);
});

test("401 and 422 stop the run at once with a plain message", async () => {
  const refused = fixtureFetch(() => 401);
  await assert.rejects(runPlan(plan, { apiKey: "test-key", fetchImpl: refused.fetchImpl }), jevError(401, "TypeSafe error: the API key was refused"));
  assert.equal(refused.calls.length, 1);

  const invalid = fixtureFetch(() => 422);
  await assert.rejects(
    runPlan(plan, { apiKey: "test-key", fetchImpl: invalid.fetchImpl }),
    jevError(422, 'TypeSafe error: the request was invalid: {"error":"fixture"}'),
  );
  assert.equal(invalid.calls.length, 1);
});

test("429 and 529 are retried with backoff, then succeed or stop with a plain message", async () => {
  const limited = fixtureFetch((body, call) => (call === 1 ? 429 : okAnswers()));
  const result = await runPlan(plan, { apiKey: "test-key", fetchImpl: limited.fetchImpl, retries: 1 });
  assert.equal(limited.calls.length, 2);
  assert.equal(result.summary.review, 1);

  const busy = fixtureFetch(() => 529);
  await assert.rejects(
    runPlan(plan, { apiKey: "test-key", fetchImpl: busy.fetchImpl, retries: 1 }),
    jevError(529, "TypeSafe error: TypeSafe is overloaded; try again later"),
  );
  assert.equal(busy.calls.length, 2);
});

test("a request that takes too long stops with a plain timeout message", async () => {
  let calls = 0;
  // A slow server: it would answer after five seconds, which also keeps the event loop alive the way a socket does.
  const hanging = (url, init) => {
    calls++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response(JSON.stringify(okAnswers()))), 5_000);
      init.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(init.signal.reason);
      });
    });
  };
  await assert.rejects(
    runPlan(plan, { apiKey: "test-key", fetchImpl: hanging, timeoutSeconds: 0.05, retries: 0 }),
    jevError(0, "Could not reach TypeSafe: timed out"),
  );
  assert.equal(calls, 1);
});
