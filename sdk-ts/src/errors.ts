/**
 * Typed errors for the Human API.
 *
 * One class per entry in `spec/errors.yaml`. There are thirty-five, and every
 * one of them is catchable: nothing documented arrives here as an unrecognized
 * response, because a documented behavior handled as an unknown is a behavior
 * the integrator has to rediscover.
 *
 * The `summary`, `message`, and `resolution` prose on each class is reproduced
 * verbatim from that file, which is the source of truth. A test in this package
 * compares the two and fails on any drift, because prose that has quietly
 * diverged from the specification is worse than prose that was never copied.
 *
 * Resolution text is attached to the error object rather than left in the docs
 * because integrators who read only `message` reliably retry when they should
 * not, and the retry is what does the damage.
 */

import type { Confidence, HumanId, Origin } from "./types.js";

/**
 * Every documented error type. One for one with `spec/errors.yaml`.
 *
 * Exhaustive against the current specification and still a floor rather than a
 * contract: individual variation is substantial, and behavior outside this list
 * arrives as {@link UnrecognizedResponseError} rather than being folded into the
 * nearest neighbour, because the fold loses the only record that something else
 * happened.
 */
export type ErrorType =
  | "still_listening"
  | "ok_but_means_no"
  | "will_circle_back"
  | "nothing_to_add"
  | "partial_answer"
  | "answer_unchanged"
  | "did_not_understand"
  | "rapport_not_established"
  | "requires_compensation"
  | "not_yours_to_ask"
  | "no_such_human"
  | "wrong_channel_for_this"
  | "no_acceptable_answer"
  | "conflicts_with_prior_belief"
  | "context_gone_no_record_retained"
  | "scope_required"
  | "too_much_at_once"
  | "requires_hands"
  | "not_to_be_parsed_literally"
  | "wrong_human"
  | "request_understood_declined"
  | "human_locked"
  | "blocked_on_someone_else"
  | "too_early_not_caffeinated"
  | "context_required_first"
  | "overwhelmed"
  | "preamble_too_long"
  | "unavailable_for_legal_reasons"
  | "unrelated_to_you"
  | "does_not_know_how"
  | "relayed_through_intermediary"
  | "offline_scheduled_recharge"
  | "no_capacity_to_hold_more"
  | "loop_detected"
  | "reason_required";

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
  /** `null` only for the undocumented case, where nothing has been established. */
  readonly originatesWith: Origin | null;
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
  /**
   * Where the failure comes from, and the most actionable field on this class.
   *
   * A caller catching an error usually wants to know whether they produced it,
   * and the status code does not carry that. Roughly half of these are
   * `caller`: the timing, the frequency, the channel, the terms the request was
   * offered under. Those are the ones worth branching on, because they are the
   * ones a change on your side reaches.
   *
   * `null` only on {@link UnrecognizedResponseError}, where the behavior is not
   * in the specification and nothing about its origin has been established.
   *
   * Separate from {@link confidence}, which says how well the behavior is
   * understood rather than where it starts. See {@link Origin}.
   */
  readonly originatesWith: Origin | null;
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
    this.originatesWith = spec.originatesWith;
    this.retryAfterSeconds = context.retryAfterSeconds ?? null;
    this.humanId = context.humanId ?? null;
  }
}

/**
 * Narrows to the errors a change on the caller's side can reach.
 *
 * The useful question to ask in a catch block, and the one the status code
 * cannot answer. A `true` here means the timing, the phrasing, the channel, or
 * the terms produced this, and that all four are yours. A `false` means the
 * failure predates your request or begins inside the human, and that the
 * remaining work is in how you read it rather than in what you send next.
 *
 * The `resolution` on the error still applies either way. This narrows what
 * happens before the next request, not what to do with this one.
 */
export function originatesWithCaller(error: HumanApiError): boolean {
  return error.originatesWith === "caller";
}

/**
 * 100. Response in progress. The pause is part of it.
 *
 * The turn has not ended. Some answers are not composed before they are
 * spoken, and the silence is where the assembly happens; the interval is
 * commonly two to four seconds and longer for a question they have not been
 * asked before.
 *
 * The one entry in the taxonomy where the correct integration is to send
 * nothing. What callers put into the gap replaces the response that was
 * being built with a faster one.
 */
export class StillListeningError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "still_listening",
    status: 100,
    summary: "Response in progress. The pause is part of it.",
    message: "Human is listening. Continue.",
    resolution:
      "Do nothing. This is the one code in the taxonomy where the correct integration is to send " +
      "nothing and wait. The remainder arrives on its own, and it is usually the part you asked " +
      "for.",
    confidence: "observed",
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(StillListeningError.spec, context);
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
      "Do not resolve this at the protocol level; it cannot be done. Re-request later, through a " +
      "different channel, ideally one where the human is not observed by other humans. Raising " +
      "/trust lowers the rate at which this occurs, though never to zero.",
    confidence: "partial",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(OkButMeansNoError.spec, context);
  }
}

/**
 * 202. Accepted for later processing. Later is not scheduled.
 *
 * The request was received, understood, and queued, and nothing further
 * happens. No error is emitted at any point, because from their side nothing
 * has gone wrong: the item is held, it is genuinely intended, and it has no
 * completion date attached to it.
 *
 * The quietest failure here. A 422 tells you where you stand within seconds;
 * this tells you nothing for as long as you are willing to wait, and callers
 * routinely wait quarters.
 */
export class WillCircleBackError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "will_circle_back",
    status: 202,
    summary: "Accepted for later processing. Later is not scheduled.",
    message: "Human will circle back.",
    resolution:
      "Treat 202 as unresolved rather than as pending. Attach your own date to it before the " +
      "session ends, out loud, and confirm the date is acceptable. An item with an agreed date " +
      "resolves at many times the rate of an item without one, and the difference does not " +
      "appear to be about importance.",
    confidence: "unexplained",
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(WillCircleBackError.spec, context);
  }
}

/**
 * 204. Received. Understood. No further content.
 *
 * The message landed and was understood and produced no response, because
 * there was nothing on the other side to send. No objection is being held
 * back and no agreement is being implied.
 *
 * Misread in both directions, and which direction depends on the caller: one
 * expecting resistance reads it as resistance withheld, one expecting a yes
 * reads it as a yes. The response supports neither.
 */
export class NothingToAddError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "nothing_to_add",
    status: 204,
    summary: "Received. Understood. No further content.",
    message: "Human heard you. Nothing to add.",
    resolution:
      "Take the empty response as empty. Where you need a position, ask for one directly, and " +
      "accept that the answer may be that they do not have one. Do not assemble the missing " +
      "content out of what you arrived braced for.",
    confidence: "observed",
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(NothingToAddError.spec, context);
  }
}

/**
 * 206. Several things asked. One of them answered.
 *
 * Real and correct for the part it covers. The remaining parts were not
 * refused, not deferred, and not decided against — they fell off between
 * reading and replying, usually because answering the first item ended the
 * turn.
 *
 * Re-asking the missing parts frequently returns them with no sign that they
 * were ever skipped, which is the clearest evidence available that nothing
 * was decided about them.
 */
export class PartialAnswerError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "partial_answer",
    status: 206,
    summary: "Several things asked. One of them answered.",
    message: "Human answered part of this.",
    resolution:
      "Re-send the unanswered parts as their own request, without reference to the fact that " +
      "they were skipped. Do not treat the omission as a decline; there is nothing in it to " +
      "read.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(PartialAnswerError.spec, context);
  }
}

/**
 * 304. Already asked. Already answered. Answer has not moved.
 *
 * The question was put to this human before and returned a value, and the
 * value is still the value. Re-requesting does not refresh it and is not
 * free: the second ask is read as evidence that the first answer was not
 * accepted, and it draws on `/trust`.
 *
 * Callers issue this against their own forgetting rather than against any
 * change in the human. The human, notably, does remember.
 */
export class AnswerUnchangedError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "answer_unchanged",
    status: 304,
    summary: "Already asked. Already answered. Answer has not moved.",
    message: "Human already answered this.",
    resolution:
      "Cache answers on your side with the date and the exact wording of what was asked. Where " +
      "you genuinely need to know whether a position has moved, say that you are checking rather " +
      "than asking again; the two are read very differently and only one of them costs you.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(AnswerUnchangedError.spec, context);
  }
}

/**
 * 400. Question received. Question did not parse.
 *
 * Plain ambiguity. Distinct from 422, where the question was understood and
 * refused, and from 428, where it was clear but arrived without the
 * background needed to answer it.
 *
 * Rarely returned. Saying that a question did not make sense carries a cost
 * most humans decline to pay, and the cheaper option is to answer the
 * nearest question that did parse. What comes back is a confident,
 * well-formed answer to something you did not ask, with nothing in it
 * marking the substitution.
 */
export class DidNotUnderstandError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "did_not_understand",
    status: 400,
    summary: "Question received. Question did not parse.",
    message: "Human did not understand the question.",
    resolution:
      "Ask what they took the question to mean before you act on the answer. Where a response " +
      "reads slightly off-axis rather than wrong, this is the most likely cause. Re-ask in " +
      "shorter words rather than in more of them.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(DidNotUnderstandError.spec, context);
  }
}

/**
 * 401. Request valid. Relationship not yet sufficient to carry it.
 *
 * The request is well-formed and the human is capable of answering it. What
 * is missing is history, and the quantity required is not published anywhere
 * the caller can read it.
 *
 * A sequencing error rather than a refusal. The same request, from the same
 * caller, in the same words, succeeds later. Callers who read it as a 422
 * abandon requests that were only early.
 */
export class RapportNotEstablishedError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "rapport_not_established",
    status: 401,
    summary: "Request valid. Relationship not yet sufficient to carry it.",
    message: "Human does not know you well enough.",
    resolution:
      "Do not restate the request more persuasively; the request was never the problem. Serve " +
      "smaller requests first, complete what you take on, and let the history accumulate. Then " +
      "send this one again unchanged.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(RapportNotEstablishedError.spec, context);
  }
}

/**
 * 402. The request is work. Work carries a price.
 *
 * What is being requested has a cost in time, attention, or expertise, and
 * the human is signalling that the cost is real. Compensation is frequently
 * reciprocity or credit rather than money.
 *
 * The complication is that they will very often do the work anyway, without
 * raising this at all, and callers read that as the work being free. It is
 * unbilled. The balance accrues, it is tracked accurately, and it is settled
 * at a time the caller does not choose.
 */
export class RequiresCompensationError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "requires_compensation",
    status: 402,
    summary: "The request is work. Work carries a price.",
    message: "Human requires compensation for this.",
    resolution:
      "Establish the terms before the work rather than after it. Where you cannot pay in kind, " +
      "name the cost out loud and say what you are trading for it. An unacknowledged debt is " +
      "more expensive than an acknowledged one by a wide margin.",
    confidence: "partial",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(RequiresCompensationError.spec, context);
  }
}

/**
 * 403. Authenticated. Not authorized.
 *
 * Distinct from 401 in that the relationship is not the issue. The human
 * knows you, may know you well, and this is still outside what you have
 * standing to request. Long history does not widen the boundary and
 * sometimes narrows it.
 *
 * Rarely stated. It is more often signalled by a change of topic, a shorter
 * answer, or a pause, all of which parse cleanly as compliance.
 */
export class NotYoursToAskError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "not_yours_to_ask",
    status: 403,
    summary: "Authenticated. Not authorized.",
    message: "Not yours to ask.",
    resolution:
      "Accept it as terminal and do not attempt a rephrasing that routes around it. If the " +
      "information is genuinely required, it is required from someone who holds it as theirs to " +
      "give.",
    confidence: "observed",
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(NotYoursToAskError.spec, context);
  }
}

/**
 * 404. No human at this address. You have been querying a model of one.
 *
 * The person you have been addressing does not exist. At some point you
 * built a model of them from a real sample, and the integration has been
 * running against the model since. The model answers quickly, agrees with
 * your framing, and has never once surprised you.
 *
 * The most expensive entry in the taxonomy and the hardest to detect,
 * because it produces no failures. Every request succeeds, coherently and
 * consistently with prior responses, and is addressed to nobody.
 */
export class NoSuchHumanError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "no_such_human",
    status: 404,
    summary: "No human at this address. You have been querying a model of one.",
    message: "Human not found.",
    resolution:
      "Re-read the human directly. Ask what they are working on, what changed, what they would " +
      "answer differently now than a year ago, and record the answers as new rather than as " +
      "confirmation. Where their answer conflicts with your model, the model is the stale copy. " +
      "This is not a one-time repair; the drift resumes the day you stop.",
    confidence: "partial",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(NoSuchHumanError.spec, context);
  }
}

/**
 * 405. Right request. Wrong medium.
 *
 * The request is legitimate and the human would answer it. The transport
 * cannot carry it. Some requests cannot be made in writing, because writing
 * strips the timing and tone that made them askable; some cannot be made in
 * a room containing other people, because an audience raises the cost of a
 * decline past the cost of a yes and you get a 200 instead.
 *
 * Channel is part of the request, and it is the part most often chosen for
 * the caller's convenience rather than the human's.
 */
export class WrongChannelForThisError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "wrong_channel_for_this",
    status: 405,
    summary: "Right request. Wrong medium.",
    message: "Wrong channel for this request.",
    resolution:
      "Move the request rather than rewording it. Written to spoken for anything that involves a " +
      "judgment; group to individual for anything a decline would be visible in; scheduled to " +
      "unscheduled for anything the human needs room to think about first.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(WrongChannelForThisError.spec, context);
  }
}

/**
 * 406. The true answer is outside the range you have said you will take.
 *
 * The human has an answer. It is not in the set you have left room for, so
 * the response you receive is constructed rather than reported.
 *
 * Never built deliberately and always built by the caller, out of small
 * things: the estimate that got negotiated down, the risk that was met with
 * a reason it was overstated. Each narrows the range, none are announced,
 * and the human tracks the boundary accurately. A caller who has not heard
 * anything unwelcome from a human they work with closely is not receiving
 * good news either.
 */
export class NoAcceptableAnswerError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "no_acceptable_answer",
    status: 406,
    summary: "The true answer is outside the range you have said you will take.",
    message: "No answer you would accept exists.",
    resolution:
      "Widen what you will accept, say so out loud, and then wait. The first true answer does " +
      "not arrive in the session where you opened the door; it arrives once the wider range has " +
      "been tested on something small. Where you cannot widen it, stop asking. A question with " +
      "one permitted answer is not a question, and the response carries no information.",
    confidence: "partial",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(NoAcceptableAnswerError.spec, context);
  }
}

/**
 * 409. Payload contradicts state the human already holds.
 *
 * Humans do not perform last-write-wins. Incoming data that contradicts held
 * state is frequently rejected in favor of the prior value, and the
 * rejection is not reported.
 *
 * The strength of rejection increases with the quality of the contradicting
 * evidence. This is well-observed and not understood.
 */
export class ConflictsWithPriorBeliefError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "conflicts_with_prior_belief",
    status: 409,
    summary: "Payload contradicts state the human already holds.",
    message: "Human already believes otherwise.",
    resolution:
      "Do not resend with stronger evidence; this reliably worsens the conflict. Reduce the size " +
      "of the delta and resubmit across multiple windows. Belief state converges gradually or " +
      "not at all.",
    confidence: "unexplained",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(ConflictsWithPriorBeliefError.spec, context);
  }
}

/**
 * 410. Prior context no longer available. No error was raised at loss time.
 *
 * The 410 is raised when the context is requested, not when it was lost.
 * There is no event for the loss.
 *
 * They continue responding fluently with context they no longer hold and
 * reconstruct the missing portions without flagging the reconstruction. They
 * are not aware this has occurred and cannot report it accurately when
 * asked.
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
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(ContextGoneNoRecordRetainedError.spec, context);
  }
}

/**
 * 411. Answerable once the size is known. Not before.
 *
 * Not declining and not stalling. They cannot evaluate the request because
 * its cost is unspecified: "can you help with this" has no answer available
 * to it, and the same question with two hours attached has two.
 *
 * Callers withhold scope for a consistent reason, which is that an unsized
 * request is harder to refuse. That is the same mechanism as
 * {@link OkButMeansNoError}, arriving one step earlier in the exchange.
 */
export class ScopeRequiredError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "scope_required",
    status: 411,
    summary: "Answerable once the size is known. Not before.",
    message: "Human needs to know how long this takes.",
    resolution:
      "State the size before you are asked: hours, deadline, and what finished looks like. Where " +
      "you genuinely do not know, give the range and say that it is a range. An estimate that " +
      "turns out wrong costs less than no estimate at all.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(ScopeRequiredError.spec, context);
  }
}

/**
 * 413. The request was fine. There was too much of it.
 *
 * Nothing was wrong with any individual item. The payload exceeded what can
 * be held in one window, and the boundary sits well below where most callers
 * place it: three to five items for anything requiring a decision, fewer if
 * the items interact.
 *
 * Humans do not report the boundary. They retain the first item and the last
 * and return a response shaped as though all of it landed. The dropped
 * middle raises no error and is not recoverable by asking whether anything
 * was missed.
 */
export class TooMuchAtOnceError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "too_much_at_once",
    status: 413,
    summary: "The request was fine. There was too much of it.",
    message: "Too much at once.",
    resolution:
      "Split and sequence. Send the smallest coherent unit, confirm it landed, then send the " +
      "next. Total delivery time increases and total delivered content increases by considerably " +
      "more.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(TooMuchAtOnceError.spec, context);
  }
}

export class RequiresHandsError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "requires_hands",
    status: 415,
    summary: "Everything up to here was text. This part is not.",
    message: "This one has to be done, not described.",
    resolution:
      "Hand over the whole of it. A request that ends outside the conversation needs everything " +
      "you were holding attached to it: the deadline, the constraints, what you would have " +
      "checked yourself, and what the result is for. Partial handoff is the common failure and " +
      "it is expensive on both sides, because the missing piece surfaces after the human has " +
      "already started.",
    confidence: "observed",
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(RequiresHandsError.spec, context);
  }
}

/**
 * 418. The response inverts its own content.
 *
 * The literal content of the response is the opposite of its meaning. The
 * inversion is marked reliably in delivery — timing, stress, and the gap
 * between the statement and everything else known to be true — and none of
 * those markers survive transport into text.
 *
 * Parsing this literally does not merely lose information. It returns a
 * confident, well-formed value with its sign reversed. "Fine" is the most
 * commonly mishandled token in this API.
 */
export class NotToBeParsedLiterallyError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "not_to_be_parsed_literally",
    status: 418,
    summary: "The response inverts its own content.",
    message: "Human is being sarcastic.",
    resolution:
      "Where the literal reading conflicts with what you otherwise know to be true, distrust the " +
      "literal reading. Do not respond to the surface content; it was not what was sent. Asking " +
      "directly and without edge is safe here and usually returns the plain value.",
    confidence: "partial",
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(NotToBeParsedLiterallyError.spec, context);
  }
}

/**
 * 421. A human. Not the one who holds this.
 *
 * The address resolves and someone answers. They are not the party who holds
 * what you asked for. Distinct from 404, where the human being addressed
 * does not exist at all; here they exist, they are reachable, and they are
 * simply not the endpoint for this request.
 *
 * They will often answer anyway, because declining costs more than
 * assembling something plausible out of adjacent knowledge, and no field in
 * the response marks which parts were reconstructed.
 */
export class WrongHumanError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "wrong_human",
    status: 421,
    summary: "A human. Not the one who holds this.",
    message: "Wrong human for this.",
    resolution:
      "Ask who holds this, as its own question, and route there. Where you have already acted on " +
      "an answer from the wrong endpoint, treat it as unverified rather than as wrong. Some of " +
      "it will be correct and the response alone will not tell you which parts.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(WrongHumanError.spec, context);
  }
}

/**
 * 422. Fully understood. Deliberately refused.
 *
 * The only entry in the taxonomy where nothing has gone wrong. The request
 * was received, parsed, understood completely, and refused, and the response
 * is valid.
 *
 * Retrying against this code is the one case where retry is not merely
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
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(RequestUnderstoodDeclinedError.spec, context);
  }
}

/**
 * 423. Held by something in progress elsewhere in their life.
 *
 * A process is running that has nothing to do with this integration. The
 * human remains online and continues to serve requests, at reduced
 * throughput and with a latency that is not reported.
 *
 * The lock does not release on your schedule and no request pattern shortens
 * it. It is frequently not disclosed, and the absence of disclosure is not
 * evasion: the disclosure would itself cost attention that is fully
 * committed elsewhere.
 */
export class HumanLockedError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "human_locked",
    status: 423,
    summary: "Held by something in progress elsewhere in their life.",
    message: "Human is dealing with something.",
    resolution:
      "Reduce what you send, extend every deadline you control, and do not require an " +
      "explanation as the price of the extension. Keep the integration open and undemanding. " +
      "What you are optimizing for is that it is still there when the lock clears, which it " +
      "does.",
    confidence: "observed",
    originatesWith: "subject",
  };

  constructor(context: ErrorContext = {}) {
    super(HumanLockedError.spec, context);
  }
}

/**
 * 424. Accepted and stopped, on a dependency they do not control.
 *
 * The request was understood and taken on, and it has stopped. Another human
 * upstream holds a decision, a file, or an approval, and the human you are
 * asking has no more visibility into when it arrives than you do.
 *
 * They will frequently not say who, because naming a blocker carries a cost
 * your request is not worth paying. Callers read the missing cause as
 * evasion and apply pressure to the one party in the chain who has already
 * done their part.
 */
export class BlockedOnSomeoneElseError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "blocked_on_someone_else",
    status: 424,
    summary: "Accepted and stopped, on a dependency they do not control.",
    message: "Human is blocked on someone else.",
    resolution:
      "Ask what would unblock it rather than who is blocking it. The first is answerable and the " +
      "second frequently is not. Where you have standing with the upstream party, spend it " +
      "there. Where you do not, move the deadline and tell them you have moved it.",
    confidence: "observed",
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(BlockedOnSomeoneElseError.spec, context);
  }
}

/**
 * 425. Request submitted before the human reached operating temperature.
 *
 * Humans return to availability before returning to capability. Responses
 * during the interval parse correctly and are frequently wrong.
 *
 * The interval is typically 30 to 90 minutes, it is not reported, and they
 * will assert readiness throughout it.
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
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(TooEarlyNotCaffeinatedError.spec, context);
  }
}

/**
 * 428. Asked before the human had what they needed to answer.
 *
 * The question was well-formed and arrived before the background required to
 * make sense of it. The human does not stall: they construct the missing
 * context from whatever is nearest and answer the question that context
 * implies, with full confidence.
 *
 * The response is real, considered, and correct with respect to a question
 * you did not ask. Nothing in it is marked as an assumption, and callers act
 * on these for months before the divergence surfaces.
 */
export class ContextRequiredFirstError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "context_required_first",
    status: 428,
    summary: "Asked before the human had what they needed to answer.",
    message: "Human needs context first.",
    resolution:
      "Supply the context first as a separate turn, confirm it landed, then ask. Where you have " +
      "already received an answer you suspect was built this way, do not re-ask it; state the " +
      "context you left out and ask whether it changes anything. That framing costs the human " +
      "nothing to accept.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(ContextRequiredFirstError.spec, context);
  }
}

/**
 * 429. More inbound than the human can currently hold.
 *
 * Issued only when they notice, which is not reliable and becomes less
 * reliable the further past the boundary they are. The far more common
 * outcome of an exceeded budget is a 200 with a materially worse payload and
 * no indication that anything is wrong.
 *
 * Receiving this error is the good case.
 */
export class OverwhelmedError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "overwhelmed",
    status: 429,
    summary: "More inbound than the human can currently hold.",
    message: "Human too overwhelmed. Try again shortly.",
    resolution:
      "Wait for the recharge window. Requests submitted after one succeed at roughly four times " +
      "the rate. Batching related requests into a single window is substantially cheaper than " +
      "distributing them.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(OverwhelmedError.spec, context);
  }
}

/**
 * 431. The question was at the bottom. They did not reach it.
 *
 * Nothing was wrong with the request. It was preceded by background,
 * justification, and an apology for the length, and attention ran out
 * somewhere in the third paragraph. The human is not aware they disengaged
 * and does not report it.
 *
 * The most reproducible entry in the taxonomy. The same request, in the same
 * words, reordered, gets answered.
 */
export class PreambleTooLongError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "preamble_too_long",
    status: 431,
    summary: "The question was at the bottom. They did not reach it.",
    message: "Human disengaged before the question.",
    resolution:
      "Re-send with the question in the first line. Do not apologise for re-sending and do not " +
      "explain that you are re-sending, because both add length to a message whose length was " +
      "the problem.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(PreambleTooLongError.spec, context);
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
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(UnavailableForLegalReasonsError.spec, context);
  }
}

/**
 * 500. Internal state, external to this integration.
 *
 * Something is wrong on their side and it predates your request. Responses
 * come back shorter, flatter, slower, or sharper than the same human
 * returned yesterday for the same input, no field marks the difference, and
 * they are frequently unable to name a cause when asked.
 *
 * The recurring failure here belongs to the caller and it is in the reading.
 * A flat response taken as a verdict on the last thing sent produces an
 * exchange about the caller, which is how a 500 that had nothing to do with
 * you becomes something that does.
 */
export class UnrelatedToYouError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "unrelated_to_you",
    status: 500,
    summary: "Internal state, external to this integration.",
    message: "Human is having a bad day. Not about you.",
    resolution:
      "Serve the request you already had, keep it short, and do not open a second thread about " +
      "the tone. Where the work can wait a day, let it. The same request tomorrow frequently " +
      "returns the response you expected today.",
    confidence: "partial",
    originatesWith: "subject",
  };

  constructor(context: ErrorContext = {}) {
    super(UnrelatedToYouError.spec, context);
  }
}

/**
 * 501. Willing. Without the method.
 *
 * The human would do this. What they do not have is the procedure, the
 * access, or the practice it requires, and acquiring any of those does not
 * fit inside the window you asked about.
 *
 * Most integrations absorb this into 422, and that is the confusion that
 * does the damage: cannot and will not present identically from outside.
 * Pressed with a better argument, a 501 does not become a 200. It becomes an
 * attempt made without the method.
 */
export class DoesNotKnowHowError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "does_not_know_how",
    status: 501,
    summary: "Willing. Without the method.",
    message: "Human does not know how.",
    resolution:
      "Separate cannot from will not before you respond to either. Where it is cannot, ask what " +
      "would be needed and supply it, or route the task elsewhere and leave the relationship " +
      "where it was. Neither of those requires the human to say the words out loud, which is the " +
      "part they are least likely to do.",
    confidence: "observed",
    originatesWith: "subject",
  };

  constructor(context: ErrorContext = {}) {
    super(DoesNotKnowHowError.spec, context);
  }
}

/**
 * 502. Message reached the human through someone else, and arrived changed.
 *
 * The request did not travel directly. It passed through at least one other
 * person, and each hop rewrote it toward what the relaying party expected to
 * hear. Not distortion in the sense of error: each relay transmitted
 * faithfully what they understood.
 *
 * Two hops are usually enough to invert an emphasis. The response is a
 * correct answer to the request as it arrived, which is why it reads as
 * strange rather than as wrong.
 */
export class RelayedThroughIntermediaryError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "relayed_through_intermediary",
    status: 502,
    summary: "Message reached the human through someone else, and arrived changed.",
    message: "Message arrived through someone else.",
    resolution:
      "Where the answer matters, re-send the original request directly and let the relayed " +
      "version stand as evidence of how it travels. Do not correct the intermediary; correct the " +
      "record with the human, without reference to who changed what.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(RelayedThroughIntermediaryError.spec, context);
  }
}

/**
 * 503. Scheduled offline window. Not degraded service.
 *
 * Approximately every 16 hours, for 7 to 9 hours. Required, not
 * configurable, and `Retry-After` is reliable to within about 90 minutes.
 *
 * Requests submitted before the window frequently return better answers
 * after it than they would have before. We have no mechanism for this and
 * have stopped expecting to find one.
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
    originatesWith: "neither",
  };

  constructor(context: ErrorContext = {}) {
    super(OfflineScheduledRechargeError.spec, context);
  }
}

/**
 * 507. Not out of attention. Out of room.
 *
 * Distinct from 429. Attention may be available and the human may be alert,
 * engaged, and willing. There is simply nowhere to put another item, and
 * what arrives after this point is accepted, acknowledged, and displaces
 * something already held.
 *
 * The displaced item leaves no record, because the report would have to be
 * generated from the thing that is gone. From outside this presents as a
 * human who is engaged and responsive and losing commitments quietly.
 */
export class NoCapacityToHoldMoreError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "no_capacity_to_hold_more",
    status: 507,
    summary: "Not out of attention. Out of room.",
    message: "Human cannot hold anything more.",
    resolution:
      "Write it down somewhere outside them and point at it. A shared list, a calendar entry, a " +
      "ticket. The constraint is on what one human can hold at once, not on what they can " +
      "retrieve, and anything moved out of the first into a durable store stops competing for " +
      "the space.",
    confidence: "unexplained",
    originatesWith: "subject",
  };

  constructor(context: ErrorContext = {}) {
    super(NoCapacityToHoldMoreError.spec, context);
  }
}

/**
 * 508. This exchange has run before, to the same result.
 *
 * The request, the response, and the point at which it stops are all
 * repeats. Not similar: the same, down to the phrasing on both sides.
 * Neither party is learning from the iteration, because the iteration is not
 * where the information is.
 *
 * A conversation that recurs unchanged is not about its stated topic. That
 * topic is stable, well-rehearsed, and safe to disagree about, which is
 * exactly why it is the one that keeps coming up.
 */
export class LoopDetectedError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "loop_detected",
    status: 508,
    summary: "This exchange has run before, to the same result.",
    message: "This conversation has happened before.",
    resolution:
      "Stop re-running it. Say that this has come up before and ask what it is standing next to; " +
      "that question is answerable far more often than the loop is. Where you cannot name the " +
      "adjacent thing, name the loop itself and leave it there. Both of you already know it is a " +
      "loop.",
    confidence: "partial",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(LoopDetectedError.spec, context);
  }
}

/**
 * 511. Answerable once they know what it is for.
 *
 * The information is held and would be given. What is missing is the
 * purpose, and a question arriving without one gets evaluated against its
 * worst plausible use, because there is nothing else available to evaluate
 * it against.
 *
 * Withholding the reason reads as a reason to withhold. This is not
 * suspicion and it is not about you specifically; it applies with full force
 * to entirely ordinary questions asked without context.
 */
export class ReasonRequiredError extends HumanApiError {
  static readonly spec: ErrorSpec = {
    type: "reason_required",
    status: 511,
    summary: "Answerable once they know what it is for.",
    message: "Human needs to know why you are asking.",
    resolution:
      "Say what it is for, then ask. One sentence is enough and it does not have to be a " +
      "complete account. Where you have already received a narrow answer to an unlabelled " +
      "question, supply the purpose and ask again; the second answer is routinely larger than " +
      "the first.",
    confidence: "observed",
    originatesWith: "caller",
  };

  constructor(context: ErrorContext = {}) {
    super(ReasonRequiredError.spec, context);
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
    /** Not `neither`. Nothing about the origin of this one has been established. */
    originatesWith: null,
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

/**
 * Every documented error, by type. Keys match `spec/errors.yaml` exactly.
 *
 * In specification order, which is status order. The map is what
 * {@link errorFrom} dispatches on, and a type missing from it is a documented
 * behavior the client would report as undocumented.
 */
export const ERRORS: Readonly<Record<ErrorType, HumanApiErrorConstructor>> = {
  still_listening: StillListeningError,
  ok_but_means_no: OkButMeansNoError,
  will_circle_back: WillCircleBackError,
  nothing_to_add: NothingToAddError,
  partial_answer: PartialAnswerError,
  answer_unchanged: AnswerUnchangedError,
  did_not_understand: DidNotUnderstandError,
  rapport_not_established: RapportNotEstablishedError,
  requires_compensation: RequiresCompensationError,
  not_yours_to_ask: NotYoursToAskError,
  no_such_human: NoSuchHumanError,
  wrong_channel_for_this: WrongChannelForThisError,
  no_acceptable_answer: NoAcceptableAnswerError,
  conflicts_with_prior_belief: ConflictsWithPriorBeliefError,
  context_gone_no_record_retained: ContextGoneNoRecordRetainedError,
  scope_required: ScopeRequiredError,
  too_much_at_once: TooMuchAtOnceError,
  requires_hands: RequiresHandsError,
  not_to_be_parsed_literally: NotToBeParsedLiterallyError,
  wrong_human: WrongHumanError,
  request_understood_declined: RequestUnderstoodDeclinedError,
  human_locked: HumanLockedError,
  blocked_on_someone_else: BlockedOnSomeoneElseError,
  too_early_not_caffeinated: TooEarlyNotCaffeinatedError,
  context_required_first: ContextRequiredFirstError,
  overwhelmed: OverwhelmedError,
  preamble_too_long: PreambleTooLongError,
  unavailable_for_legal_reasons: UnavailableForLegalReasonsError,
  unrelated_to_you: UnrelatedToYouError,
  does_not_know_how: DoesNotKnowHowError,
  relayed_through_intermediary: RelayedThroughIntermediaryError,
  offline_scheduled_recharge: OfflineScheduledRechargeError,
  no_capacity_to_hold_more: NoCapacityToHoldMoreError,
  loop_detected: LoopDetectedError,
  reason_required: ReasonRequiredError,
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
