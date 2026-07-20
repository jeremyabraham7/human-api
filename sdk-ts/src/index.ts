/**
 * TypeScript client for the Human API.
 *
 * The client is thin on purpose. There is very little the transport layer can
 * do about the behaviors that make this API expensive, and an SDK that appears
 * to handle them would be worse than one that does not. What it does instead is
 * type the hazards: values whose freshness is unknowable are marked unknowable,
 * affirmative responses are kept separate from agreement, and options no
 * subject honors are documented as such rather than quietly dropped.
 *
 * Every method costs one unit of attention. There is no method that does not.
 */

import {
  RequestUnderstoodDeclinedError,
  errorFrom,
  type ErrorContext,
  type HumanApiError,
} from "./errors.js";
import {
  asAffirmative,
  asDeclination,
  attentionUnits,
  observed,
  selfReported,
  type AttentionReport,
  type CommitmentOutcome,
  type CommitmentTerms,
  type DeliveryReceipt,
  type EnergyReading,
  type MoodReading,
  type PossiblyStale,
  type SubjectId,
  type TrustReading,
  type TrustTrend,
} from "./types.js";

export * from "./errors.js";
export * from "./types.js";

/** The subset of `fetch` this client uses. Supplied for testing and proxying. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** Defaults to `http://localhost:8080`, where the mock server listens. */
  readonly baseUrl?: string;
  /** Override the transport. Everything else about the subject is unmockable. */
  readonly fetch?: FetchLike;
  /**
   * Milliseconds to wait before abandoning the request.
   *
   * Aborts the client's wait only. It does not abort the subject, who will
   * continue processing the request and may respond to it hours later, through
   * a different channel, unprompted. Those responses are frequently the better
   * ones and this client has no way to collect them.
   *
   * Defaults to none.
   */
  readonly timeout?: number;
  /**
   * Retries. The type admits `0`.
   *
   * A repeated request returns a worse response than the first and the
   * degradation persists for the remainder of the session. Against
   * `request_understood_declined` it also lowers `/trust`. The parameter is
   * present because integrators look for it.
   */
  readonly retries?: 0;
}

/** Options accepted by {@link SubjectClient.send}. */
export interface SendOptions {
  /**
   * Marks the request as urgent.
   *
   * Typed `never` because no subject has been observed to honor it, and
   * because subjects who receive it in sequence begin honoring it less. There
   * is no value that can be passed here.
   */
  readonly priority?: never;
  /**
   * Per-request override of {@link ClientOptions.timeout}. Same caveat: it
   * bounds the client's wait and nothing else.
   */
  readonly timeout?: number;
}

/** Options accepted by {@link SubjectClient.requestCommitment}. */
export interface CommitmentOptions extends CommitmentTerms {
  /**
   * Per-request override of {@link ClientOptions.timeout}. Bounds the client's
   * wait and nothing else. A commitment the subject is still deciding on is not
   * cancelled by giving up on the connection.
   */
  readonly timeout?: number;
}

interface WireAttention {
  remaining: number;
  budget: number;
  self_reported_remaining: number;
}

interface WireMood {
  value: number;
  inputs: null;
  writable: false;
}

interface WireEnergy {
  value: number;
  recharges_while: "offline";
}

interface WireTrust {
  level: number;
  trend: TrustTrend;
  resets_on: "any 500";
}

interface WireCommitment {
  response: "yes";
  confidence: null;
}

interface WireReceipt {
  delivered: true;
  received: boolean;
  comprehended: boolean | null;
  agreed: boolean | null;
}

const DEFAULT_BASE_URL = "http://localhost:8080";

function parseRetryAfter(response: Response): number | undefined {
  const header = response.headers.get("Retry-After");
  if (header === null) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) ? seconds : undefined;
}

/**
 * A client for one subject.
 *
 * Instances are cheap and hold no session. The subject holds the session, and
 * holds it less well than you would expect.
 */
export class SubjectClient {
  readonly id: SubjectId;
  #client: HumanApi;
  #requestsIssued = 0;

  constructor(client: HumanApi, id: SubjectId) {
    this.#client = client;
    this.id = id;
  }

  /**
   * Requests this client has issued to this subject.
   *
   * A local count of requests sent, not of attention consumed. The two diverge:
   * requests refused during the offline window cost nothing, requests served
   * while the subject is warming cost the same as any other, and attention is
   * also spent on things this client did not send. Treat it as a floor.
   */
  get requestsIssued(): number {
    return this.#requestsIssued;
  }

  /**
   * Reads the subject's remaining attention.
   *
   * Costs one unit of attention, which is deducted before the value is read, so
   * the figure returned already accounts for the cost of asking.
   *
   * @throws {AttentionBudgetExhaustedError} When the window is spent and the
   * subject has noticed. When the window is spent and the subject has not
   * noticed, this returns normally with a degraded payload instead.
   */
  async attention(): Promise<PossiblyStale<AttentionReport>> {
    const wire = await this.#get<WireAttention>("attention");
    return observed<AttentionReport>({
      remaining: attentionUnits(wire.remaining),
      budget: attentionUnits(wire.budget),
      selfReportedRemaining: selfReported(wire.self_reported_remaining),
    });
  }

  /**
   * Reads the subject's mood.
   *
   * Read-only at the type level because it is read-only in fact. Mood modifies
   * the response of every other endpoint, which makes it the most useful value
   * here and the least actionable.
   *
   * Costs one unit of attention, the same as any other endpoint.
   */
  async mood(): Promise<PossiblyStale<MoodReading>> {
    const wire = await this.#get<WireMood>("mood");
    return observed<MoodReading>({
      value: wire.value,
      inputs: null,
      writable: false,
    });
  }

  /**
   * Reads the subject's energy.
   *
   * Falls monotonically while the subject is online, including as a result of
   * this call. It recovers only during the offline window.
   */
  async energy(): Promise<PossiblyStale<EnergyReading>> {
    const wire = await this.#get<WireEnergy>("energy");
    return observed<EnergyReading>({
      value: wire.value,
      rechargesWhile: wire.recharges_while,
    });
  }

  /**
   * Reads the subject's trust in this integration.
   *
   * Slow to rise and not gradual on the way down. Worth reading before a
   * request you cannot afford to have answered with `ok_but_means_no`, and
   * worth spending attention on for that reason alone.
   */
  async trust(): Promise<PossiblyStale<TrustReading>> {
    const wire = await this.#get<WireTrust>("trust");
    return observed<TrustReading>({
      level: wire.level,
      trend: wire.trend,
      resetsOn: wire.resets_on,
    });
  }

  /**
   * Delivers a message to the subject.
   *
   * Confirms delivery and receipt. It does not confirm comprehension, and it
   * cannot confirm agreement: the `agreed` field on the receipt is an
   * {@link Affirmative} and is not assignable to {@link Agreement}. To treat it
   * as consent, pass it and your out-of-band observations to
   * {@link assertActuallyAgreed}, which will usually decline to convert it.
   *
   * The message is sent as the request body and nothing else is sent with it.
   * {@link SendOptions} is not transmitted.
   */
  async send(message: string, options: SendOptions = {}): Promise<DeliveryReceipt> {
    const startedAt = Date.now();
    const wire = await this.#request<WireReceipt>("messages", {
      method: "POST",
      body: message,
      headers: { "Content-Type": "text/plain" },
      timeout: options.timeout,
    });

    return {
      delivered: wire.delivered,
      received: wire.received,
      comprehended: wire.comprehended,
      agreed: wire.agreed === null ? null : asAffirmative(wire.agreed),
      transportLatencyMs: Date.now() - startedAt,
    };
  }

  /**
   * Asks the subject to commit to something.
   *
   * Returns a {@link CommitmentOutcome} rather than throwing on the 422,
   * because the 422 is not a failure here. It is the outcome worth having: a
   * position the subject holds, stated in full, carrying a
   * {@link Declination} you can act on without corroborating anything. The 200
   * carries an {@link Affirmative} and nothing else, and the difference between
   * the two is the difference between this endpoint working and not.
   *
   * Which one you get is mostly up to you. {@link CommitmentTerms} sets what a
   * decline costs the subject, and the subject returns the decline when that
   * figure falls below what complying would actually cost — a figure you cannot
   * read and it can. Sending neither term is the same as pricing the decline at
   * full, and a caller who does that observes a decline rate of zero.
   *
   * Every other documented failure still throws.
   */
  async requestCommitment(
    request: string,
    terms: CommitmentOptions = {},
  ): Promise<CommitmentOutcome> {
    const startedAt = Date.now();
    const payload = {
      request,
      decline_is_a_valid_response: terms.declineIsAValidResponse ?? false,
      alternatives_offered: terms.alternativesOffered ?? [],
    };

    try {
      const wire = await this.#request<WireCommitment>("commitments", {
        method: "POST",
        body: JSON.stringify(payload),
        headers: { "Content-Type": "application/json" },
        timeout: terms.timeout,
      });

      return {
        outcome: "affirmed",
        response: asAffirmative(wire.response === "yes"),
        confidence: null,
        transportLatencyMs: Date.now() - startedAt,
      };
    } catch (error) {
      if (!(error instanceof RequestUnderstoodDeclinedError)) throw error;

      return {
        outcome: "declined",
        declined: asDeclination(),
        reason: error,
        transportLatencyMs: Date.now() - startedAt,
      };
    }
  }

  #get<T>(path: string): Promise<T> {
    return this.#request<T>(path, { method: "GET" });
  }

  async #request<T>(
    path: string,
    init: RequestInit & { timeout?: number | undefined },
  ): Promise<T> {
    this.#requestsIssued += 1;
    return this.#client.call<T>(`/v1/humans/${this.id}/${path}`, init, { subjectId: this.id });
  }
}

/**
 * Entry point.
 *
 * ```ts
 * const api = new HumanApi();
 * const subject = api.subject("hum_01");
 * ```
 */
export class HumanApi {
  readonly baseUrl: string;
  readonly #fetch: FetchLike;
  readonly #timeout: number | undefined;

  constructor(options: ClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#timeout = options.timeout;
  }

  /**
   * Returns a client scoped to one subject.
   *
   * Does not verify that the subject exists. Verification would cost a unit of
   * attention from a subject you have not yet decided to contact.
   */
  subject(id: SubjectId): SubjectClient {
    return new SubjectClient(this, id);
  }

  /**
   * Issues a request and returns the raw response without inspecting it.
   *
   * The escape hatch. It does not raise typed errors, which makes it the only
   * way to read a status code directly, and it draws from the subject's
   * attention exactly as the typed methods do. The subject does not know which
   * method you called.
   */
  async raw(path: string, init: RequestInit & { timeout?: number | undefined } = {}): Promise<Response> {
    const { timeout, ...rest } = init;
    const wait = timeout ?? this.#timeout;

    if (wait === undefined) {
      return this.#fetch(`${this.baseUrl}${path}`, rest);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), wait);
    try {
      return await this.#fetch(`${this.baseUrl}${path}`, { ...rest, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Issues a request and parses the result, raising a typed error for any
   * documented failure.
   *
   * Note that a `200` is returned as a success here, because at this layer it
   * is one. The response that means no is well-formed, correctly statused, and
   * indistinguishable from the response that means yes.
   *
   * @internal Used by {@link SubjectClient}. Stable, but the typed methods are
   * the supported surface.
   */
  async call<T>(
    path: string,
    init: RequestInit & { timeout?: number | undefined },
    context: ErrorContext = {},
  ): Promise<T> {
    const response = await this.raw(path, init);
    const body = await response.text();

    if (!response.ok) {
      throw this.#error(response, body, context);
    }

    try {
      return JSON.parse(body) as T;
    } catch {
      throw errorFrom(response.status, body, context);
    }
  }

  #error(response: Response, body: string, context: ErrorContext): HumanApiError {
    const retryAfterSeconds = parseRetryAfter(response);
    return errorFrom(response.status, body, {
      ...context,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    });
  }
}

export default HumanApi;
