const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(
  __dirname,
  "..",
  "app",
  "src",
  "main",
  "assets",
  "html5",
  "system-logs-074.js",
);

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `Missing ${name}() in ${sourcePath}`);
  const openBrace = source.indexOf("{", start);
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`Unclosed ${name}() in ${sourcePath}`);
}

const source = fs.readFileSync(sourcePath, "utf8");
const context = vm.createContext({});
vm.runInContext(
  `${extractFunction(source, "normalizedType")};` +
    `${extractFunction(source, "severity")};` +
    `${extractFunction(source, "iconForSeverity")};` +
    "globalThis.classify = (log) => [normalizedType(log), severity(log), iconForSeverity(severity(log))];",
  context,
);
const classify = (log) => JSON.parse(JSON.stringify(context.classify(log)));

test("WARN aliases render as warnings", () => {
  assert.deepEqual(classify({ type: "WARN" }), ["warning", "warning", "warning-circle"]);
  assert.deepEqual(classify({ type: " WARN " }), ["warning", "warning", "warning-circle"]);
  assert.deepEqual(classify({ type: "WARNING" }), ["warning", "warning", "warning-circle"]);
});

test("info and failure severities remain distinct", () => {
  assert.deepEqual(classify({ type: "INFO" }), ["info", "info", "info"]);
  assert.deepEqual(classify({ type: "ERROR" }), ["error", "error", "x-circle"]);
  assert.deepEqual(classify({ type: "CRASH" }), ["crash", "error", "x-circle"]);
  assert.deepEqual(classify({ type: "FATAL" }), ["fatal", "error", "x-circle"]);
  assert.deepEqual(classify({ type: "SUCCESS" }), ["success", "success", "check-circle"]);
  assert.deepEqual(classify({}), ["info", "info", "info"]);
});
