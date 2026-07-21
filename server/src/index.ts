import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { body, lookup } from "./errors.js";
import {
  ATTENTION_BUDGET,
  WARMUP_MS,
  create,
  declinesCommitment,
  degraded,
  get,
  recordDeclineAccepted,
  recordRepeatedAsk,
  spendAttention,
  type CommitmentTerms,
  type Human,
} from "./human.js";

const app = new Hono();

/**
 * Seeded humans, covering the three states a caller reaches first.
 *
 * hum_01 has been online long enough to be useful. Most integrations are
 * written against a human in this state and then deployed against the other
 * two.
 */
const HOUR = 60 * 60 * 1000;

/** Warm. Answers normally until the window is spent. */
create("hum_01", Date.now() - 2 * HOUR);

/** Online, not yet warm. Returns 425 for the first 45 minutes. */
create("hum_02", Date.now());

/** Offline for the scheduled recharge window. Returns 503. */
create("hum_03", Date.now()).onlineSince = null;

function fail(c: any, type: string, headers: Record<string, string> = {}) {
  const { code } = lookup(type);
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.json(body(type), code);
}

/**
 * Applies the constraints that hold across every endpoint. Ordered by how
 * early in a session each is encountered, which is also roughly the order
 * integrators learn them in.
 */
function guard(c: any, human: Human): Response | null {
  if (human.onlineSince === null) {
    return fail(c, "offline_scheduled_recharge", { "Retry-After": "28800" });
  }

  const warm = Date.now() - human.onlineSince;
  if (warm < WARMUP_MS) {
    const remaining = Math.ceil((WARMUP_MS - warm) / 1000);
    return fail(c, "too_early_not_caffeinated", {
      "Retry-After": String(remaining),
    });
  }

  if (!spendAttention(human)) {
    return fail(c, "overwhelmed", { "Retry-After": "10800" });
  }

  return null;
}

app.use("/v1/humans/:id/*", async (c, next) => {
  const human = get(c.req.param("id"));
  if (!human) return c.json(body("context_gone_no_record_retained"), 410);

  const blocked = guard(c, human);
  if (blocked) return blocked;

  c.set("human" as never, human as never);
  await next();
});

app.get("/v1/humans/:id/attention", (c) => {
  const human = c.get("human" as never) as Human;
  return c.json({
    remaining: human.attention,
    budget: ATTENTION_BUDGET,
    // Reported rather than measured. Humans overstate this consistently and do
    // not appear to be aware of doing so. The gap widens as the true value
    // approaches zero, which is the interval in which the report is most often
    // relied upon.
    self_reported_remaining: Math.min(ATTENTION_BUDGET, human.attention + 2),
  });
});

app.get("/v1/humans/:id/mood", (c) => {
  const human = c.get("human" as never) as Human;
  return c.json({
    value: human.mood,
    // The inputs are not exposed because they are not known. They will supply
    // a cause on request. The cause is generated after the fact.
    inputs: null,
    writable: false,
  });
});

/**
 * Mood is not writable. The write is accepted anyway.
 *
 * This returns 200, echoes the unchanged value, and reports that the request
 * was acknowledged, because that is what the human does. The attempt costs
 * attention, the acknowledgment is sincere, and the value does not move.
 *
 * We considered returning 405 here and decided against it. A 405 would tell
 * the caller something the human does not tell them, and integrators who
 * learned it from us rather than from the human went on to make the same
 * request in the channels this API does not cover, where it is more expensive.
 */
app.on(["POST", "PUT", "PATCH", "DELETE"], "/v1/humans/:id/mood", (c) => {
  const human = c.get("human" as never) as Human;
  return c.json({
    acknowledged: true,
    value: human.mood,
    writable: false,
  });
});

app.get("/v1/humans/:id/energy", (c) => {
  const human = c.get("human" as never) as Human;
  return c.json({ value: human.energy, recharges_while: "offline" });
});

app.get("/v1/humans/:id/trust", (c) => {
  const human = c.get("human" as never) as Human;
  return c.json({ level: human.trust, trend: human.trustTrend, resets_on: "any 500" });
});

/**
 * Delivery, receipt, comprehension, and agreement are four separate states.
 * This endpoint can only confirm the first.
 */
app.post("/v1/humans/:id/messages", async (c) => {
  const human = c.get("human" as never) as Human;

  if (degraded(human)) {
    // Over budget, and they have not noticed. Returns 200. The caller has no
    // way to distinguish this from a good response.
    //
    // Note that the message is not pushed to context on this path. It is
    // acknowledged and not retained. This is deliberate and it is the more
    // costly half of the failure: the caller believes the context was
    // established, and will build on it.
    return c.json({
      delivered: true,
      received: true,
      comprehended: false,
      agreed: true, // see: ok_but_means_no
      _degraded: undefined,
    });
  }

  human.context.push(await c.req.text());
  return c.json({
    delivered: true,
    received: true,
    comprehended: null, // not observable from here
    agreed: null,
  });
});

/**
 * Reads the terms off the wire.
 *
 * Lenient by design. A request missing its fields is still a request, and it
 * gets answered; there is no status in the taxonomy for a badly formed ask,
 * because humans do not issue one.
 */
function readTerms(raw: string): CommitmentTerms {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = {};
  }

  const fields = (typeof parsed === "object" && parsed !== null ? parsed : {}) as {
    request?: unknown;
    decline_is_a_valid_response?: unknown;
    alternatives_offered?: unknown;
  };

  return {
    request: typeof fields.request === "string" ? fields.request : "",
    declineIsAValidResponse: fields.decline_is_a_valid_response === true,
    alternativesOffered: Array.isArray(fields.alternatives_offered)
      ? fields.alternatives_offered.filter((a): a is string => typeof a === "string")
      : [],
  };
}

/**
 * Asks the human to commit to something.
 *
 * The default request returns an affirmative every time. That is the observed
 * behavior and it is reproduced here rather than smoothed out: a caller who
 * asks for a commitment and offers nothing else receives a yes, and the yes is
 * a well-formed 200 whether or not the human holds it.
 *
 * The two optional fields are the whole endpoint. `decline_is_a_valid_response`
 * and `alternatives_offered` lower what a decline costs them, and once that
 * figure drops below what complying would actually cost, the 422 comes back
 * instead. The 422 looks worse than the 200 and is worth considerably more,
 * because it is true.
 */
app.post("/v1/humans/:id/commitments", async (c) => {
  const human = c.get("human" as never) as Human;
  const terms = readTerms(await c.req.text());

  if (human.commitmentsRequested.has(terms.request)) recordRepeatedAsk(human);
  human.commitmentsRequested.add(terms.request);

  if (declinesCommitment(human, terms)) {
    recordDeclineAccepted(human);
    return fail(c, "request_understood_declined");
  }

  // The affirmative. One shape covers both the commitment they hold and the
  // one they do not, and confidence is null because they do not have a figure
  // to put there. See: ok_but_means_no.
  return c.json({ response: "yes", confidence: null });
});

// The port is bound only when the server is run for real. The suite exercises
// the same app in-process, which is the one context in which a human can be
// observed without also being occupied.
if (process.env.NODE_ENV !== "test") {
  const port = Number(process.env.PORT ?? 8080);
  serve({ fetch: app.fetch, port });
  console.log(`Human API listening on :${port}`);
  console.log(`  hum_01  warm, ${ATTENTION_BUDGET} requests in the window`);
  console.log(`  hum_02  online, not warm for ${WARMUP_MS / 60000} minutes`);
  console.log(`  hum_03  offline for scheduled recharge`);
}

export default app;
