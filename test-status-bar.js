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
let workspaceFolder = { uri: { fsPath: "d:\\skillshop" }, name: "skillshop" };

Module.prototype.require = function (id) {
  if (id !== "vscode") return origRequire.apply(this, arguments);
  return {
    window: {
      createStatusBarItem: () => {
        statusBarItem = { text: "", tooltip: "", backgroundColor: undefined, show() {}, dispose() {} };
        return statusBarItem;
      },
      showInformationMessage: () => {},
      showWarningMessage: () => {},
      showQuickPick: async () => null
    },
    workspace: {
      get workspaceFolders() { return [workspaceFolder]; },
      getConfiguration: () => ({ get: (key, def) => (key in settings ? settings[key] : def) }),
      openTextDocument: async () => ({}),
      name: "skillshop"
    },
    commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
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
// Targets of every unescaped markdown link `](target)` in a tooltip.
const linkTargets = (md) => [...md.matchAll(/(?<!\\)\]\(([^)]*)\)/g)].map((m) => m[1]);

function assertTooltipInert(tooltip, payloadMarker) {
  assert.deepStrictEqual(tooltip.isTrusted, { enabledCommands: OWN_COMMANDS }, "trust must be limited to own commands");
  assert.deepStrictEqual(
    linkTargets(tooltip.value),
    OWN_COMMANDS.map((c) => "command:" + c),
    "only the two own links may exist: " + tooltip.value
  );
  assert.ok(tooltip.value.includes(payloadMarker), "payload text must still be shown, inert: " + tooltip.value);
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

console.log("=== ALL STATUS BAR TESTS COMPLETED SUCCESSFULLY ===");
