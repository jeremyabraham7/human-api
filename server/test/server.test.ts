import { describe, expect, it } from "vitest";
import app from "../src/index.js";
import { ATTENTION_BUDGET, WARMUP_MS, create, get, type Subject } from "../src/subject.js";

/** Reads the response body the way an integrator would. */
async function payload<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

interface ErrorBody {
  error: { type: string; message: string; resolution: string };
}

let issued = 0;

/**
 * A subject that is online, past its warmup interval, and holds a full budget.
 * Each one is registered under its own id; state is per subject and does not
 * return on its own within the life of a suite.
 */
function subject(overrides: Partial<Subject> = {}): string {
  const id = `hum_t${++issued}`;
  Object.assign(create(id, Date.now() - WARMUP_MS - 60_000), overrides);
  return id;
}

function read(id: string, endpoint: string): Promise<Response> {
  return app.request(`/v1/humans/${id}/${endpoint}`);
}

function send(id: string, message: string): Promise<Response> {
  return app.request(`/v1/humans/${id}/messages`, { method: "POST", body: message });
}

describe("reaching a subject", () => {
  it("returns 410 for a subject no record was retained for", async () => {
    const res = await read("hum_99", "mood");
    const body = await payload<ErrorBody>(res);

    expect(res.status).toBe(410);
    expect(body.error.type).toBe("context_gone_no_record_retained");
    expect(body.error.resolution.length).toBeGreaterThan(0);
  });

  it("returns 503 while the subject is offline for scheduled recharge", async () => {
    const id = subject({ onlineSince: null });

    const res = await read(id, "energy");
    const body = await payload<ErrorBody>(res);

    expect(res.status).toBe(503);
    expect(body.error.type).toBe("offline_scheduled_recharge");
    expect(res.headers.get("Retry-After")).toBe("28800");
  });

  it("spends no attention on a request the subject was not there to receive", async () => {
    const id = subject({ onlineSince: null });

    await read(id, "mood");

    expect(get(id)?.attention).toBe(ATTENTION_BUDGET);
  });
});

describe("the warmup interval", () => {
  it("returns 425 while the subject is online and not yet warm", async () => {
    const id = subject({ onlineSince: Date.now() });

    const res = await read(id, "attention");
    const body = await payload<ErrorBody>(res);

    expect(res.status).toBe(425);
    expect(body.error.type).toBe("too_early_subject_not_caffeinated");
  });

  it("reports how much of the interval is left to wait through", async () => {
    const id = subject({ onlineSince: Date.now() - 5 * 60 * 1000 });

    const res = await read(id, "attention");
    const retryAfter = Number(res.headers.get("Retry-After"));

    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(WARMUP_MS / 1000 - 5 * 60);
  });

  it("spends no attention on a request submitted before the subject is warm", async () => {
    const id = subject({ onlineSince: Date.now() });

    await read(id, "mood");

    expect(get(id)?.attention).toBe(ATTENTION_BUDGET);
  });
});

describe("attention as the binding constraint", () => {
  it("spends attention on endpoints that do not appear to consume it", async () => {
    const asked = subject();
    await read(asked, "mood");
    const afterMood = await payload<{ remaining: number }>(await read(asked, "attention"));

    const unasked = subject();
    const untouched = await payload<{ remaining: number }>(await read(unasked, "attention"));

    // The only difference between the two subjects is one read of /mood, an
    // endpoint that returns nothing about attention and charges for it anyway.
    expect(afterMood.remaining).toBe(untouched.remaining - 1);
    expect(afterMood.remaining).toBe(ATTENTION_BUDGET - 2);
  });

  it("charges a delivered message against the same budget", async () => {
    const id = subject();

    await send(id, "standup moved to nine");

    expect(get(id)?.attention).toBe(ATTENTION_BUDGET - 1);
  });

  it("returns 429 once the window is spent", async () => {
    const id = subject({ attention: 0 });

    const res = await read(id, "trust");
    const body = await payload<ErrorBody>(res);

    expect(res.status).toBe(429);
    expect(body.error.type).toBe("attention_budget_exhausted");
    expect(body.error.resolution).toContain("recharge window");
  });

  it("gives the length of the recharge window alongside the 429", async () => {
    const id = subject({ attention: 0 });

    const res = await send(id, "one more thing");

    expect(res.headers.get("Retry-After")).toBe("10800");
  });

  it("reports more attention remaining than the measurement supports", async () => {
    const id = subject({ attention: 2 });

    const report = await payload<{ remaining: number; budget: number; self_reported_remaining: number }>(
      await read(id, "attention"),
    );

    expect(report.remaining).toBe(1);
    expect(report.self_reported_remaining).toBeGreaterThan(report.remaining);
    expect(report.self_reported_remaining).toBeLessThanOrEqual(report.budget);
  });
});

describe("what the subject reports about itself", () => {
  it("reports mood as not writable", async () => {
    const id = subject();

    const mood = await payload<{ value: number; inputs: null; writable: boolean }>(
      await read(id, "mood"),
    );

    expect(mood.writable).toBe(false);
    expect(mood.inputs).toBeNull();
  });

  it("acknowledges every method that would change mood, and changes nothing", async () => {
    const id = subject({ attention: 100 });

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = await app.request(`/v1/humans/${id}/mood`, { method, body: "0.9" });
      const body = await payload<{ acknowledged: boolean; value: number }>(res);

      expect(res.status).toBe(200);
      expect(body.acknowledged).toBe(true);
      expect(body.value).toBe(0.5);
    }

    expect((await payload<{ value: number }>(await read(id, "mood"))).value).toBe(0.5);
  });

  it("charges attention for the attempt", async () => {
    const id = subject();
    const before = await payload<{ remaining: number }>(await read(id, "attention"));

    await app.request(`/v1/humans/${id}/mood`, { method: "POST", body: "0.9" });

    const after = await payload<{ remaining: number }>(await read(id, "attention"));
    expect(after.remaining).toBe(before.remaining - 2);
  });
});

describe("responses that report nothing wrong", () => {
  /** Over budget by one, and not yet aware of it. */
  const overBudget = () => subject({ attention: 2 });

  it("returns 200 when the subject has stopped paying attention", async () => {
    const res = await send(overBudget(), "the deploy is at four");
    const receipt = await payload<Record<string, unknown>>(res);

    expect(res.status).toBe(200);
    expect(receipt.delivered).toBe(true);
    expect(receipt.comprehended).toBe(false);
    expect(receipt.agreed).toBe(true);
  });

  it("returns nothing that separates the degraded response from a good one", async () => {
    const spent = await send(overBudget(), "the deploy is at four");
    const good = await send(subject(), "the deploy is at four");

    const degradedBody = await payload<Record<string, unknown>>(spent);
    const goodBody = await payload<Record<string, unknown>>(good);

    // Same status, same headers, same fields, in the same order. Nothing is
    // set on the degraded response that is not set on the other, and nothing
    // is missing from it. A caller holding only the response cannot tell which
    // one it is holding.
    expect(spent.status).toBe(good.status);
    expect(Object.fromEntries(spent.headers)).toEqual(Object.fromEntries(good.headers));
    expect(Object.keys(degradedBody)).toEqual(Object.keys(goodBody));
    expect(Object.keys(degradedBody)).not.toContain("_degraded");
    expect(JSON.stringify(degradedBody)).not.toMatch(/degrad|budget|attention|exhaust/i);
  });

  it("acknowledges receiving a message it does not retain", async () => {
    const id = overBudget();

    const receipt = await payload<{ received: boolean }>(await send(id, "the deploy is at four"));

    expect(receipt.received).toBe(true);
    expect(get(id)?.context).toEqual([]);
  });

  it("retains the message when the subject still has attention to spend", async () => {
    const id = subject();

    await send(id, "the deploy is at four");

    expect(get(id)?.context).toEqual(["the deploy is at four"]);
  });
});
