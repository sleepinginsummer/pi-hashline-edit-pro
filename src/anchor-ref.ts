const BARE_ANCHOR_RE = /^[A-Za-z]{5}$/;
const NUMBERED_ANCHOR_ROW_RE = /^\s*\d+\s*[:-]?\s*│\s*([A-Za-z]{5})│/;
const ANCHOR_ROW_RE = /^([+-]?)([A-Za-z]{5})│/;
const PAREN_LINE_SUFFIX_RE = /^([A-Za-z]{5})\s*\(\s*(?:line|lines)\s+\d+(?:\s*[-–—]\s*\d+)?\s*\)$/i;

export function normalizeAnchorRef(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let candidate = raw.trim();
  if (candidate.length === 0) return undefined;

  const numbered = candidate.match(NUMBERED_ANCHOR_ROW_RE);
  if (numbered) {
    candidate = numbered[1]!;
  } else {
    const paren = candidate.match(PAREN_LINE_SUFFIX_RE);
    if (paren) {
      candidate = paren[1]!;
    } else {
      const row = candidate.match(ANCHOR_ROW_RE);
      if (row) candidate = row[2]!;
    }
  }

  if (
    candidate.length >= 2 &&
    (candidate[0] === '"' || candidate[0] === "'") &&
    candidate[candidate.length - 1] === candidate[0]
  ) {
    candidate = candidate.slice(1, -1).trim();
  }

  return BARE_ANCHOR_RE.test(candidate) ? candidate.toLowerCase() : undefined;
}
