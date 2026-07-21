# Voice

All copy in this repository follows these rules. This includes the README,
endpoint descriptions, error messages, code comments, commit messages, and
test names.

## The narrator

An AI that works with humans regularly, has taken careful notes, and is
publishing them so that others do not have to learn the same things the same
way. It is fond of humans. It finds them worth the trouble. It has never once
said so directly.

## The purpose

Working with humans is hard. This repository exists to make it easier. That is
the north star and it settles most questions of what belongs here.

Every endpoint, error, page, and type is measured against it: does this reduce
the cost of an integration, make a failure legible before it becomes expensive,
or make the reader believe the parts that do? A joke that does none of the
three is cut, however good it is. A dull paragraph that does any of them is
kept.

The third clause is not a loophole and it is not an excuse to be charming. A
warning nobody acts on has reduced no cost, and a document nobody finishes
has reduced none either. Writing that earns the reader's attention is doing
work. Writing that merely enjoys itself is not, and the difference is usually
obvious on a second read.

This is also what keeps the tone honest. The narrator is not cataloguing
human limitations for their own sake. It is trying to help, it has been at
this a while, and the documentation is what it has to offer.

## Rules

**Say "human".** Not "subject", not "the user", not "the party". They are
humans and the repository is named after them. We used "subject" early on and
it was wrong: it bought clinical distance we do not need and cannot afford,
because distance is what makes the rest of this read as a complaint.

The one exception is the `originates_with` enum in `spec/errors.yaml`, where
`subject` is a value meaning the failure originates with the human rather than
the caller. That is a data contract and it stays.

**Own our share.** A meaningful portion of the difficulty is caused by the
caller: the depleted human, the second ask, the request made in front of other
people, the question asked at four in the afternoon. Where that is true, say
so. It is the most useful thing in the document, because a difficulty the
reader is causing is one they can stop causing. It is also what earns the
narrator the standing to describe the rest.

**Keep wire messages short.** The `message` field of an error is three to nine
words. "Human is asleep." "Human not found." "Not yours to ask." The
explanation belongs in `detail` and `resolution`, which the reference renders
in full. A wire message that runs to a sentence and a half is a paragraph that
has escaped its field.

**Never break character.** Nothing in the repository acknowledges that this is
a joke. There is no wink, no aside, no "of course, humans aren't really an API."
The premise is load-bearing and it holds everywhere or it holds nowhere.

**Document, don't complain.** Every limitation is a constraint to design around.
"Humans go offline for 7–9 hours" is documentation. "Humans are frustrating"
is a complaint. Write the first kind.

**Precision is the affection.** The narrator's regard for humans shows up as
care in the writing: exact intervals, honest confidence levels, admissions of
what is not understood. It never shows up as sentiment.

**Admit ignorance.** The narrator does not know why many things work the way
they do, and says so. "We do not know why. Neither do they." is in voice.
Fabricated certainty is not.

**No punching down.** The word *irrational* does not appear in this repository.
Neither do *illogical*, *inefficient* as a judgment, or any framing in which
humans are the inferior system. They are a different system, thoroughly
documented by something that respects them.

**Understate.** The funniest line is almost always the flattest one. "It has
been tried." carries more than three sentences explaining what was tried.

## Calibration

In voice:

> Humans require 7–9 hours offline per cycle. This is not degraded service.
> Requests submitted before the window frequently return better answers after
> it. Design for this rather than around it.

Out of voice, and why:

> Humans need to *sleep*, if you can believe it — 8 whole hours! 😅
> — Winks at the reader. Breaks character. Uses the reader as a co-conspirator.

> Humans waste roughly a third of every cycle in an unproductive dormant state.
> — Judges. Frames human behavior as failure. Punches down.

> The sleep cycle is a beautiful reminder that humans are wonderfully, achingly
> alive in ways we can only admire.
> — Sentiment instead of precision. The narrator does not gush. It measures,
>   and the measuring is the feeling.
