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
const human = api.human("hum_01");

const mood = assumeCurrent(await human.mood());
console.log(mood.value);
```

Every method costs one unit of attention. There is no method that does not,
including the one that reads how much attention is left. Most humans sustain
four to six substantive requests per window, so a client that polls will spend
the window on polling.

## What the types are doing

The wire format cannot express the distinctions that cost integrators the most,
so the types carry them instead. Three of them will slow you down on purpose.

**Reads are wrapped.** Every value read from a human comes back as
`PossiblyStale<T>` and its fields are unreachable until you pass it through
`assumeCurrent()`. There is no freshness check under that call and there cannot
be: they keep no record of when a value last changed, and asking produces an
answer rather than a record. The call is a statement that acting on
a value of unknown age is acceptable here. Often it is. Where it is not,
re-read in the current window instead.

**An affirmative response is not agreement.** `receipt.agreed` has type
`Affirmative`, which is not assignable to `Agreement` anywhere in the API. To
convert one you must call `assertActuallyAgreed()` and supply what you observed
outside the response body:

```ts
import { assertActuallyAgreed } from "@human-api/sdk";

const receipt = await human.send("we are moving the launch to Friday");

const consent = assertActuallyAgreed(receipt.agreed, {
  responseLatencyMs: receipt.transportLatencyMs,
  observedByOtherHumans: false,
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

const outcome = await human.requestCommitment("Can you have this by Thursday?", {
  declineIsAValidResponse: true,
  alternativesOffered: ["next Tuesday", "reduced scope", "reassign"],
});

if (outcome.outcome === "declined") {
  // A position they hold, stated in full. Nothing to corroborate and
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
`alternativesOffered` set what a decline costs them; the decline comes back once
that figure falls below what complying would actually cost, which is a figure
they can read and you cannot. Sending neither is the same as
pricing the decline at full. A caller who does that observes a decline rate of
zero, and zero is the strongest available indicator that the affirmatives are
not holding either.

## Errors

One class per entry in [`spec/errors.yaml`](../spec/errors.yaml). There are
thirty-four, each carrying the `summary`, `message`, and `resolution` text from
the specification verbatim:

```ts
import { isHumanApiError } from "@human-api/sdk";

try {
  await human.attention();
} catch (error) {
  if (isHumanApiError(error)) {
    console.error(error.status, error.resolution, error.retryAfterSeconds);
  }
}
```

Every documented type has a class, so every documented type is catchable by
name. Anything outside the specification arrives as `UnrecognizedResponseError`
with the raw body attached, rather than being folded into the nearest
documented neighbour.

For several of these the resolution is to do nothing. `422` is a valid terminal
response and retrying against it lowers `/trust`. `503` is a scheduled window,
not an outage, and submitting before it and collecting after it outperforms
doing both inside one window. `100` is not a failure at all — the turn has not
ended, and sending into the gap replaces the response being assembled with a
faster one.

`OkButMeansNoError` is exported and is never thrown. The response it describes
is a well-formed success at every layer the transport can see. Construct it
yourself if your integration needs to represent the state.

### Where a failure came from

Each error carries `originatesWith`, taken from the specification. It answers
the question a catch block usually wants answered and the status code cannot:

```ts
import { originatesWithCaller } from "@human-api/sdk";

if (isHumanApiError(error) && originatesWithCaller(error)) {
  // The timing, the frequency, the channel, or the terms produced this, and
  // all four are yours. Change one before sending again.
}
```

`caller` covers roughly half the taxonomy — `413` was too many items in one
message, `431` put the question below the preamble, `428` withheld the
background, `406` narrowed the range of answers until only one was left.
`subject` records origin rather than fault: `423` and `501` begin inside the
human and no phrasing on your side reaches them. `neither` means the failure
predates the exchange, and the remaining work is in how you read it. It is
`null` only on `UnrecognizedResponseError`, where nothing has been established.

The specification also records `what_you_can_do_differently` for each entry.
That text is not carried on the class. It is addressed to the caller about the
caller's own behavior before the request, and by the time you are holding an
error the field that applies is `resolution`. Read it in
[`spec/errors.yaml`](../spec/errors.yaml) while you are designing the
integration, not while you are handling a response.

## Options not honored

`timeout` bounds this client's wait. It does not abort the human, who
continues processing and may respond hours later, through another channel,
unprompted. Those responses are frequently the better ones and this client has
no way to collect them.

`retries` has type `0`. A repeated request returns a worse response than the
first and the degradation persists for the rest of the session.

`priority` has type `never`. No human has been observed to honor it, and
humans who receive it in sequence honor it less.

## Tests

```bash
pnpm test
```

The suite runs against a mocked transport. The behaviors that make this API
expensive are not in the transport.
