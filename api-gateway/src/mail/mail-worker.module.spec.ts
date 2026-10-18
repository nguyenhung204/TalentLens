import { MODULE_METADATA } from '@nestjs/common/constants';
import { MailWorkerModule } from './mail-worker.module';
import { MailDeliveryWorker } from './mail-delivery.worker';

function importedNames(): string[] {
  const imports = (Reflect.getMetadata(
    MODULE_METADATA.IMPORTS,
    MailWorkerModule,
  ) ?? []) as Array<{ name?: string; module?: { name?: string } }>;
  return imports.map((entry) => entry.module?.name ?? entry.name ?? '');
}

describe('MailWorkerModule', () => {
  it('provides only the mail delivery worker', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, MailWorkerModule),
    ).toEqual([MailDeliveryWorker]);
  });

  it('never pulls in the gateway Kafka consumers or AppModule', () => {
    const names = importedNames();
    expect(names).not.toContain('AppModule');
    expect(names).not.toContain('KafkaModule');
    expect(names).not.toContain('CoreModule');
    expect(names).not.toContain('InterviewDomainModule');
  });
});
