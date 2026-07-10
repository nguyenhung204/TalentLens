import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { UserController } from './user.controller';
import { UserService } from './user.service';
import { pgPoolProvider } from './pg.provider';

@Module({
  imports: [ConfigModule],
  controllers: [UserController],
  providers: [pgPoolProvider, UserService],
  exports: [UserService],
})
export class UserModule {}
