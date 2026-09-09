import * as fc from 'fast-check';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateProfileDto } from '../dto/create-profile.dto';
import { UpdateProfileDto } from '../dto/update-profile.dto';

/**
 * Property 5: Input Validation Consistency
 *
 * For any input payload submitted for profile updates or job description creation,
 * the validation function SHALL accept the payload if and only if all required fields
 * are present and conform to their type and constraint rules. Invalid payloads SHALL
 * always be rejected with descriptive error messages, and valid payloads SHALL always
 * pass validation.
 *
 * **Validates: Requirements 2.3, 7.1**
 */
describe('Property 5: Input Validation Consistency', () => {
  // --- Custom Arbitraries ---

  // Valid phone format: matches /^\+?[0-9\s\-().]{7,50}$/
  const validPhoneArb = fc
    .tuple(
      fc.constantFrom('', '+'),
      fc.array(
        fc.constantFrom(
          '0',
          '1',
          '2',
          '3',
          '4',
          '5',
          '6',
          '7',
          '8',
          '9',
          ' ',
          '-',
          '(',
          ')',
          '.',
        ),
        { minLength: 7, maxLength: 50 },
      ),
    )
    .map(([prefix, chars]) => {
      const body = chars.join('');
      const result = prefix + body;
      // Ensure total length is within 7-50 after the optional prefix
      return result.length <= 50 ? result : result.slice(0, 50);
    })
    .filter((phone) => /^\+?[0-9\s\-().]{7,50}$/.test(phone));

  // Invalid phone format: strings that do NOT match the phone regex
  const invalidPhoneArb = fc
    .oneof(
      // Too short (less than 7 chars after optional +)
      fc.string({
        minLength: 1,
        maxLength: 5,
        unit: fc.constantFrom(...'0123456789'.split('')),
      }),
      // Contains invalid characters
      fc
        .tuple(
          fc.string({
            minLength: 7,
            maxLength: 20,
            unit: fc.constantFrom(...'0123456789'.split('')),
          }),
          fc.constantFrom('@', '#', '!', '&', '*', 'a', 'Z'),
        )
        .map(
          ([digits, invalid]) => digits.slice(0, 5) + invalid + digits.slice(5),
        ),
      // Too long (over 50 chars)
      fc.string({
        minLength: 51,
        maxLength: 60,
        unit: fc.constantFrom(...'0123456789'.split('')),
      }),
    )
    .filter((phone) => !/^\+?[0-9\s\-().]{7,50}$/.test(phone));

  // Valid full_name: non-empty string, max 255 chars
  const validFullNameArb = fc.string({ minLength: 1, maxLength: 255 });

  // Valid skills array: array of strings
  const validSkillsArb = fc.array(fc.string({ minLength: 1, maxLength: 50 }), {
    minLength: 0,
    maxLength: 10,
  });

  // Valid experience_years: integer 0-100
  const validExperienceArb = fc.integer({ min: 0, max: 100 });

  // Valid bio: any string
  const validBioArb = fc.string({ minLength: 0, maxLength: 500 });

  // Composite Arbitrary for a fully valid CreateProfileDto payload
  const validCreateProfileArb = fc.record({
    full_name: validFullNameArb,
    phone: fc.option(validPhoneArb, { nil: undefined }),
    bio: fc.option(validBioArb, { nil: undefined }),
    skills: fc.option(validSkillsArb, { nil: undefined }),
    experience_years: fc.option(validExperienceArb, { nil: undefined }),
  });

  // Composite Arbitrary for a fully valid UpdateProfileDto payload
  const validUpdateProfileArb = fc.record({
    full_name: fc.option(validFullNameArb, { nil: undefined }),
    phone: fc.option(validPhoneArb, { nil: undefined }),
    bio: fc.option(validBioArb, { nil: undefined }),
    skills: fc.option(validSkillsArb, { nil: undefined }),
    experience_years: fc.option(validExperienceArb, { nil: undefined }),
  });

  describe('CreateProfileDto - Valid payloads always pass validation', () => {
    it('should accept any payload with valid full_name and valid optional fields', async () => {
      await fc.assert(
        fc.asyncProperty(validCreateProfileArb, async (payload) => {
          const dto = plainToInstance(CreateProfileDto, payload);
          const errors = await validate(dto);
          expect(errors).toHaveLength(0);
        }),
        { numRuns: 200 },
      );
    });
  });

  describe('CreateProfileDto - Invalid payloads always fail validation', () => {
    it('should reject payloads missing full_name (required field)', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            phone: fc.option(validPhoneArb, { nil: undefined }),
            bio: fc.option(validBioArb, { nil: undefined }),
            skills: fc.option(validSkillsArb, { nil: undefined }),
            experience_years: fc.option(validExperienceArb, { nil: undefined }),
          }),
          async (payload) => {
            const dto = plainToInstance(CreateProfileDto, payload);
            const errors = await validate(dto);
            expect(errors.length).toBeGreaterThan(0);
            const fullNameError = errors.find(
              (e) => e.property === 'full_name',
            );
            expect(fullNameError).toBeDefined();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should reject payloads with empty full_name', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            full_name: fc.constant(''),
            phone: fc.option(validPhoneArb, { nil: undefined }),
            bio: fc.option(validBioArb, { nil: undefined }),
            skills: fc.option(validSkillsArb, { nil: undefined }),
            experience_years: fc.option(validExperienceArb, { nil: undefined }),
          }),
          async (payload) => {
            const dto = plainToInstance(CreateProfileDto, payload);
            const errors = await validate(dto);
            expect(errors.length).toBeGreaterThan(0);
            const fullNameError = errors.find(
              (e) => e.property === 'full_name',
            );
            expect(fullNameError).toBeDefined();
          },
        ),
        { numRuns: 50 },
      );
    });

    it('should reject payloads with full_name exceeding 255 characters', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            full_name: fc.string({ minLength: 256, maxLength: 500 }),
            phone: fc.option(validPhoneArb, { nil: undefined }),
            bio: fc.option(validBioArb, { nil: undefined }),
            skills: fc.option(validSkillsArb, { nil: undefined }),
            experience_years: fc.option(validExperienceArb, { nil: undefined }),
          }),
          async (payload) => {
            const dto = plainToInstance(CreateProfileDto, payload);
            const errors = await validate(dto);
            expect(errors.length).toBeGreaterThan(0);
            const fullNameError = errors.find(
              (e) => e.property === 'full_name',
            );
            expect(fullNameError).toBeDefined();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should reject payloads with invalid phone format', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            full_name: validFullNameArb,
            phone: invalidPhoneArb,
            bio: fc.option(validBioArb, { nil: undefined }),
            skills: fc.option(validSkillsArb, { nil: undefined }),
            experience_years: fc.option(validExperienceArb, { nil: undefined }),
          }),
          async (payload) => {
            const dto = plainToInstance(CreateProfileDto, payload);
            const errors = await validate(dto);
            expect(errors.length).toBeGreaterThan(0);
            const phoneError = errors.find((e) => e.property === 'phone');
            expect(phoneError).toBeDefined();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should reject payloads with experience_years outside 0-100 range', async () => {
      const invalidExperienceArb = fc.oneof(
        fc.integer({ min: -1000, max: -1 }),
        fc.integer({ min: 101, max: 1000 }),
      );

      await fc.assert(
        fc.asyncProperty(
          fc.record({
            full_name: validFullNameArb,
            phone: fc.option(validPhoneArb, { nil: undefined }),
            bio: fc.option(validBioArb, { nil: undefined }),
            skills: fc.option(validSkillsArb, { nil: undefined }),
            experience_years: invalidExperienceArb,
          }),
          async (payload) => {
            const dto = plainToInstance(CreateProfileDto, payload);
            const errors = await validate(dto);
            expect(errors.length).toBeGreaterThan(0);
            const expError = errors.find(
              (e) => e.property === 'experience_years',
            );
            expect(expError).toBeDefined();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should reject payloads with non-integer experience_years', async () => {
      const floatExperienceArb = fc
        .double({ min: 0.01, max: 99.99, noNaN: true })
        .filter((n) => !Number.isInteger(n));

      await fc.assert(
        fc.asyncProperty(
          fc.record({
            full_name: validFullNameArb,
            phone: fc.option(validPhoneArb, { nil: undefined }),
            bio: fc.option(validBioArb, { nil: undefined }),
            skills: fc.option(validSkillsArb, { nil: undefined }),
            experience_years: floatExperienceArb,
          }),
          async (payload) => {
            const dto = plainToInstance(CreateProfileDto, payload);
            const errors = await validate(dto);
            expect(errors.length).toBeGreaterThan(0);
            const expError = errors.find(
              (e) => e.property === 'experience_years',
            );
            expect(expError).toBeDefined();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should reject payloads with non-string items in skills array', async () => {
      const invalidSkillsArb = fc.array(
        fc.oneof(fc.integer(), fc.boolean(), fc.constant(null)),
        { minLength: 1, maxLength: 5 },
      );

      await fc.assert(
        fc.asyncProperty(
          fc.record({
            full_name: validFullNameArb,
            phone: fc.option(validPhoneArb, { nil: undefined }),
            bio: fc.option(validBioArb, { nil: undefined }),
            skills: invalidSkillsArb as unknown as fc.Arbitrary<string[]>,
            experience_years: fc.option(validExperienceArb, { nil: undefined }),
          }),
          async (payload) => {
            const dto = plainToInstance(CreateProfileDto, payload);
            const errors = await validate(dto);
            expect(errors.length).toBeGreaterThan(0);
            const skillsError = errors.find((e) => e.property === 'skills');
            expect(skillsError).toBeDefined();
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('UpdateProfileDto - Valid payloads always pass validation', () => {
    it('should accept any payload with valid optional fields', async () => {
      await fc.assert(
        fc.asyncProperty(validUpdateProfileArb, async (payload) => {
          const dto = plainToInstance(UpdateProfileDto, payload);
          const errors = await validate(dto);
          expect(errors).toHaveLength(0);
        }),
        { numRuns: 200 },
      );
    });

    it('should accept an empty payload (all fields optional)', async () => {
      const dto = plainToInstance(UpdateProfileDto, {});
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });
  });

  describe('UpdateProfileDto - Invalid payloads always fail validation', () => {
    it('should reject payloads with invalid phone format', async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            full_name: fc.option(validFullNameArb, { nil: undefined }),
            phone: invalidPhoneArb,
            bio: fc.option(validBioArb, { nil: undefined }),
            skills: fc.option(validSkillsArb, { nil: undefined }),
            experience_years: fc.option(validExperienceArb, { nil: undefined }),
          }),
          async (payload) => {
            const dto = plainToInstance(UpdateProfileDto, payload);
            const errors = await validate(dto);
            expect(errors.length).toBeGreaterThan(0);
            const phoneError = errors.find((e) => e.property === 'phone');
            expect(phoneError).toBeDefined();
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should reject payloads with experience_years outside 0-100 range', async () => {
      const invalidExperienceArb = fc.oneof(
        fc.integer({ min: -1000, max: -1 }),
        fc.integer({ min: 101, max: 1000 }),
      );

      await fc.assert(
        fc.asyncProperty(
          fc.record({
            full_name: fc.option(validFullNameArb, { nil: undefined }),
            phone: fc.option(validPhoneArb, { nil: undefined }),
            bio: fc.option(validBioArb, { nil: undefined }),
            skills: fc.option(validSkillsArb, { nil: undefined }),
            experience_years: invalidExperienceArb,
          }),
          async (payload) => {
            const dto = plainToInstance(UpdateProfileDto, payload);
            const errors = await validate(dto);
            expect(errors.length).toBeGreaterThan(0);
            const expError = errors.find(
              (e) => e.property === 'experience_years',
            );
            expect(expError).toBeDefined();
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('Validation determinism', () => {
    it('should produce the same validation result for the same CreateProfileDto payload on repeated runs', async () => {
      await fc.assert(
        fc.asyncProperty(validCreateProfileArb, async (payload) => {
          const dto1 = plainToInstance(CreateProfileDto, payload);
          const dto2 = plainToInstance(CreateProfileDto, payload);
          const errors1 = await validate(dto1);
          const errors2 = await validate(dto2);
          expect(errors1.length).toBe(errors2.length);
        }),
        { numRuns: 100 },
      );
    });

    it('should produce the same validation result for the same UpdateProfileDto payload on repeated runs', async () => {
      await fc.assert(
        fc.asyncProperty(validUpdateProfileArb, async (payload) => {
          const dto1 = plainToInstance(UpdateProfileDto, payload);
          const dto2 = plainToInstance(UpdateProfileDto, payload);
          const errors1 = await validate(dto1);
          const errors2 = await validate(dto2);
          expect(errors1.length).toBe(errors2.length);
        }),
        { numRuns: 100 },
      );
    });

    it('should always produce descriptive error messages for invalid payloads', async () => {
      const invalidPayloadArb = fc.record({
        full_name: fc.constant(''),
        phone: invalidPhoneArb,
        experience_years: fc.integer({ min: 101, max: 500 }),
      });

      await fc.assert(
        fc.asyncProperty(invalidPayloadArb, async (payload) => {
          const dto = plainToInstance(CreateProfileDto, payload);
          const errors = await validate(dto);
          expect(errors.length).toBeGreaterThan(0);

          // Each error should have constraints with descriptive messages
          for (const error of errors) {
            expect(error.constraints).toBeDefined();
            const messages = Object.values(error.constraints!);
            for (const msg of messages) {
              expect(typeof msg).toBe('string');
              expect(msg.length).toBeGreaterThan(0);
            }
          }
        }),
        { numRuns: 100 },
      );
    });
  });
});
