import { Test, TestingModule } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { DependencyCheckerService } from './dependency-checker.service';

describe('HealthController', () => {
  let controller: HealthController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: DependencyCheckerService,
          useValue: { check: jest.fn() },
        },
      ],
    }).compile();

    controller = module.get<HealthController>(HealthController);
  });

  it('should return health status ok', () => {
    const result = controller.check();
    expect(result.status).toBe('ok');
    expect(result.service).toBe('api-gateway');
    expect(result.timestamp).toBeDefined();
  });

  it('reports readiness and returns 503 when a required dependency is down', async () => {
    const checker = (
      controller as unknown as { dependencies: DependencyCheckerService }
    ).dependencies;
    jest.spyOn(checker, 'check').mockResolvedValue({
      postgres: { status: 'up', latencyMs: 1 },
      redis: { status: 'up', latencyMs: 1 },
      kafka: { status: 'down', error: 'broker unavailable', latencyMs: 5 },
      temporal: { status: 'up', latencyMs: 1 },
      ai: { status: 'up', latencyMs: 1 },
    });
    const response = { status: jest.fn() } as any;

    await expect(controller.ready(response)).resolves.toMatchObject({
      status: 'not_ready',
    });
    expect(response.status).toHaveBeenCalledWith(503);
  });
});
