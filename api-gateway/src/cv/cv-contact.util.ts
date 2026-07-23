export function extractContactFromStructured(data: Record<string, unknown>) {
  let email = '';
  let phone = '';
  let fullName = String(data.full_name ?? data.name ?? '').trim();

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

export function extractSkillsFromStructured(data: Record<string, unknown>): string[] {
  const skills = data.skills;
  if (Array.isArray(skills)) {
    return skills.map((s) => String(s)).slice(0, 20);
  }
  return [];
}
