# Design Document: Full Frontend Platform

## Overview

This design covers the complete set of frontend pages and navigation for the AI Interview Platform beyond the existing interview session flow. It integrates with the existing Next.js 16+ application using Tailwind v4 (dark theme), Geist fonts, Phosphor icons, Zustand state management, and the established `apiFetch` client with JWT Bearer token authentication.

The platform expands the frontend to include:
- Authentication pages (login enhancement, registration, forgot password)
- Profile management
- CV upload and status tracking
- Job description creation and listing
- Interview history dashboard with paginated results
- Admin analytics dashboard with time-range filtering
- Bilingual UI toggle (Vietnamese/English)
- App shell with persistent navigation

### Key Design Decisions

1. **Enhance existing `apiFetch` with token refresh** rather than replacing it — maintains backward compatibility with the interview session flow.
2. **Zustand stores per domain** — each feature area (auth, profile, cv, jd, history, analytics) gets its own store, following the existing `interview-session-store.ts` pattern.
3. **App Router layout nesting** — public routes (login/register/forgot-password) use a minimal layout; authenticated routes share an App Shell layout with sidebar/topbar.
4. **i18n via lightweight dictionary approach** — no heavy framework; a JSON dictionary per locale loaded client-side with a React context, matching the project's preference for minimal dependencies.
5. **Actual API endpoints from the backend** — the design uses the real controller routes discovered in the API gateway (`/auth/login`, `/auth/refresh`, `/users/profile`, `/cv/upload-url`, `/cv/confirm-upload`, `/cv`, `/job-descriptions`, `/history`, `/analytics`).

## Architecture

### Route Structure

```
app/
├── (public)/                    # Group for unauthenticated routes (no App Shell)
│   ├── login/page.tsx           # Enhanced login (replaces current)
│   ├── register/page.tsx        # Registration
│   └── forgot-password/page.tsx # Password recovery
├── (authenticated)/             # Group for routes wrapped in App Shell
│   ├── layout.tsx               # App Shell layout (sidebar + topbar)
│   ├── dashboard/
│   │   ├── page.tsx             # Interview history list
│   │   └── [sessionId]/page.tsx # Session detail results
│   ├── profile/page.tsx         # Profile view/edit
│   ├── cv/page.tsx              # CV upload + list
│   ├── job-descriptions/
│   │   ├── page.tsx             # JD list
│   │   ├── new/page.tsx         # Create JD
│   │   └── [id]/page.tsx        # JD detail
│   ├── interview/               # Existing interview session flow (moved under authenticated)
│   │   ├── setup/page.tsx
│   │   └── [sessionId]/page.tsx
│   └── admin/
│       └── analytics/page.tsx   # Admin-only analytics
├── layout.tsx                   # Root layout (fonts, dark class, providers)
├── globals.css                  # Existing theme (unchanged)
└── providers.tsx                # Enhanced with auth + i18n providers
```

### High-Level Component Diagram

```mermaid
graph TB
    subgraph "App Shell (Authenticated Layout)"
        Sidebar["Sidebar Navigation"]
        Topbar["Topbar (Logo + Language Switcher + User Menu)"]
        MainContent["Page Content"]
    end

    subgraph "Providers"
        AuthProvider["Auth Provider (token state, refresh logic)"]
        I18nProvider["I18n Provider (locale state, translations)"]
        ToastProvider["Toast Stack"]
    end

    subgraph "Stores (Zustand)"
        AuthStore["useAuthStore"]
        ProfileStore["useProfileStore"]
        CvStore["useCvStore"]
        JdStore["useJdStore"]
        HistoryStore["useHistoryStore"]
        AnalyticsStore["useAnalyticsStore"]
    end

    subgraph "API Layer"
        ApiFetch["apiFetch (enhanced with refresh)"]
        TokenManager["Token Manager (access + refresh)"]
    end

    AuthProvider --> AuthStore
    I18nProvider --> MainContent
    Sidebar --> MainContent
    Topbar --> MainContent
    AuthStore --> TokenManager
    TokenManager --> ApiFetch
    ProfileStore --> ApiFetch
    CvStore --> ApiFetch
    JdStore --> ApiFetch
    HistoryStore --> ApiFetch
    AnalyticsStore --> ApiFetch
```

## Components and Interfaces

### API Client Enhancement

The existing `apiFetch` in `lib/api-client.ts` will be enhanced with:

```typescript
// lib/api-client.ts additions
export function getRefreshToken(): string | null;
export function setRefreshToken(token: string): void;
export function clearTokens(): void;

// Enhanced apiFetch with automatic token refresh on 401
export async function apiFetch(path: string, options?: RequestInit): Promise<Response>;
```

The refresh logic intercepts 401 responses, attempts `/auth/refresh`, and retries the original request. If refresh fails, it clears tokens and redirects to `/login`.

### Auth Store

```typescript
// stores/auth-store.ts
interface AuthStore {
  isAuthenticated: boolean;
  isLoading: boolean;
  user: { email: string; roles: string[] } | null;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  forgotPassword: (email: string) => Promise<void>;
  logout: () => void;
  restoreSession: () => void;
}
```

### Profile Store

```typescript
// stores/profile-store.ts
interface ProfileStore {
  profile: Profile | null;
  isLoading: boolean;
  error: string | null;
  fetchProfile: () => Promise<void>;
  updateProfile: (data: Partial<ProfileFormData>) => Promise<void>;
  createProfile: (data: ProfileFormData) => Promise<void>;
}
```

### CV Store

```typescript
// stores/cv-store.ts
interface CvStore {
  documents: CvDocument[];
  isLoading: boolean;
  uploadProgress: 'idle' | 'requesting-url' | 'uploading' | 'confirming' | 'done' | 'error';
  error: string | null;
  fetchDocuments: () => Promise<void>;
  uploadCv: (file: File) => Promise<void>;
}
```

### Job Description Store

```typescript
// stores/jd-store.ts
interface JdStore {
  descriptions: JobDescription[];
  currentDescription: JobDescription | null;
  isLoading: boolean;
  error: string | null;
  fetchDescriptions: () => Promise<void>;
  fetchDescription: (id: string) => Promise<void>;
  createDescription: (title: string, descriptionText: string) => Promise<void>;
}
```

### History Store

```typescript
// stores/history-store.ts
interface HistoryStore {
  sessions: InterviewSessionSummary[];
  currentDetail: InterviewSessionDetail | null;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  isLoading: boolean;
  error: string | null;
  fetchHistory: (page?: number, pageSize?: number) => Promise<void>;
  fetchSessionDetail: (sessionId: string) => Promise<void>;
}
```

### Analytics Store

```typescript
// stores/analytics-store.ts
interface AnalyticsStore {
  metrics: AnalyticsMetrics | null;
  isLoading: boolean;
  error: string | null;
  filters: { periodStart: string; periodEnd: string; granularity: 'daily' | 'weekly' | 'monthly' };
  fetchAnalytics: () => Promise<void>;
  setFilters: (filters: Partial<AnalyticsStore['filters']>) => void;
}
```

### I18n System

```typescript
// lib/i18n.ts
type Locale = 'en' | 'vi';
type TranslationKey = string;
type Translations = Record<TranslationKey, string>;

interface I18nContext {
  locale: Locale;
  t: (key: TranslationKey) => string;
  setLocale: (locale: Locale) => void;
}
```

Translation files are JSON dictionaries at `lib/i18n/en.json` and `lib/i18n/vi.json`. The context reads from localStorage for persistence and updates `document.documentElement.lang`.

### App Shell Components

| Component | Purpose |
|-----------|---------|
| `AppShell` | Authenticated layout with sidebar + topbar |
| `Sidebar` | Desktop nav links, admin-conditional Analytics link |
| `MobileDrawer` | Hamburger-triggered slide-out nav for <1024px |
| `Topbar` | Logo, LanguageSwitcher, UserMenu |
| `LanguageSwitcher` | Toggle between en/vi |
| `UserMenu` | Displays user email, logout action |
| `AuthGuard` | HOC/wrapper checking token validity before rendering |

### Form Validation

Client-side validation is implemented as pure functions in `lib/validators.ts`:

```typescript
export function validateEmail(email: string): string | null;
export function validatePassword(password: string): string | null;
export function validatePasswordsMatch(password: string, confirm: string): string | null;
export function validatePhoneNumber(phone: string): string | null;
export function validateNonEmpty(value: string, fieldName: string): string | null;
export function validateMinLength(value: string, min: number, fieldName: string): string | null;
export function validateFileSize(sizeBytes: number, maxMB: number): string | null;
export function validateFileType(filename: string, allowedExtensions: string[]): string | null;
```

## Data Models

### Frontend Type Definitions

```typescript
// types/auth.ts
interface LoginRequest { email: string; password: string }
interface RegisterRequest { email: string; password: string }
interface AuthTokens { accessToken: string; refreshToken: string }

// types/profile.ts
interface Profile {
  id: string;
  user_id: string;
  full_name: string;
  phone: string | null;
  bio: string | null;
  skills: string[] | null;
  experience_years: number | null;
  created_at: string;
  updated_at: string;
}
interface ProfileFormData {
  full_name: string;
  phone: string;
  bio: string;
  skills: string[];
  experience_years: number | null;
}

// types/cv.ts
interface CvDocument {
  id: string;
  user_id: string;
  minio_path: string;
  file_size: number;
  upload_timestamp: string;
  processing_status: 'pending' | 'processing' | 'completed' | 'failed';
  structured_data: unknown | null;
  created_at: string;
}
interface CvUploadResponse {
  upload_url: string;
  file_id: string;
  minio_path: string;
  expires_in_seconds: number;
}

// types/history.ts
interface InterviewSessionSummary {
  id: string;
  job_description_id: string;
  cv_document_id: string | null;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  duration_seconds: number | null;
  overall_score: number | null;
  created_at: string;
}
interface InterviewSessionDetail extends InterviewSessionSummary {
  user_id: string;
  summary: Record<string, unknown> | null;
  questions: InterviewQAEntry[];
}
interface InterviewQAEntry {
  id: string;
  question_index: number;
  question_text: string;
  answer_text: string | null;
  score: number | null;
  feedback: Record<string, unknown> | null;
  created_at: string;
}
interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// types/analytics.ts
interface AnalyticsMetrics {
  totalSessions: number;
  completedSessions: number;
  averageScore: number;
  averageDurationSeconds: number;
  timeSeries: Array<{
    period: string;
    sessions: number;
    completedSessions: number;
    averageScore: number;
  }>;
}

// types/i18n.ts
type Locale = 'en' | 'vi';
```

### API Endpoint Mapping

| Feature | Method | Endpoint | Request Body | Response |
|---------|--------|----------|-------------|----------|
| Login | POST | `/auth/login` | `{ email, password }` | `{ accessToken, refreshToken }` |
| Refresh | POST | `/auth/refresh` | `{ refreshToken }` | `{ accessToken, refreshToken }` |
| Get Profile | GET | `/users/profile` | — | `Profile` |
| Create Profile | POST | `/users/profile` | `CreateProfileDto` | `Profile` |
| Update Profile | PATCH | `/users/profile` | `UpdateProfileDto` | `Profile` |
| Request CV Upload URL | POST | `/cv/upload-url` | `{ filename, file_size }` | `CvUploadResponse` |
| Confirm CV Upload | POST | `/cv/confirm-upload` | `{ file_id, file_size }` | `CvDocument` |
| List CVs | GET | `/cv` | — | `CvDocument[]` |
| Create JD | POST | `/job-descriptions` | `{ title, description_text }` | `JobDescription` |
| List JDs | GET | `/job-descriptions` | — | `JobDescription[]` |
| Get JD | GET | `/job-descriptions/:id` | — | `JobDescription` |
| List History | GET | `/history?page=&pageSize=` | — | `PaginatedResponse<InterviewSessionSummary>` |
| Get Session Detail | GET | `/history/:sessionId` | — | `InterviewSessionDetail` |
| Get Analytics | GET | `/analytics?periodStart=&periodEnd=&granularity=` | — | `AnalyticsMetrics` |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Token storage round-trip

*For any* valid non-empty token string, calling `setToken(token)` followed by `getToken()` SHALL return the exact same token string.

**Validates: Requirements 1.3**

### Property 2: Email format validation

*For any* string that does not match a standard email pattern (e.g., missing `@`, no domain), `validateEmail` SHALL return a non-null error message. *For any* string that matches a valid email pattern, `validateEmail` SHALL return null.

**Validates: Requirements 1.7, 3.4**

### Property 3: Password match and minimum length validation

*For any* two strings where `password !== confirmation`, `validatePasswordsMatch` SHALL return a non-null error. *For any* string with length less than 8, `validatePassword` SHALL return a non-null error. *For any* string with length >= 8, `validatePassword` SHALL return null.

**Validates: Requirements 2.5**

### Property 4: Token refresh attempted on 401

*For any* API path and request options, when `apiFetch` receives a 401 response and a refresh token is stored, the function SHALL send a POST request to `/auth/refresh` with the stored refresh token before redirecting.

**Validates: Requirements 4.1**

### Property 5: Retry with new token after successful refresh

*For any* API request that initially receives a 401 and then successfully refreshes the token, `apiFetch` SHALL retry the original request with the new access token in the Authorization header.

**Validates: Requirements 4.2**

### Property 6: Token clear on refresh failure

*For any* set of stored access and refresh tokens, when the refresh endpoint returns an error, `apiFetch` SHALL clear all tokens from storage (both access and refresh) leaving `getToken()` and `getRefreshToken()` returning null.

**Validates: Requirements 4.3**

### Property 7: Phone number format validation

*For any* string that does not match a recognized phone number pattern, `validatePhoneNumber` SHALL return a non-null error. *For any* string matching a valid phone format (digits, optional +, dashes, spaces, parentheses), `validatePhoneNumber` SHALL return null.

**Validates: Requirements 5.6**

### Property 8: File size validation at 10MB boundary

*For any* file size in bytes greater than 10 * 1024 * 1024, `validateFileSize(size, 10)` SHALL return a non-null error. *For any* file size <= 10 * 1024 * 1024, `validateFileSize(size, 10)` SHALL return null.

**Validates: Requirements 6.6**

### Property 9: CV entry rendering completeness

*For any* valid `CvDocument` object, rendering a CV list item SHALL produce output containing the document's filename (derived from minio_path), upload date (from upload_timestamp), and processing status text.

**Validates: Requirements 7.2**

### Property 10: Job description minimum length validation

*For any* string with length less than 50 characters, `validateMinLength(value, 50, 'description')` SHALL return a non-null error. *For any* string with length >= 50, it SHALL return null.

**Validates: Requirements 8.4**

### Property 11: Job description entry rendering completeness

*For any* valid `JobDescription` object, rendering a JD list item SHALL produce output containing the title, creation date, and analysis status.

**Validates: Requirements 9.2**

### Property 12: History session entry rendering completeness

*For any* valid `InterviewSessionSummary` object, rendering a history list item SHALL produce output containing the session date, overall score (or placeholder if null), and session status.

**Validates: Requirements 10.3**

### Property 13: Pagination controls correctness

*For any* pagination metadata with `totalPages >= 1`, `page >= 1`, and `page <= totalPages`: the "previous" control SHALL be disabled when `page === 1`, the "next" control SHALL be disabled when `page === totalPages`, and the displayed page numbers SHALL accurately reflect the total pages.

**Validates: Requirements 10.5**

### Property 14: Session detail completeness

*For any* valid `InterviewSessionDetail` object with a non-empty `questions` array, rendering the detail view SHALL display the overall score, duration, total questions count, completion status, AND for each question entry: the question text, answer transcript (or placeholder), individual score, and feedback.

**Validates: Requirements 11.3, 11.4**

### Property 15: Analytics metrics display completeness

*For any* valid `AnalyticsMetrics` object, rendering the analytics dashboard SHALL produce output containing the total sessions count, completed sessions count, average score, and average duration.

**Validates: Requirements 12.3**

### Property 16: Language toggle flips locale

*For any* starting locale (either 'en' or 'vi'), invoking the locale toggle SHALL change the active locale to the other value. Toggling twice SHALL restore the original locale (involution property).

**Validates: Requirements 13.2**

### Property 17: Translation completeness

*For any* translation key that exists in the English dictionary, there SHALL exist a corresponding non-empty value in the Vietnamese dictionary, and vice versa. Calling `t(key)` with either locale SHALL return a non-empty string.

**Validates: Requirements 13.3**

### Property 18: Locale persistence and DOM synchronization

*For any* locale value ('en' or 'vi'), after calling `setLocale(locale)`, reading from localStorage SHALL return that locale, AND `document.documentElement.lang` SHALL equal that locale.

**Validates: Requirements 13.4, 13.6**

### Property 19: Navigation active state

*For any* navigation item in the sidebar menu, when the current route path matches that item's href, the item SHALL have the active visual indicator (active CSS class applied). Items whose href does not match the current route SHALL NOT have the active indicator.

**Validates: Requirements 14.4**

### Property 20: Logout clears all tokens

*For any* combination of stored access token and refresh token (both non-null), calling `logout()` SHALL result in `getToken()` returning null, `getRefreshToken()` returning null, and session/localStorage being cleared of auth data.

**Validates: Requirements 14.5**

### Property 21: Route protection redirect

*For any* route path that is not in the public set (`/login`, `/register`, `/forgot-password`), attempting to access that path without a valid stored token SHALL result in a redirect to `/login`.

**Validates: Requirements 15.1**

## Error Handling

### API Error Strategy

All API calls go through `apiFetch`, which provides centralized error handling:

| HTTP Status | Behavior |
|-------------|----------|
| 401 | Attempt token refresh; on failure clear tokens and redirect to `/login` |
| 403 | Display "access denied" notification, redirect to dashboard |
| 404 | Display "not found" message with contextual back-link |
| 409 | Display specific conflict message (e.g., duplicate email) |
| 422 | Display validation error messages inline on form fields |
| 5xx | Display generic "something went wrong" toast with retry option |
| Network error | Display "connection lost" toast; no auto-retry |

### Form Validation Errors

- Client-side validation runs before API calls (fail fast)
- Validation errors display inline beneath the relevant field
- Errors clear on field focus/change
- Server-side errors (409, 422) supplement client-side validation

### Upload Error Handling

The CV upload flow has 3 stages, each with distinct error handling:
1. **Presigned URL request fails**: Toast error, allow retry
2. **File PUT to presigned URL fails**: Toast error identifying "upload failed", allow retry
3. **Confirm upload fails**: Toast error identifying "confirmation failed", allow retry

Each stage resets `uploadProgress` to `'error'` and preserves the file reference for retry.

### Session Expiry

When a refresh token is also expired (refresh returns 401):
1. Clear all tokens
2. Store current path as `redirect_after_login` in sessionStorage
3. Redirect to `/login`
4. After next successful login, redirect back to stored path

## Testing Strategy

### Dual Testing Approach

- **Property-based tests** (fast-check): Verify universal properties across generated inputs (validators, token management, rendering completeness, i18n). Minimum 100 iterations per property.
- **Example-based unit tests** (vitest + testing-library): Verify specific UI interactions, API call sequences, and conditional rendering.
- **Integration tests**: Verify multi-step flows (upload, login->redirect, pagination navigation).

### Property-Based Testing Configuration

- Library: `fast-check` (already installed)
- Runner: `vitest` with `jsdom` environment
- Location: `__tests__/properties/`
- Minimum iterations: 100 per property test
- Tag format: `Feature: full-frontend-platform, Property {N}: {title}`

### Test Organization

```
__tests__/
├── properties/
│   ├── auth-validators.property.test.ts      (Properties 2, 3, 7, 8, 10)
│   ├── token-management.property.test.ts     (Properties 1, 4, 5, 6, 20)
│   ├── rendering-completeness.property.test.ts (Properties 9, 11, 12, 14, 15)
│   ├── pagination-controls.property.test.ts   (Property 13)
│   ├── i18n.property.test.ts                  (Properties 16, 17, 18)
│   └── route-protection.property.test.ts      (Properties 19, 21)
├── unit/
│   ├── login-page.test.tsx
│   ├── register-page.test.tsx
│   ├── forgot-password-page.test.tsx
│   ├── profile-page.test.tsx
│   ├── cv-page.test.tsx
│   ├── jd-pages.test.tsx
│   ├── dashboard.test.tsx
│   ├── session-detail.test.tsx
│   ├── analytics-dashboard.test.tsx
│   ├── app-shell.test.tsx
│   └── language-switcher.test.tsx
└── integration/
    ├── auth-flow.test.tsx
    ├── cv-upload-flow.test.tsx
    └── pagination-flow.test.tsx
```

### What Property Tests Cover vs Unit Tests

| Concern | Property Tests | Unit Tests |
|---------|---------------|------------|
| Validators | All input variations | Specific examples + edge cases |
| Token management | Any token string storage/retrieval | Login/refresh flow with mocked APIs |
| Rendering | Any data shape → required fields present | Specific UI states (loading, error, empty) |
| i18n | All keys covered, locale toggle | Specific label text in specific language |
| Navigation | Active state for any route | Click interactions, mobile drawer |
| Route protection | Any protected path without token | Auth check timing, loading indicator |

