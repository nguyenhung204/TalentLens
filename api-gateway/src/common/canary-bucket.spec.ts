import { readFileSync } from 'fs';
import { join } from 'path';
import { canaryBucket } from './canary-bucket';

describe('canaryBucket cross-lang fixture', () => {
  const fixturePath = join(
    __dirname,
    '..',
    '..',
    '..',
    'fixtures',
    'canary_session_ids.json',
  );

  it('matches shared fixture buckets', () => {
    const rows = JSON.parse(readFileSync(fixturePath, 'utf8')) as Array<{
      session_id: string;
      salt: string;
      bucket: number;
    }>;
    for (const row of rows) {
      expect(canaryBucket(row.session_id, row.salt)).toBe(row.bucket);
    }
  });
});
