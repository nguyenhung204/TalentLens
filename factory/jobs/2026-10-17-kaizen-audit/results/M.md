STATUS: DONE

# Task M: mail formatting (round 2)

Branch: `worktree-agent-aadded4b5f5bf4310` (based on `kaizen/2026-10-17` @ 07d4fda)

Commits:
- b762d32 feat(mail): single email-safe layout renderer + migration 39 system designs
- ddd1493 fix(mail): send every mail through the shared layout; add preview endpoint
- 239b279 fix(mail-ui): previews come from the gateway renderer; editor left-aligned
- 1721bbe fix(mail): legacy shells drop the stray fallback line and Georgia font

## Architecture decision: option (a), a preview endpoint
There is one renderer, in `api-gateway/src/mail/render/`:
- `renderEmail` builds the layout and returns `{html, text}`.
- `renderInvitationMail` builds invitations.
- `renderPasswordResetMail` builds the password reset mail.
- `mail-i18n.ts` holds the strings, `formatMailDate` and `MAIL_DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh'`.

The frontend calls `POST /mail/preview`, which runs the same code path as a real send. With `invite_id` it uses the real invite values.

I did not choose a shared TS module (option b). The frontend and the gateway are built from separate Docker contexts and tsconfig roots, so sharing a module would couple the two builds. With the endpoint, the frontend keeps no copy of the layout.

## Findings
| # | Finding | Result | Where | Test |
|---|---|---|---|---|
| 1 | Body centred while header/button/footer are left-aligned | FIXED | `render/email-layout.ts` (paragraphHtml); `mail-body-editor.tsx` defaults to left | `expectEmailSafe` asserts no `text-align:center` |
| 2 | Expiry date shown as raw ISO | FIXED | `render/mail-i18n.ts` formatMailDate (vi `24/10/2026 16:00`, en `Oct 24, 2026, 4:00 PM`, Asia/Ho_Chi_Minh) | `formatMailDate` spec; no-ISO assertion |
| 3 | CTA label hard-coded in Vietnamese; preview had no language | FIXED | `MAIL_STRINGS.*.inviteCta`. Language priority: command > snapshot > campaign. `BulkSendInvitationEmailDto.language`; the drawer now sends and previews `language` | system×lang specs; `mail.service.spec` bulk en |
| 4 | "Duplicate prompt" filter deleted the invitation sentence | FIXED | heuristic removed. Only a line that is exactly `{{interview_url}}` or the invite URL is dropped, and the CTA is rendered at that position | "keeps the invitation sentence…" spec |
| 5 | Georgia font breaks Vietnamese diacritics | FIXED | new shells use the system font stack. Legacy snapshots: renderer swaps Georgia for the system stack | legacy-shell spec, `not.toContain('Georgia')` |
| 6 | Seed designs not email-safe | FIXED | `buildDesignShell`: tables, `width="600"` plus `max-width:600px`, inline styles only, solid `bgcolor` before the gradient, bulletproof table button. Migration `docker/init-db/39-email-safe-system-designs.sql` | migration-39 ⇔ code sync spec; modern solid-before-gradient spec |
| 7 | Single send without a design sent text only, with no button | FIXED | uses the default layout; html and text are always both sent | `mail.service.spec` "single send without a campaign design" |
| 8 | Two duplicate fallback layouts; reset mail used a different layout | FIXED | both fallbacks removed; reset mail uses the shared layout | `auth.password-reset-mail.spec.ts` |
| 9 | Reset mail Vietnamese-only, email not escaped, no container | FIXED | bilingual compact message in the shared layout (users have no language field); address escaped | `auth.password-reset-mail.spec.ts`; render spec |
| 10 | Preview differed from the real send (org, date, `href='#'`, font, `/n` rewrite) | FIXED | preview comes from the endpoint; stored deliveries show `html_body` as sent; `normalizeBreaks` no longer rewrites `/n` | `mail.service.spec` "preview … exactly the html that bulk send stores"; `frontend/__tests__/unit/mail-render.test.ts` |
| 11 | Dead `{{content_body}}` replace in the worker; no preheader or `<title>` | FIXED | worker posts `html_body` unchanged; `ensureDocument` adds doctype, meta, `<title>` and a hidden preheader | `mail-delivery.worker.spec` payload test |

## Changes beyond the findings
- **Client `design_html` is now sanitised.** Bulk send and preview pass browser-supplied `design_html` through `sanitizeMailDesignHtml`. Before this, bulk send used it unsanitised.
- **Sanitizer allowlist gained `{{heading}}` and `{{footer}}`.** These are the new shell slots. Without them, saving a copy of a new shell would strip them.
- **Bulk drawer bug fixed.** When a template was selected, its language change triggered the default-text effect and overwrote the template's subject and body with the defaults. The default body now also includes `{{interview_url}}`.

## Migration 39
- Released versions stay immutable: the migration adds a new RELEASED version and re-points `system_mail_templates.design_version_id`.
- It only touches a system template whose current version is still the untouched seed from migration 28, checked by `md5(html)` match. Admin-edited designs, organisation designs, and campaign or custom snapshots are not touched.
- Re-running it does nothing, because the md5 no longer matches.
- **It has not been executed against Postgres.** Docker was not running. Only its content was verified, by a jest test that checks it contains exactly `buildDesignShell` × 3.

## Verification
- Render screenshots:
  - Before: `C:\Users\Maxsys\AppData\Local\Temp\claude\d--ai-interview\74cd5f55-da02-4956-8c32-0f01be0ea0b0\scratchpad\mailtest\out\`
  - After: `C:\Users\Maxsys\AppData\Local\Temp\claude\d--ai-interview\74cd5f55-da02-4956-8c32-0f01be0ea0b0\scratchpad\mailtest\out-after\` (render script `mailtest\render-after.ts`, screenshots via `mailtest\shot-after.js`)
  - The `out-after` folder has 32 PNGs at 640 and 375 px:
    - bulk-default-{vi,en}
    - bulk-sys-{professional-en,modern-vi,warm-en}
    - single-campaign-{professional-en,modern-vi,warm-en,legacy-warm-en}
    - single-nodesign-vi, bulk-edge-strip-en
    - preview-{default-en,professional-en,modern-vi,warm-en}
    - password-reset
  - I viewed them myself. Body is left-aligned, there is one localized CTA plus a fallback link, dates are formatted, Vietnamese diacritics render correctly, and the 375 px view has no overflow.
- api-gateway:
  - `npx tsc --noEmit -p tsconfig.json`: 0 errors.
  - `npm run lint -- --quiet`: 0 errors (336 warnings, all pre-existing).
  - `npx jest src/mail src/auth`: 19 suites, 227 tests passed.
  - full `npx jest`: 98 suites, 843 tests passed.
  - `src/mail/render` alone: 16 tests and 15 snapshots.
- frontend:
  - `npx tsc --noEmit`: 0 errors.
  - `npm run lint`: 0 errors (65 warnings, pre-existing).
  - `npx vitest run`: 64 files, 387 tests passed.

## rules.md checklist
- Architecture / single source: PASS. There is one renderer and the frontend has no copy of the layout.
- Scope / ownership: PASS, with one exception. I added an optional `language` field to the `bulkSendMail` input in `frontend/features/mail/api.ts`, which is outside my listed files (mail domain, one line). I did not touch RP's files (`features/candidates`, refresh-token store).
- Tests first and green: PASS. Each finding has assertions, plus snapshots per system template × language, the default layout and password reset.
- Security: PASS. Every variable and body text is escaped, the reset address is escaped, client `design_html` is sanitised, and preview iframes stay `sandbox=""`.
- File size under 500 lines: PASS. `mail.service.ts` is 395 lines and `email-layout.ts` about 270.
- No new dependencies: PASS.

## Remaining risks
1. **Migration 39 has not run on a real database** (Docker was down).
2. **System template bodies end with the CTA paragraph after the sign-off.** Migration 34 appended the link paragraph there, so the CTA renders after "Best regards / name". The content is unchanged; a body migration could move it.
3. **Organisation designs created before this change keep their own structure.** The renderer adds doctype, meta and preheader, keeps their single CTA and swaps Georgia, but cannot make arbitrary user HTML table-based.
4. **`recruiter_name` is the recruiter's email address.** `mail.repository.findInviteDetails` selects `actor.email AS recruiter_name` (outside my scope), so the sign-off and From name show an email.
5. **Preview is a network call.** It is debounced by 300 ms and rate-limited to 120 requests/min per user. Design galleries in the wizard issue one request per card.
