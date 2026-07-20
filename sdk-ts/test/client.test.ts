import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AttentionBudgetExhaustedError,
  ContextGoneNoRecordRetainedError,
  HumanApi,
  HumanApiError,
  OfflineScheduledRechargeError,
  RequestUnderstoodDeclinedError,
  TooEarlySubjectNotCaffeinatedError,
  UnrecognizedResponseError,
  assertActuallyAgreed,
  assumeCurrent,
  heldPosition,
  isHumanApiError,
  type Agreement,
  type FetchLike,
  type MoodReading,
  type OutOfBandSignals,
} from "../src/index.js";

/** Mirrors the shape the API returns, including the fields it returns as null. */
function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

/** The wire form of a documented error. Resolution travels with every one. */
function errorBody(type: string, message: string, resolution: string) {
  return { error: { type, message, resolution } };
}

let transport: ReturnType<typeof vi.fn>;
let api: HumanApi;

beforeEach(() => {
  transport = vi.fn();
  api = new HumanApi({ baseUrl: "http://localhost:8080", fetch: transport as unknown as FetchLike });
});

/** A subject that is online, warm, and has attention remaining. */
function subject() {
  return api.subject("hum_01");
}

describe("reading subject state", () => {
  it("reports the attention remaining in the current window", async () => {
    transport.mockResolvedValueOnce(
      json(200, { remaining: 3, budget: 5, self_reported_remaining: 3 }),
    );

    const report = assumeCurrent(await subject().attention());

    expect(report.remaining).toBe(3);
    expect(report.budget).toBe(5);
  });

  it("keeps the subject's own estimate of its attention apart from the measurement", async () => {
    transport.mockResolvedValueOnce(
      json(200, { remaining: 1, budget: 5, self_reported_remaining: 3 }),
    );

    const report = assumeCurrent(await subject().attention());

    expect(report.selfReportedRemaining).toBe(3);
    expect(report.selfReportedRemaining).toBeGreaterThan(report.remaining);
  });

  it("reports mood as not writable", async () => {
    transport.mockResolvedValueOnce(json(200, { value: 0.5, inputs: null, writable: false }));

    const mood = assumeCurrent(await subject().mood());

    expect(mood.writable).toBe(false);
  });

  it("does not report the inputs to mood, which are not known", async () => {
    transport.mockResolvedValueOnce(json(200, { value: 0.2, inputs: null, writable: false }));

    const mood = assumeCurrent(await subject().mood());

    expect(mood.inputs).toBeNull();
  });

  it("reports that energy recharges only offline", async () => {
    transport.mockResolvedValueOnce(json(200, { value: 0.35, recharges_while: "offline" }));

    const energy = assumeCurrent(await subject().energy());

    expect(energy.value).toBe(0.35);
    expect(energy.rechargesWhile).toBe("offline");
  });

  it("reports that trust resets rather than decays", async () => {
    transport.mockResolvedValueOnce(
      json(200, { level: 0.4, trend: "flat", resets_on: "any 500" }),
    );

    const trust = assumeCurrent(await subject().trust());

    expect(trust.level).toBe(0.4);
    expect(trust.resetsOn).toBe("any 500");
  });

  it("reports which way trust is travelling, which the level does not carry", async () => {
    transport.mockResolvedValueOnce(
      json(200, { level: 0.31, trend: "rising", resets_on: "any 500" }),
    );

    const trust = assumeCurrent(await subject().trust());

    expect(trust.trend).toBe("rising");
  });

  it("does not expose a read without narrowing it first", async () => {
    transport.mockResolvedValueOnce(json(200, { value: 0.5, inputs: null, writable: false }));

    const reading = await subject().mood();

    // @ts-expect-error The value was accurate when observed. Narrow with assumeCurrent().
    const direct: MoodReading = reading;

    expect(assumeCurrent(reading).value).toBe(0.5);
    expect(direct).toBeDefined();
  });
});

describe("attention as the binding constraint", () => {
  it("counts every endpoint against the same budget", async () => {
    transport
      .mockResolvedValueOnce(json(200, { value: 0.5, inputs: null, writable: false }))
      .mockResolvedValueOnce(json(200, { value: 0.5, recharges_while: "offline" }))
      .mockResolvedValueOnce(json(200, { level: 0.1, trend: "flat", resets_on: "any 500" }))
      .mockResolvedValueOnce(json(200, { remaining: 1, budget: 5, self_reported_remaining: 3 }));

    const hum = subject();
    await hum.mood();
    await hum.energy();
    await hum.trust();
    await hum.attention();

    expect(hum.requestsIssued).toBe(4);
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it("returns 429 once the window's attention is spent", async () => {
    transport.mockResolvedValueOnce(
      json(
        429,
        errorBody(
          "attention_budget_exhausted",
          "Subject has no attention available in the current window.",
          "Wait for the recharge window.",
        ),
        { "Retry-After": "10800" },
      ),
    );

    const res = await api.raw("/v1/humans/hum_01/mood");

    expect(res.status).toBe(429);
  });

  it("raises a typed error carrying the resolution when the window is spent", async () => {
    transport.mockResolvedValueOnce(
      json(
        429,
        errorBody(
          "attention_budget_exhausted",
          "Subject has no attention available in the current window.",
          "Wait for the recharge window.",
        ),
        { "Retry-After": "10800" },
      ),
    );

    const error = await subject()
      .mood()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AttentionBudgetExhaustedError);
    expect(isHumanApiError(error)).toBe(true);
    expect((error as AttentionBudgetExhaustedError).status).toBe(429);
    expect((error as AttentionBudgetExhaustedError).resolution).toContain("recharge window");
    expect((error as AttentionBudgetExhaustedError).retryAfterSeconds).toBe(10800);
    expect((error as AttentionBudgetExhaustedError).subjectId).toBe("hum_01");
  });

  it("returns 200 with a degraded payload when the subject has not noticed", async () => {
    transport.mockResolvedValueOnce(
      json(200, { delivered: true, received: true, comprehended: false, agreed: true }),
    );

    const receipt = await subject().send("the deploy is at four");

    expect(receipt.delivered).toBe(true);
    expect(receipt.comprehended).toBe(false);
    expect(receipt.agreed).toBe(true);
  });
});

describe("documented failures", () => {
  it("returns 425 while the subject is online and not yet warm", async () => {
    transport.mockResolvedValueOnce(
      json(
        425,
        errorBody(
          "too_early_subject_not_caffeinated",
          "Subject is online but not yet warm. Retry shortly.",
          "Retry after the interval.",
        ),
        { "Retry-After": "2700" },
      ),
    );

    const error = await subject()
      .attention()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TooEarlySubjectNotCaffeinatedError);
    expect((error as TooEarlySubjectNotCaffeinatedError).retryAfterSeconds).toBe(2700);
  });

  it("returns 503 for the scheduled offline window", async () => {
    transport.mockResolvedValueOnce(
      json(
        503,
        errorBody(
          "offline_scheduled_recharge",
          "Subject is offline for scheduled recharge.",
          "Submit before the window and collect after it.",
        ),
        { "Retry-After": "28800" },
      ),
    );

    const error = await subject()
      .mood()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OfflineScheduledRechargeError);
    expect((error as OfflineScheduledRechargeError).retryAfterSeconds).toBe(28800);
    expect((error as OfflineScheduledRechargeError).confidence).toBe("unexplained");
  });

  it("returns 410 for a subject whose context is gone", async () => {
    transport.mockResolvedValueOnce(
      json(
        410,
        errorBody(
          "context_gone_no_record_retained",
          "Context is gone. No record was retained.",
          "Assume loss by default rather than detecting it.",
        ),
      ),
    );

    const error = await api
      .subject("hum_99")
      .mood()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ContextGoneNoRecordRetainedError);
    expect((error as ContextGoneNoRecordRetainedError).status).toBe(410);
  });

  it("treats 422 as a valid terminal response and issues no further requests", async () => {
    transport.mockResolvedValueOnce(
      json(
        422,
        errorBody(
          "request_understood_declined",
          "Subject understood the request and declined it.",
          "None. This is a valid terminal response.",
        ),
      ),
    );

    const error = await subject()
      .send("please take this on as well")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RequestUnderstoodDeclinedError);
    expect((error as RequestUnderstoodDeclinedError).resolution).toContain("valid terminal response");
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("reports undocumented responses instead of mapping them to the nearest documented one", async () => {
    transport.mockResolvedValueOnce(new Response("not json", { status: 418 }));

    const error = await subject()
      .trust()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UnrecognizedResponseError);
    expect((error as UnrecognizedResponseError).status).toBe(418);
    expect((error as UnrecognizedResponseError).rawBody).toBe("not json");
  });

  it("carries the resolution text on every documented error", async () => {
    transport.mockResolvedValueOnce(
      json(
        409,
        errorBody(
          "conflicts_with_prior_belief",
          "Request conflicts with an existing belief. Belief was not modified.",
          "Reduce the size of the delta.",
        ),
      ),
    );

    const error = await subject()
      .send("the migration ran last week, not last month")
      .catch((e: unknown) => e);

    expect(isHumanApiError(error)).toBe(true);
    expect((error as HumanApiError).type).toBe("conflicts_with_prior_belief");
    expect((error as HumanApiError).resolution.length).toBeGreaterThan(0);
    expect((error as HumanApiError).confidence).toBe("unexplained");
  });
});

describe("delivering a message", () => {
  it("sends the message as the request body and sends nothing else", async () => {
    transport.mockResolvedValueOnce(
      json(200, { delivered: true, received: true, comprehended: null, agreed: null }),
    );

    await subject().send("standup moved to nine");

    const [url, init] = transport.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/v1/humans/hum_01/messages");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("standup moved to nine");
  });

  it("does not report comprehension it cannot observe", async () => {
    transport.mockResolvedValueOnce(
      json(200, { delivered: true, received: true, comprehended: null, agreed: null }),
    );

    const receipt = await subject().send("standup moved to nine");

    expect(receipt.received).toBe(true);
    expect(receipt.comprehended).toBeNull();
    expect(receipt.agreed).toBeNull();
  });

  it("measures the transport latency it can see", async () => {
    transport.mockResolvedValueOnce(
      json(200, { delivered: true, received: true, comprehended: null, agreed: null }),
    );

    const receipt = await subject().send("standup moved to nine");

    expect(receipt.transportLatencyMs).toBeGreaterThanOrEqual(0);
  });
});

describe("affirmative responses", () => {
  const considered: OutOfBandSignals = {
    responseLatencyMs: 1_400,
    observedByOtherSubjects: false,
    restatedInOwnTerms: true,
  };

  async function affirmativeReceipt() {
    transport.mockResolvedValueOnce(
      json(200, { delivered: true, received: true, comprehended: true, agreed: true }),
    );
    return subject().send("we are moving the launch to Friday");
  }

  it("does not permit an affirmative response to stand in for agreement", async () => {
    const receipt = await affirmativeReceipt();

    // @ts-expect-error An affirmative response is not agreement and is not assignable to it.
    const consent: Agreement | null = receipt.agreed;

    expect(consent).toBe(true);
  });

  it("establishes agreement when every out-of-band signal is present", async () => {
    const receipt = await affirmativeReceipt();

    expect(assertActuallyAgreed(receipt.agreed, considered)).toBe(true);
  });

  it("declines to establish agreement answered faster than consideration takes", async () => {
    const receipt = await affirmativeReceipt();

    expect(assertActuallyAgreed(receipt.agreed, { ...considered, responseLatencyMs: 90 })).toBeNull();
  });

  it("declines to establish agreement given in front of other subjects", async () => {
    const receipt = await affirmativeReceipt();

    expect(
      assertActuallyAgreed(receipt.agreed, { ...considered, observedByOtherSubjects: true }),
    ).toBeNull();
  });

  it("declines to establish agreement the subject did not restate in its own terms", async () => {
    const receipt = await affirmativeReceipt();

    expect(assertActuallyAgreed(receipt.agreed, { ...considered, restatedInOwnTerms: false })).toBeNull();
  });

  it("returns null when no affirmative response was given at all", () => {
    expect(assertActuallyAgreed(null, considered)).toBeNull();
  });
});

describe("requesting a commitment", () => {
  const considered: OutOfBandSignals = {
    responseLatencyMs: 1_400,
    observedByOtherSubjects: false,
    restatedInOwnTerms: true,
  };

  /** The affirmative. One shape, and it covers both of the things it can mean. */
  function affirmative() {
    transport.mockResolvedValueOnce(json(200, { response: "yes", confidence: null }));
  }

  /** The 422. Understood in full, refused in full, and nothing has gone wrong. */
  function declined() {
    transport.mockResolvedValueOnce(
      json(
        422,
        errorBody(
          "request_understood_declined",
          "Subject understood the request and declined it.",
          "None. This is a valid terminal response.",
        ),
      ),
    );
  }

  it("sends the request and the terms it is offered under", async () => {
    affirmative();

    await subject().requestCommitment("Can you have this by Thursday?", {
      declineIsAValidResponse: true,
      alternativesOffered: ["next Tuesday", "reduced scope", "reassign"],
    });

    const [url, init] = transport.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/v1/humans/hum_01/commitments");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      request: "Can you have this by Thursday?",
      decline_is_a_valid_response: true,
      alternatives_offered: ["next Tuesday", "reduced scope", "reassign"],
    });
  });

  it("prices the decline at full when no terms are supplied", async () => {
    affirmative();

    await subject().requestCommitment("Can you have this by Thursday?");

    const [, init] = transport.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      request: "Can you have this by Thursday?",
      decline_is_a_valid_response: false,
      alternatives_offered: [],
    });
  });

  it("returns the affirmative without a confidence, because there is not one", async () => {
    affirmative();

    const outcome = await subject().requestCommitment("Can you have this by Thursday?");

    expect(outcome.outcome).toBe("affirmed");
    if (outcome.outcome !== "affirmed") return;
    expect(outcome.response).toBe(true);
    expect(outcome.confidence).toBeNull();
  });

  it("does not permit the affirmative to stand in for agreement", async () => {
    affirmative();

    const outcome = await subject().requestCommitment("Can you have this by Thursday?");

    expect(outcome.outcome).toBe("affirmed");
    if (outcome.outcome !== "affirmed") return;

    // @ts-expect-error A 200 is an affirmative response. It is not a commitment.
    const commitment: Agreement | null = outcome.response;

    expect(commitment).toBe(true);
  });

  it("does not establish a position from an affirmative with nothing observed", async () => {
    affirmative();

    const outcome = await subject().requestCommitment("Can you have this by Thursday?");

    expect(heldPosition(outcome, null)).toBeNull();
  });

  it("does not establish a position from an affirmative given in front of other subjects", async () => {
    affirmative();

    const outcome = await subject().requestCommitment("Can you have this by Thursday?");

    expect(heldPosition(outcome, { ...considered, observedByOtherSubjects: true })).toBeNull();
  });

  it("establishes a position from an affirmative when every signal is present", async () => {
    affirmative();

    const outcome = await subject().requestCommitment("Can you have this by Thursday?");

    expect(heldPosition(outcome, considered)).toBe(true);
  });

  it("returns the 422 as an outcome rather than raising it", async () => {
    declined();

    const outcome = await subject().requestCommitment("Can you have this by Thursday?", {
      declineIsAValidResponse: true,
      alternativesOffered: ["next Tuesday"],
    });

    expect(outcome.outcome).toBe("declined");
    if (outcome.outcome !== "declined") return;
    expect(outcome.reason).toBeInstanceOf(RequestUnderstoodDeclinedError);
    expect(outcome.reason.resolution).toContain("valid terminal response");
    expect(outcome.reason.status).toBe(422);
  });

  it("takes the decline as a position without asking what was observed", async () => {
    declined();

    const outcome = await subject().requestCommitment("Can you have this by Thursday?", {
      declineIsAValidResponse: true,
    });

    // A refusal is the whole answer. There is nothing outside the response body
    // that would revise it, so nothing outside the response body is required.
    expect(heldPosition(outcome, null)).toBe(false);
  });

  it("issues no further request against a decline", async () => {
    declined();

    const hum = subject();
    await hum.requestCommitment("Can you have this by Thursday?", {
      declineIsAValidResponse: true,
    });

    expect(hum.requestsIssued).toBe(1);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("still raises every other documented failure", async () => {
    transport.mockResolvedValueOnce(
      json(
        503,
        errorBody(
          "offline_scheduled_recharge",
          "Subject is offline for scheduled recharge.",
          "Submit before the window and collect after it.",
        ),
        { "Retry-After": "28800" },
      ),
    );

    const error = await subject()
      .requestCommitment("Can you have this by Thursday?")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OfflineScheduledRechargeError);
  });
});

describe("client options", () => {
  it("abandons the wait after the configured timeout", async () => {
    const timed = new HumanApi({
      fetch: ((_input: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })) as FetchLike,
      timeout: 10,
    });

    await expect(timed.subject("hum_01").mood()).rejects.toThrow("aborted");
  });

  it("issues one request per call", async () => {
    transport.mockResolvedValueOnce(json(200, { level: 0.5, trend: "flat", resets_on: "any 500" }));

    await subject().trust();

    expect(transport).toHaveBeenCalledTimes(1);
  });
});
