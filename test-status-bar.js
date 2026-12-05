// Behavioural tests for the status bar: builds a throw-away Antigravity "brain"
// folder in a temp dir, points the extension at it and reads what it renders.
// Standalone like test.js: `vscode` is mocked, no editor needed.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const origRequire = Module.prototype.require;
let settings = {};
let statusBarItem;
const handlers = {};
const messages = [];
let quickPickAction = null;
let workspaceFolder = { uri: { fsPath: "d:\\skillshop" }, name: "skillshop" };

Module.prototype.require = function (id) {
  if (id !== "vscode") return origRequire.apply(this, arguments);
  return {
    window: {
      createStatusBarItem: () => {
        statusBarItem = { text: "", tooltip: "", backgroundColor: undefined, show() {}, dispose() {} };
        return statusBarItem;
      },
      showInformationMessage: (msg) => { messages.push(msg); },
      showWarningMessage: () => {},
      showQuickPick: async (items) => items.find((i) => i.action === quickPickAction) || null
    },
    workspace: {
      get workspaceFolders() { return [workspaceFolder]; },
      getConfiguration: () => ({ get: (key, def) => (key in settings ? settings[key] : def) }),
      openTextDocument: async () => ({}),
      name: "skillshop"
    },
    commands: { registerCommand: (id, fn) => { handlers[id] = fn; return { dispose() {} }; }, executeCommand: async () => {} },
    StatusBarAlignment: { Right: 2, Left: 1 },
    ThemeColor: class { constructor(id) { this.id = id; } },
    MarkdownString: class {
      constructor() { this.value = ""; }
      appendMarkdown(str) { this.value += str; }
    },
    Uri: { file: (p) => ({ fsPath: p }) },
    env: { clipboard: { writeText: async () => {} } }
  };
};

// Renders the status bar for fake sessions and returns the status bar item.
// `sessions` is a list of { id, entries, ageSeconds }: transcript entries (one JSON
// line each) and how much older than "now" the transcript file is.
function renderSessions({ sessions, config = {}, folder }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "acm-test-"));
  const previousProfile = process.env.USERPROFILE;
  const previousFolder = workspaceFolder;
  try {
    for (const s of sessions) {
      const logDir = path.join(home, ".gemini", "antigravity-ide", "brain", s.id, ".system_generated", "logs");
      fs.mkdirSync(logDir, { recursive: true });
      const file = path.join(logDir, "transcript.jsonl");
      fs.writeFileSync(file, s.entries.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + "\n");
      const when = new Date(Date.now() - (s.ageSeconds || 0) * 1000);
      fs.utimesSync(file, when, when);
    }
    if (folder) workspaceFolder = folder;
    process.env.USERPROFILE = home;
    settings = { modelContextLimit: 10000, ...config };
    delete require.cache[require.resolve("./extension.js")];
    const ext = require("./extension.js");
    ext.activate({ subscriptions: [] });
    ext.deactivate();
    return statusBarItem;
  } finally {
    workspaceFolder = previousFolder;
    if (previousProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousProfile;
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

// One-session shortcut. `tokens` is the target estimate; the extension counts
// characters / 3.8. `entries` are extra transcript entries; `folder` overrides the workspace.
function render({ tokens, header = "", config = {}, entries = [], folder }) {
  const content = header + "x".repeat(Math.max(0, Math.round(tokens * 3.8) - header.length));
  return renderSessions({
    sessions: [{ id: "session-1", entries: [{ source: "USER", type: "USER_INPUT", content }, ...entries] }],
    config,
    folder
  });
}

console.log("=== STATUS BAR BEHAVIOUR TESTS ===");

let item = render({ tokens: 2500 });
assert.ok(item.text.startsWith("$(graph) Context (skillshop): 2.5k / 10.0k (25.0%)"), item.text);
assert.strictEqual(item.backgroundColor, undefined);
console.log("[PASS] plain badge below every threshold");

// Regression: usage between 60% and the configured threshold must not warn.
item = render({ tokens: 6500 });
assert.ok(item.text.startsWith("$(graph)"), `65% with threshold 75 must not warn: ${item.text}`);
assert.strictEqual(item.backgroundColor, undefined);
console.log("[PASS] 65% with the default 75% threshold stays plain");

item = render({ tokens: 8000 });
assert.ok(item.text.startsWith("$(warning)"), item.text);
assert.strictEqual(item.backgroundColor.id, "statusBarItem.warningBackground");
console.log("[PASS] 80% turns the badge amber");

item = render({ tokens: 9000 });
assert.ok(item.text.startsWith("$(error)"), item.text);
assert.strictEqual(item.backgroundColor.id, "statusBarItem.errorBackground");
console.log("[PASS] 90% turns the badge red");

item = render({ tokens: 8000, config: { warningThresholdPercent: 90 } });
assert.ok(item.text.startsWith("$(graph)"), `80% with threshold 90 must not warn: ${item.text}`);
console.log("[PASS] a raised warning threshold is honoured");

item = render({ tokens: 2500, header: "Model: Gemini 3.8 Flash. " });
assert.ok(item.tooltip.value.includes("Gemini 3.8 Flash"), item.tooltip.value);
console.log("[PASS] Gemini 3.8 Flash is detected from the transcript");

// --- Tooltip: untrusted text must never become a live command link ---------------
const OWN_COMMANDS = ["antigravityContextMeter.showDetails", "antigravityContextMeter.openTranscript"];
// Markdown with every backslash-escaped character removed: what is left is the syntax
// a renderer would actually act on (an escaped "[" or ":" is plain text).
const live = (md) => md.replace(/\\[\s\S]/g, "");
// The text a reader sees: escapes resolved to the characters they stand for.
const shown = (md) => md.replace(/\\([\s\S])/g, "$1");
// Targets of every live inline link `](target)`.
const linkTargets = (md) => [...live(md).matchAll(/\]\(([^)]*)\)/g)].map((m) => m[1]);
// Any other way to get a link: reference style, <autolink>, or a bare scheme://host.
const strayLinks = (md) => live(md).match(/\]\[|<[^>\s]*>|[a-z][a-z0-9+.-]*:\/\/|\bwww\./i);

function assertTooltipInert(tooltip, payloadMarker) {
  assert.deepStrictEqual(tooltip.isTrusted, { enabledCommands: OWN_COMMANDS }, "trust must be limited to own commands");
  assert.deepStrictEqual(
    linkTargets(tooltip.value),
    OWN_COMMANDS.map((c) => "command:" + c),
    "only the two own links may exist: " + tooltip.value
  );
  assert.strictEqual(strayLinks(tooltip.value), null, "no autolink or reference link may survive: " + tooltip.value);
  assert.ok(shown(tooltip.value).includes(payloadMarker), "payload text must still be shown, inert: " + tooltip.value);
}

item = render({ tokens: 2500 });
assertTooltipInert(item.tooltip, "skillshop");
console.log("[PASS] tooltip trusts only the extension's own two commands");

item = render({
  tokens: 2500,
  folder: { uri: { fsPath: "d:\\evil" }, name: "[x](command:acm.test.inert) [y](https://example.invalid/)" }
});
assertTooltipInert(item.tooltip, "command:acm");
console.log("[PASS] a workspace folder name cannot inject a link into the tooltip");

item = render({
  tokens: 2500,
  folder: { uri: { fsPath: "d:\\evil" }, name: "a|b\n[x](command:acm.test.inert)" }
});
assertTooltipInert(item.tooltip, "command:acm");
assert.ok(!/\n\[x\]/.test(item.tooltip.value), "a newline in the name must not start a new markdown line");
console.log("[PASS] pipes and newlines in a workspace folder name stay inside their table cell");

item = render({
  tokens: 2500,
  entries: [
    { source: "MODEL", type: "PLANNER_RESPONSE", content: "ok", tool_calls: [{ name: "`[y](command:acm.test.inert)`" }] },
    { source: "MODEL", type: "PLANNER_RESPONSE", content: "ok", tool_calls: [{ toolAction: "[z](https://example.invalid/)" }] }
  ]
});
assertTooltipInert(item.tooltip, "command:acm");
console.log("[PASS] tool names read from a transcript cannot inject a link into the tooltip");

item = render({
  tokens: 2500,
  folder: { uri: { fsPath: "d:\\evil" }, name: "http://localhost/x https://evil\u3002example/login www.evil.example <http://a.example>" }
});
assertTooltipInert(item.tooltip, "localhost");
assert.ok(!/(?<!\\):\/\//.test(item.tooltip.value), "no unescaped scheme separator may remain: " + item.tooltip.value);
console.log("[PASS] a bare URL in a workspace folder name is not autolinked");

item = render({
  tokens: 2500,
  entries: [{ source: "MODEL", type: "PLANNER_RESPONSE", content: "ok", tool_calls: [{ name: "http://localhost/x" }] }]
});
assertTooltipInert(item.tooltip, "localhost");
console.log("[PASS] a bare URL in a transcript tool name is not autolinked");

// The checker itself must see what it claims to see.
assert.deepStrictEqual(linkTargets("[a](command:x) \\[b\\](command:y)"), ["command:x"]);
assert.ok(strayLinks("see http://localhost/x") && strayLinks("<https://a.example>") && strayLinks("[a][b]") && strayLinks("see www.evil.example"));
assert.strictEqual(strayLinks("see http\\://localhost/x"), null);
console.log("[PASS] the link checker ignores escaped syntax and flags live links");

// --- Context limit from settings ----------------------------------------------------
// modelContextLimit can arrive as a string from workspace settings.
item = render({ tokens: 2500, config: { modelContextLimit: "20000" } });
assert.ok(item.text.includes("2.5k / 20.0k (12.5%)"), item.text);
assert.ok(item.tooltip.value.includes("/ 20,000") || item.tooltip.value.includes("/ 20.000"), item.tooltip.value);
console.log("[PASS] a numeric string context limit is coerced to a number");

for (const bad of ["abc", "", "   ", "0", "-5", 0, -1, NaN, Infinity, null, {}, "1e999"]) {
  item = render({ tokens: 2500, config: { modelContextLimit: bad } });
  assert.ok(!/NaN|Infinity/.test(item.text + item.tooltip.value), `limit ${JSON.stringify(bad)}: ${item.text}`);
  assert.ok(item.text.includes("/ 1.0M (0.3%)"), `limit ${JSON.stringify(bad)} must fall back to the default: ${item.text}`);
}
console.log("[PASS] an unusable context limit falls back to the default, never NaN%");

// --- Session matching -------------------------------------------------------------
// The matching session is OLDER than an unrelated one, so picking it proves a real
// match; picking the newest means the "latest session" fallback fired.
const MATCH = "Claude Sonnet 4.6";
const OTHER = "Gemini 3.8 Flash";
function pickedSession(workspace, matchLine) {
  const sys = (content) => ({ source: "SYSTEM", type: "INFO", content });
  const out = renderSessions({
    folder: workspace,
    sessions: [
      { id: "matching", ageSeconds: 600, entries: [sys(MATCH), matchLine] },
      { id: "newer-unrelated", ageSeconds: 0, entries: [sys(OTHER), sys("Active Document: /home/u/elsewhere/a.js")] }
    ]
  });
  return out.tooltip.value.includes(MATCH) ? "matching" : out.tooltip.value.includes(OTHER) ? "newer-unrelated" : "?";
}
const sysLine = (content) => ({ source: "SYSTEM", type: "INFO", content });
const win = { uri: { fsPath: "d:\\skillshop" }, name: "skillshop" };
const posix = { uri: { fsPath: "/home/u/proj" }, name: "proj" };

assert.strictEqual(pickedSession(win, sysLine("Active Document: D:\\skillshop\\src\\a.js")), "matching");
console.log("[PASS] windows: 'Active Document' path selects the matching session");

assert.strictEqual(pickedSession(posix, sysLine("Active Document: /home/u/proj/src/a.js")), "matching");
console.log("[PASS] posix: 'Active Document' path selects the matching session");

assert.strictEqual(pickedSession(posix, sysLine("open documents: /home/u/proj/src/a.js")), "matching");
console.log("[PASS] posix: 'open documents' path selects the matching session");

assert.strictEqual(pickedSession(posix, sysLine("indexed /home/u/proj -> proj-corpus")), "matching");
console.log("[PASS] posix: workspace mapping tag selects the matching session");

assert.strictEqual(pickedSession(posix, { source: "MODEL", content: "run", tool_calls: [{ name: "run_command", args: { Cwd: "/home/u/proj" } }] }), "matching");
console.log("[PASS] posix: Cwd attribute selects the matching session");

assert.strictEqual(pickedSession(posix, sysLine("throughput was 120 km/h -> fast")), "newer-unrelated");
console.log("[PASS] posix: a mid-token 'km/h ->' fragment is not taken as a path");

// A newline is two characters in the raw JSONL line, so a tag at the start of a line
// used to sit behind a "n" and fail the boundary check.
assert.strictEqual(pickedSession(posix, sysLine("indexed workspaces:\n/home/u/proj -> u/proj")), "matching");
console.log("[PASS] posix: a mapping tag at the start of a line selects the matching session");

assert.strictEqual(pickedSession(posix, sysLine("Active Document:\n/home/u/proj/src/a.js")), "matching");
console.log("[PASS] posix: an 'Active Document' path on its own line selects the matching session");

// --- Notifications ----------------------------------------------------------------
// showInformationMessage renders markdown links too, so the folder name stays out of it.
// The command handler is async, so this runs last and the summary line follows it.
render({
  tokens: 2500,
  folder: { uri: { fsPath: "d:\\evil" }, name: "[x](command:acm.test.inert) http://localhost/x" }
});
quickPickAction = "copyId";
messages.length = 0;
handlers["antigravityContextMeter.showDetails"]().then(() => {
  quickPickAction = null;
  assert.strictEqual(messages.length, 1, "copying the session id must show one notification");
  assert.ok(!/evil|command|localhost|\[|\]/.test(messages[0]), "notification must not echo the folder name: " + messages[0]);
  console.log("[PASS] the copy-session-id notification does not echo the workspace folder name");
  console.log("=== ALL STATUS BAR TESTS COMPLETED SUCCESSFULLY ===");
}).catch((err) => { console.error(err); process.exit(1); });
