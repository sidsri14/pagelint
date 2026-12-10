#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { auditEndpoints, normaliseEndpoint, formatReport, ruleSummary } from "../src/index.js";

function usage() {
  console.log(`pagelint - check pagination contracts

usage:
  pagelint check <endpoints.ndjson|endpoints.json> [--json] [--fail-on-high]
  pagelint rules
`);
}

function load(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) throw new TypeError("a JSON file must contain an array of endpoints");
    return { endpoints: parsed.map(normaliseEndpoint), errors: [] };
  }
  const endpoints = [];
  const errors = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const l = line.trim();
    if (l === "") return;
    try {
      endpoints.push(normaliseEndpoint(JSON.parse(l)));
    } catch (err) {
      errors.push({ line: i + 1, error: err.message });
    }
  });
  return { endpoints, errors };
}

const [, , command, ...rest] = process.argv;

if (command === "rules") {
  for (const r of ruleSummary()) console.log(`${r.id} ${r.severity.padEnd(6)} ${r.title}`);
  process.exit(0);
}

if (command !== "check" || rest.length === 0) {
  usage();
  process.exit(2);
}

const flags = new Set(rest.filter((a) => a.startsWith("--")));
const target = rest.find((a) => !a.startsWith("--"));
if (!target) {
  usage();
  process.exit(2);
}

let text;
try {
  text = readFileSync(target, "utf8");
} catch (err) {
  console.error(`pagelint: cannot read ${target}: ${err.message}`);
  process.exit(2);
}

let loaded;
try {
  loaded = load(text);
} catch (err) {
  console.error(`pagelint: ${err.message}`);
  process.exit(2);
}

if (loaded.endpoints.length === 0) {
  console.error(`pagelint: no usable endpoints in ${target}`);
  process.exit(2);
}

const report = { ...auditEndpoints(loaded.endpoints), file: target, parseErrors: loaded.errors };

if (flags.has("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(formatReport(report));
  if (loaded.errors.length) {
    console.log(`\nskipped ${loaded.errors.length} unparseable line(s):`);
    for (const e of loaded.errors.slice(0, 10)) console.log(`  line ${e.line}: ${e.error}`);
  }
}

process.exit(flags.has("--fail-on-high") && !report.pass ? 1 : 0);
