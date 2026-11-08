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
  const gateway = new HrEventsGateway(
    jwt as never,
    {} as never,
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

describe('HrEventsGateway session revocation (job 005 P4)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('rejects the handshake of a revoked token', async () => {
    const { gateway, client } = setup(true);
    await gateway.handleConnection(client as never);
    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('joins the user room for a live token', async () => {
    const { gateway, client } = setup(false);
    await gateway.handleConnection(client as never);
    expect(client.join).toHaveBeenCalledWith(`user:${USER}`);
    expect(client.disconnect).not.toHaveBeenCalled();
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
