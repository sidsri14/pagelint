import test from "node:test";
import assert from "node:assert/strict";
import {
  normaliseEndpoint,
  auditEndpoints,
  countBySeverity,
  scoreOf,
  formatReport,
  ruleSummary,
} from "../src/index.js";

const hit = (endpoints, id) => auditEndpoints(endpoints).findings.filter((f) => f.rule === id).length;
const ep = (over = {}) => ({
  path: "/items",
  strategy: "offset",
  sort_keys: ["id"],
  default_limit: 20,
  max_limit: 100,
  ...over,
});

test("a sound offset contract produces no findings", () => {
  const report = auditEndpoints([ep()]);
  assert.equal(report.findings.length, 0);
  assert.equal(report.score, 100);
  assert.equal(report.pass, true);
});

test("a sound cursor contract produces no findings", () => {
  const report = auditEndpoints([
    ep({ strategy: "cursor", sort_keys: ["created_at", "id"], cursor_fields: ["created_at", "id"], default_limit: 25, max_limit: 100 }),
  ]);
  assert.equal(report.findings.length, 0);
});

test("normaliseEndpoint rejects bad input", () => {
  assert.throws(() => normaliseEndpoint({}), /no path/);
  assert.throws(() => normaliseEndpoint({ path: "/x", strategy: "magic" }), /strategy must be/);
  assert.throws(() => normaliseEndpoint({ path: "/x", sort_keys: "id" }), /must be an array/);
  assert.throws(() => normaliseEndpoint({ path: "/x", default_limit: 0 }), /positive/);
});

test("G001 flags offset pagination without a sort key", () => {
  assert.equal(hit([ep({ sort_keys: [] })], "G001"), 1);
  assert.equal(auditEndpoints([ep({ sort_keys: [] })]).pass, false);
});

test("G001 does not apply to cursor pagination", () => {
  assert.equal(hit([ep({ strategy: "cursor", sort_keys: [] })], "G001"), 0);
});

test("G002 flags a missing maximum page size", () => {
  assert.equal(hit([ep({ max_limit: null })], "G002"), 1);
  assert.equal(hit([ep({ max_limit: 50 })], "G002"), 0);
});

test("G003 flags a default larger than the maximum", () => {
  assert.equal(hit([ep({ default_limit: 200, max_limit: 100 })], "G003"), 1);
  assert.equal(hit([ep({ default_limit: 100, max_limit: 100 })], "G003"), 0);
});

test("G004 flags a cursor missing one of the sort keys", () => {
  const report = auditEndpoints([
    ep({ strategy: "cursor", sort_keys: ["created_at", "id"], cursor_fields: ["created_at"] }),
  ]);
  assert.equal(hit([ep({ strategy: "cursor", sort_keys: ["created_at", "id"], cursor_fields: ["created_at"] })], "G004"), 1);
  assert.match(report.findings.find((f) => f.rule === "G004").message, /id/);
});

test("G004 is silent when the cursor carries every key", () => {
  assert.equal(
    hit([ep({ strategy: "keyset", sort_keys: ["created_at", "id"], cursor_fields: ["id", "created_at"] })], "G004"),
    0,
  );
});

test("G005 flags a default above 100", () => {
  assert.equal(hit([ep({ default_limit: 500, max_limit: 1000 })], "G005"), 1);
  assert.equal(hit([ep({ default_limit: 50 })], "G005"), 0);
});

test("G006 flags cursor pagination with no sort order", () => {
  assert.equal(hit([ep({ strategy: "cursor", sort_keys: [], cursor_fields: [] })], "G006"), 1);
  assert.equal(hit([ep({ strategy: "cursor", sort_keys: ["id"], cursor_fields: ["id"] })], "G006"), 0);
});

test("several routes can fire on one endpoint", () => {
  const report = auditEndpoints([ep({ sort_keys: [], max_limit: null })]);
  const rules = report.findings.map((f) => f.rule).sort();
  assert.deepEqual(rules, ["G001", "G002"]);
});

test("scoring and counts follow severity weights", () => {
  assert.equal(scoreOf([]), 100);
  assert.equal(scoreOf([{ severity: "high" }]), 90);
  assert.deepEqual(countBySeverity([{ severity: "medium" }, { severity: "low" }]), { high: 0, medium: 1, low: 1 });
});

test("formatReport names the path, strategy and fix", () => {
  const text = formatReport(auditEndpoints([ep({ path: "/orders", sort_keys: [] })]));
  assert.match(text, /\/orders/);
  assert.match(text, /G001/);
  assert.match(text, /fix:/);
});

test("ruleSummary lists six rules in order", () => {
  const rules = ruleSummary();
  assert.equal(rules.length, 6);
  assert.deepEqual(rules.map((r) => r.id), ["G001", "G002", "G003", "G004", "G005", "G006"]);
});

test("invalid input throws", () => {
  assert.throws(() => auditEndpoints("nope"), TypeError);
  assert.throws(() => normaliseEndpoint(null), TypeError);
});
