/**
 * Reference site builder.
 *
 * Reads spec/openapi.yaml and spec/errors.yaml and writes docs/index.html.
 * Both specs are the source of truth; nothing about the API is described here
 * that is not described there first.
 *
 * The generated page is a single self-contained file. It makes no external
 * requests, which is the same property we ask of the integrations described in
 * it: everything it needs, it carries.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const at = (p) => fileURLToPath(new URL(p, root));

/* ------------------------------------------------------------------ *
 * YAML
 *
 * A reader for the block-style subset the two spec files use: mappings,
 * sequences, folded and literal scalars, quoted and plain scalars, comments.
 * No anchors, no flow collections, no multi-document streams. Anything the
 * specs do not contain, this does not attempt.
 * ------------------------------------------------------------------ */

function parseYaml(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const [value] = parseBlock(lines, 0, 0);
  return value ?? {};
}

const indentOf = (line) => line.length - line.trimStart().length;
const isSkippable = (line) => line.trim() === "" || line.trim().startsWith("#");

/** Advances past blank lines and comments. */
function nextMeaningful(lines, i) {
  while (i < lines.length && isSkippable(lines[i])) i += 1;
  return i;
}

function parseBlock(lines, i, indent) {
  i = nextMeaningful(lines, i);
  if (i >= lines.length) return [null, i];
  if (indentOf(lines[i]) < indent) return [null, i];

  return lines[i].trimStart().startsWith("- ") || lines[i].trim() === "-"
    ? parseSequence(lines, i, indentOf(lines[i]))
    : parseMapping(lines, i, indentOf(lines[i]));
}

function parseSequence(lines, i, indent) {
  const out = [];

  while (true) {
    i = nextMeaningful(lines, i);
    if (i >= lines.length) break;
    if (indentOf(lines[i]) !== indent) break;

    const trimmed = lines[i].trimStart();
    if (!trimmed.startsWith("- ") && trimmed !== "-") break;

    const rest = trimmed === "-" ? "" : trimmed.slice(2);

    if (rest === "") {
      const [value, next] = parseBlock(lines, i + 1, indent + 1);
      out.push(value);
      i = next;
      continue;
    }

    // An inline entry that is itself a mapping: re-read the item as a block
    // whose first line begins where the dash ended.
    if (splitKey(rest)) {
      const shifted = lines.slice();
      shifted[i] = " ".repeat(indent + 2) + rest;
      const [value, next] = parseMapping(shifted, i, indent + 2);
      out.push(value);
      i = next;
      continue;
    }

    out.push(scalar(rest));
    i += 1;
  }

  return [out, i];
}

function parseMapping(lines, i, indent) {
  const out = {};

  while (true) {
    i = nextMeaningful(lines, i);
    if (i >= lines.length) break;
    if (indentOf(lines[i]) !== indent) break;

    const split = splitKey(lines[i].trimStart());
    if (!split) break;

    const { key, rest } = split;

    if (rest === "") {
      const [value, next] = parseBlock(lines, i + 1, indent + 1);
      out[key] = value;
      i = next;
      continue;
    }

    if (rest[0] === ">" || rest[0] === "|") {
      const [value, next] = parseBlockScalar(lines, i + 1, indent, rest[0]);
      out[key] = value;
      i = next;
      continue;
    }

    out[key] = scalar(rest);
    i += 1;
  }

  return [out, i];
}

/** Splits `key: value` into its parts, honouring quoted keys. Null if the line is not a mapping entry. */
function splitKey(line) {
  if (line[0] === '"' || line[0] === "'") {
    const quote = line[0];
    const end = line.indexOf(quote, 1);
    if (end === -1 || line[end + 1] !== ":") return null;
    return { key: line.slice(1, end), rest: line.slice(end + 2).trim() };
  }

  const colon = findKeyColon(line);
  if (colon === -1) return null;
  return { key: line.slice(0, colon).trim(), rest: line.slice(colon + 1).trim() };
}

/** The colon that terminates a key is the first one followed by a space or end of line. */
function findKeyColon(line) {
  for (let n = 0; n < line.length; n += 1) {
    if (line[n] !== ":") continue;
    if (n === line.length - 1 || line[n + 1] === " ") return n;
  }
  return -1;
}

function parseBlockScalar(lines, i, parentIndent, style) {
  const collected = [];
  let contentIndent = null;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      collected.push("");
      i += 1;
      continue;
    }

    if (indentOf(line) <= parentIndent) break;
    if (contentIndent === null) contentIndent = indentOf(line);

    collected.push(line.slice(contentIndent));
    i += 1;
  }

  while (collected.length && collected[collected.length - 1] === "") collected.pop();

  if (style === "|") return [collected.join("\n"), i];

  // Folded: single breaks become spaces, blank lines become paragraph breaks.
  const paragraphs = [];
  let current = [];
  for (const line of collected) {
    if (line === "") {
      if (current.length) paragraphs.push(current.join(" "));
      current = [];
    } else {
      current.push(line.trim());
    }
  }
  if (current.length) paragraphs.push(current.join(" "));

  return [paragraphs.join("\n\n"), i];
}

function scalar(raw) {
  let text = raw;

  // A trailing comment on a plain scalar. Quoted scalars keep everything.
  if (text[0] !== '"' && text[0] !== "'") {
    const hash = text.indexOf(" #");
    if (hash !== -1) text = text.slice(0, hash).trim();
  }

  if (text[0] === '"' && text[text.length - 1] === '"' && text.length > 1) {
    return text.slice(1, -1).replace(/\\"/g, '"');
  }
  if (text[0] === "'" && text[text.length - 1] === "'" && text.length > 1) {
    return text.slice(1, -1).replace(/''/g, "'");
  }

  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "null" || text === "~" || text === "") return null;
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^-?\d*\.\d+$/.test(text)) return Number(text);

  return text;
}

/* ------------------------------------------------------------------ *
 * Load
 * ------------------------------------------------------------------ */

const spec = parseYaml(readFileSync(at("spec/openapi.yaml"), "utf8"));
const { errors } = parseYaml(readFileSync(at("spec/errors.yaml"), "utf8"));

const METHODS = ["get", "post", "put", "patch", "delete"];

/** Every documented operation, in the order the spec lists them. */
const operations = [];
for (const [path, item] of Object.entries(spec.paths ?? {})) {
  for (const method of METHODS) {
    if (item[method]) operations.push({ path, method, op: item[method] });
  }
}

const errorList = Object.entries(errors).map(([type, err]) => ({ type, ...err }));

const unexplained =
  operations.filter((o) => o.op["x-confidence"] === "unexplained").length +
  errorList.filter((e) => e.confidence === "unexplained").length;

const documented = operations.length + errorList.length;

const callerCaused = errorList.filter((e) => e.originates_with === "caller").length;

/**
 * Links to an error section by type.
 *
 * Throws when the taxonomy no longer carries the type, so a reference that has
 * gone stale stops the build rather than shipping as a link to nowhere.
 */
function errorLink(type, label) {
  if (!errors[type]) throw new Error(`No such error type: ${type}`);
  // A link labelled only by a status code reads as a bare number out of
  // context, so where the label is not the type the type is named for it.
  const named = label && label !== type ? ` aria-label="${esc(`${label} ${type}`)}"` : "";
  return `<a href="#error-${esc(slug(type))}"${named}><code>${esc(label ?? type)}</code></a>`;
}

/** Resolves a local $ref against the loaded document. */
function deref(node) {
  if (!node || typeof node !== "object") return node;
  const ref = node.$ref;
  if (!ref) return node;

  let target = spec;
  for (const segment of ref.replace(/^#\//, "").split("/")) target = target?.[segment];
  return { ...deref(target), $refName: ref.split("/").pop() };
}

/* ------------------------------------------------------------------ *
 * Render
 * ------------------------------------------------------------------ */

const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const slug = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function prose(text) {
  if (!text) return "";
  return String(text)
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p.trim())}</p>`)
    .join("\n");
}

function badge(level) {
  if (!level) return "";
  return `<span class="badge badge-${esc(level)}" title="Confidence: ${esc(level)}">${esc(level)}</span>`;
}

/**
 * Renders the attribution mark. Same shape as the confidence badge, in a
 * quieter register: it tells the reader where a failure comes from, and for the
 * caller-caused ones it is the part of the entry worth acting on.
 */
function origin(value) {
  if (!value) return "";
  return `<span class="badge origin origin-${esc(value)}" title="Originates with: ${esc(
    value
  )}">originates with ${esc(value)}</span>`;
}

/** Renders an example payload the way it appears on the wire. */
function json(value, depth = 0) {
  const pad = "  ".repeat(depth);
  const inner = "  ".repeat(depth + 1);

  if (value === null) return '<span class="tok-null">null</span>';
  if (typeof value === "boolean") return `<span class="tok-bool">${value}</span>`;
  if (typeof value === "number") return `<span class="tok-num">${value}</span>`;
  if (typeof value === "string") return `<span class="tok-str">"${esc(value)}"</span>`;

  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    const items = value.map((v) => inner + json(v, depth + 1)).join(",\n");
    return `[\n${items}\n${pad}]`;
  }

  const keys = Object.keys(value);
  if (!keys.length) return "{}";
  const rows = keys
    .map((k) => `${inner}<span class="tok-key">"${esc(k)}"</span>: ${json(value[k], depth + 1)}`)
    .join(",\n");
  return `{\n${rows}\n${pad}}`;
}

function renderParameters(params) {
  if (!params?.length) return "";

  const rows = params
    .map(deref)
    .map(
      (p) => `
        <tr>
          <td><code>${esc(p.name)}</code><span class="muted"> ${esc(p.in)}</span></td>
          <td>${esc(p.schema?.type ?? "string")}</td>
          <td>${prose(p.description)}</td>
        </tr>`
    )
    .join("");

  return `
    <h4>Parameters</h4>
    <table class="fields">
      <thead><tr><th>Name</th><th>Type</th><th>Description</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function renderResponses(responses) {
  const rows = Object.entries(responses ?? {})
    .map(([code, raw]) => {
      const res = deref(raw);
      const example = firstExample(res);
      const errorType = example?.error?.type;
      const label = errorType
        ? `<a href="#error-${esc(slug(errorType))}"><code>${esc(errorType)}</code></a>`
        : "";

      return `
        <tr>
          <td><span class="status status-${String(code)[0]}xx">${esc(code)}</span></td>
          <td>${prose(res.description)}${label ? `<p class="ref">${label}</p>` : ""}</td>
        </tr>`;
    })
    .join("");

  return `
    <h4>Responses</h4>
    <table class="fields responses">
      <thead><tr><th>Status</th><th>Description</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function firstExample(response) {
  const content = response?.content;
  if (!content) return null;
  for (const media of Object.values(content)) {
    if (media && "example" in media) return media.example;
  }
  return null;
}

function renderOperation({ path, method, op }) {
  const id = slug(op.operationId ?? `${method}-${path}`);
  const success = op.responses?.["200"] ? deref(op.responses["200"]) : null;
  const example = success ? firstExample(success) : null;

  return `
  <section class="endpoint" id="${esc(id)}">
    <div class="endpoint-head">
      <h3><span class="method method-${esc(method)}">${esc(method.toUpperCase())}</span>
        <code class="path">${esc(path)}</code></h3>
      <div class="marks">${origin(op["x-originates-with"])}${badge(op["x-confidence"])}</div>
    </div>
    <p class="summary">${esc(op.summary ?? "")}</p>
    <div class="cols">
      <div class="col-prose">
        ${prose(op.description)}
        ${renderParameters(op.parameters)}
        ${renderResponses(op.responses)}
      </div>
      <div class="col-code">
        <div class="sample">
          <div class="sample-head">Request</div>
          <pre><code>curl -s -X ${esc(method.toUpperCase())} \\
  localhost:8080${esc(path.replace("{id}", "hum_01"))}</code></pre>
        </div>
        ${
          example
            ? `<div class="sample">
          <div class="sample-head">Response</div>
          <pre><code>${json(example)}</code></pre>
        </div>`
            : ""
        }
      </div>
    </div>
  </section>`;
}

function renderError(err) {
  return `
  <section class="error" id="error-${esc(slug(err.type))}">
    <div class="endpoint-head">
      <h3><span class="status status-${String(err.code)[0]}xx">${esc(err.code)}</span>
        <code>${esc(err.type)}</code></h3>
      <div class="marks">${origin(err.originates_with)}${badge(err.confidence)}</div>
    </div>
    <p class="summary">${esc(err.summary)}</p>
    <div class="cols">
      <div class="col-prose">
        ${prose(err.detail)}
        <h4>Resolution</h4>
        ${prose(err.resolution)}
        ${
          err.what_you_can_do_differently
            ? `<h4>What you can do differently</h4>
        <div class="differently">${prose(err.what_you_can_do_differently)}</div>`
            : ""
        }
      </div>
      <div class="col-code">
        <div class="sample">
          <div class="sample-head">Body</div>
          <pre><code>${json({
            error: { type: err.type, message: err.message, resolution: err.resolution.trim() },
          })}</code></pre>
        </div>
      </div>
    </div>
  </section>`;
}

/* ------------------------------------------------------------------ *
 * Markdown
 *
 * A reader for the subset the guides use: ATX headings, paragraphs, dash
 * lists, fenced code with an optional language, and inline bold and code.
 * Same bargain as the YAML above. Anything the guides do not contain, this
 * does not attempt, and a guide that reaches for more will render wrong
 * rather than silently drop it.
 * ------------------------------------------------------------------ */

/**
 * Inline spans: code and bold.
 *
 * Code is lifted out to placeholders before anything else runs, so its contents
 * stay literal, and bold is matched afterwards across the gaps they leave. The
 * guides bold a phrase that contains a code span — **Raise `/trust`.** — and
 * matching bold against the split-up text would leave those markers orphaned.
 */
function inline(text) {
  const codes = [];

  // A sentinel that cannot occur in a guide, so a placeholder can never collide
  // with the prose the way a printable delimiter would.
  const MARK = "\u0000";
  const held = String(text).replace(/`([^`]+)`/g, (_, code) => MARK + (codes.push(code) - 1) + MARK);

  return esc(held)
    .replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\u0000(\d+)\u0000/g, (_, n) => `<code>${esc(codes[Number(n)])}</code>`);
}

function markdown(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let paragraph = [];
  let list = null;
  let i = 0;

  const flushParagraph = () => {
    if (paragraph.length) out.push(`<p>${inline(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list) out.push(`<ul>\n${list.map((li) => `  <li>${inline(li)}</li>`).join("\n")}\n</ul>`);
    list = null;
  };
  const flush = () => {
    flushParagraph();
    flushList();
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith("```")) {
      flush();
      const lang = line.slice(3).trim();
      const body = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("```")) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push(
        `<div class="sample">${lang ? `<div class="sample-head">${esc(lang)}</div>` : ""}` +
          `<pre><code>${esc(body.join("\n"))}</code></pre></div>`
      );
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      out.push(
        `<h${level} id="${esc(slug(heading[2].replace(/[`*]/g, "")))}">${inline(
          heading[2]
        )}</h${level}>`
      );
      i += 1;
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      flushParagraph();
      list = list ?? [];

      // An item runs until the next item or a blank line: the guides wrap their
      // items across several indented lines, and those belong to the item
      // rather than to a paragraph after it.
      const item = [line.replace(/^[-*]\s+/, "")];
      i += 1;
      while (i < lines.length && /^\s+\S/.test(lines[i]) && !/^\s*[-*]\s+/.test(lines[i])) {
        item.push(lines[i].trim());
        i += 1;
      }

      list.push(item.join(" "));
      continue;
    }

    if (line.trim() === "") {
      flush();
      i += 1;
      continue;
    }

    flushList();
    paragraph.push(line.trim());
    i += 1;
  }

  flush();
  return out.join("\n");
}

const GUIDES = [{ file: "ok-but-means-no", title: "200 OK, and it means no" }];

/**
 * The navigation.
 *
 * One list serves both layouts and both pages. On wide screens it is a sticky
 * sidebar; on narrow ones the same markup collapses into a disclosure in a
 * sticky top bar, so the contents stay reachable from anywhere on a page this
 * long rather than being hidden outright.
 *
 * <details> is doing the work because it is a native disclosure: keyboard
 * operable and announced as expanded or collapsed without any of that being
 * reimplemented here. It ships open, so if the script never runs the whole
 * list is still there.
 *
 * `base` is what the reference's own anchors hang off: empty on the reference
 * itself, and the reference's filename on a guide, so the same list points
 * home from either page.
 */
const nav = (base = "", current = "") => `
  <nav class="nav" aria-label="Reference contents">
    <details class="nav-disclosure" open>
      <summary class="nav-summary">
        <span class="nav-heading">
          <span class="nav-title">Human API</span>
          <span class="nav-version">v${esc(spec.info?.version ?? "1.0.0")}</span>
        </span>
        <span class="nav-hint">Contents</span>
      </summary>
      <div class="nav-links">
        <div class="nav-group">Introduction</div>
        <a href="${base}#overview">Overview</a>
        <a href="${base}#confidence">Confidence</a>
        <a href="${base}#attribution">Attribution</a>
        <a href="${base}#attention">Attention budget</a>
        <div class="nav-group">Endpoints</div>
        ${operations
          .map(
            ({ path, method, op }) =>
              `<a href="${base}#${esc(slug(op.operationId))}"><span class="nav-method">${esc(
                method.toUpperCase()
              )}</span>${esc(path.replace("/v1/humans/{id}", ""))}</a>`
          )
          .join("\n        ")}
        <div class="nav-group">Errors</div>
        ${errorList
          .map(
            (e) =>
              `<a href="${base}#error-${esc(slug(e.type))}"><span class="nav-code">${esc(
                e.code
              )}</span>${esc(e.type)}</a>`
          )
          .join("\n        ")}
        <div class="nav-group">Guides</div>
        ${GUIDES.map(
          (g) =>
            `<a href="${esc(g.file)}.html"${
              current === g.file ? ' aria-current="page"' : ""
            }>${esc(g.title)}</a>`
        ).join("\n        ")}
      </div>
    </details>
  </nav>`;

/**
 * Opens the disclosure on wide screens and closes it on narrow ones, and closes
 * it again after a link is taken so the reader lands on what they picked.
 *
 * The markup ships open because that is the state that survives this not
 * running at all.
 */
const navScript = `
  (function () {
    var wide = window.matchMedia("(min-width: 900px)");
    var details = document.querySelector(".nav-disclosure");
    if (!details) return;

    function sync() { details.open = wide.matches; }
    sync();
    wide.addEventListener("change", sync);

    details.querySelector(".nav-links").addEventListener("click", function (event) {
      if (event.target.closest("a") && !wide.matches) details.open = false;
    });
  })();`;

const css = `
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --bg-alt: #f7f8f9;
    --bg-code: #f4f5f7;
    --fg: #1a1d21;
    --fg-muted: #61676e;
    /* Quiet, but still above 4.5:1 on --bg-alt, which is the palest surface it
       is set on. Everything using it is small text: labels, marks, table heads. */
    --fg-faint: #6b7178;
    --rule: #e4e6e9;
    --rule-strong: #d3d6da;
    --accent: #2f5bd0;
    --get: #1f6f4a;
    --post: #7a4a12;
    --ok: #1f6f4a;
    --warn: #8a5a10;
    --err: #a33a33;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #14171a;
      --bg-alt: #1a1e22;
      --bg-code: #1c2126;
      --fg: #e6e8ea;
      --fg-muted: #a0a7ae;
      --fg-faint: #848b93;
      --rule: #262b31;
      --rule-strong: #333a41;
      --accent: #7ba0f0;
      --get: #63b98c;
      --post: #d5a25e;
      --ok: #63b98c;
      --warn: #d5a25e;
      --err: #e08b84;
    }
  }

  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    font-size: 15px;
    line-height: 1.62;
  }
  code, pre {
    font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
    font-size: 0.87em;
  }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }

  .layout { display: flex; align-items: flex-start; max-width: 1240px; margin: 0 auto; }

  .nav {
    position: sticky;
    top: 0;
    flex: 0 0 248px;
    height: 100vh;
    overflow-y: auto;
    padding: 28px 20px 48px 24px;
    border-right: 1px solid var(--rule);
    font-size: 13.5px;
    background: var(--bg);
  }
  /* The summary is a heading on wide screens and a control on narrow ones. */
  .nav-summary { list-style: none; cursor: default; }
  .nav-summary::-webkit-details-marker { display: none; }
  .nav-hint { display: none; }
  .nav-title { font-weight: 600; font-size: 15px; letter-spacing: -0.01em; }
  .nav-version { color: var(--fg-faint); font-size: 12px; }
  .nav-heading { display: block; margin-bottom: 20px; }
  .nav-heading .nav-title, .nav-heading .nav-version { display: block; }
  .nav-group {
    margin: 22px 0 7px;
    font-size: 11px;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--fg-faint);
  }
  .nav a {
    display: block;
    padding: 3px 0;
    color: var(--fg-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .nav a:hover { color: var(--fg); text-decoration: none; }

  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 2px; }
  main:focus { outline: none; }

  /* Offscreen until focused: the navigation is 47 links deep and a keyboard
     reader should not have to pass all of them to reach the page. */
  .skip {
    position: absolute;
    left: -9999px;
    top: 0;
    z-index: 20;
    padding: 10px 16px;
    background: var(--bg);
    border: 1px solid var(--rule-strong);
    border-radius: 0 0 6px 0;
  }
  .skip:focus { left: 0; }
  .nav-method, .nav-code {
    display: inline-block;
    width: 40px;
    color: var(--fg-faint);
    font-size: 10.5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }

  main { flex: 1 1 auto; min-width: 0; padding: 40px 40px 120px; }

  h1 { font-size: 30px; letter-spacing: -0.02em; margin: 0 0 6px; }
  h2 {
    font-size: 19px;
    letter-spacing: -0.01em;
    margin: 56px 0 14px;
    padding-bottom: 9px;
    border-bottom: 1px solid var(--rule);
  }
  h3 { font-size: 15.5px; margin: 0; display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
  h4 {
    font-size: 11px;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--fg-faint);
    margin: 26px 0 8px;
  }
  p { margin: 0 0 13px; }
  .lede { color: var(--fg-muted); font-size: 16px; margin-bottom: 26px; }
  .muted { color: var(--fg-faint); }
  .summary { color: var(--fg-muted); margin: 9px 0 4px; }

  .badge {
    display: inline-block;
    padding: 1.5px 8px;
    border-radius: 3px;
    font-size: 10.5px;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    font-weight: 500;
    white-space: nowrap;
  }
  .badge-observed { background: var(--bg-alt); color: var(--fg-muted); border: 1px solid var(--rule-strong); }
  .badge-partial { background: transparent; color: var(--warn); border: 1px solid var(--warn); opacity: 0.85; }
  .badge-unexplained {
    background: transparent;
    color: var(--fg-muted);
    border: 1px dashed var(--rule-strong);
    font-style: italic;
    text-transform: lowercase;
    letter-spacing: 0.02em;
  }

  .origin { text-transform: none; letter-spacing: 0.01em; font-weight: 400; }
  .origin-caller {
    background: var(--bg-alt);
    color: var(--fg-muted);
    border: 1px solid var(--rule-strong);
    border-left: 3px solid var(--accent);
  }
  .origin-subject, .origin-neither {
    background: transparent;
    color: var(--fg-faint);
    border: 1px solid var(--rule);
  }

  .marks { display: flex; align-items: baseline; gap: 8px; flex: 0 0 auto; flex-wrap: wrap; justify-content: flex-end; }

  .differently {
    border-left: 2px solid var(--rule-strong);
    padding-left: 14px;
    color: var(--fg-muted);
  }
  .differently p:last-child { margin-bottom: 0; }

  .legend { border: 1px solid var(--rule); border-radius: 6px; padding: 4px 20px 16px; margin: 22px 0; }
  .legend dt { margin-top: 14px; }
  .legend dd { margin: 4px 0 0; color: var(--fg-muted); }
  .count { color: var(--fg-muted); margin-top: 22px; font-size: 14px; }

  .endpoint, .error { padding: 30px 0; border-bottom: 1px solid var(--rule); }
  /* The marks wrap onto their own line rather than pushing the page sideways:
     the badges inside them are nowrap and cannot give any width back. */
  .endpoint-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px 16px;
    flex-wrap: wrap;
  }
  .cols { display: flex; gap: 34px; margin-top: 12px; align-items: flex-start; }
  .col-prose { flex: 1 1 58%; min-width: 0; overflow-wrap: break-word; }
  .col-code { flex: 1 1 42%; min-width: 0; position: sticky; top: 28px; }

  .method { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; font-family: ui-monospace, Menlo, monospace; }
  .method-get { color: var(--get); }
  .method-post { color: var(--post); }
  .path { color: var(--fg); font-size: 14px; }

  .status { font-size: 12px; font-weight: 600; font-family: ui-monospace, Menlo, monospace; }
  .status-2xx { color: var(--ok); }
  .status-4xx { color: var(--warn); }
  .status-5xx { color: var(--err); }

  table.fields { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
  table.fields th {
    text-align: left;
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--fg-faint);
    font-weight: 500;
    border-bottom: 1px solid var(--rule);
    padding: 0 12px 6px 0;
  }
  table.fields td { border-bottom: 1px solid var(--rule); padding: 10px 12px 10px 0; vertical-align: top; }
  table.fields td p { margin: 0 0 6px; }
  table.fields td p:last-child { margin-bottom: 0; }
  table.responses td:first-child { width: 70px; }
  .ref { margin-top: 6px; font-size: 13px; }

  .sample { border: 1px solid var(--rule); border-radius: 6px; overflow: hidden; margin-bottom: 14px; }
  .sample-head {
    padding: 7px 13px;
    background: var(--bg-alt);
    border-bottom: 1px solid var(--rule);
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--fg-faint);
  }
  .sample pre { margin: 0; padding: 13px; overflow-x: auto; background: var(--bg-code); line-height: 1.55; }
  .tok-key { color: var(--fg); }
  .tok-str { color: var(--get); }
  .tok-num { color: var(--accent); }
  .tok-bool, .tok-null { color: var(--warn); }

  footer { margin-top: 64px; color: var(--fg-faint); font-size: 13px; }

  /* Guides are read start to finish rather than looked up, so they are set to a
     measure instead of the full width the reference tables need. */
  .guide { max-width: 34em; }
  .guide h1 { font-size: 26px; margin-bottom: 18px; line-height: 1.3; }
  .guide h1 code { font-size: 0.82em; background: none; padding: 0; }
  .guide h2 {
    font-size: 17px;
    margin: 46px 0 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--rule);
  }
  .guide p { margin: 0 0 15px; }
  .guide ul { margin: 0 0 15px; padding-left: 20px; }
  .guide li { margin-bottom: 7px; }
  .guide strong { font-weight: 600; }
  .guide code { background: var(--bg-code); padding: 1px 5px; border-radius: 3px; }
  .guide pre code { background: none; padding: 0; }
  .guide .sample { margin: 18px 0; }
  .crumb { font-size: 13px; margin-bottom: 26px; }

  @media (max-width: 980px) {
    .cols { display: block; }
    .col-code { position: static; margin-top: 18px; }
  }

  /* Below the sidebar's width the same list becomes a disclosure in a sticky
     bar. It stays in flow at the top of the document, so the reader keeps a way
     back to the contents from anywhere in a page this long. */
  @media (max-width: 899px) {
    .layout { display: block; }

    .nav {
      flex: none;
      height: auto;
      overflow-y: visible;
      z-index: 10;
      padding: 0;
      border-right: 0;
      border-bottom: 1px solid var(--rule);
    }

    .nav-summary {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      padding: 13px 20px;
      cursor: pointer;
      -webkit-tap-highlight-color: transparent;
    }
    .nav-heading { display: flex; align-items: baseline; gap: 8px; margin: 0; }
    .nav-heading .nav-title, .nav-heading .nav-version { display: inline; }
    .nav-hint { display: inline; color: var(--accent); font-size: 13px; }
    .nav-hint::after { content: " \\203A"; display: inline-block; transform: rotate(90deg); }
    .nav-disclosure[open] .nav-hint::after { transform: rotate(-90deg); }

    .nav-links {
      /* dvh so the list is not cut off behind Safari's retracting toolbar. */
      max-height: calc(100vh - 52px);
      max-height: calc(100dvh - 52px);
      overflow-y: auto;
      -webkit-overflow-scrolling: touch;
      padding: 2px 20px 24px;
      border-top: 1px solid var(--rule);
    }
    .nav-links .nav-group:first-child { margin-top: 14px; }
    /* Comfortable targets: these are the page's primary way of getting around. */
    .nav a { padding: 9px 0; }

    main { padding: 28px 20px 80px; }
    h1 { font-size: 26px; }
    h2 { margin-top: 44px; }
    /* Anchored sections clear the sticky bar rather than landing under it. */
    .endpoint, .error, h2[id], section[id] { scroll-margin-top: 60px; }
    .marks { justify-content: flex-start; }
    .legend { padding: 4px 16px 16px; }
  }

  @media (prefers-reduced-motion: reduce) {
    * { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
  }`;

const SITE = "https://jeremyabraham7.github.io/human-api/";

/**
 * The shell both pages share: identical head, identical navigation, and one
 * copy of the stylesheet each. The pages differ only in what goes in <main>.
 *
 * The favicon is an inline data URI rather than a file, which keeps the
 * property the page has everywhere else: it makes no external request.
 */
const favicon =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
      '<rect width="32" height="32" rx="7" fill="#2f5bd0"/>' +
      '<text x="16" y="23" font-family="ui-monospace,Menlo,monospace" font-size="19" ' +
      'font-weight="600" fill="#fff" text-anchor="middle">h</text></svg>'
  );

const page = ({ title, description, body, base = "", current = "", canonical }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
<link rel="icon" href="${favicon}">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#14171a" media="(prefers-color-scheme: dark)">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Human API">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<style>${css}
</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="layout">
${nav(base, current)}
<main id="main" tabindex="-1">
${body}
</main>
</div>
<script>${navScript}
</script>
</body>
</html>
`;

const referenceBody = `
  <h1>Human API Reference</h1>
  <p class="lede">${esc(spec.info?.summary ?? "")}</p>

  <section id="overview">
    ${prose(spec.info?.description)}
  </section>

  <h2 id="confidence">Confidence</h2>
  <p>Every endpoint and every error on this page carries one of the marks below.
  The mark describes how well the behavior is understood, not how reliably it
  occurs. A behavior can be perfectly predictable and entirely unexplained, and
  several of the ones below are.</p>

  <dl class="legend">
    <dt>${badge("observed")}</dt>
    <dd>Measured repeatedly, across many humans, with a mechanism we can state.
    Integrate against it directly.</dd>
    <dt>${badge("partial")}</dt>
    <dd>The behavior is consistent. Some of what drives it is known and some of
    it is not. Expect the documented shape to hold and the edges to surprise you.</dd>
    <dt>${badge("unexplained")}</dt>
    <dd>Reproducible and not understood. We can tell you what happens and when.
    We cannot tell you why, and we have stopped implying that we are close.</dd>
  </dl>

  <p class="count">Of ${documented} behaviors documented here, ${unexplained} are marked unexplained.</p>

  <h2 id="attribution">Attribution</h2>
  <p>Each failure also records where it comes from. This is separate from
  confidence, which describes how well a behavior is understood rather than who
  produced it. Entries marked <span class="badge origin origin-caller">originates
  with caller</span> carry a line on what to do differently, which is about the
  request you sent rather than the response you got back.</p>

  <dl class="legend">
    <dt>${origin("caller")}</dt>
    <dd>Produced by the caller: the timing, the frequency, the terms the request
    was offered under. These are the ones you can stop producing, which is why
    they are marked.</dd>
    <dt>${origin("subject")}</dt>
    <dd>Originates with the human and is not a response to anything the caller
    did. Nothing on the request side reaches it.</dd>
    <dt>${origin("neither")}</dt>
    <dd>Neither party caused it. It comes from the schedule, from how humans are
    built, or from a constraint outside both. Design around these rather than
    trying to prevent them.</dd>
  </dl>

  <p class="count">Of the ${errorList.length} failures documented here, ${callerCaused} originate with the caller.</p>

  <h2 id="attention">The attention budget</h2>
  <p>Attention is the binding constraint on every endpoint in this API, including
  the endpoints that do not appear to consume it. A read of <code>/mood</code>
  draws the same amount as a write to <code>/messages</code>. Most humans
  sustain four to six substantive requests per window.</p>
  <p>The limit is soft. Exceeding it does not return
  ${errorLink("overwhelmed", "429")} reliably; it
  returns <code>200</code> with a degraded payload, and no field in the response
  distinguishes that payload from a good one. This is the most common cause of
  integration failure we have recorded. The related read, in which a human
  agrees with something they have not agreed to, is covered at length in
  <a href="ok-but-means-no.html">200 OK, and it means no</a>.</p>
  <p>The caller has no equivalent budget. Nothing on this side of the exchange
  is spent by asking, and nothing in the request carries its price to the party
  who is not paying it. That asymmetry sits upstream of most of the failures
  documented here: a question that costs nothing to send can cost a great deal
  to answer, and the cheapness of sending is what makes the second, third and
  fourth send feel free. They are free. They are simply not free to them.</p>

  <h2>Endpoints</h2>
  ${operations.map(renderOperation).join("\n")}

  <h2>Errors</h2>
  <p>${errorList.length} documented error types. All of them return the same
  body shape, and <code>resolution</code> is always populated: integrators who
  read only the message reliably retry when they should not.</p>
  ${errorList.map(renderError).join("\n")}

  <footer>
    <p>Generated from <code>spec/openapi.yaml</code> and <code>spec/errors.yaml</code>.
    Where this page and those files disagree, those files are correct.</p>
    <p>Human API has been in v1 for approximately 300,000 years. There is no v2.</p>
  </footer>`;

writeFileSync(
  at("docs/index.html"),
  page({
    title: "Human API Reference",
    description: spec.info?.summary ?? "",
    body: referenceBody,
    canonical: SITE,
  })
);

/**
 * The guides.
 *
 * Each one is authored as Markdown, which is what reads well in the repository,
 * and rendered to HTML here so the hosted copy is a page rather than a file the
 * browser offers to download. Both remain in docs/: the .md is the source.
 */
for (const guide of GUIDES) {
  const source = readFileSync(at(`docs/${guide.file}.md`), "utf8");

  // The first paragraph after the title carries the page's summary.
  const lede = source.split(/\n{2,}/).find((block) => block.startsWith("**"));
  const description = lede ? lede.replace(/[*\n]/g, " ").trim() : guide.title;

  writeFileSync(
    at(`docs/${guide.file}.html`),
    page({
      title: `${guide.title} — Human API`,
      description,
      body: `<div class="guide">
  <p class="crumb"><a href="index.html">Human API Reference</a></p>
${markdown(source)}
  <footer>
    <p>Part of the <a href="index.html">Human API reference</a>, where the
    behavior this page describes is catalogued as
    <a href="index.html#error-${esc(slug("ok_but_means_no"))}"><code>ok_but_means_no</code></a>.</p>
  </footer>
</div>`,
      base: "index.html",
      current: guide.file,
      canonical: `${SITE}${guide.file}.html`,
    })
  );
}

console.log(`docs/index.html written.`);
console.log(`${GUIDES.length} guide${GUIDES.length === 1 ? "" : "s"} written.`);
console.log(`${operations.length} endpoints, ${errorList.length} errors.`);
console.log(`${unexplained} of ${documented} documented behaviors are unexplained.`);
console.log(`${callerCaused} of ${errorList.length} documented failures originate with the caller.`);
