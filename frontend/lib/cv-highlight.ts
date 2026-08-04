/**
 * Highlight skill/term occurrences in CV text for HR evidence mapping.
 */

export function skillNeedles(term: string): string[] {
  const key = term.trim().toLowerCase();
  const aliases: Record<string, string[]> = {
    k8s: ['kubernetes', 'k8s'],
    kubernetes: ['kubernetes', 'k8s'],
    'node.js': ['node.js', 'nodejs', 'node'],
    nodejs: ['node.js', 'nodejs', 'node'],
    nestjs: ['nestjs', 'nest.js', 'nest'],
    postgresql: ['postgresql', 'postgres'],
    postgres: ['postgresql', 'postgres'],
    'gitlab ci': ['gitlab ci', 'gitlab ci/cd', 'gitlab-ci'],
    'gitlab ci/cd': ['gitlab ci', 'gitlab ci/cd', 'gitlab-ci'],
    'restful api': ['restful api', 'restful apis', 'rest api', 'rest apis'],
    'restful apis': ['restful api', 'restful apis', 'rest api', 'rest apis'],
    microservices: ['microservices', 'microservice'],
    typescript: ['typescript'],
  };
  return aliases[key] ?? [key];
}

/** Escape a string for use inside a RegExp. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Strip ellipsis / padding from LLM evidence clips for CV substring search. */
export function normalizeEvidenceNeedle(evidence: string): string {
  return evidence.replace(/^[….\s]+|[….\s]+$/g, '').trim();
}

/**
 * Locate an evidence quote (or a stable prefix) inside a CV text block.
 */
export function findEvidenceRange(
  text: string,
  evidence: string | null | undefined,
): { start: number; end: number } | null {
  const needle = normalizeEvidenceNeedle(evidence ?? '');
  if (!text || needle.length < 8) return null;

  const lower = text.toLowerCase();
  const n = needle.toLowerCase();
  let idx = lower.indexOf(n);
  if (idx >= 0) return { start: idx, end: idx + needle.length };

  for (const len of [Math.min(96, n.length), Math.min(64, n.length), 40, 24]) {
    if (n.length < len) continue;
    const prefix = n.slice(0, len);
    idx = lower.indexOf(prefix);
    if (idx >= 0) return { start: idx, end: idx + len };
  }
  return null;
}

export type HighlightSegment = {
  text: string;
  hit: boolean;
  active: boolean;
  /** True when this span is the focused evidence quote (scroll target). */
  evidence?: boolean;
};

function splitSkillOnly(
  text: string,
  terms: string[],
  activeTerm?: string | null,
): HighlightSegment[] {
  const needles = Array.from(
    new Set(
      terms
        .flatMap((t) => skillNeedles(t))
        .map((t) => t.trim())
        .filter(Boolean)
        .sort((a, b) => b.length - a.length),
    ),
  );
  if (!text) return [];
  if (needles.length === 0) {
    return [{ text, hit: false, active: false }];
  }

  const pattern = new RegExp(`(${needles.map(escapeRegex).join('|')})`, 'gi');
  const parts = text.split(pattern);
  const activeNeedles = activeTerm
    ? new Set(skillNeedles(activeTerm).map((n) => n.toLowerCase()))
    : null;

  return parts.filter(Boolean).map((part) => {
    const lower = part.toLowerCase();
    const hit = needles.some((n) => n.toLowerCase() === lower);
    const active = Boolean(activeNeedles?.has(lower));
    return { text: part, hit, active };
  });
}

/**
 * Split text into plain / highlight segments for rendering.
 * When *activeEvidence* matches this block, that quote is the primary active span.
 */
export function splitHighlightSegments(
  text: string,
  terms: string[],
  activeTerm?: string | null,
  activeEvidence?: string | null,
): HighlightSegment[] {
  if (!text) {
    return [{ text: '', hit: false, active: false }];
  }

  const range = findEvidenceRange(text, activeEvidence);
  if (range) {
    const before = text.slice(0, range.start);
    const mid = text.slice(range.start, range.end);
    const after = text.slice(range.end);
    return [
      ...splitSkillOnly(before, terms, activeTerm),
      { text: mid, hit: true, active: true, evidence: true },
      ...splitSkillOnly(after, terms, activeTerm),
    ];
  }

  return splitSkillOnly(text, terms, activeTerm);
}
