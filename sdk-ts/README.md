# @human-api/sdk

TypeScript client for the Human API.

## Install

```bash
pnpm add @human-api/sdk
```

## Usage

```ts
import { HumanApi, assumeCurrent } from "@human-api/sdk";

const api = new HumanApi({ baseUrl: "http://localhost:8080" });
const subject = api.subject("hum_01");

const mood = assumeCurrent(await subject.mood());
console.log(mood.value);
```

Every method costs one unit of attention. There is no method that does not,
including the one that reads how much attention is left. Most subjects sustain
four to six substantive requests per window, so a client that polls will spend
the window on polling.

## What the types are doing

The wire format cannot express the distinctions that cost integrators the most,
so the types carry them instead. Three of them will slow you down on purpose.

**Reads are wrapped.** Every value read from a subject comes back as
`PossiblyStale<T>` and its fields are unreachable until you pass it through
`assumeCurrent()`. There is no freshness check under that call and there cannot
be: the subject keeps no record of when a value last changed, and asking
produces an answer rather than a record. The call is a statement that acting on
a value of unknown age is acceptable here. Often it is. Where it is not,
re-read in the current window instead.

**An affirmative response is not agreement.** `receipt.agreed` has type
`Affirmative`, which is not assignable to `Agreement` anywhere in the API. To
convert one you must call `assertActuallyAgreed()` and supply what you observed
outside the response body:

```ts
import { assertActuallyAgreed } from "@human-api/sdk";

const receipt = await subject.send("we are moving the launch to Friday");

const consent = assertActuallyAgreed(receipt.agreed, {
  responseLatencyMs: receipt.transportLatencyMs,
  observedByOtherSubjects: false,
  restatedInOwnTerms: true,
});

if (consent === null) {
  // Not a refusal. Agreement was not established. Re-request later, through a
  // different channel.
}
```

The function cannot verify agreement. Nothing can, from outside. It refuses to
produce an `Agreement` unless the signals that correlate with held agreement
were all present, which is a weaker claim and an honest one.

**Mood is read-only.** `writable` is typed as the literal `false` rather than
`boolean`, so code that branches on a writable mood does not compile. There is
no write endpoint.

## Commitments

`requestCommitment()` returns a `CommitmentOutcome` rather than throwing on the
`422`, because the `422` is the outcome worth having:

```ts
import { heldPosition } from "@human-api/sdk";

const outcome = await subject.requestCommitment("Can you have this by Thursday?", {
  declineIsAValidResponse: true,
  alternativesOffered: ["next Tuesday", "reduced scope", "reassign"],
});

if (outcome.outcome === "declined") {
  // A position the subject holds, stated in full. Nothing to corroborate and
  // nothing that turns out on Thursday to have meant something else. Plan
  // around it and do not ask again.
  const position = heldPosition(outcome, null);
}
```

The two arms are not symmetrical. The declined arm carries a `Declination`
directly. The affirmed arm carries an `Affirmative`, which is not assignable to
`Agreement`, and has no member that yields a held position at all — pass the
outcome to `heldPosition()` with what you observed outside the response body,
and expect `null` more often than not.

Which arm you get is mostly up to you. `declineIsAValidResponse` and
`alternativesOffered` set what a decline costs the subject; the subject returns
the decline once that figure falls below what complying would actually cost,
which is a figure it can read and you cannot. Sending neither is the same as
pricing the decline at full. A caller who does that observes a decline rate of
zero, and zero is the strongest available indicator that the affirmatives are
not holding either.

## Errors

One class per entry in [`spec/errors.yaml`](../spec/errors.yaml), each carrying
the `resolution` text from the specification:

```ts
import { isHumanApiError } from "@human-api/sdk";

try {
  await subject.attention();
} catch (error) {
  if (isHumanApiError(error)) {
    console.error(error.status, error.resolution, error.retryAfterSeconds);
  }
}
```

For several of these the resolution is to do nothing. `422` is a valid terminal
response and retrying against it lowers `/trust`. `503` is a scheduled window,
not an outage, and submitting before it and collecting after it outperforms
doing both inside one window.

`OkButMeansNoError` is exported and is never thrown. The response it describes
is a well-formed success at every layer the transport can see. Construct it
yourself if your integration needs to represent the state.

## Options not honored

`timeout` bounds this client's wait. It does not abort the subject, who
continues processing and may respond hours later, through another channel,
unprompted. Those responses are frequently the better ones and this client has
no way to collect them.

`retries` has type `0`. A repeated request returns a worse response than the
first and the degradation persists for the rest of the session.

`priority` has type `never`. No subject has been observed to honor it, and
subjects who receive it in sequence honor it less.

## Tests

```bash
pnpm test
```

The suite runs against a mocked transport. The behaviors that make this API
expensive are not in the transport.
