# Implementation Plan: Full Frontend Platform

## Overview

This implementation plan covers the complete frontend platform for the AI Interview application — authentication pages, profile management, CV upload, job description management, interview history dashboard, admin analytics, bilingual UI, and the app shell navigation. The implementation uses Next.js 16+ with App Router, Tailwind v4 (dark theme), Zustand stores, and the existing `apiFetch` client enhanced with token refresh logic.

## Tasks

- [x] 1. Set up foundational types, validators, and API client enhancements
  - [x] 1.1 Create frontend type definitions
    - Create `types/auth.ts` with `LoginRequest`, `RegisterRequest`, `AuthTokens` interfaces
    - Create `types/profile.ts` with `Profile`, `ProfileFormData` interfaces
    - Create `types/cv.ts` with `CvDocument`, `CvUploadResponse` interfaces
    - Create `types/history.ts` with `InterviewSessionSummary`, `InterviewSessionDetail`, `InterviewQAEntry`, `PaginatedResponse` interfaces
    - Create `types/analytics.ts` with `AnalyticsMetrics` interface
    - Create `types/i18n.ts` with `Locale` type
    - _Requirements: 5.1, 6.1, 7.1, 8.1, 9.1, 10.1, 11.1, 12.1, 13.1_

  - [x] 1.2 Implement form validation utility functions
    - Create `lib/validators.ts` with `validateEmail`, `validatePassword`, `validatePasswordsMatch`, `validatePhoneNumber`, `validateNonEmpty`, `validateMinLength`, `validateFileSize`, `validateFileType` functions
    - Implement email regex check, password min-length of 8, phone format, file size 10MB boundary
    - _Requirements: 1.7, 2.5, 3.4, 5.6, 6.6, 8.4_

  - [x] 1.3 Write property tests for validators
    - **Property 2: Email format validation**
    - **Property 3: Password match and minimum length validation**
    - **Property 7: Phone number format validation**
    - **Property 8: File size validation at 10MB boundary**
    - **Property 10: Job description minimum length validation**
    - **Validates: Requirements 1.7, 2.5, 3.4, 5.6, 6.6, 8.4**

  - [x] 1.4 Enhance `apiFetch` with token refresh logic
    - Add `getRefreshToken`, `setRefreshToken`, `clearTokens` functions to `lib/api-client.ts`
    - Implement 401 interception: attempt POST `/auth/refresh` with stored refresh token
    - On successful refresh: update stored access token and retry original request
    - On refresh failure: clear all tokens and redirect to `/login`
    - Store `redirect_after_login` path in sessionStorage before redirect
    - _Requirements: 4.1, 4.2, 4.3_

  - [x] 1.5 Write property tests for token management
    - **Property 1: Token storage round-trip**
    - **Property 4: Token refresh attempted on 401**
    - **Property 5: Retry with new token after successful refresh**
    - **Property 6: Token clear on refresh failure**
    - **Property 20: Logout clears all tokens**
    - **Validates: Requirements 1.3, 4.1, 4.2, 4.3, 14.5**

- [x] 2. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Implement i18n system and language switcher
  - [x] 3.1 Create i18n context and translation dictionaries
    - Create `lib/i18n/en.json` with English translations for all static UI text
    - Create `lib/i18n/vi.json` with Vietnamese translations for all static UI text
    - Create `lib/i18n.tsx` with `I18nProvider`, `useI18n` hook exposing `locale`, `t()`, `setLocale()`
    - Read stored locale from localStorage on mount, default to 'en' if not set
    - Update `document.documentElement.lang` attribute when locale changes
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6_

  - [x] 3.2 Write property tests for i18n
    - **Property 16: Language toggle flips locale**
    - **Property 17: Translation completeness**
    - **Property 18: Locale persistence and DOM synchronization**
    - **Validates: Requirements 13.2, 13.3, 13.4, 13.6**

  - [x] 3.3 Create LanguageSwitcher component
    - Create `components/language-switcher.tsx` with toggle button between en/vi
    - Use Phosphor globe icon, display current locale abbreviation
    - Call `setLocale` from i18n context on click
    - _Requirements: 13.1, 13.2_

- [x] 4. Implement authentication stores and pages
  - [x] 4.1 Create auth Zustand store
    - Create `stores/auth-store.ts` with `useAuthStore`
    - Implement `login` action: POST `/auth/login`, store tokens, decode user info
    - Implement `register` action: POST `/auth/register`
    - Implement `forgotPassword` action: POST `/auth/forgot-password`
    - Implement `logout` action: clear all tokens, redirect to `/login`
    - Implement `restoreSession`: check for existing valid token on app load
    - _Requirements: 1.2, 1.3, 1.4, 2.2, 2.3, 3.2, 3.3, 4.4, 14.5_

  - [x] 4.2 Create login page
    - Create `app/(public)/login/page.tsx` with email and password fields
    - Validate email format and non-empty password before submit (using `lib/validators.ts`)
    - Call `useAuthStore.login()` on submit
    - Show inline error on 401 response
    - Display loading state on submit button while request is in flight
    - On success, redirect to dashboard or stored `redirect_after_login` path
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 15.3_

  - [x] 4.3 Create registration page
    - Create `app/(public)/register/page.tsx` with email, password, and confirm password fields
    - Validate passwords match and minimum 8 characters using `lib/validators.ts`
    - Call `useAuthStore.register()` on submit
    - Show inline error on 409 (duplicate email)
    - Display loading state on submit button while request is in flight
    - On success, redirect to login page with success notification
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_

  - [x] 4.4 Create forgot-password page
    - Create `app/(public)/forgot-password/page.tsx` with email input field
    - Validate email format before submit
    - Call `useAuthStore.forgotPassword()` on submit
    - Display confirmation message on success
    - Show inline error on failure
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

  - [x] 4.5 Write unit tests for auth pages
    - Test login form validation and submission flow
    - Test registration form validation and error handling
    - Test forgot-password form validation
    - _Requirements: 1.1-1.7, 2.1-2.6, 3.1-3.5_

- [x] 5. Implement App Shell and route protection
  - [x] 5.1 Create AuthGuard component
    - Create `components/auth-guard.tsx` that checks for valid stored token
    - Display full-page loading indicator while checking auth state
    - Redirect to `/login` if no valid token found, storing current path for redirect
    - _Requirements: 15.1, 15.2, 15.3, 15.4_

  - [x] 5.2 Create App Shell layout with sidebar and topbar
    - Create `app/(authenticated)/layout.tsx` wrapping all authenticated routes
    - Create `components/sidebar.tsx` with navigation links: Dashboard, Profile, CV Upload, Job Descriptions, Interview
    - Conditionally show "Analytics" link for admin role users
    - Highlight active navigation link based on current route
    - Create `components/topbar.tsx` with platform logo, LanguageSwitcher, and UserMenu
    - Create `components/user-menu.tsx` with user email display and logout action
    - Implement logout: clear tokens, redirect to `/login`
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7_

  - [x] 5.3 Create mobile navigation drawer
    - Create `components/mobile-drawer.tsx` with hamburger trigger for viewports <1024px
    - Hide sidebar on mobile, show hamburger menu in topbar
    - Open slide-out drawer with same navigation links on hamburger click
    - _Requirements: 14.2_

  - [x] 5.4 Write property tests for navigation and route protection
    - **Property 19: Navigation active state**
    - **Property 21: Route protection redirect**
    - **Validates: Requirements 14.4, 15.1**

  - [x] 5.5 Write unit tests for App Shell
    - Test sidebar renders correct links based on user role
    - Test mobile drawer opens/closes
    - Test logout clears tokens
    - _Requirements: 14.1-14.7_

- [x] 6. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 7. Implement profile management
  - [x] 7.1 Create profile Zustand store
    - Create `stores/profile-store.ts` with `useProfileStore`
    - Implement `fetchProfile`: GET `/users/profile`
    - Implement `updateProfile`: PATCH `/users/profile`
    - Implement `createProfile`: POST `/users/profile`
    - Handle loading and error states
    - _Requirements: 5.2, 5.3, 5.5_

  - [x] 7.2 Create profile page
    - Create `app/(authenticated)/profile/page.tsx`
    - Fetch profile data on mount, populate form fields
    - Display form with full name, email (readonly), phone, bio, skills (tag input), experience
    - Validate non-empty full name and phone format before submit
    - Show loading indicator on save button while request is in flight
    - Display success notification on update
    - If no existing profile, submit POST on first save
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7_

  - [x] 7.3 Write unit tests for profile page
    - Test form population from fetched data
    - Test validation errors display
    - Test create vs update behavior
    - _Requirements: 5.1-5.7_

- [x] 8. Implement CV upload and list
  - [x] 8.1 Create CV Zustand store
    - Create `stores/cv-store.ts` with `useCvStore`
    - Implement `fetchDocuments`: GET `/cv`
    - Implement `uploadCv`: multi-step flow (POST `/cv/upload-url` → PUT to presigned URL → POST `/cv/confirm-upload`)
    - Track `uploadProgress` state through stages: idle → requesting-url → uploading → confirming → done/error
    - Handle error at each upload stage with retry capability
    - _Requirements: 6.2, 6.3, 6.4, 6.5, 6.7, 7.1_

  - [x] 8.2 Create CV page with upload and list
    - Create `app/(authenticated)/cv/page.tsx`
    - Display file upload area accepting only PDF files
    - Validate file size (reject >10MB) and file type before initiating upload
    - Show upload progress indicator through stages
    - Fetch and display list of uploaded CVs with filename, upload date, and status
    - Show animated progress indicator for "processing" status
    - Show success badge for "completed" status
    - Show failure badge with retry/delete option for "failed" status
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 7.1, 7.2, 7.3, 7.4, 7.5_

  - [x] 8.3 Write property tests for CV rendering
    - **Property 9: CV entry rendering completeness**
    - **Validates: Requirements 7.2**

  - [x] 8.4 Write unit tests for CV page
    - Test file validation (size, type)
    - Test upload progress display
    - Test error handling at each stage
    - _Requirements: 6.1-6.7, 7.1-7.5_

- [x] 9. Implement job description management
  - [x] 9.1 Create job description Zustand store
    - Create `stores/jd-store.ts` with `useJdStore`
    - Implement `fetchDescriptions`: GET `/job-descriptions`
    - Implement `fetchDescription`: GET `/job-descriptions/:id`
    - Implement `createDescription`: POST `/job-descriptions`
    - Handle loading and error states
    - _Requirements: 8.2, 9.1, 9.3, 9.4_

  - [x] 9.2 Create job descriptions list page
    - Create `app/(authenticated)/job-descriptions/page.tsx`
    - Fetch and display list of job descriptions with title, creation date, analysis status
    - Show animated progress indicator for "analyzing" status
    - Navigate to detail page on click
    - _Requirements: 9.1, 9.2, 9.3, 9.5_

  - [x] 9.3 Create job description detail page
    - Create `app/(authenticated)/job-descriptions/[id]/page.tsx`
    - Fetch and display full description text and extracted competencies (if completed)
    - Show analysis status indicator
    - _Requirements: 9.3, 9.4_

  - [x] 9.4 Create job description creation page
    - Create `app/(authenticated)/job-descriptions/new/page.tsx`
    - Display form with title and description text fields
    - Validate non-empty title and description text minimum 50 characters
    - Show loading state on submit button while request is in flight
    - On success, redirect to JD list with success notification
    - Show inline error on failure
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_

  - [x] 9.5 Write property tests for JD rendering
    - **Property 11: Job description entry rendering completeness**
    - **Validates: Requirements 9.2**

  - [x] 9.6 Write unit tests for JD pages
    - Test list rendering and navigation
    - Test creation form validation
    - Test detail page data display
    - _Requirements: 8.1-8.6, 9.1-9.5_

- [x] 10. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Implement interview history dashboard
  - [x] 11.1 Create history Zustand store
    - Create `stores/history-store.ts` with `useHistoryStore`
    - Implement `fetchHistory`: GET `/history?page=&pageSize=` with pagination
    - Implement `fetchSessionDetail`: GET `/history/:sessionId`
    - Track pagination state (page, pageSize, total, totalPages)
    - Handle loading and error states
    - _Requirements: 10.2, 10.4, 11.2_

  - [x] 11.2 Create history dashboard page
    - Create `app/(authenticated)/dashboard/page.tsx`
    - Fetch and display paginated list of past interview sessions
    - Display each entry with job description title, date, overall score, session status
    - Implement pagination controls (previous, next, page numbers)
    - Display loading skeleton while fetching
    - Navigate to detail page on session click
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_

  - [x] 11.3 Create session detail page
    - Create `app/(authenticated)/dashboard/[sessionId]/page.tsx`
    - Fetch and display full session results: overall score, duration, total questions, completion status
    - Display per-question breakdown: question text, answer transcript, individual score, AI feedback
    - Show "session not found" message with back link on 404
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5_

  - [x] 11.4 Write property tests for history rendering and pagination
    - **Property 12: History session entry rendering completeness**
    - **Property 13: Pagination controls correctness**
    - **Property 14: Session detail completeness**
    - **Validates: Requirements 10.3, 10.5, 11.3, 11.4**

  - [x] 11.5 Write unit tests for history pages
    - Test pagination navigation
    - Test loading skeleton display
    - Test session detail rendering
    - Test 404 handling
    - _Requirements: 10.1-10.6, 11.1-11.5_

- [x] 12. Implement admin analytics dashboard
  - [x] 12.1 Create analytics Zustand store
    - Create `stores/analytics-store.ts` with `useAnalyticsStore`
    - Implement `fetchAnalytics`: GET `/analytics?periodStart=&periodEnd=&granularity=`
    - Default filters: last 30 days, daily granularity
    - Implement `setFilters` to update time-range parameters and re-fetch
    - Handle loading and error states
    - _Requirements: 12.2, 12.4, 12.5_

  - [x] 12.2 Create analytics dashboard page
    - Create `app/(authenticated)/admin/analytics/page.tsx`
    - Check admin role on mount; redirect non-admin users to dashboard with "access denied" notification
    - Display key metrics cards: total sessions, completed sessions, average score, average duration
    - Display time-range filter controls (start date, end date, granularity selector)
    - Re-fetch metrics when filters change
    - Show loading skeletons matching card layout while loading
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7_

  - [x] 12.3 Write property tests for analytics rendering
    - **Property 15: Analytics metrics display completeness**
    - **Validates: Requirements 12.3**

  - [x] 12.4 Write unit tests for analytics dashboard
    - Test role-based access control redirect
    - Test filter changes trigger re-fetch
    - Test loading skeleton display
    - _Requirements: 12.1-12.7_

- [x] 13. Implement responsive design and providers wiring
  - [x] 13.1 Set up root providers and layout
    - Enhance `app/providers.tsx` with AuthProvider (restoreSession on mount) and I18nProvider
    - Ensure `app/layout.tsx` applies dark class, Geist fonts, and wraps children with providers
    - Configure public route group `app/(public)/layout.tsx` (minimal layout, no App Shell)
    - _Requirements: 4.4, 13.5, 14.7, 16.2, 16.3_

  - [x] 13.2 Apply responsive styles across all pages
    - Ensure all pages render correctly from 320px to 2560px viewports
    - Stack form layouts vertically on mobile with full-width inputs
    - Apply consistent dark theme colors (bg #0a0a0a, fg #ededed, accent #3b82f6)
    - Ensure Phosphor icons used consistently across all new pages
    - Add `prefers-reduced-motion` media query support to disable animations
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6_

  - [x] 13.3 Write unit tests for responsive behavior
    - Test sidebar hides on mobile viewport
    - Test mobile drawer appears on small screens
    - Test form layout stacks vertically on mobile
    - _Requirements: 16.1, 16.5_

- [x] 14. Integration wiring and final verification
  - [x] 14.1 Wire all routes and verify navigation flow
    - Ensure all navigation links in sidebar/drawer correctly route to respective pages
    - Verify login → redirect flow (including stored redirect path)
    - Verify logout flow clears tokens and redirects
    - Verify admin route protection (analytics page)
    - Verify public routes don't show App Shell
    - _Requirements: 14.4, 14.5, 14.7, 15.1, 15.2, 15.3_

  - [x] 14.2 Write integration tests for key flows
    - Test auth flow: login → store tokens → access protected route → logout
    - Test CV upload flow: select file → presigned URL → upload → confirm
    - Test pagination flow: navigate pages → verify API calls and rendering
    - _Requirements: 1.2-1.4, 4.1-4.3, 6.2-6.5, 10.2-10.5_

- [x] 15. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- The existing interview session flow (setup → room → results) remains unchanged and moves under the `(authenticated)` route group
- All API endpoints use the real backend routes discovered in the API gateway
- TypeScript is used for all implementation files

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "1.4", "3.1"] },
    { "id": 2, "tasks": ["1.5", "3.2", "3.3", "4.1"] },
    { "id": 3, "tasks": ["4.2", "4.3", "4.4", "5.1"] },
    { "id": 4, "tasks": ["4.5", "5.2", "5.3"] },
    { "id": 5, "tasks": ["5.4", "5.5", "7.1", "8.1", "9.1", "11.1", "12.1"] },
    { "id": 6, "tasks": ["7.2", "8.2", "9.2", "9.3", "9.4", "11.2", "11.3", "12.2", "13.1"] },
    { "id": 7, "tasks": ["7.3", "8.3", "8.4", "9.5", "9.6", "11.4", "11.5", "12.3", "12.4", "13.2"] },
    { "id": 8, "tasks": ["13.3", "14.1"] },
    { "id": 9, "tasks": ["14.2"] }
  ]
}
```
