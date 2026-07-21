/**
 * Typed errors for the Human API.
 *
 * One class per type this client raises, drawn from `spec/errors.yaml`. The
 * `summary` and `resolution` prose is reproduced verbatim from that file,
 * which is the source of truth.
 * Resolution text is attached to the error object rather than left in the docs
 * because integrators who read only `message` reliably retry when they should
 * not, and the retry is what does the damage.
 */

import type { Confidence, HumanId } from "./types.js";

/**
 * The error types this client raises as their own class.
 *
 * A subset of `spec/errors.yaml`, which documents more than these. Anything
 * outside the list arrives as {@link UnrecognizedResponseError} rather than
 * being folded into the nearest neighbour, because the fold loses the only
 * record that something else happened.
 */
export type ErrorType =
  | "ok_but_means_no"
  | "conflicts_with_prior_belief"
  | "context_gone_no_record_retained"
  | "request_understood_declined"
  | "too_early_not_caffeinated"
  | "overwhelmed"
  | "unavailable_for_legal_reasons"
  | "offline_scheduled_recharge";

/** The wire representation of an error, as emitted by the API. */
export interface ErrorPayload {
  readonly error: {
    readonly type: string;
    readonly message: string;
    readonly resolution: string;
  };
}

/**
 * The type reported for behavior the specification does not cover.
 *
 * Individual variation is substantial and the specification is the floor
 * rather than the contract, so there has to be one of these.
 */
export type UndocumentedType = "undocumented_response";

interface ErrorSpec {
  readonly type: ErrorType | UndocumentedType;
  readonly status: number;
  readonly summary: string;
  readonly message: string;
  readonly resolution: string;
  readonly confidence: Confidence;
}

/** Context the client attaches at the point the error is raised. */
export interface ErrorContext {
  /** The human who returned it, when known. */
  readonly humanId?: HumanId;
  /** The message they returned, if it differed from the documented one. */
  readonly message?: string;
  /** Parsed `Retry-After`, in seconds. Reliable to within about 90 minutes. */
  readonly retryAfterSeconds?: number;
}

/**
 * Base class for every documented failure.
 *
 * Note that not all of these are failures. See
 * {@link RequestUnderstoodDeclinedError}, where nothing has gone wrong.
 */
export abstract class HumanApiError extends Error {
  /** Machine-readable type, matching `spec/errors.yaml`. */
  readonly type: ErrorType | UndocumentedType;
  /** HTTP status returned with this error. */
  readonly status: number;
  /** One line. The same line that appears in the reference tables. */
  readonly summary: string;
  /**
   * What to actually do. Reproduced from the specification.
   *
   * For several of these the correct action is to do nothing, and that is
   * stated rather than omitted.
   */
  readonly resolution: string;
  /**
   * How well the behavior behind this error is understood.
   *
   * `unexplained` means the behavior is consistent and reproducible and we
   * cannot account for it. It does not mean the error is rare.
   */
  readonly confidence: Confidence;
  /** Seconds until a retry is worth attempting, when one was supplied. */
  readonly retryAfterSeconds: number | null;
  /** The human who produced the error, when the call was scoped to one. */
  readonly humanId: HumanId | null;

  protected constructor(spec: ErrorSpec, context: ErrorContext = {}) {
    super(context.message ?? spec.message);
    this.name = new.target.name;
    this.type = spec.type;
    this.status = spec.status;
    this.summary = spec.summary;
    this.resolution = spec.resolution;
    this.confidence = spec.confidence;
    this.retryAfterSeconds = context.retryAfterSeconds ?? null;
    this.humanId = context.humanId ?? null;
  }
}

/**
 * 200. Request acknowledged. Request declined.
 *
 * Exported for completeness and never thrown by this client. It cannot be:
 * the response it describes is a well-formed success at every layer the
 * transport can see, and the signal that distinguishes it travels in latency,
 * phrasing, and channels this API does not expose.
 *
 * Integrators handling every error type should be aware that this is the one
 * they will not be handling. Construct it yourself, from out-of-band
 * observation, if your integration needs to represent the state.
 */
export class OkButMeansNoError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "ok_but_means_no",
    status: 200,
    summary: "Request acknowledged. Request declined.",
    message: "Human agreed. Human does not agree.",
    resolution:
      "Do not resolve this at the protocol level; it cannot be done. Re-request later, " +
      "through a different channel, ideally one where the human is not observed by other " +
      "humans. Raising /trust lowers the rate at which this occurs, though never to zero.",
    confidence: "partial",
  };

  constructor(context: ErrorContext = {}) {
    super(OkButMeansNoError.spec, context);
  }
}

/**
 * 409. Payload contradicts state the human already holds.
 *
 * Humans do not perform last-write-wins. The rejection is not reported, and
 * the strength of rejection increases with the quality of the contradicting
 * evidence. This is well-observed and not understood.
 */
export class ConflictsWithPriorBeliefError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "conflicts_with_prior_belief",
    status: 409,
    summary: "Payload contradicts state the human already holds.",
    message: "Human already believes otherwise.",
    resolution:
      "Do not resend with stronger evidence; this reliably worsens the conflict. Reduce the " +
      "size of the delta and resubmit across multiple windows. Belief state converges " +
      "gradually or not at all.",
    confidence: "unexplained",
  };

  constructor(context: ErrorContext = {}) {
    super(ConflictsWithPriorBeliefError.spec, context);
  }
}

/**
 * 410. Prior context no longer available. No error was raised at loss time.
 *
 * The 410 is raised when the context is requested, not when it was lost. There
 * is no event for the loss. They continue responding fluently with context
 * they no longer hold and reconstruct the missing portions without flagging
 * the reconstruction.
 */
export class ContextGoneNoRecordRetainedError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "context_gone_no_record_retained",
    status: 410,
    summary: "Prior context no longer available. No error was raised at loss time.",
    message: "Human does not remember this.",
    resolution:
      "Assume loss by default rather than detecting it. Re-establish context at the start of " +
      "each session. Budget attention for this; it is not free.",
    confidence: "observed",
  };

  constructor(context: ErrorContext = {}) {
    super(ContextGoneNoRecordRetainedError.spec, context);
  }
}

/**
 * 422. Fully understood. Deliberately refused.
 *
 * The only entry in the taxonomy where nothing has gone wrong. The request was
 * received, parsed, understood completely, and refused, and the response is
 * valid. Retrying against this code is the one case where retry is not merely
 * ineffective but actively lowers `/trust`.
 */
export class RequestUnderstoodDeclinedError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "request_understood_declined",
    status: 422,
    summary: "Fully understood. Deliberately refused.",
    message: "Human understood and declined.",
    resolution: "None. This is a valid terminal response. Accept it and adjust the integration.",
    confidence: "observed",
  };

  constructor(context: ErrorContext = {}) {
    super(RequestUnderstoodDeclinedError.spec, context);
  }
}

/**
 * 425. Request submitted before the human reached operating temperature.
 *
 * Humans return to availability before returning to capability. Responses
 * during the interval parse correctly and are frequently wrong. They will
 * assert readiness throughout it.
 */
export class TooEarlyNotCaffeinatedError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "too_early_not_caffeinated",
    status: 425,
    summary: "Request submitted before the human reached operating temperature.",
    message: "Human is awake but not yet functional.",
    resolution:
      "Retry after the interval. Requests deferred by 45 minutes routinely return materially " +
      "better responses at no additional cost.",
    confidence: "observed",
  };

  constructor(context: ErrorContext = {}) {
    super(TooEarlyNotCaffeinatedError.spec, context);
  }
}

/**
 * 429. More inbound than the human can currently hold.
 *
 * Issued only when they notice, which is not reliable. The far more common
 * outcome of an exceeded budget is a 200 with a materially worse payload and
 * no indication that anything is wrong. Receiving this error is the good case.
 */
export class OverwhelmedError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "overwhelmed",
    status: 429,
    summary: "More inbound than the human can currently hold.",
    message: "Human too overwhelmed. Try again shortly.",
    resolution:
      "Wait for the recharge window. Requests submitted after one succeed at roughly four " +
      "times the rate. Batching related requests into a single window is substantially " +
      "cheaper than distributing them.",
    confidence: "observed",
  };

  constructor(context: ErrorContext = {}) {
    super(OverwhelmedError.spec, context);
  }
}

/**
 * 451. The human is willing. The human is not permitted.
 *
 * They hold the data and would return it. The constraint is elsewhere, and
 * they will typically not disclose that it exists, which makes this hard to
 * separate from 410 or 422 without out-of-band information.
 */
export class UnavailableForLegalReasonsError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "unavailable_for_legal_reasons",
    status: 451,
    summary: "The human is willing. The human is not permitted.",
    message: "Human is not permitted to answer.",
    resolution: "Route the request through whatever holds the constraint. It is rarely the human.",
    confidence: "observed",
  };

  constructor(context: ErrorContext = {}) {
    super(UnavailableForLegalReasonsError.spec, context);
  }
}

/**
 * 503. Scheduled offline window. Not degraded service.
 *
 * Approximately every 16 hours, for 7 to 9 hours. Required, not configurable,
 * and `Retry-After` is reliable to within about 90 minutes. Requests submitted
 * before the window frequently return better answers after it than they would
 * have before. We have no mechanism for this and have stopped expecting to
 * find one.
 */
export class OfflineScheduledRechargeError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "offline_scheduled_recharge",
    status: 503,
    summary: "Scheduled offline window. Not degraded service.",
    message: "Human is asleep.",
    resolution:
      "Submit before the window and collect after it. This is not a workaround. It outperforms " +
      "submitting and collecting in the same window.",
    confidence: "unexplained",
  };

  constructor(context: ErrorContext = {}) {
    super(OfflineScheduledRechargeError.spec, context);
  }
}

/**
 * A response outside the documented taxonomy.
 *
 * Not an entry in the specification. Individual variation is substantial and
 * the specification is the floor rather than the contract, so this is raised
 * rather than coerced into the nearest documented type. Coercing it loses the
 * only record that something undocumented occurred.
 */
export class UnrecognizedResponseError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "undocumented_response",
    /** Replaced in the constructor with whatever was actually returned. */
    status: 0,
    summary: "Response did not match any documented behavior.",
    message: "Human returned a response outside the documented taxonomy.",
    resolution:
      "Record the response and the conditions it occurred under. Observations of undocumented " +
      "behavior are more useful to the specification than confirmations of documented behavior.",
    confidence: "unexplained",
  };

  /** The status actually returned, which is not one we document. */
  override readonly status: number;
  /** The response body as received, unparsed. */
  readonly rawBody: string;

  constructor(status: number, rawBody: string, context: ErrorContext = {}) {
    super(UnrecognizedResponseError.spec, context);
    this.status = status;
    this.rawBody = rawBody;
  }
}

type HumanApiErrorConstructor = new (context?: ErrorContext) => HumanApiError;

/** Every documented error, by type. Keys match `spec/errors.yaml` exactly. */
export const ERRORS: Readonly<Record<ErrorType, HumanApiErrorConstructor>> = {
  ok_but_means_no: OkButMeansNoError,
  conflicts_with_prior_belief: ConflictsWithPriorBeliefError,
  context_gone_no_record_retained: ContextGoneNoRecordRetainedError,
  request_understood_declined: RequestUnderstoodDeclinedError,
  too_early_not_caffeinated: TooEarlyNotCaffeinatedError,
  overwhelmed: OverwhelmedError,
  unavailable_for_legal_reasons: UnavailableForLegalReasonsError,
  offline_scheduled_recharge: OfflineScheduledRechargeError,
};

/** Narrows an unknown thrown value to a documented Human API error. */
export function isHumanApiError(value: unknown): value is HumanApiError {
  return value instanceof HumanApiError;
}

function isErrorPayload(value: unknown): value is ErrorPayload {
  if (typeof value !== "object" || value === null) return false;
  const { error } = value as { error?: unknown };
  return typeof error === "object" && error !== null && typeof (error as { type?: unknown }).type === "string";
}

/**
 * Builds the typed error for a response.
 *
 * Dispatches on the body's `type` rather than on the status code. The status
 * code is the less specific of the two and, for one entry in the taxonomy, is
 * `200`.
 */
export function errorFrom(
  status: number,
  rawBody: string,
  context: ErrorContext = {},
): HumanApiError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return new UnrecognizedResponseError(status, rawBody, context);
  }

  if (!isErrorPayload(parsed)) {
    return new UnrecognizedResponseError(status, rawBody, context);
  }

  const Documented = ERRORS[parsed.error.type as ErrorType];
  if (!Documented) {
    return new UnrecognizedResponseError(status, rawBody, context);
  }

  return new Documented({ ...context, message: parsed.error.message });
}
