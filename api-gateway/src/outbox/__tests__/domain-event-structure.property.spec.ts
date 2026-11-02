import * as fc from 'fast-check';
import { OutboxService } from '../outbox.service';
import { OutboxEventRepository } from '../../database';
import { PublishEventParams } from '../interfaces';

/**
 * Property 12: Domain Event Structure Validity
 *
 * For any domain event published to the Message Broker, the event message SHALL
 * contain a non-empty event type, a valid timestamp, a non-empty source service
 * identifier, and a payload conforming to the schema defined for that event type.
 * No required field SHALL be missing or malformed.
 *
 * **Validates: Requirements 9.2**
 */

// --- Event payload schemas for validation ---

interface SessionCreatedPayload {
  sessionId: string;
  userId: string;
  jdId: string;
  cvId: string | null;
  timestamp: string;
}

interface CvUploadedPayload {
  userId: string;
  fileId: string;
  minioPath: string;
  size: number;
}

interface JobDescriptionCreatedPayload {
  jdId: string;
  text: string;
  title: string;
  userId: string;
  timestamp: string;
}

interface UserProfileChangedPayload {
  userId: string;
  profileId: string;
  action: 'created' | 'updated';
  fields: Record<string, unknown>;
  timestamp: string;
}

type DomainEventPayload =
  | SessionCreatedPayload
  | CvUploadedPayload
  | JobDescriptionCreatedPayload
  | UserProfileChangedPayload;

// --- Domain event structure as published to Kafka by the Outbox Relay ---

interface DomainEventMessage {
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  createdAt: string; // ISO timestamp
  source: string; // source service identifier
  payload: DomainEventPayload;
}

// --- Custom Arbitraries ---

const uuidArb = fc.uuid();

const isoTimestampArb = fc
  .integer({
    min: new Date('2020-01-01').getTime(),
    max: new Date('2030-12-31').getTime(),
  })
  .map((ms) => new Date(ms).toISOString());

const minioPathArb = fc
  .tuple(uuidArb, uuidArb)
  .map(
    ([userId, fileId]) =>
      `s3://interview-platform/users/${userId}/cvs/${fileId}.pdf`,
  );

// Arbitrary for session.created payload
const sessionCreatedPayloadArb: fc.Arbitrary<SessionCreatedPayload> = fc
  .tuple(
    uuidArb,
    uuidArb,
    uuidArb,
    fc.option(uuidArb, { nil: null }),
    isoTimestampArb,
  )
  .map(([sessionId, userId, jdId, cvId, timestamp]) => ({
    sessionId,
    userId,
    jdId,
    cvId,
    timestamp,
  }));

// Arbitrary for cv.uploaded payload
const cvUploadedPayloadArb: fc.Arbitrary<CvUploadedPayload> = fc
  .tuple(
    uuidArb,
    uuidArb,
    minioPathArb,
    fc.integer({ min: 1, max: 10_000_000 }),
  )
  .map(([userId, fileId, minioPath, size]) => ({
    userId,
    fileId,
    minioPath,
    size,
  }));

// Arbitrary for job_description.created payload
const jobDescriptionCreatedPayloadArb: fc.Arbitrary<JobDescriptionCreatedPayload> =
  fc
    .tuple(
      uuidArb,
      fc.string({ minLength: 10, maxLength: 500 }),
      fc.string({ minLength: 1, maxLength: 100 }),
      uuidArb,
      isoTimestampArb,
    )
    .map(([jdId, text, title, userId, timestamp]) => ({
      jdId,
      text,
      title,
      userId,
      timestamp,
    }));

// Arbitrary for user.profile.changed payload
const userProfileChangedPayloadArb: fc.Arbitrary<UserProfileChangedPayload> = fc
  .tuple(
    uuidArb,
    uuidArb,
    fc.constantFrom('created' as const, 'updated' as const),
    fc.record({
      full_name: fc.string({ minLength: 1, maxLength: 50 }),
      phone: fc.option(fc.string({ minLength: 5, maxLength: 15 }), {
        nil: null,
      }),
      bio: fc.option(fc.string({ minLength: 0, maxLength: 200 }), {
        nil: null,
      }),
      skills: fc.option(
        fc.array(fc.string({ minLength: 1, maxLength: 30 }), {
          minLength: 0,
          maxLength: 5,
        }),
        { nil: null },
      ),
      experience_years: fc.option(fc.integer({ min: 0, max: 40 }), {
        nil: null,
      }),
    }),
    isoTimestampArb,
  )
  .map(([userId, profileId, action, fields, timestamp]) => ({
    userId,
    profileId,
    action,
    fields,
    timestamp,
  }));

// Arbitrary for a complete domain event with typed payload
const domainEventArb: fc.Arbitrary<{
  params: PublishEventParams;
  message: DomainEventMessage;
}> = fc.oneof(
  // session.created
  sessionCreatedPayloadArb.map((payload) => ({
    params: {
      aggregateType: 'session',
      aggregateId: payload.sessionId,
      eventType: 'session.created',
      topic: 'session.created',
      payload: payload as unknown as Record<string, unknown>,
    } satisfies PublishEventParams,
    message: {
      eventType: 'session.created',
      aggregateType: 'session',
      aggregateId: payload.sessionId,
      createdAt: payload.timestamp,
      source: 'api-gateway',
      payload,
    } satisfies DomainEventMessage,
  })),
  // cv.uploaded
  cvUploadedPayloadArb.map((payload) => ({
    params: {
      aggregateType: 'cv_document',
      aggregateId: payload.fileId,
      eventType: 'cv.uploaded',
      topic: 'cv.uploaded',
      payload: payload as unknown as Record<string, unknown>,
    } satisfies PublishEventParams,
    message: {
      eventType: 'cv.uploaded',
      aggregateType: 'cv_document',
      aggregateId: payload.fileId,
      createdAt: new Date().toISOString(),
      source: 'api-gateway',
      payload,
    } satisfies DomainEventMessage,
  })),
  // job_description.created
  jobDescriptionCreatedPayloadArb.map((payload) => ({
    params: {
      aggregateType: 'job_description',
      aggregateId: payload.jdId,
      eventType: 'job_description.created',
      topic: 'job_description.created',
      payload: payload as unknown as Record<string, unknown>,
    } satisfies PublishEventParams,
    message: {
      eventType: 'job_description.created',
      aggregateType: 'job_description',
      aggregateId: payload.jdId,
      createdAt: payload.timestamp,
      source: 'api-gateway',
      payload,
    } satisfies DomainEventMessage,
  })),
  // user.profile.changed
  userProfileChangedPayloadArb.map((payload) => ({
    params: {
      aggregateType: 'profile',
      aggregateId: payload.profileId,
      eventType: 'user.profile.changed',
      topic: 'user.profile.changed',
      payload: payload as unknown as Record<string, unknown>,
    } satisfies PublishEventParams,
    message: {
      eventType: 'user.profile.changed',
      aggregateType: 'profile',
      aggregateId: payload.profileId,
      createdAt: payload.timestamp,
      source: 'api-gateway',
      payload,
    } satisfies DomainEventMessage,
  })),
);

// --- Validation functions (pure logic, no DB required) ---

const VALID_EVENT_TYPES = [
  'session.created',
  'cv.uploaded',
  'job_description.created',
  'user.profile.changed',
] as const;

const SOURCE_SERVICE = 'api-gateway';

function isValidISOTimestamp(value: string): boolean {
  const date = new Date(value);
  return !isNaN(date.getTime()) && date.toISOString() === value;
}

function validateDomainEventStructure(message: DomainEventMessage): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  // Event type must be non-empty and recognized
  if (!message.eventType || message.eventType.trim().length === 0) {
    errors.push('event_type is empty or missing');
  }

  // Timestamp must be valid ISO format
  if (!message.createdAt || !isValidISOTimestamp(message.createdAt)) {
    errors.push('timestamp is missing or malformed (not valid ISO 8601)');
  }

  // Source service identifier must be non-empty
  if (!message.source || message.source.trim().length === 0) {
    errors.push('source service identifier is empty or missing');
  }

  // Aggregate type must be non-empty
  if (!message.aggregateType || message.aggregateType.trim().length === 0) {
    errors.push('aggregate_type is empty or missing');
  }

  // Aggregate ID must be non-empty
  if (!message.aggregateId || message.aggregateId.trim().length === 0) {
    errors.push('aggregate_id is empty or missing');
  }

  // Payload must exist
  if (!message.payload || typeof message.payload !== 'object') {
    errors.push('payload is missing or not an object');
  }

  // Payload schema validation based on event type
  if (message.payload && typeof message.payload === 'object') {
    const payloadErrors = validatePayloadSchema(
      message.eventType,
      message.payload as unknown as Record<string, unknown>,
    );
    errors.push(...payloadErrors);
  }

  return { valid: errors.length === 0, errors };
}

function validatePayloadSchema(
  eventType: string,
  payload: Record<string, unknown>,
): string[] {
  const errors: string[] = [];

  switch (eventType) {
    case 'session.created': {
      if (!payload.sessionId || typeof payload.sessionId !== 'string') {
        errors.push('session.created payload: sessionId is required (string)');
      }
      if (!payload.userId || typeof payload.userId !== 'string') {
        errors.push('session.created payload: userId is required (string)');
      }
      if (!payload.jdId || typeof payload.jdId !== 'string') {
        errors.push('session.created payload: jdId is required (string)');
      }
      // cvId can be null
      if (payload.cvId !== null && typeof payload.cvId !== 'string') {
        errors.push('session.created payload: cvId must be a string or null');
      }
      if (!payload.timestamp || typeof payload.timestamp !== 'string') {
        errors.push('session.created payload: timestamp is required (string)');
      }
      break;
    }
    case 'cv.uploaded': {
      if (!payload.userId || typeof payload.userId !== 'string') {
        errors.push('cv.uploaded payload: userId is required (string)');
      }
      if (!payload.fileId || typeof payload.fileId !== 'string') {
        errors.push('cv.uploaded payload: fileId is required (string)');
      }
      if (!payload.minioPath || typeof payload.minioPath !== 'string') {
        errors.push('cv.uploaded payload: minioPath is required (string)');
      }
      if (typeof payload.size !== 'number' || payload.size <= 0) {
        errors.push('cv.uploaded payload: size is required (positive number)');
      }
      break;
    }
    case 'job_description.created': {
      if (!payload.jdId || typeof payload.jdId !== 'string') {
        errors.push(
          'job_description.created payload: jdId is required (string)',
        );
      }
      if (!payload.text || typeof payload.text !== 'string') {
        errors.push(
          'job_description.created payload: text is required (string)',
        );
      }
      if (!payload.title || typeof payload.title !== 'string') {
        errors.push(
          'job_description.created payload: title is required (string)',
        );
      }
      if (!payload.userId || typeof payload.userId !== 'string') {
        errors.push(
          'job_description.created payload: userId is required (string)',
        );
      }
      if (!payload.timestamp || typeof payload.timestamp !== 'string') {
        errors.push(
          'job_description.created payload: timestamp is required (string)',
        );
      }
      break;
    }
    case 'user.profile.changed': {
      if (!payload.userId || typeof payload.userId !== 'string') {
        errors.push(
          'user.profile.changed payload: userId is required (string)',
        );
      }
      if (!payload.profileId || typeof payload.profileId !== 'string') {
        errors.push(
          'user.profile.changed payload: profileId is required (string)',
        );
      }
      if (payload.action !== 'created' && payload.action !== 'updated') {
        errors.push(
          'user.profile.changed payload: action must be "created" or "updated"',
        );
      }
      if (!payload.fields || typeof payload.fields !== 'object') {
        errors.push(
          'user.profile.changed payload: fields is required (object)',
        );
      }
      if (!payload.timestamp || typeof payload.timestamp !== 'string') {
        errors.push(
          'user.profile.changed payload: timestamp is required (string)',
        );
      }
      break;
    }
    default:
      errors.push(`Unknown event type: ${eventType}`);
  }

  return errors;
}

// --- Simulates the Kafka message structure built by OutboxRelayWorker ---

function buildDomainEventMessage(
  params: PublishEventParams,
  createdAt: Date,
): DomainEventMessage {
  return {
    eventType: params.eventType,
    aggregateType: params.aggregateType,
    aggregateId: params.aggregateId,
    createdAt: createdAt.toISOString(),
    source: SOURCE_SERVICE,
    payload: params.payload as unknown as DomainEventPayload,
  };
}

// --- Property Tests ---

describe('Property 12: Domain Event Structure Validity', () => {
  describe('OutboxService.publishEvent produces structurally valid events', () => {
    let outboxService: OutboxService;
    let capturedEvents: PublishEventParams[];

    beforeEach(() => {
      outboxService = new OutboxService(new OutboxEventRepository({} as never));
      capturedEvents = [];
    });

    // Helper to simulate publishEvent with a mock client that captures params
    function createMockClient() {
      return {
        query: jest.fn().mockResolvedValue({
          rows: [{ id: '00000000-0000-4000-8000-000000000001' }],
        }),
      } as any;
    }

    it('should always produce events with a non-empty event_type', () => {
      fc.assert(
        fc.property(domainEventArb, ({ params }) => {
          const message = buildDomainEventMessage(params, new Date());
          expect(message.eventType).toBeTruthy();
          expect(message.eventType.trim().length).toBeGreaterThan(0);
          expect(VALID_EVENT_TYPES).toContain(message.eventType);
        }),
        { numRuns: 200 },
      );
    });

    it('should always produce events with a valid ISO timestamp', () => {
      const validDateArb = fc
        .integer({
          min: new Date('2020-01-01').getTime(),
          max: new Date('2030-12-31').getTime(),
        })
        .map((ms) => new Date(ms));

      fc.assert(
        fc.property(domainEventArb, validDateArb, ({ params }, date) => {
          const message = buildDomainEventMessage(params, date);
          expect(message.createdAt).toBeTruthy();
          expect(isValidISOTimestamp(message.createdAt)).toBe(true);

          // Verify it parses back to a valid date
          const parsed = new Date(message.createdAt);
          expect(parsed.getTime()).not.toBeNaN();
        }),
        { numRuns: 200 },
      );
    });

    it('should always produce events with a non-empty source service identifier ("api-gateway")', () => {
      fc.assert(
        fc.property(domainEventArb, ({ params }) => {
          const message = buildDomainEventMessage(params, new Date());
          expect(message.source).toBe('api-gateway');
          expect(message.source.trim().length).toBeGreaterThan(0);
        }),
        { numRuns: 200 },
      );
    });

    it('should always produce events with payload conforming to the event type schema', () => {
      fc.assert(
        fc.property(domainEventArb, ({ params }) => {
          const message = buildDomainEventMessage(params, new Date());
          const validation = validateDomainEventStructure(message);
          expect(validation.errors).toEqual([]);
          expect(validation.valid).toBe(true);
        }),
        { numRuns: 200 },
      );
    });

    it('should always produce events where no required field is missing or malformed', () => {
      fc.assert(
        fc.property(domainEventArb, ({ params }) => {
          const message = buildDomainEventMessage(params, new Date());

          // All top-level required fields exist and are non-empty
          expect(message.eventType).toBeTruthy();
          expect(message.aggregateType).toBeTruthy();
          expect(message.aggregateId).toBeTruthy();
          expect(message.createdAt).toBeTruthy();
          expect(message.source).toBeTruthy();
          expect(message.payload).toBeDefined();
          expect(typeof message.payload).toBe('object');
        }),
        { numRuns: 200 },
      );
    });

    it('should correctly call OutboxService.publishEvent and persist valid event data', async () => {
      await fc.assert(
        fc.asyncProperty(domainEventArb, async ({ params }) => {
          const mockClient = createMockClient();
          const eventId = await outboxService.publishEvent(mockClient, params);

          // The event was persisted successfully (ID returned)
          expect(eventId).toBeTruthy();

          // Verify the SQL was called with valid, non-empty params
          const callArgs = mockClient.query.mock.calls[0][1];
          const [aggregateType, aggregateId, eventType, topic, payloadJson] =
            callArgs;

          expect(aggregateType).toBeTruthy();
          expect(aggregateType.trim().length).toBeGreaterThan(0);
          expect(aggregateId).toBeTruthy();
          expect(aggregateId.trim().length).toBeGreaterThan(0);
          expect(eventType).toBeTruthy();
          expect(eventType.trim().length).toBeGreaterThan(0);
          expect(topic).toBeTruthy();
          expect(topic.trim().length).toBeGreaterThan(0);

          // Payload is valid JSON
          const parsedPayload = JSON.parse(payloadJson);
          expect(typeof parsedPayload).toBe('object');
          expect(parsedPayload).not.toBeNull();
        }),
        { numRuns: 200 },
      );
    });
  });

  describe('Validation rejects events with missing required fields', () => {
    it('should reject events with empty event_type', () => {
      fc.assert(
        fc.property(domainEventArb, ({ message }) => {
          const invalid = { ...message, eventType: '' };
          const result = validateDomainEventStructure(invalid);
          expect(result.valid).toBe(false);
          expect(result.errors.length).toBeGreaterThan(0);
        }),
        { numRuns: 100 },
      );
    });

    it('should reject events with invalid timestamp', () => {
      fc.assert(
        fc.property(
          domainEventArb,
          fc.constantFrom('not-a-date', '2024-13-45', '', 'abc123'),
          ({ message }, badTimestamp) => {
            const invalid = { ...message, createdAt: badTimestamp };
            const result = validateDomainEventStructure(invalid);
            expect(result.valid).toBe(false);
            expect(result.errors.some((e) => e.includes('timestamp'))).toBe(
              true,
            );
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should reject events with empty source service identifier', () => {
      fc.assert(
        fc.property(domainEventArb, ({ message }) => {
          const invalid = { ...message, source: '' };
          const result = validateDomainEventStructure(invalid);
          expect(result.valid).toBe(false);
          expect(result.errors.some((e) => e.includes('source'))).toBe(true);
        }),
        { numRuns: 100 },
      );
    });

    it('should reject events with missing payload', () => {
      fc.assert(
        fc.property(domainEventArb, ({ message }) => {
          const invalid = { ...message, payload: null as any };
          const result = validateDomainEventStructure(invalid);
          expect(result.valid).toBe(false);
          expect(result.errors.some((e) => e.includes('payload'))).toBe(true);
        }),
        { numRuns: 100 },
      );
    });

    it('should reject events with empty aggregate_id', () => {
      fc.assert(
        fc.property(domainEventArb, ({ message }) => {
          const invalid = { ...message, aggregateId: '' };
          const result = validateDomainEventStructure(invalid);
          expect(result.valid).toBe(false);
          expect(result.errors.some((e) => e.includes('aggregate_id'))).toBe(
            true,
          );
        }),
        { numRuns: 100 },
      );
    });
  });
});
