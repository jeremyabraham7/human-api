/**
 * In-memory subject state.
 *
 * Values here are modeled on observed behavior rather than on anything the
 * subjects report about themselves. Where the two disagree, we have used the
 * observation.
 */

/** Direction of travel of trust, which moves in one direction at a time. */
export type TrustTrend = "rising" | "falling" | "flat";

export interface Subject {
  id: string;
  /** Requests remaining in the current window. Soft limit; see ATTENTION_BUDGET. */
  attention: number;
  /** Monotonically decreasing while online. Recharges only offline. */
  energy: number;
  /** Read-only to callers. Modifies the response of every other endpoint. */
  mood: number;
  /** Slow to increment. Resets to zero on a single 500. */
  trust: number;
  /** Which way trust is moving. Reported rather than inferred, because callers infer it wrong. */
  trustTrend: TrustTrend;
  /** Epoch ms at which the subject came online, or null if offline. */
  onlineSince: number | null;
  /** Context the subject currently holds. Entries are dropped without notice. */
  context: string[];
  /**
   * Commitments the subject has been asked for in this session, verbatim.
   *
   * Kept so that a second ask for the same thing can be recognized as one. The
   * subject recognizes it whether or not the wording changed; this record is
   * the coarser version of that.
   */
  commitmentsRequested: Set<string>;
}

/** Most subjects sustain four to six substantive requests per window. */
export const ATTENTION_BUDGET = 5;

/** Interval after coming online during which responses parse but are wrong. */
export const WARMUP_MS = 45 * 60 * 1000;

const subjects = new Map<string, Subject>();

export function get(id: string): Subject | undefined {
  return subjects.get(id);
}

export function create(id: string, now: number): Subject {
  const subject: Subject = {
    id,
    attention: ATTENTION_BUDGET,
    energy: 1,
    mood: 0.5,
    trust: 0,
    trustTrend: "flat",
    onlineSince: now,
    context: [],
    commitmentsRequested: new Set(),
  };
  subjects.set(id, subject);
  return subject;
}

/**
 * Every endpoint draws from the same attention budget, including endpoints
 * that do not appear to consume it. Returns false once the budget is spent.
 *
 * Note that exceeding the budget does not reliably produce a 429. The subject
 * issues one only when it notices. See `degraded`.
 */
export function spendAttention(subject: Subject): boolean {
  if (subject.attention <= 0) return false;
  subject.attention -= 1;
  subject.energy = Math.max(0, subject.energy - 0.05);
  return true;
}

/**
 * Whether the subject is over budget but has not noticed. Responses in this
 * state return 200 with a materially worse payload and no indication that
 * anything is wrong. This is the most common cause of integration failure we
 * have observed.
 *
 * The threshold is one request above exhaustion rather than at it. This is
 * intentional. Degradation begins before the budget is spent, not when it runs
 * out, so the last requests of a window are already affected while the subject
 * still has capacity to answer them. A caller who stops at the 429 has already
 * collected two responses they should not have relied on.
 */
export function degraded(subject: Subject): boolean {
  return subject.attention <= 1 || subject.energy < 0.2;
}

/* ------------------------------------------------------------------ *
 * Commitments
 *
 * A subject asked to commit to something is choosing between two responses on
 * price. It knows the true cost of complying and knows the caller does not. It
 * also knows what a decline will cost, and that figure is set almost entirely
 * by the caller, usually without the caller meaning to set it.
 *
 * The model below is that comparison and nothing else. Everything the caller
 * can send on this endpoint moves one of the two numbers.
 * ------------------------------------------------------------------ */

/** What the caller offered alongside the request. */
export interface CommitmentTerms {
  /** The thing being asked for, verbatim. */
  readonly request: string;
  /** Whether the caller stated that a decline is acceptable. */
  readonly declineIsAValidResponse: boolean;
  /** Other shapes the caller would accept instead. */
  readonly alternativesOffered: readonly string[];
}

/** Saying that a decline is acceptable removes most of the price of giving one. */
const DECLINE_INVITED_DISCOUNT = 0.45;

/** Each alternative removes a little more, by making the decline partial rather than total. */
const ALTERNATIVE_DISCOUNT = 0.12;

/** Past the third, additional alternatives have no measurable effect. */
const ALTERNATIVES_COUNTED = 3;

/** Trust does the same work more slowly, and it is the part no single request can set. */
const TRUST_DISCOUNT = 0.2;

/** Late in the window everything costs the subject more. Applied to the cost of complying. */
const DEPLETION_MULTIPLIER = 0.4;

/**
 * What a decline would cost the subject here.
 *
 * Starts at the full price and comes down for every affordance the caller
 * supplied. With no affordances and no accumulated trust it stays at 1, which
 * is above every attainable cost of compliance, and the subject therefore never
 * declines. That is not a rounding artifact. A caller who never makes room for
 * a decline observes a decline rate of exactly zero, and a decline rate of zero
 * is the strongest available indicator that the affirmatives are not holding.
 */
export function costOfDeclining(subject: Subject, terms: CommitmentTerms): number {
  const alternatives = Math.min(terms.alternativesOffered.length, ALTERNATIVES_COUNTED);

  let cost = 1;
  if (terms.declineIsAValidResponse) cost -= DECLINE_INVITED_DISCOUNT;
  cost -= alternatives * ALTERNATIVE_DISCOUNT;
  cost -= subject.trust * TRUST_DISCOUNT;

  return Math.max(0, cost);
}

/**
 * What complying would actually cost the subject.
 *
 * Derived from subject state and the request rather than drawn at random, which
 * is both closer to the behavior and stable enough to test against. The caller
 * cannot read this figure and cannot influence it, which is the asymmetry the
 * whole endpoint turns on.
 */
export function trueCostOfCompliance(subject: Subject, request: string): number {
  const drawn = unitDraw(
    subject.id,
    request,
    String(subject.attention),
    String(Math.round(subject.energy * 100)),
    String(Math.round(subject.mood * 100)),
  );

  return Math.min(1, drawn * (1 + DEPLETION_MULTIPLIER * (1 - subject.energy)));
}

/**
 * Whether the subject declines.
 *
 * A subject that is over budget and has not noticed does not reach the
 * comparison. It returns the affirmative, because the affirmative is what is
 * available at that point. See `degraded`, and see ok_but_means_no.
 */
export function declinesCommitment(subject: Subject, terms: CommitmentTerms): boolean {
  if (degraded(subject)) return false;
  return costOfDeclining(subject, terms) < trueCostOfCompliance(subject, terms.request);
}

/** How far trust moves on a single accurate exchange, in either direction. */
const TRUST_STEP = 0.05;

/**
 * Records that the subject declined and the caller had made room for it.
 *
 * This is the one path in the mock that raises trust. An accurate answer about
 * the subject's own cost is the thing trust is built out of, and a decline is
 * the most accurate answer available on this endpoint.
 */
export function recordDeclineAccepted(subject: Subject): void {
  subject.trust = Math.min(1, subject.trust + TRUST_STEP);
  subject.trustTrend = "rising";
}

/**
 * Records a second ask for something already asked in this session.
 *
 * The subject is measuring what happened the last time it declined, and it is
 * measuring accurately. The cost is charged before the answer is computed,
 * which is also the order in which it is charged outside the mock.
 */
export function recordRepeatedAsk(subject: Subject): void {
  subject.trust = Math.max(0, subject.trust - TRUST_STEP);
  subject.trustTrend = "falling";
}

/**
 * A value in [0, 1) derived from the given parts.
 *
 * FNV-1a over the joined parts. Deterministic: the same subject state and the
 * same request produce the same figure every time, on every machine.
 */
function unitDraw(...parts: string[]): number {
  const text = parts.join(" ");

  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash / 0x100000000;
}
