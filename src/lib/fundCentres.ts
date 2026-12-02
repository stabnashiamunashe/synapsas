// Fund centres (client-safe): every project or survey is placed under one fund centre and one division.
// The list starts with the Agency's three and can be changed under Settings → Organisation → Fund centres.

export const DEFAULT_FUND_CENTRES = ["Government and Administration", "Statistical Production", "Projects"] as const;

/** The organisation's fund centres: its own list when set, otherwise the defaults. */
export function fundCentresOf(settings?: { fundCentres?: string[] } | null): string[] {
  const list = (settings?.fundCentres || []).map((s) => String(s).trim()).filter(Boolean);
  return list.length ? Array.from(new Set(list)) : [...DEFAULT_FUND_CENTRES];
}

/** The configured name matching what was sent (case and spacing are forgiven); null when it is not on the list. */
export function matchFundCentre(list: string[], value: string | null | undefined): string | null {
  const v = (value || "").trim().toLowerCase();
  return v ? list.find((x) => x.toLowerCase() === v) || null : null;
}
