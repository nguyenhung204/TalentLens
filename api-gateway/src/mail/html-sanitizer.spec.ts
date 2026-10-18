import { BadRequestException } from '@nestjs/common';
import { sanitizeMailDesignHtml } from './html-sanitizer';

const wrap = (inner: string) =>
  `<table><tr><td>${inner}{{content_body}}</td></tr></table>`;

describe('sanitizeMailDesignHtml', () => {
  it.each([
    ['nested script tag', '<scr<script>ipt>alert(1)</script>'],
    [
      'script split by an unknown placeholder',
      '<scr{{x}}ipt>alert(1)</script>',
    ],
  ])('strips a %s until stable', (_label, payload) => {
    const safe = sanitizeMailDesignHtml(wrap(payload));
    expect(safe).not.toMatch(/<\/?script/i);
  });

  it('strips an event attribute spliced around another', () => {
    const safe = sanitizeMailDesignHtml(
      wrap('<a o onclick="x"nclick="alert(1)">hi</a>'),
    );
    expect(safe).not.toMatch(/on[a-z]+\s*=/i);
  });

  it('drops prototype-named placeholders', () => {
    expect(sanitizeMailDesignHtml(wrap('{{constructor}}'))).not.toContain(
      '{{constructor}}',
    );
  });

  it('judges placeholders after tags are removed', () => {
    const safe = sanitizeMailDesignHtml(wrap('{{constr<script>uctor}}'));
    expect(safe).not.toContain('{{constructor}}');
    expect(safe).toContain('{{content_body}}');
  });

  it('keeps a placeholder split by harmless markup inert', () => {
    // `<b>` survives, so the text never forms a placeholder at render time.
    const safe = sanitizeMailDesignHtml(wrap('{{constr<b>uctor}}'));
    expect(safe).not.toContain('{{constructor}}');
  });

  it('keeps whitelisted placeholders', () => {
    expect(sanitizeMailDesignHtml(wrap('{{candidate_name}}'))).toContain(
      '{{candidate_name}}',
    );
  });

  it('rejects external resources on every call (no shared regex state)', () => {
    const external = wrap('<img src="https://evil.example/x.png">');
    for (let i = 0; i < 3; i++) {
      expect(() => sanitizeMailDesignHtml(external)).toThrow(
        BadRequestException,
      );
    }
  });
});
