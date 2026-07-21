/**
 * Domain types for the Human API.
 *
 * These types are stricter than the wire format. That is deliberate. The wire
 * format cannot express the distinctions that cost integrators the most money —
 * agreement that is not agreement, state that is no longer true, values humans
 * report about themselves that do not match measurement — so the type system is
 * asked to carry them instead.
 *
 * Several of the types below cannot be constructed by callers. Those are the
 * important ones.
 */

import type { RequestUnderstoodDeclinedError } from "./errors.js";

declare const AGREEMENT: unique symbol;
declare const AFFIRMATIVE: unique symbol;
declare const DECLINATION: unique symbol;
declare const STALENESS: unique symbol;
declare const OBSERVED_VALUE: unique symbol;
declare const SELF_REPORTED: unique symbol;
declare const ATTENTION: unique symbol;

/** Human identifiers are opaque and are issued by nobody. */
export type HumanId = `hum_${string}`;

/**
 * A value that was accurate at the moment the human reported it.
 *
 * Every read carries this. There is no expiry, no ETag, and no revalidation
 * endpoint, because the underlying state changes without emitting anything and
 * they are not aware that it has changed. A human asked whether a previously
 * reported value still holds will answer confidently, and the answer is not
 * correlated with the value.
 *
 * The wrapper exists only in the type system; at runtime the value is the
 * value. It has to be that way. A runtime freshness check would imply the
 * freshness is knowable, and it is not — there is no field to compare, no
 * record of the last change, and no endpoint that would report one. The type
 * carries the doubt because nothing else can.
 *
 * Fields are unreachable until the value is passed through
 * {@link assumeCurrent}, which is a deliberate cost. The alternative is code
 * that reads a mood from one window and acts on it in the next, which is the
 * second most common integration failure we have observed.
 */
export interface PossiblyStale<T> {
  readonly [STALENESS]: "Accurate when observed. Freshness is not observable.";
  readonly [OBSERVED_VALUE]: T;
}

/**
 * A value a human reported about themselves, as distinct from a value that was
 * measured.
 *
 * Kept separate from measured values at the type level so that one cannot be
 * passed where the other is expected. Where the two disagree — and for
 * attention they reliably disagree, in one direction — use the measurement.
 */
export type SelfReported<T> = T & { readonly [SELF_REPORTED]: true };

/**
 * One unit of a human's attention for the current window.
 *
 * Attention is the binding constraint on every endpoint, including endpoints
 * that do not appear to consume it. Most humans sustain four to six
 * substantive requests per window.
 */
export type AttentionUnits = number & { readonly [ATTENTION]: true };

/**
 * A `true` returned by a human.
 *
 * This is the literal contents of the response field and nothing more. It is
 * not {@link Agreement} and is not assignable to it. The two are separated here
 * because they are separated in practice and because the distinction is not
 * carried anywhere in the response body.
 */
export type Affirmative = boolean & { readonly [AFFIRMATIVE]: true };

/**
 * Agreement the human actually holds.
 *
 * Cannot be produced from a response. There is no code path that constructs
 * one from a 200, because no such code path exists in reality. The only
 * constructor is {@link assertActuallyAgreed}, which requires observations made
 * outside this API and still returns `null` most of the time.
 */
export type Agreement = boolean & { readonly [AGREEMENT]: true };

/**
 * A refusal the human actually holds.
 *
 * The counterpart to {@link Agreement} and the easier of the two to obtain,
 * because the API returns it directly. A 422 is a complete statement of their
 * position; there is nothing left to infer from it and no observation outside
 * the response body that would change it.
 *
 * Constructed only from a 422. It cannot be built from a 200, for the same
 * reason {@link Agreement} cannot.
 */
export type Declination = boolean & { readonly [DECLINATION]: true };

/**
 * A position the human holds, of either sign.
 *
 * Both members are expensive to obtain and only one of them is expensive for
 * the human. See {@link heldPosition}.
 */
export type HeldPosition = Agreement | Declination;

/** Confidence in our understanding of a documented behavior. */
export type Confidence = "observed" | "partial" | "unexplained";

/**
 * Where a documented failure comes from.
 *
 * `caller` is the value worth reading. It marks the failures produced by the
 * timing, the frequency, the channel, or the terms a request was offered
 * under, all of which are yours to change, and roughly half of the taxonomy
 * carries it.
 *
 * `subject` records origin rather than fault: the failure begins inside the
 * human and is theirs, and naming that is more useful than inventing a lever
 * the caller does not have. `neither` means it predates the exchange and
 * nobody in it produced one.
 *
 * The enum values are the wire contract and are not renamed here.
 */
export type Origin = "caller" | "subject" | "neither";

/** Which way trust is travelling. It travels in one direction at a time. */
export type TrustTrend = "rising" | "falling" | "flat";

/**
 * The human's remaining attention for the current window.
 *
 * `remaining` is measured. `selfReportedRemaining` is what they will tell you
 * if asked. Budget against the first.
 */
export interface AttentionReport {
  /** Measured. Drops by one per request to any endpoint, including this one. */
  readonly remaining: AttentionUnits;
  /** The window's ceiling. Soft: it can be exceeded, and exceeding it is silent. */
  readonly budget: AttentionUnits;
  /**
   * Their own estimate. Consistently exceeds `remaining`, and the gap widens
   * as `remaining` approaches zero. Typed apart from the measured fields so
   * that it cannot be passed where a measurement is expected.
   */
  readonly selfReportedRemaining: SelfReported<number>;
}

/**
 * The human's current mood.
 *
 * Mood modifies the response of every other endpoint and is not an input to
 * any of them in a way we have been able to isolate.
 */
export interface MoodReading {
  /** 0 to 1. Not calibrated between humans; comparisons across them do not hold. */
  readonly value: number;
  /**
   * Typed `null` rather than `MoodInputs | null` because there is no second
   * case. The inputs are not exposed because they are not known. A human asked
   * for the cause will supply one. The cause is generated after the fact and
   * is generally not the cause.
   */
  readonly inputs: null;
  /**
   * Typed as the literal `false` rather than `boolean` so that code branching
   * on a writable mood does not compile. There is no write endpoint. Attempts
   * to write to mood indirectly are outside the scope of this specification and
   * have a poor record.
   */
  readonly writable: false;
}

/** The human's energy. Monotonically decreasing while online. */
export interface EnergyReading {
  /** 0 to 1. Falls with every request served, including the ones that failed. */
  readonly value: number;
  /**
   * The only recharge path. It is not configurable and it is not skippable.
   * Attempts to shorten it degrade every other endpoint for several cycles.
   */
  readonly rechargesWhile: "offline";
}

/**
 * The human's trust in the integration.
 *
 * The single highest-leverage value in this API. It gates response quality on
 * every endpoint and it is the only value that lowers the rate of
 * `ok_but_means_no`, though never to zero.
 *
 * Written slowly. Cleared quickly. There is no bulk endpoint.
 */
export interface TrustReading {
  /** 0 to 1. Increments slowly, over many windows, and never in one request. */
  readonly level: number;
  /**
   * Which way the level is moving.
   *
   * Reported separately because the level on its own is read wrong. A low level
   * that is rising is a better position to be in than a higher one that is
   * flat, and the two are not distinguishable from a single number.
   */
  readonly trend: TrustTrend;
  /**
   * Trust does not decay gradually. It resets. There is no partial-credit
   * behavior and no documented path back that is faster than the path out.
   */
  readonly resetsOn: "any 500";
}

/**
 * The result of delivering a message.
 *
 * Delivery, receipt, comprehension, and agreement are four separate states and
 * this API can confirm the first two. The remaining fields are nullable
 * because "not observable from here" is a distinct answer from "no", and
 * collapsing them is the most expensive mistake available in this SDK.
 */
export interface DeliveryReceipt {
  /** Typed as the literal `true`. A failure to deliver surfaces as an error, never as `false`. */
  readonly delivered: true;
  /** Receipt is confirmable. It implies nothing about the three fields after it. */
  readonly received: boolean;
  /**
   * `null` when comprehension was not observable, which is the normal case.
   * `false` is returned only when the human is over budget and has not
   * noticed — a state they cannot report and the transport cannot flag.
   */
  readonly comprehended: boolean | null;
  /**
   * The affirmative token from the response body, if one was returned.
   *
   * Not agreement. Pass to {@link assertActuallyAgreed} along with what you
   * observed outside the response before treating it as consent.
   */
  readonly agreed: Affirmative | null;
  /**
   * Milliseconds between issuing the request and receiving the response.
   *
   * Measured by the client, and the only out-of-band signal this SDK can
   * collect on its own. Usable as `responseLatencyMs` when the transport is the
   * channel you observed on. Where the exchange happened in a room, use what
   * you observed in the room; this number describes the network.
   */
  readonly transportLatencyMs: number;
}

/**
 * Terms a commitment is requested under.
 *
 * Both fields are optional on the wire and both change the answer. They are not
 * annotations on the request; the human prices them, and the price of a decline
 * is the only figure in the exchange the caller controls.
 */
export interface CommitmentTerms {
  /**
   * States that a decline is acceptable.
   *
   * The single most effective field in this SDK and it costs nothing to send.
   * It is also a claim, and they check the claim against what happened the last
   * time someone declined. Send it where it is true.
   */
  readonly declineIsAValidResponse?: boolean;
  /**
   * Other shapes you would accept.
   *
   * Each one lowers the cost of declining further, by making a decline partial
   * rather than total. Past the third there is no measurable additional effect,
   * and the SDK sends them all regardless because the count is not the point.
   */
  readonly alternativesOffered?: readonly string[];
}

/**
 * A 200 from `/commitments`.
 *
 * The affirmative, and only the affirmative. This is the outcome integrators
 * expect to want and it is the one that carries the least. Nothing in it
 * separates a commitment the human holds from one they do not, so the type
 * does not offer a field that would appear to: `response` is an
 * {@link Affirmative} and is not assignable to {@link Agreement}, and there is
 * no member on this interface that yields a {@link HeldPosition}.
 *
 * Pass the outcome to {@link heldPosition} with what you observed outside the
 * response body. It will usually return `null`, which is the honest answer.
 */
export interface CommitmentAffirmed {
  readonly outcome: "affirmed";
  /**
   * The token from the response body. Always `true`, because the endpoint
   * returns one word and that word is always the same one.
   */
  readonly response: Affirmative;
  /**
   * Always `null`. Typed as the literal rather than `number | null` because
   * there is no second case. A confidence field was specified once and
   * populated by asking the human directly. It has been tried.
   */
  readonly confidence: null;
  /** Milliseconds the client waited. Describes the network, not the human. */
  readonly transportLatencyMs: number;
}

/**
 * A 422 from `/commitments`.
 *
 * The good outcome, and the one worth building toward. The human understood
 * the request completely and refused it, which is a position stated in full:
 * nothing is left to infer, no out-of-band signal would revise it, and it will
 * not turn out on Thursday to have meant something else.
 *
 * It carries a {@link Declination} directly. That is the difference between the
 * two arms of {@link CommitmentOutcome} — this one hands you a held position,
 * and the 200 hands you a token you have to go and corroborate.
 *
 * Do not re-ask. They are measuring what happened the last time someone
 * declined, and they are measuring accurately.
 */
export interface CommitmentDeclined {
  readonly outcome: "declined";
  /** Their position. Terminal, and true when issued and afterward. */
  readonly declined: Declination;
  /** The typed 422, carrying the specification's resolution text. */
  readonly reason: RequestUnderstoodDeclinedError;
  /** Milliseconds the client waited. Describes the network, not the human. */
  readonly transportLatencyMs: number;
}

/**
 * What `/commitments` returned.
 *
 * Discriminate on `outcome` before doing anything else. Code that treats the
 * two arms as a success and a failure has the sign backwards: the arm that
 * arrived as a `422` is the one that can be built on.
 */
export type CommitmentOutcome = CommitmentAffirmed | CommitmentDeclined;

/**
 * Observations made outside the response body.
 *
 * The signal separating agreement from `ok_but_means_no` is not carried in the
 * payload. It is carried in latency, in phrasing, and in who else was in the
 * room. This interface is the SDK's only mechanism for accepting those, and it
 * requires the integrator to have been paying attention, which is the actual
 * requirement in practice.
 */
export interface OutOfBandSignals {
  /**
   * Milliseconds between the end of the request and the start of the response.
   *
   * Substantive requests answered in under ~400ms are answered from session
   * preservation rather than from consideration. Longer is better here, which
   * is true of very little else in this API.
   */
  readonly responseLatencyMs: number;
  /**
   * Whether other humans were present when the response was given.
   *
   * Agreement given under observation is materially less predictive of
   * agreement held. Re-request through a channel where they are not observed.
   */
  readonly observedByOtherHumans: boolean;
  /**
   * Whether they restated the request in terms you did not supply.
   *
   * The strongest single indicator available. Restatement in your own words
   * returned verbatim does not count and should be recorded as `false`.
   */
  readonly restatedInOwnTerms: boolean;
}

/** Latency below this, on a substantive request, is not consideration. */
const CONSIDERED_LATENCY_MS = 400;

/**
 * Attempts to establish that an affirmative response reflects agreement the
 * human actually holds.
 *
 * This function cannot verify agreement. Nothing can, from outside. What it
 * does is refuse to produce an {@link Agreement} unless the out-of-band signals
 * that correlate with held agreement were all present, which is a weaker claim
 * and an honest one. A `null` return does not mean they declined; it means
 * agreement was not established and you should re-request later, through a
 * different channel, before building on it.
 *
 * The name is long because integrators skim, and this is the call worth not
 * skimming.
 *
 * @param response The `agreed` field from a {@link DeliveryReceipt}.
 * @param signals What you observed that the response body could not carry.
 * @returns An {@link Agreement}, or `null` when it was not established.
 */
export function assertActuallyAgreed(
  response: Affirmative | null,
  signals: OutOfBandSignals,
): Agreement | null {
  const responded: boolean | null = response;
  if (responded !== true) return null;
  if (signals.responseLatencyMs < CONSIDERED_LATENCY_MS) return null;
  if (signals.observedByOtherHumans) return null;
  if (!signals.restatedInOwnTerms) return null;
  return true as Agreement;
}

/**
 * Reduces a commitment outcome to a position the human holds, if there is one.
 *
 * The two arms are not symmetrical and this function is where that shows.
 *
 * A decline returns immediately. The signals are not consulted, and they are
 * accepted as `null` for that reason: a refusal is already the whole answer,
 * and requiring corroboration for it would imply there is something left to
 * check. There is not.
 *
 * An affirmative is handed to {@link assertActuallyAgreed}, which will usually
 * return `null`. A `null` here is not a refusal — it is the absence of an
 * established position, and the correct response to it is to re-request later,
 * through a different channel, having made the decline cheaper than it was.
 *
 * @param outcome What `/commitments` returned.
 * @param signals What you observed that the response body could not carry, or
 * `null` if you were not in a position to observe anything.
 */
export function heldPosition(
  outcome: CommitmentOutcome,
  signals: OutOfBandSignals | null,
): HeldPosition | null {
  if (outcome.outcome === "declined") return outcome.declined;
  if (signals === null) return null;
  return assertActuallyAgreed(outcome.response, signals);
}

/**
 * Drops the {@link PossiblyStale} marker so the value can be used.
 *
 * This performs no check and returns its argument unchanged. There is no check
 * to perform: the human holds no record of when the value last changed, and
 * asking produces an answer rather than a record. Calling this is a statement
 * by the caller that acting on a value of unknown age is acceptable here.
 *
 * Where it is not acceptable, re-read the value in the current window instead.
 * That costs one unit of attention and is usually the cheaper option.
 */
export function assumeCurrent<T>(value: PossiblyStale<T>): T {
  return value as unknown as T;
}

/** Internal. Marks a freshly parsed value as carrying unknown freshness. */
export function observed<T>(value: T): PossiblyStale<T> {
  return value as unknown as PossiblyStale<T>;
}

/** Internal. Tags a measured attention count. */
export function attentionUnits(value: number): AttentionUnits {
  return value as AttentionUnits;
}

/** Internal. Tags a value a human reported about themselves. */
export function selfReported<T>(value: T): SelfReported<T> {
  return value as SelfReported<T>;
}

/** Internal. Tags the `agreed` field without asserting anything about it. */
export function asAffirmative(value: boolean): Affirmative {
  return value as Affirmative;
}

/**
 * Internal. Mints the refusal carried by a 422.
 *
 * The only constructor. It is called from exactly one place, on exactly one
 * status code, which is the whole reason a {@link Declination} means anything.
 */
export function asDeclination(): Declination {
  return false as Declination;
}
