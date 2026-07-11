import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fc from 'fast-check';
import { createSession, setToken } from '@/lib/api-client';

/**
 * Property 2: API error display
 *
 * Validates: Requirements 1.5
 *
 * For any HTTP error status code in the range [400, 599] and any non-empty error
 * message string, the frontend SHALL display that error message to the user when
 * the session creation API returns that status.
 */
describe('Property 2: API error display', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    setToken('test-token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('for any error status [400,599] and any non-empty message, createSession throws an Error containing that message', async () => {
    /**
     * Validates: Requirements 1.5
     */
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 400, max: 599 }),
        fc.string({ minLength: 1 }),
        async (statusCode, errorMessage) => {
          mockFetch.mockClear();
          mockFetch.mockResolvedValue(
            new Response(JSON.stringify({ message: errorMessage }), {
              status: statusCode,
              headers: { 'Content-Type': 'application/json' },
            })
          );

          await expect(
            createSession({ job_description_id: 'test-jd-id', language_preference: 'en' })
          ).rejects.toThrow(errorMessage);
        }
      ),
      { numRuns: 100 }
    );
  });

  it('the thrown error is an instance of Error with the server message', async () => {
    /**
     * Validates: Requirements 1.5
     */
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 400, max: 599 }),
        fc.string({ minLength: 1 }),
        async (statusCode, errorMessage) => {
          mockFetch.mockClear();
          mockFetch.mockResolvedValue(
            new Response(JSON.stringify({ message: errorMessage }), {
              status: statusCode,
              headers: { 'Content-Type': 'application/json' },
            })
          );

          try {
            await createSession({ job_description_id: 'test-jd-id', language_preference: 'en' });
            // Should not reach here
            expect.fail('createSession should have thrown');
          } catch (error) {
            expect(error).toBeInstanceOf(Error);
            expect((error as Error).message).toContain(errorMessage);
          }
        }
      ),
      { numRuns: 100 }
    );
  });
});
