/** First argument that is a non-empty string, trimmed; '' when none is. */
function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export function extractContactFromStructured(data: Record<string, unknown>) {
  let email = '';
  let phone = '';
  let fullName = firstString(data.full_name, data.name);

  const contact = data.contact_info;
  const lines: string[] = [];
  if (Array.isArray(contact)) {
    lines.push(...contact.map(String));
  } else if (typeof contact === 'string') {
    lines.push(contact);
  } else if (contact && typeof contact === 'object') {
    const obj = contact as Record<string, unknown>;
    if (typeof obj.email === 'string') email = obj.email;
    if (typeof obj.phone === 'string') phone = obj.phone;
    if (typeof obj.full_name === 'string') fullName = obj.full_name;
  }

  const phonePattern = /(\+?\d[\d\s().-]{7,}\d)/;
  const urlPattern = /https?:\/\/|www\.|linkedin|github/i;

  for (const line of lines) {
    const emailMatch = line.match(/[\w.+-]+@[\w.-]+\.\w+/);
    if (!email && emailMatch) email = emailMatch[0].toLowerCase();
    if (!phone && phonePattern.test(line)) {
      phone = line.trim();
    }
    // A name line has no email/phone/URL and looks like words, not digits.
    if (
      !fullName &&
      line.length > 2 &&
      !emailMatch &&
      !phonePattern.test(line) &&
      !urlPattern.test(line) &&
      /\p{L}/u.test(line)
    ) {
      fullName = line.trim();
    }
  }

  return { email, phone, fullName };
}

export function extractSkillsFromStructured(
  data: Record<string, unknown>,
): string[] {
  const skills = data.skills;
  if (Array.isArray(skills)) {
    return skills.map((s) => String(s)).slice(0, 20);
  }
  return [];
}

const ENTITY_HOTWORD_CAP = 6;
const ENTITY_HOTWORD_MAX_LEN = 40;

/** Noise tokens from education/experience free-text lines. */
const ENTITY_STOP = new Set(
  [
    'the',
    'and',
    'of',
    'at',
    'in',
    'to',
    'for',
    'with',
    'from',
    'gpa',
    'present',
    'current',
    'remote',
    'full',
    'time',
    'part',
    'intern',
    'internship',
    'languages',
    'english',
    'vietnamese',
    'capable',
    'reading',
    'complex',
    'technical',
    'documentation',
  ].map((s) => s.toLowerCase()),
);

/**
 * Pull short school / major / company tokens from structured CV
 * education[] and experience[] free-text lines for STT priming.
 */
export function extractEntityHotwordsFromStructured(
  data: Record<string, unknown>,
  limit: number = ENTITY_HOTWORD_CAP,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const push = (raw: string) => {
    const token = raw.trim().replace(/\s+/g, ' ');
    if (!token || token.length < 2 || token.length > ENTITY_HOTWORD_MAX_LEN) {
      return;
    }
    if (/^\d/.test(token) || /^[\d./+-]+$/.test(token)) return;
    const key = token.toLowerCase();
    if (ENTITY_STOP.has(key) || seen.has(key)) return;
    seen.add(key);
    out.push(token);
  };

  const education = Array.isArray(data.education) ? data.education : [];
  for (const entry of education) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    // Typical: "Industrial University of Ho Chi Minh City (IUH) | Software Engineering | ..."
    const left = entry.split('|')[0]?.trim() ?? entry.trim();
    const paren = left.match(/\(([^)]{2,20})\)/);
    if (paren?.[1]) push(paren[1]);
    // Keep a shortened school name (first 4 significant words) for Whisper.
    const schoolWords = left
      .replace(/\([^)]*\)/g, ' ')
      .split(/[\s,]+/)
      .map((w) => w.trim())
      .filter((w) => w.length > 1 && !ENTITY_STOP.has(w.toLowerCase()));
    if (schoolWords.length > 0) {
      push(schoolWords.slice(0, 4).join(' '));
    }
    const majorPart = entry.split('|')[1]?.trim();
    if (majorPart) {
      const major = majorPart.split(/[,;(]/)[0]?.trim();
      if (major) push(major);
    }
    if (out.length >= limit) break;
  }

  const experience = Array.isArray(data.experience) ? data.experience : [];
  for (const entry of experience) {
    if (out.length >= limit) break;
    if (typeof entry !== 'string' || !entry.trim()) continue;
    // Typical: "Company | Role | Date range: ..."
    const company = entry.split('|')[0]?.trim();
    if (company) push(company.split(/[,;(]/)[0]?.trim() ?? company);
  }

  return out.slice(0, limit);
}
