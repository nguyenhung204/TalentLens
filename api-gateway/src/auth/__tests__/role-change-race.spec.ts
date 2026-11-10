jest.mock('bcrypt', () => ({ compare: jest.fn(), hash: jest.fn() }));

import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { ClaimInviteUseCase } from '../../invites/application/claim-invite.use-case';
import { AuthService } from '../auth.service';
import type { JwtPayload } from '../interfaces';
import { JwtService } from '../jwt.service';
import { TokenRevocationService } from '../token-revocation.service';

/**
 * Deterministic interleaving (job 006, B5e / AC1.4): an admin downgrade
 * (DB commit + `revoke(lock:false)`) lands between the moment login / refresh
 * / claim read the user's roles and the moment the token is signed. One clock
 * drives both the replica (`Date.now`, used for `iat_ms`) and the fake Redis
 * `TIME`, so the only gap is the ordering itself.
 *
 * Invariant (I2): the token handed out carries the current DB roles, or the
 * stale-roles token is rejected by the revocation marker.
 */
const USER = '22222222-2222-4222-8222-222222222222';
const EMAIL = 'cand@corp.vn';
const OLD_ROLES = ['candidate', 'recruiter'];
const NEW_ROLES = ['candidate'];

const clock = { now: 1_800_000_000_000 };

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    get: jest.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    set: jest.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve('OK');
    }),
    time: jest.fn(() =>
      Promise.resolve([
        String(Math.floor(clock.now / 1000)),
        String((clock.now % 1000) * 1000),
      ]),
    ),
  };
}

let jwt: JwtService;
beforeAll(() => {
  jwt = new JwtService(new ConfigService({}));
});

function world() {
  const db = { roles: [...OLD_ROLES], disabled_at: null as Date | null };
  const snapshot = () => ({
    id: USER,
    email: EMAIL,
    password_hash: 'hash',
    roles: [...db.roles],
    disabled_at: db.disabled_at,
  });
  const revocation = new TokenRevocationService(
    fakeRedis() as never,
    { accessTtlSeconds: 900 } as never,
    { revokeAll: jest.fn().mockResolvedValue(undefined) } as never,
  );
  /** ChangeUserRolesUseCase in miniature: commit, then revoke (no skew). */
  const downgrade = async () => {
    clock.now += 1;
    db.roles = [...NEW_ROLES];
    clock.now += 1;
    await revocation.revoke(USER, { lock: false });
    clock.now += 5;
  };
  return { db, snapshot, revocation, downgrade };
}

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

async function assertNoStaleToken(
  token: string,
  dbRoles: string[],
  revocation: TokenRevocationService,
) {
  const payload = jwt.verify(token) as JwtPayload;
  const revoked = await revocation.isRevoked(payload);
  expect({
    roles: payload.roles,
    fresh: sameSet(payload.roles, dbRoles),
    revoked,
  }).toEqual(
    expect.objectContaining(
      sameSet(payload.roles, dbRoles) ? { fresh: true } : { revoked: true },
    ),
  );
}

describe('role downgrade racing token issuance (AC1.4)', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockImplementation(() => clock.now);
  });
  afterEach(() => jest.restoreAllMocks());

  function authService(w: ReturnType<typeof world>, findById: jest.Mock) {
    const refresh = {
      issue: jest.fn().mockResolvedValue('refresh-token'),
      consume: jest.fn().mockResolvedValue(USER),
      revokeAll: jest.fn().mockResolvedValue(undefined),
    };
    const userRepo = {
      findByEmail: jest.fn(() => Promise.resolve(w.snapshot())),
      findById,
      touchLastLogin: jest.fn().mockResolvedValue(undefined),
      linkCandidateByEmail: jest.fn().mockResolvedValue(undefined),
    };
    return new AuthService(
      new ConfigService({}),
      jwt,
      refresh as never,
      {} as never,
      userRepo as never,
      {} as never,
      {} as never,
    );
  }

  it('login: downgrade while bcrypt runs', async () => {
    const w = world();
    (bcrypt.compare as jest.Mock).mockImplementation(async () => {
      await w.downgrade();
      return true;
    });
    const service = authService(
      w,
      jest.fn(() => Promise.resolve(w.snapshot())),
    );
    const { tokens } = await service.login(EMAIL, 'pw');
    await assertNoStaleToken(tokens.accessToken, w.db.roles, w.revocation);
  });

  it('refresh: downgrade between the user read and the signature', async () => {
    const w = world();
    let reads = 0;
    const findById = jest.fn(async () => {
      const row = w.snapshot();
      if (reads++ === 0) await w.downgrade();
      return row;
    });
    const service = authService(w, findById);
    const { tokens } = await service.refreshAccessToken('rt');
    await assertNoStaleToken(tokens.accessToken, w.db.roles, w.revocation);
  });

  it('claim: downgrade during the gRPC workflow call', async () => {
    const w = world();
    const invite = {
      id: 'inv-1',
      campaign_id: 'camp-1',
      candidate_id: 'cand-1',
      status: 'PENDING',
      email: EMAIL,
      user_id: null,
      session_id: null,
      job_description_id: 'jd-1',
      cv_document_id: null,
      language_preference: 'en',
      expires_at: new Date(clock.now + 3_600_000),
    };
    const invites = {
      lockForClaim: jest.fn().mockResolvedValue(invite),
      linkCandidateToUser: jest.fn().mockResolvedValue(undefined),
      createClaimSession: jest.fn().mockResolvedValue('sess-1'),
      markInProgress: jest.fn().mockResolvedValue(undefined),
      setCandidateStatus: jest.fn().mockResolvedValue(undefined),
      findSessionStatus: jest.fn(),
    };
    const users = {
      findAuthStateForShare: jest.fn(() => Promise.resolve(w.snapshot())),
      findById: jest.fn(() => Promise.resolve(w.snapshot())),
    };
    const Claim = ClaimInviteUseCase as unknown as new (
      ...args: unknown[]
    ) => ClaimInviteUseCase;
    const useCase = new Claim(
      invites,
      { findFlags: jest.fn().mockResolvedValue(null) },
      { execute: (work: (c: unknown) => Promise<unknown>) => work({}) },
      jwt,
      { publishEvent: jest.fn().mockResolvedValue(undefined) },
      { callInitiateWorkflow: jest.fn(() => w.downgrade()) },
      users,
    );
    const result = await useCase.execute('tok', {
      sub: USER,
      email: EMAIL,
      roles: [...OLD_ROLES],
    });
    await assertNoStaleToken(result.access_token, w.db.roles, w.revocation);
  });
});
