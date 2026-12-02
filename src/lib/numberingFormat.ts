// Reference numbers (client-safe part): one format for every document, defined by a pattern the organisation can
// change when its official numbering sequence is agreed. Until then the default applies: PREFIX-YEAR-0001.
//
// Pattern tokens:
//   {PREFIX}   the document's prefix: the workflow's own (TSA, LV, MEMO, PR, SR…), the case prefix, or the prefix
//              set below for assets, trips and notices
//   {YYYY} {YY} {MM}   year and month the number is issued
//   {SEQ} {SEQ:4}      the running number, optionally zero-padded to that many digits
// Anything else in the pattern is kept as written (letters, digits, - / . _).

export interface NumberingSettings {
  /** default "{PREFIX}-{YYYY}-{SEQ:4}" */
  pattern?: string;
  /** when the running number starts again at 1: every calendar year (default) or never */
  reset?: "YEARLY" | "NEVER";
  /** prefixes of the documents that have no workflow of their own */
  prefixes?: { asset?: string; trip?: string; notice?: string };
}

export const DEFAULT_PATTERN = "{PREFIX}-{YYYY}-{SEQ:4}";
export const DEFAULT_PREFIXES = { asset: "AST", trip: "TRP", notice: "NTC" } as const;
export const NUMBERING_TOKENS = ["{PREFIX}", "{YYYY}", "{YY}", "{MM}", "{SEQ}", "{SEQ:4}"] as const;

const TOKEN = /\{(PREFIX|YYYY|YY|MM|SEQ)(?::(\d))?\}/g;

export function numberingOf(s?: NumberingSettings | null) {
  const pattern = s?.pattern && !patternProblem(s.pattern) ? s.pattern : DEFAULT_PATTERN;
  const clean = (v: string | undefined, d: string) => (v && /^[A-Za-z0-9]{1,10}$/.test(v) ? v.toUpperCase() : d);
  return {
    pattern, reset: s?.reset === "NEVER" ? ("NEVER" as const) : ("YEARLY" as const),
    prefixes: { asset: clean(s?.prefixes?.asset, DEFAULT_PREFIXES.asset), trip: clean(s?.prefixes?.trip, DEFAULT_PREFIXES.trip), notice: clean(s?.prefixes?.notice, DEFAULT_PREFIXES.notice) },
  };
}

/** Why a pattern cannot be used; null when it is fine. */
export function patternProblem(pattern: string): string | null {
  const p = pattern.trim();
  if (!p) return "Enter a pattern";
  if (p.length > 60) return "Keep the pattern under 60 characters";
  if (!/\{PREFIX\}/.test(p)) return "The pattern must contain {PREFIX}, so different documents never share a number";
  if (!/\{SEQ(?::\d)?\}/.test(p)) return "The pattern must contain {SEQ} (the running number)";
  if ((p.match(/\{SEQ(?::\d)?\}/g) || []).length > 1) return "Use {SEQ} only once";
  const rest = p.replace(TOKEN, "");
  if (/[{}]/.test(rest)) return "Unknown token. Use {PREFIX}, {YYYY}, {YY}, {MM}, {SEQ} or {SEQ:4}";
  if (!/^[A-Za-z0-9\-/._ ]*$/.test(rest)) return "Only letters, digits, spaces and - / . _ may be used between the tokens";
  return null;
}

const fill = (pattern: string, prefix: string, date: Date, seq: (digits: number) => string) =>
  pattern.replace(TOKEN, (_m, name: string, digits?: string) => {
    switch (name) {
      case "PREFIX": return prefix.toUpperCase();
      case "YYYY": return String(date.getFullYear());
      case "YY": return String(date.getFullYear()).slice(-2);
      case "MM": return String(date.getMonth() + 1).padStart(2, "0");
      default: return seq(Number(digits) || 0);
    }
  });

/** The reference for running number `seq`. */
export function renderReference(pattern: string, prefix: string, seq: number, date = new Date()) {
  return fill(pattern, prefix, date, (digits) => String(seq).padStart(digits, "0"));
}

/** The text before and after the running number, to recognise references already issued in this format. */
export function splitAtSeq(pattern: string, prefix: string, date = new Date()) {
  const mark = "\u0000";
  const [head, tail = ""] = fill(pattern, prefix, date, () => mark).split(mark);
  return { head, tail };
}
