---
name: ats-product-ui
description: Design system skill for enterprise ATS/HR SaaS product interfaces. Optimized for dashboards, data tables, forms, split-panel layouts, and multi-step workflows. Inspired by Ashby, Lever, Linear, and Notion product UI patterns.
---

# ATS Product UI Skill

> For dashboards, data tables, forms, multi-step product flows, and real-time interfaces.
> NOT for landing pages, marketing sites, or portfolios.

---

## 0. DESIGN PHILOSOPHY

This is an **enterprise hiring product**. Every decision optimizes for:
- **Clarity** — recruiters scan fast, information hierarchy must be instant
- **Density** — show more data without feeling cramped
- **Efficiency** — minimal clicks, clear affordances, keyboard-friendly
- **Trust** — professional, polished, zero "fun" UI that undermines credibility
- **Consistency** — same patterns everywhere, no surprises

Reference products: Ashby, Lever, Linear, Notion, GitHub, Vercel Dashboard.

---

## 1. COLOR SYSTEM

### Light Mode (default)
```
--background: #ffffff
--surface: #ffffff
--surface-raised: #f9fafb
--foreground: #111827
--muted: #6b7280
--border: #e5e7eb
--border-subtle: #f3f4f6
--accent: #0d9488 (teal-600)
--accent-hover: #0f766e (teal-700)
--accent-subtle: #ccfbf1 (teal-50)
--destructive: #dc2626
--warning: #d97706
--success: #059669
```

### Dark Mode
```
--background: #0f1117
--surface: #1a1d27
--surface-raised: #22252f
--foreground: #e5e7eb
--muted: #9ca3af
--border: #2d3140
--border-subtle: #1f2330
--accent: #2dd4bf (teal-400)
--accent-hover: #5eead4 (teal-300)
--accent-subtle: #042f2e (teal-950)
--destructive: #f87171
--warning: #fbbf24
--success: #34d399
```

### Rules
- ONE accent color (teal). Never introduce a second brand color.
- Status colors are semantic only: green=success, red=error, yellow=warning, blue=info.
- Never use gradients on UI elements. Flat, solid colors only.
- Borders are `1px solid var(--border)`. Never thicker unless focus ring.
- Background hierarchy: background → surface → surface-raised. Max 3 levels.

---

## 2. TYPOGRAPHY

### Font Stack
- **Primary**: `Inter` — the standard for product SaaS UI
- **Mono**: `JetBrains Mono` or `Geist Mono` — for code, IDs, timestamps

### Scale (strict)
```
text-xs:   12px / 16px (labels, meta, timestamps)
text-sm:   14px / 20px (body, table cells, form inputs)
text-base: 16px / 24px (section descriptions only)
text-lg:   18px / 28px (page titles)
text-xl:   20px / 28px (major headings, rare)
```

### Rules
- **Page titles**: `text-lg font-semibold` — never larger than 20px in product UI
- **Section headers**: `text-sm font-medium uppercase tracking-wide text-muted`
- **Body text**: `text-sm text-foreground`
- **Meta/helper**: `text-xs text-muted`
- **Never use text-2xl or larger** inside the product shell
- **Never use serif fonts** in product UI
- **Font weight**: Only use 400 (normal), 500 (medium), 600 (semibold). Never bold (700+) except score numbers.
- **Letter spacing**: Only use `tracking-wide` on uppercase labels. Never on body text.

---

## 3. SPACING & LAYOUT

### Base unit: 4px
```
gap-1:  4px    (inline elements)
gap-2:  8px    (related items)
gap-3:  12px   (form fields)
gap-4:  16px   (sections)
gap-6:  24px   (major sections)
gap-8:  32px   (page-level)
```

### Page layout
- Max content width: `max-w-5xl` (1024px) for single-column pages
- Full-width tables and data grids allowed
- Sidebar: 220px fixed width
- Topbar: 56px height (h-14)
- Page padding: `p-5 lg:p-8`

### Rules
- **Never center-align** content in product pages (except empty states)
- **Left-align everything** — headings, text, buttons
- **Consistent vertical rhythm** — use `space-y-6` for page sections
- **Cards/panels**: `rounded-lg border border-border bg-surface p-5`
- **No decorative spacing** — every pixel serves information architecture

---

## 4. COMPONENTS

### Buttons
```
Primary:   bg-accent text-white rounded-md px-3.5 py-2 text-sm font-medium
Secondary: border border-border bg-surface text-foreground rounded-md px-3.5 py-2 text-sm
Ghost:     text-muted hover:text-foreground hover:bg-surface-raised rounded-md px-2.5 py-1.5 text-sm
Danger:    bg-destructive text-white rounded-md px-3.5 py-2 text-sm font-medium
```
- Button height: 36px (py-2) for standard, 32px (py-1.5) for compact
- Icon + text buttons: gap-1.5, icon size 16px
- **Never use rounded-full** on action buttons (only status badges)
- **Max label**: 3 words

### Form Inputs
```
rounded-md border border-border bg-surface px-3 py-2 text-sm
focus:ring-2 focus:ring-accent/30 focus:border-accent
```
- Label ABOVE input, always
- Label: `text-sm font-medium text-foreground mb-1.5`
- Helper text: `text-xs text-muted mt-1`
- Error: `text-xs text-destructive mt-1`
- Input height: 36px

### Tables
```
- Header: text-xs font-medium uppercase tracking-wide text-muted bg-surface-raised
- Row: border-b border-border-subtle hover:bg-surface-raised/50
- Cell padding: px-4 py-3
- Text: text-sm text-foreground
```
- Always full-width within container
- Sortable columns get a subtle icon indicator
- Clickable rows use `cursor-pointer`

### Badges / Status Pills
```
rounded-full px-2 py-0.5 text-xs font-medium
Success: bg-success/10 text-success border border-success/20
Warning: bg-warning/10 text-warning border border-warning/20
Error:   bg-destructive/10 text-destructive border border-destructive/20
Neutral: bg-muted/10 text-muted border border-border
```

### Cards
```
rounded-lg border border-border bg-surface p-5
```
- No shadows unless elevated (modals, dropdowns)
- Never stack more than 2 border levels

### Empty States
- Centered within container
- Icon (24-32px, muted color) + text-sm message + optional action button
- No illustrations or decorative elements

---

## 5. NAVIGATION

### Sidebar
- Width: 220px (w-56)
- Background: bg-surface with border-r border-border
- Nav items: `rounded-md px-3 py-2 text-[13px] font-medium`
- Active: `bg-accent/8 text-accent`
- Inactive: `text-muted hover:text-foreground hover:bg-foreground/4`
- Icons: 18px, weight regular (active: fill)
- One level only — no nested nav in sidebar

### Topbar
- Height: 56px (h-14)
- Background: bg-surface border-b border-border
- Logo: small icon (28px) + text-sm font-semibold
- Right side: user info + actions, text-[13px]

---

## 6. MOTION & INTERACTION

### Rules
- **No decorative animations**. Motion is functional only.
- Page transitions: none (instant navigation)
- Loading states: subtle spinner (16-24px) + text message
- Skeleton loaders: `animate-pulse bg-foreground/5 rounded` matching final layout shape
- Toasts: slide in from top-right, auto-dismiss 5s
- Modals: fade backdrop + scale content (200ms)
- Hover states: `transition-colors` only (no transform, no scale)
- **Never use parallax, scroll-driven animations, or physics-based motion**

### Focus
- `focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2`
- Ring offset matches container background

---

## 7. DATA VISUALIZATION

- Score displays: circular progress (SVG) or horizontal bar
- Colors: use semantic palette (green/yellow/red for performance)
- Keep charts minimal — no 3D, no gradients, no decorative elements
- Label directly on/near the data — no separate legends when avoidable
- Number formatting: tabular-nums for alignment

---

## 8. ANTI-PATTERNS (never do these)

- ❌ Gradient backgrounds or text
- ❌ Glassmorphism / backdrop-blur on product UI
- ❌ Card shadows (except modals)
- ❌ Rounded-full on containers or cards
- ❌ Asymmetric layouts in product pages
- ❌ Hero sections inside the product
- ❌ Large display typography (text-2xl+)
- ❌ Decorative illustrations
- ❌ Multiple accent colors
- ❌ Animated backgrounds or particles
- ❌ Serif fonts anywhere
- ❌ Icon-only buttons without tooltip (except established patterns like close/menu)
- ❌ Colored sidebar backgrounds
- ❌ Full-width CTAs outside of forms
- ❌ Marketing language in UI copy ("Unleash", "Revolutionary", "Next-gen")

---

## 9. RESPONSIVE

- Sidebar collapses to drawer below `lg` (1024px)
- Tables become card lists below `md` (768px) if more than 4 columns
- Forms remain single-column always
- Split panels stack vertically below `md`
- Min touch target: 44px on mobile

---

## 10. ACCESSIBILITY

- All interactive elements must have visible focus indicators
- Color contrast: WCAG AA minimum (4.5:1 body, 3:1 large text)
- Status conveyed by icon + text, never color alone
- Form errors linked via aria-describedby
- Loading states announced via aria-live
- Skip navigation link on every page
- `prefers-reduced-motion` respected globally
