// Pagination contract checks.
//
// Pagination bugs are quiet: a page is missing a row, or the same row appears twice,
// and nobody notices until a financial report reconciles to the wrong total. The
// three causes are stable sorting, bounded page size, and a cursor that carries
// every column the sort depends on.
//
// This reads a declared contract. It cannot see the SQL, so it cannot tell you that
// your `ORDER BY created_at` ties on rows inserted in the same millisecond — only that
// you did not name a tiebreaker. The README says so.

const STRATEGIES = new Set(["offset", "page", "cursor", "keyset"]);

export function normaliseEndpoint(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError("endpoint must be an object");
  const path = raw.path ?? raw.name;
  if (typeof path !== "string" || path.trim() === "") throw new TypeError("endpoint has no path");

  const strategy = String(raw.strategy ?? "offset").toLowerCase();
  if (!STRATEGIES.has(strategy)) throw new TypeError(`${path}: strategy must be one of ${[...STRATEGIES].join(", ")}`);

  const sortKeys = raw.sort_keys ?? raw.sortKeys ?? [];
  if (!Array.isArray(sortKeys)) throw new TypeError(`${path}: sort_keys must be an array`);
  const cursorFields = raw.cursor_fields ?? raw.cursorFields ?? [];
  if (!Array.isArray(cursorFields)) throw new TypeError(`${path}: cursor_fields must be an array`);

  const limit = raw.default_limit ?? raw.defaultLimit ?? null;
  const maxLimit = raw.max_limit ?? raw.maxLimit ?? null;
  if (limit !== null && !(Number.isFinite(limit) && limit > 0)) throw new TypeError(`${path}: default_limit must be positive`);
  if (maxLimit !== null && !(Number.isFinite(maxLimit) && maxLimit > 0)) throw new TypeError(`${path}: max_limit must be positive`);

  return {
    path,
    strategy,
    sortKeys: sortKeys.map(String),
    cursorFields: cursorFields.map(String),
    defaultLimit: limit,
    maxLimit,
    hasTotalCount: raw.has_total_count === true || raw.hasTotalCount === true,
  };
}

const isOffset = (e) => e.strategy === "offset" || e.strategy === "page";
const isCursor = (e) => e.strategy === "cursor" || e.strategy === "keyset";

export const RULES = [
  {
    id: "G001",
    severity: "high",
    title: "Offset pagination with no sort key",
    test(e) {
      if (!isOffset(e)) return null;
      if (e.sortKeys.length > 0) return null;
      return "offset without an explicit ORDER BY lets the database return rows in any order between pages, so rows are skipped or repeated";
    },
    fix: "Order by a unique key (or a key plus a tiebreaker) and keep that order for every page.",
  },
  {
    id: "G002",
    severity: "high",
    title: "No maximum page size",
    test(e) {
      if (e.maxLimit !== null) return null;
      return "no max_limit is declared, so a caller can ask for the whole table in one request";
    },
    fix: "Cap the page size (commonly 100) and reject or clamp larger requests.",
  },
  {
    id: "G003",
    severity: "medium",
    title: "Default page size exceeds the maximum",
    test(e) {
      if (e.defaultLimit === null || e.maxLimit === null) return null;
      if (e.defaultLimit <= e.maxLimit) return null;
      return `default_limit ${e.defaultLimit} is larger than max_limit ${e.maxLimit}, so the default is already over the cap`;
    },
    fix: "Make the default smaller than the cap, or remove one of them.",
  },
  {
    id: "G004",
    severity: "medium",
    title: "Cursor does not carry every sort key",
    test(e) {
      if (!isCursor(e)) return null;
      const missing = e.sortKeys.filter((k) => !e.cursorFields.includes(k));
      if (missing.length === 0) return null;
      return `sort uses ${e.sortKeys.join(", ")} but the cursor only carries ${e.cursorFields.join(", ") || "nothing"}`;
    },
    fix: "Include every sort column in the cursor, and compare them together when resuming.",
  },
  {
    id: "G005",
    severity: "low",
    title: "Default page size above 100",
    test(e) {
      if (e.defaultLimit === null || e.defaultLimit <= 100) return null;
      return `default_limit is ${e.defaultLimit}, so the first request in every client is a large one`;
    },
    fix: "Default to something small (20–50) and let callers raise it up to the cap.",
  },
  {
    id: "G006",
    severity: "medium",
    title: "Cursor pagination with no declared sort order",
    test(e) {
      if (!isCursor(e)) return null;
      if (e.sortKeys.length > 0) return null;
      return "cursor pagination with no declared sort keys has no defined position to resume from";
    },
    fix: "Declare the sort keys the cursor is taken over, and make them unique or add a tiebreaker.",
  },
];

const WEIGHT = { high: 10, medium: 5, low: 2 };

export function auditEndpoints(endpoints) {
  if (!Array.isArray(endpoints)) throw new TypeError("endpoints must be an array");
  const normalised = endpoints.map((e) => (e && Array.isArray(e.sortKeys) && "maxLimit" in e ? e : normaliseEndpoint(e)));

  const findings = [];
  for (const endpoint of normalised) {
    for (const rule of RULES) {
      let message = null;
      try {
        message = rule.test(endpoint);
      } catch {
        message = null;
      }
      if (message) {
        findings.push({
          rule: rule.id,
          severity: rule.severity,
          title: rule.title,
          path: endpoint.path,
          strategy: endpoint.strategy,
          message,
          fix: rule.fix,
        });
      }
    }
  }

  return {
    schema: "pagelint/report/v1",
    endpoints: normalised.length,
    findings,
    counts: countBySeverity(findings),
    score: scoreOf(findings),
    pass: findings.every((f) => f.severity !== "high"),
  };
}

export function countBySeverity(findings) {
  const counts = { high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity] += 1;
  return counts;
}

export function scoreOf(findings) {
  const penalty = findings.reduce((sum, f) => sum + (WEIGHT[f.severity] ?? 0), 0);
  return Math.max(0, 100 - penalty);
}

export function formatReport(report) {
  const lines = [
    `pagelint ${report.schema} endpoints=${report.endpoints}`,
    `score=${report.score} high=${report.counts.high} medium=${report.counts.medium} low=${report.counts.low} pass=${report.pass}`,
  ];
  for (const f of report.findings) {
    lines.push(`${f.severity.toUpperCase()} ${f.rule} ${f.path} (${f.strategy}) ${f.title}`);
    lines.push(`  why: ${f.message}`);
    lines.push(`  fix: ${f.fix}`);
  }
  if (report.findings.length === 0) lines.push("no findings");
  return lines.join("\n");
}

export function ruleSummary() {
  return RULES.map((r) => ({ id: r.id, severity: r.severity, title: r.title }));
}
