# Requirements Document

## Introduction

This document defines requirements for the Full Frontend Platform — the complete set of frontend pages and navigation needed to synchronize the Next.js application with all existing backend API endpoints. The interview session flow (setup → room → results) is already implemented. This scope covers authentication pages, profile management, CV upload, job description management, interview history/dashboard, admin analytics, bilingual UI toggle, and the app shell navigation connecting all pages. The frontend uses Next.js 16+ with Tailwind v4 (dark theme), Geist fonts, Phosphor icons, Zustand state management, and the existing `apiFetch` client with JWT Bearer token authentication.

## Glossary

- **Frontend**: The Next.js web application providing the complete user interface for the AI Interview Platform
- **API_Gateway**: The existing backend NestJS service providing REST endpoints with JWT Bearer token authentication
- **Auth_Module**: The set of frontend pages and logic handling login, registration, password recovery, and token management
- **Profile_Page**: The frontend page allowing users to view and edit their personal information (name, phone, bio, skills, experience)
- **CV_Manager**: The frontend module handling PDF upload via presigned URL flow, listing uploaded CVs, and displaying processing status
- **JD_Manager**: The frontend module for creating job descriptions, listing existing ones, and viewing analysis status
- **History_Dashboard**: The frontend page listing past interview sessions with pagination and detailed result views
- **Analytics_Dashboard**: The admin-only frontend page displaying platform metrics with time-range filtering
- **Language_Switcher**: The UI component enabling users to toggle between Vietnamese and English throughout the application
- **App_Shell**: The persistent layout containing sidebar/topbar navigation, user menu, and language toggle that wraps all authenticated pages
- **Presigned_URL**: A time-limited URL provided by the API_Gateway for direct file upload to object storage
- **RBAC**: Role-Based Access Control; candidate role accesses profile/CV/JD/interviews, admin role additionally accesses analytics

## Requirements

### Requirement 1: User Login

**User Story:** As a platform user, I want to log in with my credentials, so that I can access my personalized dashboard and interview features.

#### Acceptance Criteria

1. THE Auth_Module SHALL display a login page with email and password input fields at the `/login` route
2. WHEN the user submits valid credentials, THE Auth_Module SHALL send a POST request to `API_Gateway /auth/login` with email and password
3. WHEN the API_Gateway returns a successful response containing access and refresh tokens, THE Auth_Module SHALL store the access token via the existing `setToken` utility and persist the refresh token securely
4. WHEN login is successful, THE Auth_Module SHALL redirect the user to the History_Dashboard page
5. IF the API_Gateway returns a 401 response, THEN THE Auth_Module SHALL display an inline error message indicating invalid credentials
6. WHILE the login request is in flight, THE Auth_Module SHALL display a loading state on the submit button and disable form submission
7. THE Auth_Module SHALL validate that email format is correct and password is non-empty before sending the request

### Requirement 2: User Registration

**User Story:** As a new user, I want to create an account, so that I can start using the interview platform.

#### Acceptance Criteria

1. THE Auth_Module SHALL display a registration page with email, password, and password confirmation fields at the `/register` route
2. WHEN the user submits the registration form with valid data, THE Auth_Module SHALL send a POST request to `API_Gateway /auth/register` with email and password
3. WHEN the API_Gateway returns a successful response, THE Auth_Module SHALL redirect the user to the login page with a success notification
4. IF the API_Gateway returns a 409 response indicating duplicate email, THEN THE Auth_Module SHALL display an inline error message indicating the email is already registered
5. THE Auth_Module SHALL validate that passwords match and meet minimum length of 8 characters before sending the request
6. WHILE the registration request is in flight, THE Auth_Module SHALL display a loading state on the submit button and disable form submission

### Requirement 3: Password Recovery

**User Story:** As a user who forgot my password, I want to request a password reset, so that I can regain access to my account.

#### Acceptance Criteria

1. THE Auth_Module SHALL display a forgot-password page with an email input field at the `/forgot-password` route
2. WHEN the user submits a valid email, THE Auth_Module SHALL send a POST request to `API_Gateway /auth/forgot-password` with the email
3. WHEN the API_Gateway returns a successful response, THE Auth_Module SHALL display a confirmation message indicating a reset link has been sent
4. THE Auth_Module SHALL validate email format before sending the request
5. IF the API_Gateway returns an error response, THEN THE Auth_Module SHALL display an inline error message describing the failure

### Requirement 4: Token Refresh and Session Persistence

**User Story:** As a logged-in user, I want my session to remain active without re-entering credentials, so that I have an uninterrupted experience.

#### Acceptance Criteria

1. WHEN the access token expires and an API request returns 401, THE Frontend SHALL attempt a token refresh by sending a POST request to `API_Gateway /auth/refresh` with the stored refresh token
2. WHEN the refresh succeeds, THE Frontend SHALL update the stored access token and retry the original failed request
3. IF the refresh request fails (invalid or expired refresh token), THEN THE Frontend SHALL clear all stored tokens and redirect the user to the login page
4. WHEN the application loads, THE Frontend SHALL check for an existing valid token and restore the authenticated session without requiring re-login

### Requirement 5: Profile View and Edit

**User Story:** As a registered user, I want to view and edit my profile information, so that I can keep my account details current for interviews.

#### Acceptance Criteria

1. THE Profile_Page SHALL display the user's current profile data (full name, email, phone number, bio, skills list, experience details) at the `/profile` route
2. WHEN the Profile_Page loads, THE Frontend SHALL send a GET request to `API_Gateway /profiles/me` and populate the form fields with the response data
3. WHEN the user edits profile fields and submits the form, THE Frontend SHALL send a PATCH request to `API_Gateway /profiles` with the modified fields
4. WHEN the API_Gateway returns a successful update response, THE Profile_Page SHALL display a success notification and update the displayed data
5. IF the user has no existing profile, THEN THE Profile_Page SHALL display an empty form and submit a POST request to `API_Gateway /profiles` on first save
6. THE Profile_Page SHALL validate that the full name field is non-empty and phone number matches a valid format before submission
7. WHILE a profile save request is in flight, THE Profile_Page SHALL display a loading indicator on the save button

### Requirement 6: CV Upload

**User Story:** As a candidate, I want to upload my CV as a PDF file, so that the AI can analyze my qualifications for interview preparation.

#### Acceptance Criteria

1. THE CV_Manager SHALL display a file upload area accepting only PDF files at the `/cv` route
2. WHEN the user selects a PDF file, THE CV_Manager SHALL send a POST request to `API_Gateway /cv/upload-request` to obtain a Presigned_URL
3. WHEN a Presigned_URL is received, THE CV_Manager SHALL upload the file directly to the presigned URL via a PUT request
4. WHEN the file upload completes, THE CV_Manager SHALL send a POST request to `API_Gateway /cv/confirm` with the file metadata to confirm the upload
5. WHEN upload confirmation succeeds, THE CV_Manager SHALL display the newly uploaded CV in the list with a "processing" status indicator
6. IF the selected file exceeds 10MB, THEN THE CV_Manager SHALL reject the upload with an inline validation message before initiating any requests
7. IF any step of the upload flow fails, THEN THE CV_Manager SHALL display an error message identifying which step failed and allow retry

### Requirement 7: CV List and Status Display

**User Story:** As a candidate, I want to see all my uploaded CVs and their processing status, so that I know which CVs are ready for use in interviews.

#### Acceptance Criteria

1. WHEN the CV page loads, THE CV_Manager SHALL send a GET request to `API_Gateway /cv` and display a list of all uploaded CVs
2. THE CV_Manager SHALL display each CV entry with its filename, upload date, and current processing status (pending, processing, completed, failed)
3. WHEN a CV has status "processing", THE CV_Manager SHALL display an animated progress indicator for that entry
4. WHEN a CV has status "completed", THE CV_Manager SHALL display a success badge on that entry
5. IF a CV has status "failed", THEN THE CV_Manager SHALL display a failure badge with the option to retry or delete

### Requirement 8: Job Description Creation

**User Story:** As a candidate or recruiter, I want to create a job description, so that the AI can generate relevant interview questions for that role.

#### Acceptance Criteria

1. THE JD_Manager SHALL display a job description creation form with title and description text fields at the `/job-descriptions/new` route
2. WHEN the user submits the form with valid data, THE JD_Manager SHALL send a POST request to `API_Gateway /job-descriptions` with title and description_text
3. WHEN the API_Gateway returns a successful response, THE JD_Manager SHALL redirect to the job descriptions list page with a success notification
4. THE JD_Manager SHALL validate that both title and description text are non-empty and description text contains at least 50 characters before submission
5. IF the API_Gateway returns an error response, THEN THE JD_Manager SHALL display an inline error message describing the failure
6. WHILE the creation request is in flight, THE JD_Manager SHALL display a loading state on the submit button

### Requirement 9: Job Description List and Status

**User Story:** As a user, I want to browse my job descriptions and see their analysis status, so that I know which descriptions are ready for interview sessions.

#### Acceptance Criteria

1. WHEN the job descriptions page loads, THE JD_Manager SHALL send a GET request to `API_Gateway /job-descriptions` and display a list at the `/job-descriptions` route
2. THE JD_Manager SHALL display each job description entry with its title, creation date, and analysis status (pending, analyzing, completed, failed)
3. WHEN the user clicks a job description entry, THE JD_Manager SHALL navigate to a detail page at `/job-descriptions/:id`
4. WHEN the detail page loads, THE JD_Manager SHALL send a GET request to `API_Gateway /job-descriptions/:id` and display the full description text and extracted competencies (if analysis is completed)
5. WHEN a job description has status "analyzing", THE JD_Manager SHALL display an animated progress indicator for that entry

### Requirement 10: Interview History List

**User Story:** As a candidate, I want to view a paginated list of my past interviews, so that I can track my interview activity and review results.

#### Acceptance Criteria

1. THE History_Dashboard SHALL display a paginated list of past interview sessions at the `/dashboard` route
2. WHEN the dashboard loads, THE Frontend SHALL send a GET request to `API_Gateway /history?page=1&pageSize=10` and render the results
3. THE History_Dashboard SHALL display each session entry with the job description title, date, overall score, and session status
4. WHEN the user navigates between pages, THE History_Dashboard SHALL send a GET request with the updated page parameter and re-render the list
5. THE History_Dashboard SHALL display pagination controls (previous, next, page numbers) reflecting the total number of pages from the API response
6. WHILE a page request is in flight, THE History_Dashboard SHALL display a loading skeleton matching the list layout

### Requirement 11: Interview Detail Results

**User Story:** As a candidate, I want to view detailed results of a specific past interview, so that I can understand my performance and areas for improvement.

#### Acceptance Criteria

1. WHEN the user clicks a session entry in the History_Dashboard, THE Frontend SHALL navigate to `/dashboard/:sessionId`
2. WHEN the detail page loads, THE Frontend SHALL send a GET request to `API_Gateway /history/:sessionId` and display the full session results
3. THE History_Dashboard SHALL display the session summary including overall score, duration, total questions, and completion status
4. THE History_Dashboard SHALL display a per-question breakdown with the question text, candidate answer transcript, individual score, and AI feedback
5. IF the API_Gateway returns a 404 response, THEN THE Frontend SHALL display a "session not found" message with a link back to the dashboard

### Requirement 12: Admin Analytics Dashboard

**User Story:** As a platform administrator, I want to view aggregated platform metrics, so that I can monitor usage and performance trends.

#### Acceptance Criteria

1. THE Analytics_Dashboard SHALL be accessible only to users with the admin role at the `/admin/analytics` route
2. WHEN the analytics page loads, THE Frontend SHALL send a GET request to `API_Gateway /analytics` with default time-range parameters (last 30 days, daily granularity)
3. THE Analytics_Dashboard SHALL display key metrics: total sessions, completed sessions, average scores, and average session duration
4. THE Analytics_Dashboard SHALL provide time-range filter controls allowing selection of start date, end date, and granularity (daily, weekly, monthly)
5. WHEN the user changes the time-range filter, THE Frontend SHALL send a new GET request with updated `periodStart`, `periodEnd`, and `granularity` query parameters and re-render metrics
6. IF a non-admin user attempts to access the analytics route, THEN THE Frontend SHALL redirect the user to the History_Dashboard with an "access denied" notification
7. WHILE metrics data is loading, THE Analytics_Dashboard SHALL display loading skeletons matching the metrics card layout

### Requirement 13: Bilingual UI Toggle (Vietnamese/English)

**User Story:** As a Vietnamese or English-speaking user, I want to switch the application language, so that I can use the platform in my preferred language.

#### Acceptance Criteria

1. THE Language_Switcher SHALL be visible in the App_Shell header on all authenticated pages
2. WHEN the user clicks the Language_Switcher, THE Frontend SHALL toggle the active locale between "en" (English) and "vi" (Vietnamese)
3. WHEN the locale changes, THE Frontend SHALL re-render all static UI text (labels, buttons, headings, messages) in the selected language without a full page reload
4. THE Frontend SHALL persist the selected language preference in local storage so that the choice is maintained across sessions
5. WHEN the application loads, THE Frontend SHALL read the stored language preference and apply it; if no preference is stored, THE Frontend SHALL default to English
6. THE Frontend SHALL update the HTML `lang` attribute to reflect the active locale

### Requirement 14: App Shell Navigation

**User Story:** As an authenticated user, I want a persistent navigation structure, so that I can easily access all platform features.

#### Acceptance Criteria

1. THE App_Shell SHALL display a sidebar navigation on desktop viewports (width greater than or equal to 1024px) containing links to: Dashboard, Profile, CV Upload, Job Descriptions, and Interview (new session)
2. THE App_Shell SHALL display a collapsible hamburger menu on mobile viewports (width less than 1024px) that opens a navigation drawer
3. THE App_Shell SHALL display a topbar containing the platform logo, Language_Switcher, and a user menu with logout action
4. WHEN the user clicks a navigation link, THE App_Shell SHALL navigate to the corresponding route and visually highlight the active link
5. WHEN the user clicks the logout action, THE Frontend SHALL clear all stored tokens and redirect to the login page
6. WHERE the user has admin role, THE App_Shell SHALL display an additional "Analytics" link in the sidebar navigation
7. THE App_Shell SHALL wrap all authenticated routes and not appear on public routes (login, register, forgot-password)

### Requirement 15: Route Protection and Authorization

**User Story:** As the platform, I want to ensure unauthenticated users cannot access protected pages, so that data and features remain secure.

#### Acceptance Criteria

1. WHEN an unauthenticated user attempts to access any route other than `/login`, `/register`, or `/forgot-password`, THE Frontend SHALL redirect the user to the `/login` page
2. THE Frontend SHALL check for a valid stored token on initial page load for all protected routes before rendering page content
3. WHEN the user completes login, THE Frontend SHALL redirect back to the originally requested route if a redirect target was stored
4. WHILE the authentication check is in progress, THE Frontend SHALL display a full-page loading indicator rather than flashing protected content

### Requirement 16: Responsive Design and Theme Consistency

**User Story:** As a user on any device, I want the platform to be visually consistent and usable, so that I have a good experience on desktop and mobile.

#### Acceptance Criteria

1. THE Frontend SHALL render all pages correctly on viewport widths from 320px to 2560px
2. THE Frontend SHALL use the existing dark theme (background #0a0a0a, foreground #ededed, accent Electric Blue #3b82f6) consistently across all new pages
3. THE Frontend SHALL use Geist Sans for body text and Geist Mono for code or monospaced content on all new pages
4. THE Frontend SHALL use Phosphor icons consistently for all iconography across new pages
5. WHILE on mobile viewports, THE Frontend SHALL stack form layouts vertically and use full-width input fields
6. THE Frontend SHALL respect the `prefers-reduced-motion` media query by disabling animations for users who prefer reduced motion
