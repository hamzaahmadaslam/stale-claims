// Builds the requests (the claims of one document as the state, five questions per claim), sends them to Jev, and
// turns the answers into a verdict for each claim. The thresholds and the risk formula live here, in code.
import { askJev, DEFAULT_MODEL } from "./jev.mjs";
import { buildState, claimState, datedAs, questionsFor } from "./questions.mjs";
import { estimateTokens } from "./text.mjs";

export const DEFAULT_THRESHOLD = 0.8;
export const DEFAULT_BATCH = 20;
export const MAX_BATCH = 60;
export const DEFAULT_TIMEOUT_SECONDS = 10;
/** Estimated tokens of state per request. TypeSafe allows 32k for the state plus the longest question. */
export const STATE_BUDGET = 16_000;
/**
 * Estimated tokens of a whole request. TypeSafe allows 64k for the state plus all the questions; the estimate is
 * rough (four characters per token), so the budget leaves room for it to be low by half.
 */
export const REQUEST_BUDGET = 40_000;
/** US dollars per million input tokens for jev-1.13. Output tokens are free. */
export const PRICE_PER_MILLION = 0.042;
const CONCURRENCY = 4;

const tokensOf = (value) => estimateTokens(JSON.stringify(value));

/**
 * Groups the claims of each document into requests of at most `batch` claims that stay under both token budgets.
 * Question ids are numbered across the whole run: c0_changes, c0_kind, ... c1_changes.
 */
export function planRequests(documents, { batch = DEFAULT_BATCH, model = DEFAULT_MODEL, today }) {
  const requests = [];
  let counter = 0;
  for (const document of documents) {
    const context = { dated: datedAs(document, today), today };
    const base = tokensOf({ model, state: buildState(document, [], today), questions: {} });
    const claims = document.claims.map((claim) => ({ claim, key: `c${counter++}` }));
    let i = 0;
    while (i < claims.length) {
      const group = [];
      let state = base;
      let total = base;
      while (i < claims.length && group.length < batch) {
        const { claim, key } = claims[i];
        const stateSize = tokensOf(claimState(claim, today)) + 1;
        const size = stateSize + tokensOf(questionsFor(key, group.length, claim, context));
        if (group.length && (state + stateSize > STATE_BUDGET || total + size > REQUEST_BUDGET)) break;
        group.push(claims[i++]);
        state += stateSize;
        total += size;
      }
      requests.push(buildRequest(document, group, { model, today, context }));
    }
  }
  return { documents, requests, claimCount: counter };
}

function buildRequest(document, group, { model, today, context }) {
  const questions = {};
  const targets = group.map(({ claim, key }, at) => {
    Object.assign(questions, questionsFor(key, at, claim, context));
    return { key, at, claim };
  });
  const state = buildState(
    document,
    group.map(({ claim }) => claim),
    today,
  );
  return { document, targets, body: { model, state, questions } };
}

/** Estimated input tokens and cost of a plan, for --dry-run. */
export function estimatePlan(plan) {
  const perRequest = plan.requests.map((request) => tokensOf(request.body));
  const tokens = perRequest.reduce((sum, n) => sum + n, 0);
  return { perRequest, tokens, cost: (tokens * PRICE_PER_MILLION) / 1e6 };
}

const isProbability = (value) => typeof value === "number" && value >= 0 && value <= 1;
const isDistribution = (value) => value && typeof value === "object" && Object.values(value).every(isProbability);

/** The five answers for one claim from a response, or null when any is missing or malformed. */
export function readAnswer(answers, key) {
  const changes = answers?.[`${key}_changes`]?.noul;
  const asof = answers?.[`${key}_asof`]?.noul;
  const steer = answers?.[`${key}_steer`]?.noul;
  const kind = answers?.[`${key}_kind`];
  const outdated = answers?.[`${key}_outdated`];
  if (![changes, asof, steer].every(isProbability)) return null;
  if (typeof kind?.choice !== "string" || !isProbability(kind.confidence) || !isDistribution(kind.probabilities)) return null;
  if (typeof outdated?.score !== "number" || outdated.score < 0 || outdated.score > 3) return null;
  if (!isProbability(outdated.confidence) || !isDistribution(outdated.probabilities)) return null;
  return {
    changes,
    asof,
    steer,
    kind: { choice: kind.choice, confidence: kind.confidence, probabilities: kind.probabilities },
    outdated: { score: outdated.score, confidence: outdated.confidence, probabilities: outdated.probabilities },
  };
}

// Rounding keeps float noise (1 - 0.8 is 0.19999999999999996) from moving an answer that sits on the threshold.
const round = (value) => Math.round(value * 1e6) / 1e6;

/**
 * Turns one claim's answers into a verdict. A yes/no answer counts as yes at or above `threshold` and as no at or
 * below 1 - `threshold`; anything between is unsure.
 *   steering: the claim is written to steer a model (yes); its other answers are not used.
 *   lasting:  it will not go out of date (no to "changes").
 *   review:   it will go out of date (yes) and gives no as-of date (no).
 *   dated:    it will go out of date (yes) and gives an as-of date (yes).
 *   check:    anything else, with the reasons. The kind and the out-of-date score never change the verdict; they
 *             label the claim and rank it.
 */
export function decide(answer, threshold = DEFAULT_THRESHOLD) {
  const yes = (p) => round(p) >= threshold;
  const no = (p) => round(1 - p) >= threshold;
  if (yes(answer.steer)) return { verdict: "steering", reasons: ["steering_text"] };
  const reasons = no(answer.steer) ? [] : ["unsure_steering"];
  if (no(answer.changes)) return reasons.length ? { verdict: "check", reasons } : { verdict: "lasting", reasons };
  if (!yes(answer.changes)) reasons.push("unsure_changes");
  else if (!yes(answer.asof) && !no(answer.asof)) reasons.push("unsure_asof");
  if (reasons.length) return { verdict: "check", reasons };
  return { verdict: yes(answer.asof) ? "dated" : "review", reasons };
}

/** How risky a claim is: the chance it changes over time times its out-of-date score on a 0 to 1 scale. */
export function riskOf(answer) {
  return Math.round(answer.changes * (answer.outdated.score / 3) * 10_000) / 10_000;
}

/** Runs `worker` over `items` with at most `limit` at a time; stops starting new work after the first failure. */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await worker(items[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  });
  await Promise.all(lanes);
  return results;
}

const VERDICT_ORDER = ["review", "check", "steering", "dated", "lasting"];

/** Sorts entries by verdict, then highest risk first, then by file and line. */
export function sortEntries(entries) {
  return [...entries].sort(
    (a, b) =>
      VERDICT_ORDER.indexOf(a.verdict) - VERDICT_ORDER.indexOf(b.verdict) ||
      (b.risk ?? -1) - (a.risk ?? -1) ||
      (a.claim.file < b.claim.file ? -1 : a.claim.file > b.claim.file ? 1 : 0) ||
      a.claim.line - b.claim.line,
  );
}

/**
 * Sends every request in the plan (four at a time) and returns:
 * { model, threshold, entries: [{ claim, document, key, verdict, reasons, risk, answer }], steering, summary, usage }.
 * `steering` holds the text code kept away from TypeSafe plus the claims Jev judged to be steering text. Any TypeSafe
 * error (missing key, 401, 422, 429 or 529 after retries, timeout) stops the run with a JevError.
 */
export async function runPlan(plan, options = {}) {
  const {
    threshold = DEFAULT_THRESHOLD,
    apiKey,
    model = DEFAULT_MODEL,
    timeoutSeconds = DEFAULT_TIMEOUT_SECONDS,
    retries = 3,
    fetchImpl,
    onProgress,
  } = options;
  let done = 0;
  const responses = await mapLimit(plan.requests, CONCURRENCY, async (request) => {
    const response = await askJev(request.body.state, request.body.questions, {
      apiKey,
      model,
      timeoutMs: timeoutSeconds * 1000,
      retries,
      fetchImpl,
    });
    onProgress?.(++done, plan.requests.length);
    return response;
  });

  const entries = [];
  plan.requests.forEach((request, i) => {
    for (const { key, claim } of request.targets) {
      const answer = readAnswer(responses[i].answers, key);
      const base = { claim, document: request.document, key };
      if (!answer) {
        entries.push({ ...base, verdict: "check", reasons: ["no_answer"], risk: null, answer: null });
        continue;
      }
      const decision = decide(answer, threshold);
      entries.push({ ...base, ...decision, risk: decision.verdict === "steering" ? null : riskOf(answer), answer });
    }
  });
  const sorted = sortEntries(entries);
  const steering = [
    ...plan.documents.flatMap((document) => document.steering),
    ...sorted
      .filter((entry) => entry.verdict === "steering")
      .map(({ claim, answer }) => ({ ...claim, rule: null, by: "jev", probability: answer.steer })),
  ];
  const summary = {
    files: new Set(plan.documents.map((document) => document.file)).size,
    documents: plan.documents.length,
    sentences: plan.documents.reduce((sum, document) => sum + document.sentences, 0),
    candidates: plan.claimCount,
    review: 0,
    check: 0,
    dated: 0,
    lasting: 0,
    steering: steering.length,
  };
  for (const entry of sorted) if (entry.verdict !== "steering") summary[entry.verdict]++;
  const usage = {
    requests: responses.length,
    input_tokens: responses.reduce((sum, r) => sum + (Number(r.usage?.input_tokens) || 0), 0),
    output_tokens: responses.reduce((sum, r) => sum + (Number(r.usage?.output_tokens) || 0), 0),
  };
  return { model: responses[0]?.model ?? model, threshold, entries: sorted, steering, summary, usage };
}
