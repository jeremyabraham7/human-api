import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ERRORS, type ErrorType } from "../src/index.js";

/**
 * The classes claim to reproduce `spec/errors.yaml` verbatim. This file is what
 * makes the claim checkable.
 *
 * Prose gets shortened, sharpened, and reworded in the specification, and a
 * copy that has quietly stopped matching is worse than no copy at all: the
 * integrator reading `error.resolution` has no way to tell which version they
 * are holding. So the copy is compared rather than trusted.
 */

interface SpecEntry {
  code: string;
  summary: string;
  message: string;
  resolution: string;
  confidence: string;
  originates_with: string;
}

/**
 * Reads the shape `spec/errors.yaml` actually uses: one map of slugs, scalar
 * fields, and `>` folded blocks. Deliberately not a general YAML parser — a
 * dependency here would be a second thing to keep in step with the first.
 */
function loadSpec(): Map<string, SpecEntry> {
  const source = readFileSync(new URL("../../spec/errors.yaml", import.meta.url), "utf8");
  const entries = new Map<string, Partial<SpecEntry>>();

  let slug: string | null = null;
  let field: string | null = null;
  let folded: string[] | null = null;

  /** Folds a block scalar the way YAML does: lines join, blank lines break. */
  const flush = () => {
    if (slug === null || field === null || folded === null) return;
    const paragraphs: string[] = [];
    let current: string[] = [];
    for (const line of folded) {
      if (line.trim() === "") {
        if (current.length > 0) paragraphs.push(current.join(" "));
        current = [];
      } else {
        current.push(line.trim());
      }
    }
    if (current.length > 0) paragraphs.push(current.join(" "));
    (entries.get(slug) as Record<string, string>)[field] = paragraphs.join("\n\n");
    field = null;
    folded = null;
  };

  for (const line of source.split("\n")) {
    if (line.trimStart().startsWith("#")) continue;

    if (folded !== null) {
      if (line.trim() === "" || /^ {6}/.test(line)) {
        folded.push(line);
        continue;
      }
      flush();
    }

    const entry = /^ {2}([a-z0-9_]+):\s*$/.exec(line);
    if (entry?.[1] !== undefined) {
      slug = entry[1];
      entries.set(slug, {});
      continue;
    }

    const property = /^ {4}([a-z_]+):\s*(.*)$/.exec(line);
    if (property?.[1] !== undefined && property[2] !== undefined && slug !== null) {
      const [, name, raw] = property;
      if (raw === ">") {
        field = name;
        folded = [];
      } else {
        const quoted = /^"(.*)"$/.exec(raw);
        (entries.get(slug) as Record<string, string>)[name] = quoted?.[1] ?? raw;
      }
    }
  }
  flush();

  return entries as Map<string, SpecEntry>;
}

/** The name the class for a given type is expected to carry. */
function expectedClassName(slug: string): string {
  const pascal = slug
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  return `${pascal}Error`;
}

const spec = loadSpec();

/** Every documented type, paired with its class. Both sides of the comparison. */
const pairs = [...spec.entries()].map(([slug, entry]) => ({
  slug,
  entry,
  raised: new ERRORS[slug as ErrorType]({ humanId: "hum_01" }),
}));

/** Collects mismatches so a failure names the entries rather than the count. */
function mismatches(read: (pair: (typeof pairs)[number]) => [unknown, unknown]): string[] {
  return pairs.flatMap((pair) => {
    const [mine, theirs] = read(pair);
    return mine === theirs ? [] : [`${pair.slug}: ${String(mine)} !== ${String(theirs)}`];
  });
}

describe("the taxonomy the client carries", () => {
  it("gives every documented type a class of its own", () => {
    const missing = [...spec.keys()].filter((slug) => ERRORS[slug as ErrorType] === undefined);

    expect(missing).toEqual([]);
    expect(spec.size).toBe(35);
  });

  it("claims no type the specification does not document", () => {
    expect(Object.keys(ERRORS).filter((type) => !spec.has(type))).toEqual([]);
  });

  it("keeps the two lists in the same order, which is status order", () => {
    expect(Object.keys(ERRORS)).toEqual([...spec.keys()]);
  });

  it("names each class after the type it carries", () => {
    expect(mismatches(({ slug }) => [ERRORS[slug as ErrorType].name, expectedClassName(slug)])).toEqual([]);
  });

  it("returns the status the specification records", () => {
    expect(mismatches(({ entry, raised }) => [raised.status, Number(entry.code)])).toEqual([]);
  });
});

describe("prose reproduced from the specification", () => {
  it("reproduces every summary without editing it", () => {
    expect(mismatches(({ entry, raised }) => [raised.summary, entry.summary])).toEqual([]);
  });

  it("reproduces every wire message without editing it", () => {
    expect(mismatches(({ entry, raised }) => [raised.message, entry.message])).toEqual([]);
  });

  it("reproduces every resolution without editing it", () => {
    expect(mismatches(({ entry, raised }) => [raised.resolution, entry.resolution])).toEqual([]);
  });

  it("keeps the wire messages to the length the wire expects", () => {
    const long = pairs
      .filter(({ raised }) => raised.message.split(/\s+/).length > 9)
      .map(({ slug }) => slug);

    expect(long).toEqual([]);
  });
});

describe("where the failures originate", () => {
  it("records the origin the specification assigns", () => {
    expect(mismatches(({ entry, raised }) => [raised.originatesWith, entry.originates_with])).toEqual([]);
  });

  it("reports how well each behavior is understood, separately from its origin", () => {
    expect(mismatches(({ entry, raised }) => [raised.confidence, entry.confidence])).toEqual([]);
  });

  it("attributes a substantial share of the taxonomy to the caller", () => {
    const caller = pairs.filter(({ raised }) => raised.originatesWith === "caller");

    expect(caller.length).toBeGreaterThan(pairs.length / 3);
  });
});
