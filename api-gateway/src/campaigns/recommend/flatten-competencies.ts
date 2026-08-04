/**
 * Flatten JD competencies JSONB which may be string[], objects, or
 * { skills / required_skills / tech_stack / keywords: ... }.
 */
export function flattenCompetencies(competencies: unknown): string[] {
  const out: string[] = [];

  const pushSplit = (raw: string) => {
    for (const part of raw.split(/[,;/|·•\n]+/)) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  };

  const pushObject = (obj: Record<string, unknown>) => {
    for (const key of ['name', 'skill', 'title', 'label']) {
      if (typeof obj[key] === 'string' && (obj[key] as string).trim()) {
        out.push((obj[key] as string).trim());
        return;
      }
    }
  };

  const pushArray = (arr: unknown[]) => {
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) {
        out.push(item.trim());
      } else if (item && typeof item === 'object') {
        pushObject(item as Record<string, unknown>);
      }
    }
  };

  if (competencies == null) return [];

  if (typeof competencies === 'string' && competencies.trim()) {
    pushSplit(competencies);
  } else if (Array.isArray(competencies)) {
    pushArray(competencies);
  } else if (typeof competencies === 'object') {
    const obj = competencies as Record<string, unknown>;
    for (const key of [
      'skills',
      'required_skills',
      'tech_stack',
      'keywords',
      'competencies',
    ]) {
      const val = obj[key];
      if (Array.isArray(val)) pushArray(val);
      else if (typeof val === 'string' && val.trim()) pushSplit(val);
    }
    // Also allow flat name-like fields on the root object.
    pushObject(obj);
  }

  return dedupePreserveOrder(out);
}

export function dedupePreserveOrder(items: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}
