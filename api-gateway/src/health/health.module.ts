import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { DependencyCheckerService } from './dependency-checker.service';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';

@Module({
  imports: [GrpcClientModule],
  controllers: [HealthController],
  providers: [DependencyCheckerService],
})
export class HealthModule {}
