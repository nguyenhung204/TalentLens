import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { TemporalClientService } from './temporal-client.service';

// Mock @temporalio/client
jest.mock('@temporalio/client', () => {
  const mockWorkflowStart = jest
    .fn()
    .mockResolvedValue({ workflowId: 'test-id' });
  const mockConnectionClose = jest.fn().mockResolvedValue(undefined);
  return {
    Connection: {
      connect: jest.fn().mockResolvedValue({
        close: mockConnectionClose,
      }),
    },
    Client: jest.fn().mockImplementation(() => ({
      workflow: {
        start: mockWorkflowStart,
      },
    })),
    __mockWorkflowStart: mockWorkflowStart,
    __mockConnectionClose: mockConnectionClose,
  };
});

describe('TemporalClientService', () => {
  let service: TemporalClientService;
  let configService: ConfigService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TemporalClientService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue('localhost:7233'),
          },
        },
      ],
    }).compile();

    service = module.get<TemporalClientService>(TemporalClientService);
    configService = module.get<ConfigService>(ConfigService);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  describe('onModuleInit', () => {
    it('should attempt to connect to Temporal server', async () => {
      const { Connection } = jest.requireMock('@temporalio/client');
      await service.onModuleInit();
      expect(Connection.connect).toHaveBeenCalledWith({
        address: 'localhost:7233',
      });
      expect(service.isConnected()).toBe(true);
    });

    it('should handle connection failure gracefully', async () => {
      const { Connection } = jest.requireMock('@temporalio/client');
      Connection.connect.mockRejectedValueOnce(new Error('Connection refused'));

      await service.onModuleInit();
      expect(service.isConnected()).toBe(false);
    });
  });

  describe('triggerEmailNotification', () => {
    it('should start an email notification workflow when connected', async () => {
      const { __mockWorkflowStart } = jest.requireMock('@temporalio/client');
      await service.onModuleInit();

      const payload = {
        to: 'user@example.com',
        subject: 'Welcome',
        body: 'Hello World',
      };

      const id = await service.triggerEmailNotification(payload);
      expect(id).toMatch(/^email-notification-/);
      expect(__mockWorkflowStart).toHaveBeenCalledWith(
        'EmailNotificationWorkflow',
        expect.objectContaining({
          taskQueue: 'background-tasks',
          args: [payload],
        }),
      );
    });

    it('should queue task when Temporal is unavailable', async () => {
      const { Connection } = jest.requireMock('@temporalio/client');
      Connection.connect.mockRejectedValueOnce(new Error('Connection refused'));
      await service.onModuleInit();

      const payload = {
        to: 'user@example.com',
        subject: 'Test',
        body: 'Body',
      };

      const id = await service.triggerEmailNotification(payload);
      expect(id).toMatch(/^email-notification-/);
      expect(service.getQueueSize()).toBe(1);
    });
  });

  describe('triggerAuditLog', () => {
    it('should start an audit log workflow when connected', async () => {
      const { __mockWorkflowStart } = jest.requireMock('@temporalio/client');
      await service.onModuleInit();

      const payload = {
        action: 'user.login',
        userId: 'user-123',
        resource: 'auth',
      };

      const id = await service.triggerAuditLog(payload);
      expect(id).toMatch(/^audit-log-/);
      expect(__mockWorkflowStart).toHaveBeenCalledWith(
        'AuditLogWorkflow',
        expect.objectContaining({
          taskQueue: 'background-tasks',
          args: [payload],
        }),
      );
    });
  });

  describe('triggerBackgroundTask', () => {
    it('should start a generic workflow when connected', async () => {
      const { __mockWorkflowStart } = jest.requireMock('@temporalio/client');
      await service.onModuleInit();

      const payload = { key: 'value' };
      const id = await service.triggerBackgroundTask(
        'CustomWorkflow',
        payload,
        'custom-id-123',
      );

      expect(id).toBe('custom-id-123');
      expect(__mockWorkflowStart).toHaveBeenCalledWith(
        'CustomWorkflow',
        expect.objectContaining({
          taskQueue: 'background-tasks',
          workflowId: 'custom-id-123',
          args: [payload],
        }),
      );
    });

    it('should generate a workflow ID if none is provided', async () => {
      await service.onModuleInit();

      const id = await service.triggerBackgroundTask('SomeWorkflow', {
        data: 'test',
      });
      expect(id).toMatch(/^SomeWorkflow-/);
    });

    it('should queue task on workflow start failure', async () => {
      const { __mockWorkflowStart } = jest.requireMock('@temporalio/client');
      await service.onModuleInit();

      __mockWorkflowStart.mockRejectedValueOnce(
        new Error('Server unavailable'),
      );

      const id = await service.triggerBackgroundTask('FailWorkflow', {
        data: 'x',
      });
      expect(id).toMatch(/^FailWorkflow-/);
      expect(service.getQueueSize()).toBe(1);
    });
  });

  describe('local queue and retry', () => {
    it('should accumulate tasks when disconnected', async () => {
      const { Connection } = jest.requireMock('@temporalio/client');
      Connection.connect.mockRejectedValueOnce(new Error('Connection refused'));
      await service.onModuleInit();

      await service.triggerBackgroundTask('Task1', { a: 1 });
      await service.triggerBackgroundTask('Task2', { b: 2 });
      await service.triggerBackgroundTask('Task3', { c: 3 });

      expect(service.getQueueSize()).toBe(3);
    });

    it('should report connected status correctly', async () => {
      await service.onModuleInit();
      expect(service.isConnected()).toBe(true);
    });

    it('should report disconnected status on connection failure', async () => {
      const { Connection } = jest.requireMock('@temporalio/client');
      Connection.connect.mockRejectedValueOnce(new Error('Connection refused'));
      await service.onModuleInit();
      expect(service.isConnected()).toBe(false);
    });
  });

  describe('configuration', () => {
    it('should use TEMPORAL_ADDRESS from config', () => {
      expect(configService.get).toHaveBeenCalledWith('TEMPORAL_ADDRESS');
    });

    it('should default to temporal:7233 when env var is not set', async () => {
      const { Connection } = jest.requireMock('@temporalio/client');
      Connection.connect.mockClear();

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          TemporalClientService,
          {
            provide: ConfigService,
            useValue: {
              get: jest.fn().mockReturnValue(undefined),
            },
          },
        ],
      }).compile();

      const svc = module.get<TemporalClientService>(TemporalClientService);
      await svc.onModuleInit();

      expect(Connection.connect).toHaveBeenCalledWith({
        address: 'temporal:7233',
      });

      await svc.onModuleDestroy();
    });
  });
});
