import { Logger } from '@nestjs/common';
import { HrEventsGateway } from './hr-events.gateway';

const USER = '22222222-2222-4222-8222-222222222222';

function setup(revoked: boolean) {
  const jwt = {
    verify: jest.fn(() => ({
      sub: USER,
      email: 'r@corp.vn',
      roles: ['recruiter'],
    })),
  };
  const revocation = { isRevoked: jest.fn().mockResolvedValue(revoked) };
  const access = { canAccessCampaign: jest.fn().mockResolvedValue(true) };
  const gateway = new HrEventsGateway(
    jwt as never,
    access as never,
    revocation as never,
  );
  const client = {
    id: 'sock-1',
    data: {} as Record<string, unknown>,
    handshake: { headers: { authorization: 'Bearer tok' }, auth: {} },
    join: jest.fn(),
    emit: jest.fn(),
    disconnect: jest.fn(),
  };
  return { gateway, client, revocation };
}

/** Mirrors socket.io: middlewares run (and finish) before `connection`. */
async function connect(
  gateway: HrEventsGateway,
  client: unknown,
): Promise<void> {
  let middleware: ((s: unknown, next: () => void) => void) | undefined;
  gateway.afterInit({ use: (fn: never) => (middleware = fn) } as never);
  await new Promise<void>((resolve) => middleware!(client, resolve));
  gateway.handleConnection(client as never);
}

describe('HrEventsGateway session revocation (job 005 P4)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('rejects the handshake of a revoked token', async () => {
    const { gateway, client } = setup(true);
    await connect(gateway, client);
    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('joins the user room for a live token', async () => {
    const { gateway, client } = setup(false);
    await connect(gateway, client);
    expect(client.join).toHaveBeenCalledWith(`user:${USER}`);
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('checks revocation before CONNECT: a subscribe sent right after connect is acked', async () => {
    const { gateway, client, revocation } = setup(false);
    let release!: (v: boolean) => void;
    revocation.isRevoked.mockReturnValueOnce(
      new Promise<boolean>((r) => (release = r)),
    );
    let middleware!: (s: unknown, next: () => void) => void;
    gateway.afterInit({ use: (fn: never) => (middleware = fn) } as never);
    const next = jest.fn();
    middleware(client, next);
    await Promise.resolve();
    // Redis still pending: socket.io has not sent CONNECT yet.
    expect(next).not.toHaveBeenCalled();
    release(false);
    await new Promise((r) => setImmediate(r));
    expect(next).toHaveBeenCalledTimes(1);
    // connection fires, then the client's on('connect') subscribe arrives.
    gateway.handleConnection(client as never);
    const ack = await gateway.handleSubscribeCampaign(client as never, {
      campaignId: 'c-1',
    });
    expect(ack).toEqual({ subscribed: true });
  });

  it('rejects a socket that skipped the handshake middleware', () => {
    const { gateway, client } = setup(false);
    gateway.handleConnection(client as never);
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('a failing revocation lookup still lets the middleware call next once', async () => {
    const { gateway, client, revocation } = setup(false);
    revocation.isRevoked.mockRejectedValueOnce(new Error('boom'));
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await connect(gateway, client);
    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it('disconnectUser drops every socket in the user room (AC4.1)', () => {
    const { gateway } = setup(false);
    const disconnectSockets = jest.fn();
    const inRoom = jest.fn(() => ({ disconnectSockets }));
    gateway.server = { in: inRoom } as never;
    gateway.disconnectUser(USER);
    expect(inRoom).toHaveBeenCalledWith(`user:${USER}`);
    expect(disconnectSockets).toHaveBeenCalledWith(true);
  });

  it('disconnectUser is a no-op before the server is initialised', () => {
    const { gateway } = setup(false);
    expect(() => gateway.disconnectUser(USER)).not.toThrow();
  });
});
