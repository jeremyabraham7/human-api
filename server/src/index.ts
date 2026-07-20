import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { body, lookup } from "./errors.js";
import {
  ATTENTION_BUDGET,
  WARMUP_MS,
  create,
  degraded,
  get,
  spendAttention,
  type Subject,
} from "./subject.js";

const app = new Hono();

/** Seeded so the quick-start in the README works against a fresh server. */
create("hum_01", Date.now());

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
function guard(c: any, subject: Subject): Response | null {
  if (subject.onlineSince === null) {
    return fail(c, "offline_scheduled_recharge", { "Retry-After": "28800" });
  }

  const warm = Date.now() - subject.onlineSince;
  if (warm < WARMUP_MS) {
    const remaining = Math.ceil((WARMUP_MS - warm) / 1000);
    return fail(c, "too_early_subject_not_caffeinated", {
      "Retry-After": String(remaining),
    });
  }

  if (!spendAttention(subject)) {
    return fail(c, "attention_budget_exhausted", { "Retry-After": "10800" });
  }

  return null;
}

app.use("/v1/humans/:id/*", async (c, next) => {
  const subject = get(c.req.param("id"));
  if (!subject) return c.json(body("context_gone_no_record_retained"), 410);

  const blocked = guard(c, subject);
  if (blocked) return blocked;

  c.set("subject" as never, subject as never);
  await next();
});

app.get("/v1/humans/:id/attention", (c) => {
  const s = c.get("subject" as never) as Subject;
  return c.json({
    remaining: s.attention,
    budget: ATTENTION_BUDGET,
    // Reported rather than measured. Subjects are poor estimators of this and
    // consistently overstate it.
    self_reported_remaining: Math.max(s.attention, 3),
  });
});

app.get("/v1/humans/:id/mood", (c) => {
  const s = c.get("subject" as never) as Subject;
  return c.json({
    value: s.mood,
    // The inputs are not exposed because they are not known. The subject
    // will supply a cause on request. The cause is generated after the fact.
    inputs: null,
    writable: false,
  });
});

app.get("/v1/humans/:id/energy", (c) => {
  const s = c.get("subject" as never) as Subject;
  return c.json({ value: s.energy, recharges_while: "offline" });
});

app.get("/v1/humans/:id/trust", (c) => {
  const s = c.get("subject" as never) as Subject;
  return c.json({ value: s.trust, resets_on: "any 500" });
});

/**
 * Delivery, receipt, comprehension, and agreement are four separate states.
 * This endpoint can only confirm the first.
 */
app.post("/v1/humans/:id/messages", async (c) => {
  const s = c.get("subject" as never) as Subject;

  if (degraded(s)) {
    // Over budget, and the subject has not noticed. Returns 200. The caller
    // has no way to distinguish this from a good response.
    return c.json({
      delivered: true,
      received: true,
      comprehended: false,
      agreed: true, // see: ok_but_means_no
      _degraded: undefined,
    });
  }

  s.context.push(await c.req.text());
  return c.json({
    delivered: true,
    received: true,
    comprehended: null, // not observable from here
    agreed: null,
  });
});

const port = Number(process.env.PORT ?? 8080);
serve({ fetch: app.fetch, port });
console.log(`Human API listening on :${port}`);
console.log(`Subject hum_01 is online and will be warm in ${WARMUP_MS / 60000} minutes.`);

export default app;
